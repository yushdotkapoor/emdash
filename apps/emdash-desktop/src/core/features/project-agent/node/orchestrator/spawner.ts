import type { SpawnWorkerInput } from '@emdash/core/runtimes/agent-channel/api';
import { err, ok } from '@emdash/shared';
import type { GitBranchRef } from '@core/primitives/git/api';
import { composeWorkerPrompt } from '@core/primitives/project-agent/api/prompts';
import {
  kindOf,
  reviewSkipsWorkHarness,
  routeFor,
  withWorkHarnessLast,
} from '@core/primitives/project-agent/api/routing';
import { selectRules } from '@core/primitives/project-agent/api/rules';
import {
  concreteModel,
  permissionModeFor,
  PROJECT_AGENT_PROVIDER_IDS,
  resolveModel,
  teamOptions,
} from '@core/primitives/project-agent/api/tiers';
import type { ProjectAgent, Worker } from '@core/primitives/project-agent/api/types';
import {
  exhaustedWindow,
  limitNotice,
  unusableReason,
} from '@core/primitives/project-agent/api/usage-limits';
import { resolveTaskBranchName } from '@core/primitives/tasks/api';
import {
  buildWorkspaceConfigFromPreset,
  type WorkspaceConfig,
} from '@core/primitives/workspaces/api';
import { deleteWorker, getWorker, insertWorker, listWorkers } from '../repo/workers-repo';
import { hostGivesTools } from './channel-support';
import { withEventLabel } from './event-labels';
import {
  errorMessage,
  toolFailure,
  type HostClient,
  type TeamRuntime,
  type ToolFailure,
  type ToolResult,
} from './ports';
import { publishNoHarness, publishUsageNotice, skipReason, startedNote } from './routing-notices';
import { readUsage } from './usage-reader';
import { applyWorkerEvent, isWorkingStatus } from './worker-updates';

