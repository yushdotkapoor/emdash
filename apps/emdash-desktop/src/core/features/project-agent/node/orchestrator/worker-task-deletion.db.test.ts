import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openFixture } from '@tooling/utils/db';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TaskService } from '@core/features/tasks/api/node/task-service';
import {
  createWorkspaceRegistry,
  workspaceRegistryTable as workspaces,
} from '@core/features/workspaces/api/node/registry';
import { buildWorkspaceConfigFromPreset } from '@core/primitives/workspaces/api';
import { tasks } from '@core/services/app-db/node/schema';
import type { MementosRuntimeClient } from '@core/services/runtime-broker/api/clients';
import { createDesktopOrchestratorPorts } from './desktop-ports';

type TaskDeletionDependencies = ConstructorParameters<typeof TaskService>[0]['deletion'];

/**
 * What deleting a worker's task does to the host, through the orchestrator's real task port
 * (`TaskService.deleteTasks`, as the cascade and a delete by hand both end in) on the real app
 * database schema. A worker without its own worktree is attached to the project's root
 * workspace (or, for a reviewer, to its implementer's worktree); these tests pin that deleting
 * such a task never asks the host to remove anything it did not create for that task alone.
 *
 * The host is a fake whose removal verbs really delete the directory, so a wrong call would
 * show up on disk and not only in a call count.
 */
