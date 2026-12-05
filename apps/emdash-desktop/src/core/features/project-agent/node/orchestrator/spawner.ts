import type { SpawnWorkerInput } from '@emdash/core/runtimes/agent-channel/api';
import { err, ok } from '@emdash/shared';
import type { GitBranchRef } from '@core/primitives/git/api';
import { composeWorkerPrompt } from '@core/primitives/project-agent/api/prompts';
import { selectRules } from '@core/primitives/project-agent/api/rules';
import { permissionModeFor, resolveModel } from '@core/primitives/project-agent/api/tiers';
import type { ProjectAgent, Worker } from '@core/primitives/project-agent/api/types';
import { resolveTaskBranchName } from '@core/primitives/tasks/api';
import { buildWorkspaceConfigFromPreset } from '@core/primitives/workspaces/api';
import { getWorker, insertWorker, listWorkers } from '../repo/workers-repo';
import { withEventLabel } from './event-labels';
import {
  errorMessage,
  toolFailure,
  type HostClient,
  type TeamRuntime,
  type ToolResult,
} from './ports';
import { applyWorkerEvent, isWorkingStatus } from './worker-updates';

export type SpawnResult = {
  workerId: string;
  /** The model asked for; null means the provider's default. */
  requestedModel: string | null;
  /** The model the session reports it runs on; null when it did not say in time. */
  effectiveModel: string | null;
  taskId: string;
  /** The branch an implementer works on; null for a worker without its own worktree. */
  branch: string | null;
};

export type SpawnHooks = {
  /**
   * Called once the worker's session started. Resolves with the model the session reports it
   * runs on, or null when it has not said.
   */
  sessionStarted(worker: Worker, client: HostClient): Promise<string | null>;
};

/** A ref name that cannot be read as a command option or a path escape. */
const SAFE_REF = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;

export function isSafeRefName(ref: string): boolean {
  return SAFE_REF.test(ref) && !ref.includes('..') && !ref.endsWith('/') && !ref.endsWith('.');
}

/** The task title as the readable part of a branch name. */
export function branchSlug(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
  return slug || 'worker';
}

function formatBranchRef(ref: GitBranchRef): string {
  return ref.type === 'remote' ? `${ref.remote.name}/${ref.branch}` : ref.branch;
}