export type SpawnResult = {
  workerId: string;
  /** The model asked for; null means the provider's default. */
  requestedModel: string | null;
  /** The model the session reports it runs on; null when it did not say in time. */
  effectiveModel: string | null;
  taskId: string;
  /** The branch an implementer works on; null for a worker that got no worktree of its own. */
  branch: string | null;
  /** Said to the Project Agent when the ranking passed over a harness, and why. */
  note?: string;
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

function invalidReviewTarget(): ToolFailure {
  return toolFailure(
    'invalid-target',
    'A reviewer needs targetWorkerId: the id of one of your implementers whose task still exists. Call list_workers for the ids.'
  );
}

/** Failures of one harness, after which the next one in the ranking is tried. */
const FALLS_THROUGH = new Set(['unsupported-provider', 'host-unsupported', 'spawn-failed']);

function formatBranchRef(ref: GitBranchRef): string {
  return ref.type === 'remote' ? `${ref.remote.name}/${ref.branch}` : ref.branch;
}

/**
 * Starts workers for a Project Agent (spec 5.5). Every worker gets a task of its own, shown
 * under its Project Agent, so the agent's task holds only the agent's chat. Where the task
 * works depends on the role: an implementer gets a new worktree on a new branch; a reviewer is
 * attached to the worktree of the implementer it reviews; every other role is attached to the
 * project's root workspace, as the Project Agent's own task is, with no worktree and no branch
 * (which is also all a directory project that is no repository can offer).
 */
export function createSpawner(runtime: TeamRuntime, hooks: SpawnHooks) {
  const { deps } = runtime;
  /** Workers whose spawn is running in this process right now. */
  const inFlight = new Set<string>();

  /**
   * Spawns a worker on the first harness the project ranks for its kind of work and tier that
   * can start it and has usage left (a named provider is used as it is). A review tries the
   * harness of the work it checks last. The result says what was passed over, and why.
   */
  async function spawn(
    agent: ProjectAgent,
    input: SpawnWorkerInput
  ): Promise<ToolResult<SpawnResult>> {
    const access = await runtime.access(agent.projectId);
    if (!access.success) return err(access.error);
    const { project, client } = access.data;
    const settings = deps.service.getSettings(agent.projectId);
    const lists = new Map<string, Promise<string[]>>();
    const modelsOf = (provider: string): Promise<string[]> => {
      let list = lists.get(provider);
      if (!list) {
        list = deps.modelsOf(project.host, provider).catch(() => []);
        lists.set(provider, list);
      }
      return list;
    };

    if (input.provider !== undefined) {
      const { provider } = input;
      const models = await modelsOf(provider);
      return spawnOnce(
        agent,
        { ...input, provider },
        resolveModel(settings, provider, input.tier, models)
      );
    }

    const kind = kindOf(input.role, input.kind);
    let entries = routeFor(settings, kind, input.tier);
    const remarks: string[] = [];
    let workProvider: string | null = null;
    if (kind === 'review' && reviewSkipsWorkHarness(settings)) {
      const target = input.targetWorkerId ? getWorker(deps.service.db, input.targetWorkerId) : null;
      if (target && target.projectAgentId === agent.id) {
        workProvider = target.provider;
        entries = withWorkHarnessLast(entries, target.provider);
      } else {
        remarks.push(
          'No targetWorkerId was given, so the harness the work was done on was not skipped.'
        );
      }
    }

    const skipped: string[] = [];
    for (const entry of entries) {
      const models = await modelsOf(entry.provider);
      const model =
        entry.model !== undefined
          ? concreteModel(entry.model, models)
          : resolveModel(settings, entry.provider, input.tier, models);
      const usage = await readUsage(client, entry.provider);
      // Starting a harness that is not there costs a task and a worktree, so it is not tried.
      const unusable = unusableReason(entry.provider, usage, deps.now());
      if (unusable) {
        skipped.push(unusable);
        continue;
      }
      const full = exhaustedWindow(entry.provider, model, usage, deps.now());
      if (full) {
        skipped.push(limitNotice(entry.provider, full));
        publishUsageNotice(deps, agent, project.host, entry.provider, full);
        continue;
      }
      const started = await spawnOnce(agent, { ...input, provider: entry.provider }, model);
      if (started.success) {
        if (
          entry.provider === workProvider &&
          entries.some((other) => other.provider !== workProvider)
        ) {
          remarks.push(
            `Every other harness was unusable, so the review runs on ${entry.provider}, the harness the work was done on.`
          );
        }
        const note = startedNote(entry.provider, model, skipped, remarks);
        return ok(note === undefined ? started.data : { ...started.data, note });
      }
      if (!FALLS_THROUGH.has(started.error.code)) return started;
      skipped.push(skipReason(entry.provider, model, started.error.message));
    }
    publishNoHarness(deps, agent, skipped);
    return err(
      toolFailure(
        'no-usable-harness',
        `No harness could start this ${kind} worker. ${skipped.join('; ')}.`
      )
    );
  }

  async function spawnOnce(
    agent: ProjectAgent,
    input: SpawnWorkerInput & { provider: string },
    model: string | null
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
      if (!target || !usable) return err(invalidReviewTarget());
    }

    const rules = selectRules(deps.service.listRules(agent.projectId), input.role, input.ruleIds);
    if (!rules.success) return err(toolFailure('unknown-rule', rules.error.message));

    const { provider } = input;
    const mode = permissionModeFor(settings.autonomy, provider);
    if (mode === null) {
      return err(
        toolFailure(
          'unsupported-provider',
          `Workers run on ${PROJECT_AGENT_PROVIDER_IDS.join(', ')}, not on ${provider}.`
        )
      );
    }
    const ownsWorktree = input.role === 'implementer';
    if (ownsWorktree && input.baseRef !== undefined && !isSafeRefName(input.baseRef)) {
      return err(
        toolFailure('invalid-base-ref', 'baseRef must be a plain branch name, such as release/2.0.')
      );
    }

    const access = await runtime.access(agent.projectId);
    if (!access.success) return err(access.error);
    const { project, client, link } = access.data;
    if (!(await hostGivesTools(client, provider))) {
      return err(
        toolFailure(
          'host-unsupported',
          `The workspace server on this host is too old to run workers on ${provider}. Ask the user to update it, or pick another provider.`
        )
      );
    }

    const fromBranch: GitBranchRef | null = input.baseRef
      ? { type: 'local', branch: input.baseRef }
      : project.baseRef;
    if (ownsWorktree && !fromBranch) {
      return err(
        toolFailure(
          'no-base-branch',
          'The project has no default branch to start from. Pass baseRef with the branch to use.'
        )
      );
    }
    // The existing workspace the task of a worker without its own worktree is attached to.
    let sharedWorkspaceId: string | null = null;
    if (target) {
      sharedWorkspaceId = await deps.tasks.workspaceOf(target.taskId);
      if (sharedWorkspaceId === null) return err(invalidReviewTarget());
    } else if (!ownsWorktree) {
      sharedWorkspaceId = project.repositoryWorkspaceId;
      if (sharedWorkspaceId === null) {
        return err(
          toolFailure(
            'project-not-ready',
            'The project is not ready yet. Ask the user to open it, then try again.'
          )
        );
      }
    }

    const requestedModel = model;
    const worker: Worker = {
      id: deps.newId(),
      projectAgentId: agent.id,
      projectId: agent.projectId,
      taskId: deps.newId(),
      conversationId: deps.newId(),
      ownsTask: true,
      role: input.role,
      kind: kindOf(input.role, input.kind),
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
      const options = teamOptions(settings, provider, mode, input, model);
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

      let workspaceConfig: WorkspaceConfig;
      if (sharedWorkspaceId !== null) {
        // No worktree and no branch are created; deleting the task leaves the workspace.
        workspaceConfig = target
          ? buildWorkspaceConfigFromPreset('use-existing', {
              existingWorkspaceId: sharedWorkspaceId,
            })
          : buildWorkspaceConfigFromPreset('repo-root', {
              repositoryWorkspaceId: sharedWorkspaceId,
            });
      } else {
        if (!fromBranch) throw new Error('The project has no default branch to start from.');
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
        workspaceConfig = buildWorkspaceConfigFromPreset(
          'new-worktree',
          {},
          { branchName: branch, fromBranch, pushBranch: false }
        );
      }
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
          workspaceConfig,
        },
        'agent-worker'
      );
      if (!created.success) throw new Error(created.error.message);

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
      // The start may have got further on the host than its answer says. Nothing of a failed
      // worker is left running or able to report.
      await client.acp.terminate({ conversationId: worker.conversationId }).catch(() => {});
      await link.unregister(worker.conversationId).catch(() => {});
      // A worker that never ran has nothing to show: it leaves the team, and the task made
      // for it goes too. Its Project Agent learns why from this answer.
      deleteWorker(db, worker.id);
      deps.service.pokeTeam(agent.projectId);
      try {
        if (await deps.tasks.exists(worker.taskId)) {
          await deps.tasks.delete(agent.projectId, worker.taskId);
        }
      } catch (cleanupError) {
        deps.logger.warn(
          'Project Agent: could not remove the task of a worker that did not start',
          {
            taskId: worker.taskId,
            error: errorMessage(cleanupError),
          }
        );
      }
      deps.logger.warn('Project Agent: worker did not start', {
        workerId: worker.id,
        error: reason,
      });
      return err(
        toolFailure(
          'spawn-failed',
          `The worker could not be started: ${reason}. Nothing of it was kept; spawn it again once the cause is fixed.`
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