describe('deleting a worker task', () => {
  let fixture: Awaited<ReturnType<typeof openFixture>>;
  let disk: string;
  let rootPath: string;
  let worktreePath: string;

  beforeEach(async () => {
    fixture = await openFixture('empty');
    disk = mkdtempSync(join(tmpdir(), 'emdash-worker-task-'));
    rootPath = join(disk, 'project');
    worktreePath = join(disk, 'worktrees', 'fix-retry');
    mkdirSync(rootPath, { recursive: true });
    mkdirSync(worktreePath, { recursive: true });
    writeFileSync(join(rootPath, 'notes.txt'), 'kept');
    writeFileSync(join(worktreePath, 'change.txt'), 'work in progress');
  });

  afterEach(() => {
    fixture.close();
    rmSync(disk, { recursive: true, force: true });
  });

  async function seedProject(rootKind: 'repository' | 'directory'): Promise<void> {
    await fixture.db.insert(workspaces).values({
      id: 'ws-root',
      type: 'local',
      kind: rootKind,
      location: 'local',
      path: rootPath,
    });
    fixture.sqlite
      .prepare(
        `INSERT INTO projects (id, name, repository_workspace_id) VALUES ('p1', 'Project', 'ws-root')`
      )
      .run();
  }

  async function seedWorktree(): Promise<void> {
    await fixture.db.insert(workspaces).values({
      id: 'ws-worktree',
      type: 'local',
      kind: 'worktree',
      location: 'local',
      path: worktreePath,
      parentId: 'ws-root',
      // What the spawner stores for an implementer.
      config: buildWorkspaceConfigFromPreset(
        'new-worktree',
        {},
        {
          branchName: 'emdash/fix-retry',
          fromBranch: { type: 'local', branch: 'main' },
          pushBranch: false,
        }
      ),
    });
  }

  async function seedTask(
    id: string,
    type: 'task' | 'project-agent' | 'agent-worker',
    workspaceId: string
  ): Promise<void> {
    await fixture.db.insert(tasks).values({
      id,
      projectId: 'p1',
      name: id,
      status: 'in_progress',
      type,
      workspaceId,
    });
  }

  function makeDependencies() {
    const pathOf = (workspaceId: string) =>
      createWorkspaceRegistry(fixture.db).getLive(workspaceId)?.path ?? null;
    const remove = (workspaceId: string) => {
      const path = pathOf(workspaceId);
      if (path) rmSync(path, { recursive: true, force: true });
      return { success: true as const, data: undefined };
    };
    const registry = {
      deleteWorktree: vi.fn(async (input: { workspaceId: string; deleteBranch: boolean }) =>
        remove(input.workspaceId)
      ),
      deleteWorkspace: vi.fn(async (input: { workspaceId: string }) => remove(input.workspaceId)),
    };
    const runtimes = {
      client: vi.fn(async () => ({
        success: true as const,
        data: { workspaceRegistry: registry },
      })),
    };
    const dependencies: TaskDeletionDependencies = {
      db: fixture.db,
      forgetEditorBuffers: vi.fn(),
      runtimes,
      sessionCleanup: {
        resolve: vi.fn(async () => ({
          acpConversationIds: [] as string[],
          tuiConversationIds: [] as string[],
          terminalSessionIds: [] as string[],
          tmuxSessionIdentities: [] as string[],
        })),
        killAcp: vi.fn(async () => {}),
        killTerminals: vi.fn(async () => {}),
      },
      getMementosRuntimeClient: async () =>
        ({
          deleteBySubject: vi.fn(async () => ({ success: true as const, data: undefined })),
        }) as unknown as MementosRuntimeClient,
      telemetry: { capture: vi.fn() },
      evictFileSearchRoot: vi.fn(),
    };
    // Deleting uses the service's database and deletion dependencies only.
    const taskService = new TaskService({ db: fixture.db, deletion: dependencies } as never);
    const ports = createDesktopOrchestratorPorts({
      appDb: fixture.db,
      taskService,
    } as unknown as Parameters<typeof createDesktopOrchestratorPorts>[0]);
    /** Resolves with what stayed on the host, as the cascade sees it. */
    const deleteWorkerTask = (
      taskId: string,
      options?: { deleteWorktree?: boolean; deleteBranch?: boolean }
    ) => ports.tasks.delete('p1', taskId, options);
    return { dependencies, registry, runtimes, ports, deleteWorkerTask };
  }

  const taskExists = async (id: string) =>
    (await fixture.db.select().from(tasks).where(eq(tasks.id, id))).length > 0;
  const rootIsIntact = () =>
    existsSync(rootPath) && readFileSync(join(rootPath, 'notes.txt'), 'utf8') === 'kept';

  describe.each(['repository', 'directory'] as const)('in the root of a %s project', (rootKind) => {
    it('removes the task and nothing on the host, while the agent task shares the root', async () => {
      await seedProject(rootKind);
      await seedTask('agent-task', 'project-agent', 'ws-root');
      await seedTask('worker-task', 'agent-worker', 'ws-root');
      const { dependencies, registry, runtimes, deleteWorkerTask } = makeDependencies();

      const leftover = await deleteWorkerTask('worker-task', {
        deleteWorktree: true,
        deleteBranch: true,
      });

      expect(leftover).toBeNull();
      expect(await taskExists('worker-task')).toBe(false);
      expect(await taskExists('agent-task')).toBe(true);
      expect(runtimes.client).not.toHaveBeenCalled();
      expect(registry.deleteWorktree).not.toHaveBeenCalled();
      expect(registry.deleteWorkspace).not.toHaveBeenCalled();
      expect(dependencies.evictFileSearchRoot).not.toHaveBeenCalled();
      expect(createWorkspaceRegistry(fixture.db).getLive('ws-root')).toMatchObject({
        kind: rootKind,
        deletionTombstone: null,
      });
      expect(rootIsIntact()).toBe(true);
    });

    it('removes nothing on the host even as the last task on the root', async () => {
      await seedProject(rootKind);
      await seedTask('worker-task', 'agent-worker', 'ws-root');
      const { registry, runtimes, deleteWorkerTask } = makeDependencies();

      const leftover = await deleteWorkerTask('worker-task', {
        deleteWorktree: true,
        deleteBranch: true,
      });

      expect(leftover).toBeNull();
      expect(await taskExists('worker-task')).toBe(false);
      expect(runtimes.client).not.toHaveBeenCalled();
      expect(registry.deleteWorktree).not.toHaveBeenCalled();
      expect(registry.deleteWorkspace).not.toHaveBeenCalled();
      expect(createWorkspaceRegistry(fixture.db).getLive('ws-root')).toMatchObject({
        kind: rootKind,
        deletionTombstone: null,
      });
      expect(rootIsIntact()).toBe(true);
    });
  });

  describe("a reviewer's task on its implementer's worktree", () => {
    beforeEach(async () => {
      await seedProject('repository');
      await seedWorktree();
      await seedTask('implementer-task', 'agent-worker', 'ws-worktree');
      await seedTask('reviewer-task', 'agent-worker', 'ws-worktree');
    });

    it('leaves the worktree to the implementer when the reviewer task goes first', async () => {
      const { registry, deleteWorkerTask } = makeDependencies();

      expect(await deleteWorkerTask('reviewer-task')).toBeNull();

      expect(registry.deleteWorktree).not.toHaveBeenCalled();
      expect(existsSync(join(worktreePath, 'change.txt'))).toBe(true);
      expect(createWorkspaceRegistry(fixture.db).getLive('ws-worktree')).toBeDefined();

      expect(await deleteWorkerTask('implementer-task', { deleteBranch: true })).toBeNull();

      expect(registry.deleteWorktree).toHaveBeenCalledExactlyOnceWith({
        workspaceId: 'ws-worktree',
        deleteBranch: true,
      });
      expect(existsSync(worktreePath)).toBe(false);
      expect(rootIsIntact()).toBe(true);
    });

    it('keeps the worktree under the reviewer when the implementer task goes first', async () => {
      const { registry, deleteWorkerTask } = makeDependencies();

      expect(
        await deleteWorkerTask('implementer-task', { deleteWorktree: true, deleteBranch: true })
      ).toBeNull();
      expect(await taskExists('implementer-task')).toBe(false);
      expect(registry.deleteWorktree).not.toHaveBeenCalled();
      expect(existsSync(join(worktreePath, 'change.txt'))).toBe(true);

      // The last task on the worktree takes it along, as for any task that owns a worktree.
      expect(await deleteWorkerTask('reviewer-task')).toBeNull();

      expect(registry.deleteWorktree).toHaveBeenCalledExactlyOnceWith({
        workspaceId: 'ws-worktree',
        deleteBranch: false,
      });
      expect(existsSync(worktreePath)).toBe(false);
      expect(rootIsIntact()).toBe(true);
    });
  });

  it('reads the workspace a live task is attached to', async () => {
    await seedProject('directory');
    await seedTask('worker-task', 'agent-worker', 'ws-root');
    const { ports } = makeDependencies();

    expect(await ports.tasks.workspaceOf('worker-task')).toBe('ws-root');
    expect(await ports.tasks.workspaceOf('no-such-task')).toBeNull();
  });
});
