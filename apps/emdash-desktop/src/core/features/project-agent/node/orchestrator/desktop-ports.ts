import { formatHostRef, hostRefEquals } from '@emdash/core/primitives/host/api';
import type { RuntimeBroker } from '@emdash/core/services/runtime-broker/api';
import { err, ok } from '@emdash/shared';
import { and, eq, isNull } from 'drizzle-orm';
import { createConversationRegistry } from '@core/features/conversations/api/node/registry';
import { reportedModels } from '@core/features/conversations/api/reported-models';
import { getProviderSettingsService } from '@core/features/conversations/node/provider-settings-service';
import type { ProjectAttachmentManager } from '@core/features/projects/api/node/project-attachment-manager';
import { resolveProjectEffectiveSettings } from '@core/features/projects/api/node/settings/effective-settings';
import type { TaskService } from '@core/features/tasks/api/node/task-service';
import { createWorkspaceRegistry } from '@core/features/workspaces/api/node/registry';
import type { GitBranchRef } from '@core/primitives/git/api';
import { resolveBranchPrefix } from '@core/primitives/project-settings/api';
import { projectHostRef, type Project } from '@core/primitives/projects/api';
import type { TelemetryService } from '@core/primitives/telemetry/api/telemetry';
import type { AppDb } from '@core/services/app-db/node/db';
import { tasks } from '@core/services/app-db/node/schema';
import { errorMessage, type AcpStartInput, type OrchestratorDeps, type ProjectInfo } from './ports';

export type DesktopOrchestratorPortsOptions = {
  appDb: AppDb;
  taskService: Pick<
    TaskService,
    'archiveTask' | 'createTask' | 'deleteTasks' | 'provisionWorkspace'
  >;
  projects: Pick<ProjectAttachmentManager, 'requireAttached'>;
  runtimes: Pick<RuntimeBroker, 'client'>;
  telemetry: Pick<TelemetryService, 'capture'>;
  getProjectById(projectId: string): Promise<Project | undefined>;
  listProjects(): Promise<Project[]>;
  /** The conversations slice's ACP start input, built as its wire controller builds it. */
  resolveAcpStartInput(conversationId: string): Promise<AcpStartInput>;
  /** The app-wide branch prefix setting. */
  getAppBranchPrefix(): Promise<string>;
  /** The "Project Agents" app setting. */
  settingsEnabled(): Promise<boolean>;
  /** Publishes through the app's notification service. */
  notify: OrchestratorDeps['notify'];
};

type DesktopPorts = Pick<
  OrchestratorDeps,
  'clientFor' | 'conversations' | 'modelsOf' | 'notify' | 'projects' | 'settingsEnabled' | 'tasks'
>;

function formatBranchRef(ref: GitBranchRef): string {
  return ref.type === 'remote' ? `${ref.remote.name}/${ref.branch}` : ref.branch;
}

/**
 * The orchestrator's ports on the real desktop services. Task, worktree, branch and session
 * work all goes through the existing operations; nothing here builds a path or a command.
 */
export function createDesktopOrchestratorPorts(
  options: DesktopOrchestratorPortsOptions
): DesktopPorts {
  const { appDb, taskService } = options;

  async function projectInfo(project: Project): Promise<ProjectInfo> {
    const appBranchPrefix = await options.getAppBranchPrefix();
    let baseRef: GitBranchRef | null = null;
    let branchPrefix = appBranchPrefix;
    const attached = options.projects.requireAttached(project.id);
    if (attached.success) {
      const provider = attached.data;
      const [stored, effective] = await Promise.all([
        provider.settings.getStoredGitSettings(),
        resolveProjectEffectiveSettings({
          settings: provider.settings,
          repoFacts: provider.repoFacts,
          projectId: project.id,
        }),
      ]);
      branchPrefix = resolveBranchPrefix({
        projectBranchPrefix: stored.branchPrefix,
        appBranchPrefix,
      }).value;
      const branch = effective.defaultBranch.value;
      if (branch) {
        baseRef =
          branch.remote === null
            ? { type: 'local', branch: branch.branch }
            : { type: 'remote', branch: branch.branch, remote: { name: branch.remote, url: '' } };
      }
    }
    return {
      id: project.id,
      name: project.name,
      host: projectHostRef(project),
      repositoryWorkspaceId: project.repositoryWorkspaceId ?? null,
      baseRef,
      branchPrefix,
    };
  }

  return {
    tasks: {
      async create(params, type) {
        const result = await taskService.createTask(params, type);
        if (result.success) return ok<void>(undefined);
        const { error } = result;
        return err({
          message: 'message' in error && error.message ? error.message : error.type,
        });
      },
      async provision(taskId) {
        try {
          const result = await taskService.provisionWorkspace(taskId);
          if (result.success) return ok<void>(undefined);
          const { error } = result;
          return err({
            message:
              'message' in error && typeof error.message === 'string' ? error.message : error.type,
          });
        } catch (error) {
          return err({ message: errorMessage(error) });
        }
      },
      async exists(taskId) {
        const [row] = await appDb
          .select({ id: tasks.id })
          .from(tasks)
          .where(and(eq(tasks.id, taskId), isNull(tasks.deletedAt)))
          .limit(1);
        return row !== undefined;
      },
      async workspaceOf(taskId) {
        const [row] = await appDb
          .select({ workspaceId: tasks.workspaceId })
          .from(tasks)
          .where(and(eq(tasks.id, taskId), isNull(tasks.deletedAt)))
          .limit(1);
        return row?.workspaceId ?? null;
      },
      async baseRefOf(taskId) {
        const [row] = await appDb
          .select({ workspaceId: tasks.workspaceId })
          .from(tasks)
          .where(and(eq(tasks.id, taskId), isNull(tasks.deletedAt)))
          .limit(1);
        if (!row?.workspaceId) return null;
        const git = createWorkspaceRegistry(appDb).getLive(row.workspaceId)?.config?.git;
        return git?.kind === 'create-branch' ? formatBranchRef(git.fromBranch) : null;
      },
      archive: (projectId, taskId) => taskService.archiveTask(projectId, taskId, options.telemetry),
      async delete(projectId, taskId, deleteOptions) {
        const { worktreeErrors } = await taskService.deleteTasks(
          projectId,
          [taskId],
          deleteOptions
        );
        return worktreeErrors[0] ?? null;
      },
    },
    conversations: {
      async moveToTask(conversationId, taskId) {
        // The task a conversation is filed under is this client's own annotation.
        createConversationRegistry(appDb).annotate(conversationId, { taskId });
      },
      async resolveStart(conversationId) {
        try {
          return ok(await options.resolveAcpStartInput(conversationId));
        } catch (error) {
          return err({ message: errorMessage(error) });
        }
      },
    },
    projects: {
      async get(projectId) {
        const project = await options.getProjectById(projectId);
        return project ? projectInfo(project) : null;
      },
      async listOnHost(host) {
        const all = await options.listProjects();
        return all
          .filter((project) => hostRefEquals(projectHostRef(project), host))
          .map((project) => project.id);
      },
    },
    async clientFor(host) {
      const result = await options.runtimes.client(host);
      return result.success ? ok(result.data) : err({ message: errorMessage(result.error) });
    },
    settingsEnabled: options.settingsEnabled,
    async modelsOf(host, providerId) {
      const { catalogs } = await getProviderSettingsService(appDb).read({
        host: formatHostRef(host),
        providerId,
      });
      return reportedModels(catalogs).map((model) => model.value);
    },
    notify: options.notify,
  };
}