/** Starts workers for a Project Agent (spec 5.5). */
export function createSpawner(runtime: TeamRuntime, hooks: SpawnHooks) {
  const { deps } = runtime;
  /** Workers whose spawn is running in this process right now. */
  const inFlight = new Set<string>();

  async function spawn(
    agent: ProjectAgent,
    input: SpawnWorkerInput
  ): Promise<ToolResult<SpawnResult>> {
    const { db } = deps.service;
    const settings = deps.service.getSettings(agent.projectId);

    const working = listWorkers(db, agent.id).filter((worker) => isWorkingStatus(worker.status));
    if (working.length >= settings.maxConcurrentWorkers) {
      return err(
        toolFailure(
          'concurrency-limit',
          `You already have ${working.length} workers at work, the limit set for this project. Wait for one to report, or stop one, then try again.`
        )
      );
    }

    let target: Worker | null = null;
    if (input.role === 'reviewer') {
      target = input.targetWorkerId ? getWorker(db, input.targetWorkerId) : null;
      const usable =
        target !== null &&
        target.projectAgentId === agent.id &&
        target.role === 'implementer' &&
        target.ownsTask &&
        (await deps.tasks.exists(target.taskId));
      if (!target || !usable) {
        return err(
          toolFailure(
            'invalid-target',
            'A reviewer needs targetWorkerId: the id of one of your implementers whose task still exists. Call list_workers for the ids.'
          )
        );
      }
    }

    const rules = selectRules(deps.service.listRules(agent.projectId), input.role, input.ruleIds);
    if (!rules.success) return err(toolFailure('unknown-rule', rules.error.message));

    const provider = input.provider ?? settings.defaultProvider;
    const mode = permissionModeFor(settings.autonomy, provider);
    if (mode === null) {
      return err(
        toolFailure('unsupported-provider', `Workers run on claude or codex, not on ${provider}.`)
      );
    }
    const ownsTask = input.role === 'implementer';
    if (ownsTask && input.baseRef !== undefined && !isSafeRefName(input.baseRef)) {
      return err(
        toolFailure('invalid-base-ref', 'baseRef must be a plain branch name, such as release/2.0.')
      );
    }

    const access = await runtime.access(agent.projectId);
    if (!access.success) return err(access.error);
    const { project, client, link } = access.data;

    const fromBranch: GitBranchRef | null = input.baseRef
      ? { type: 'local', branch: input.baseRef }
      : project.baseRef;
    if (ownsTask && !fromBranch) {
      return err(
        toolFailure(
          'no-base-branch',
          'The project has no default branch to start from. Pass baseRef with the branch to use.'
        )
      );
    }

    const requestedModel = resolveModel(settings, provider, input.tier);
    const worker: Worker = {
      id: deps.newId(),
      projectAgentId: agent.id,
      projectId: agent.projectId,
      taskId: ownsTask ? deps.newId() : (target?.taskId ?? agent.taskId),
      conversationId: deps.newId(),
      ownsTask,
      role: input.role,
      title: input.title,
      brief: input.brief,
      tier: input.tier,
      tierReason: input.tierReason,
      provider,
      requestedModel,
      effectiveModel: null,
      rules: rules.data,
      targetWorkerId: target?.id ?? null,
      status: 'spawning',
      statusReason: null,
      createdAt: deps.now(),
      endedAt: null,
      ...(input.planItemId !== undefined ? { planItemId: input.planItemId } : {}),
    };
    // The row goes first: if the app quits or the host drops from here on, the worker is
    // found as `spawning` and marked failed, never left as an invisible orphan task.
    insertWorker(db, worker);
    inFlight.add(worker.id);
    deps.service.pokeTeam(agent.projectId);

    let branch: string | null = null;
    try {
      const prompt = composeWorkerPrompt({
        role: input.role,
        projectAgentName: agent.name,
        title: input.title,
        brief: input.brief,
        rules: rules.data,
        ...(target
          ? {
              review: {
                baseRef:
                  (await deps.tasks.baseRefOf(target.taskId)) ??
                  (project.baseRef ? formatBranchRef(project.baseRef) : 'the default branch'),
                goal: target.brief,
              },
            }
          : {}),
      });
      const options: Record<string, string> = { mode };
      if (requestedModel !== null) options.model = requestedModel;
      const initialQueue = [
        {
          text: withEventLabel(
            {
              kind: 'brief',
              workerId: worker.id,
              ...(worker.planItemId !== undefined ? { planItemId: worker.planItemId } : {}),
            },
            prompt
          ),
        },
      ];

      if (ownsTask && fromBranch) {
        branch = resolveTaskBranchName({
          rawBranch: branchSlug(input.title),
          branchPrefix: project.branchPrefix,
          // Two workers with one title, spawned in the same instant, still get two branches.
          suffix: deps
            .newId()
            .toLowerCase()
            .replace(/[^a-z0-9]/g, '')
            .slice(0, 8),
          appendRandomSuffix: true,
        });
        const created = await deps.tasks.create(
          {
            id: worker.taskId,
            projectId: agent.projectId,
            taskConfig: {
              version: '1',
              name: input.title,
              initialConversation: {
                id: worker.conversationId,
                provider,
                title: input.title,
                type: 'acp',
                options,
                initialQueue,
              },
            },
            workspaceConfig: buildWorkspaceConfigFromPreset(
              'new-worktree',
              {},
              { branchName: branch, fromBranch, pushBranch: false }
            ),
          },
          'agent-worker'
        );
        if (!created.success) throw new Error(created.error.message);
      } else {
        const created = await deps.conversations.create({
          id: worker.conversationId,
          projectId: agent.projectId,
          taskId: worker.taskId,
          provider,
          title: input.title,
          options,
          initialQueue,
        });
        if (!created.success) throw new Error(created.error.message);
      }

      const provisioned = await deps.tasks.provision(worker.taskId);
      if (!provisioned.success) throw new Error(provisioned.error.message);

      // The one way a session's ACP input is built: provider env, task env and the injected
      // channel server are the same as when the renderer starts the session.
      const start = await deps.conversations.resolveStart(worker.conversationId);
      if (!start.success) throw new Error(start.error.message);
      const attached = await client.acp.attach(start.data);
      if (!attached.success) throw new Error(describeAcpError(attached.error));
      const started = await client.acp.startSession(
        { ...start.data, mode: 'fresh' },
        { timeoutMs: 0 }
      );
      if (!started.success) throw new Error(describeAcpError(started.error));
    } catch (error) {
      const reason = errorMessage(error);
      inFlight.delete(worker.id);
      applyWorkerEvent(deps, worker.id, 'errored', reason);
      // The start may have got further on the host than its answer says. Nothing of a failed
      // worker is left running or able to report.
      await client.acp.terminate({ conversationId: worker.conversationId }).catch(() => {});
      await link.unregister(worker.conversationId).catch(() => {});
      deps.logger.warn('Project Agent: worker did not start', {
        workerId: worker.id,
        error: reason,
      });
      return err(
        toolFailure(
          'spawn-failed',
          `The worker could not be started: ${reason}. It is listed as failed (id ${worker.id}).`
        )
      );
    }

    inFlight.delete(worker.id);
    const running = applyWorkerEvent(deps, worker.id, 'session-started') ?? worker;
    const effectiveModel = await hooks.sessionStarted(running, client);
    return ok({
      workerId: worker.id,
      requestedModel,
      effectiveModel,
      taskId: worker.taskId,
      branch,
    });
  }

  return {
    spawn,
    /** True while this process is in the middle of starting the worker. */
    isSpawning: (workerId: string) => inFlight.has(workerId),
  };
}

export function describeAcpError(error: unknown): string {
  if (typeof error === 'object' && error !== null) {
    const nested = (error as { cause?: unknown }).cause;
    if (nested !== undefined) return errorMessage(nested);
    if ('message' in error) return errorMessage(error);
    if ('type' in error) return String((error as { type: unknown }).type);
  }
  return errorMessage(error);
}
