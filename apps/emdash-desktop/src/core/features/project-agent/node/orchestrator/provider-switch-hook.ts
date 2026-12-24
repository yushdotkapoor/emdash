import type {
  ProviderSwitchContext,
  ProviderSwitchHook,
} from '@core/features/conversations/api/node/provider-switch';
import { MANAGER_BRIEF } from '@core/primitives/project-agent/api/prompts';
import {
  autonomyForMode,
  permissionModeFor,
  resolveModel,
  teamOptions,
} from '@core/primitives/project-agent/api/tiers';
import type { ProjectAgent, Worker } from '@core/primitives/project-agent/api/types';
import { getAgent, moveAgentConversation } from '../repo/agents-repo';
import { getWorker, moveWorkerConversation } from '../repo/workers-repo';
import { errorMessage, type HostClient, type TeamRuntime } from './ports';
import type { SessionObserver } from './session-observer';
import { describeAcpError } from './spawner';

type Identity = { projectAgent: ProjectAgent; worker: Worker | null };

/** Workers whose session is meant to be running; the app starts their new session itself. */
const LIVE_STATUSES: ReadonlySet<Worker['status']> = new Set(['running', 'awaiting-input']);

/**
 * Keeps a team member's record with its chat when the user moves the chat to another
 * provider: the new chat gets the team's mode, tier model and effort, and the worker or Project
 * Agent points at it from then on.
 */
export function createProviderSwitchHook(ctx: {
  runtime: TeamRuntime;
  observer: SessionObserver;
  identify(conversationId: string): Identity | null;
}): ProviderSwitchHook {
  const { runtime, observer, identify } = ctx;
  const { deps } = runtime;

  async function startSession(conversationId: string, client: HostClient): Promise<void> {
    // Resolving the start registers the new chat on the agent channel, as at spawn.
    const start = await deps.conversations.resolveStart(conversationId);
    if (!start.success) throw new Error(start.error.message);
    const attached = await client.acp.attach(start.data);
    if (!attached.success) throw new Error(describeAcpError(attached.error));
    const started = await client.acp.startSession(
      { ...start.data, mode: 'fresh' },
      { timeoutMs: 0 }
    );
    if (!started.success) throw new Error(describeAcpError(started.error));
  }

  /** The models `provider` last reported on the project's host; empty when not known. */
  async function modelsOn(projectId: string, provider: string): Promise<string[]> {
    const access = await runtime.access(projectId);
    if (!access.success) return [];
    return deps.modelsOf(access.data.project.host, provider).catch(() => []);
  }

  return {
    async prepare(switch_: ProviderSwitchContext) {
      const identity = identify(switch_.conversationId);
      if (!identity) return null;
      const settings = deps.service.getSettings(identity.projectAgent.projectId);
      const to = switch_.toProvider;
      const models = await modelsOn(identity.projectAgent.projectId, to);
      if (identity.worker) {
        return {
          options: teamOptions(
            settings,
            to,
            permissionModeFor(settings.autonomy, to),
            identity.worker,
            resolveModel(settings, to, identity.worker.tier, models)
          ),
        };
      }
      // The Project Agent keeps the autonomy its chat had; its brief was hidden, so it goes again.
      const autonomy =
        autonomyForMode(switch_.fromProvider, switch_.fromOptions.mode) ?? settings.autonomy;
      return {
        options: teamOptions(
          settings,
          to,
          permissionModeFor(autonomy, to),
          'project-agent',
          resolveModel(settings, to, 'standard', models)
        ),
        hiddenContext: MANAGER_BRIEF,
      };
    },

    async switched(switch_) {
      const identity = identify(switch_.conversationId);
      if (!identity) return false;
      const { db } = deps.service;
      const projectId = identity.projectAgent.projectId;
      const access = await runtime.access(projectId);
      const to = switch_.toProvider;
      const worker = identity.worker;
      let start = true;
      if (worker) {
        observer.unwatch(worker.id);
        moveWorkerConversation(db, worker.id, {
          conversationId: switch_.newConversationId,
          provider: to,
          requestedModel: resolveModel(
            deps.service.getSettings(projectId),
            to,
            worker.tier,
            await modelsOn(projectId, to)
          ),
        });
        // A worker that is done or stopped stays so; a message from its Project Agent wakes it.
        start = LIVE_STATUSES.has(worker.status);
      } else {
        observer.unwatchAgent(identity.projectAgent.id);
        moveAgentConversation(db, identity.projectAgent.id, {
          conversationId: switch_.newConversationId,
          provider: to,
        });
      }
      deps.service.pokeTeam(projectId);
      if (!access.success) {
        deps.logger.warn('Project Agent: a chat moved provider while its host was offline', {
          conversationId: switch_.newConversationId,
          error: access.error.message,
        });
        return false;
      }
      const { client, link } = access.data;
      await link.unregister(switch_.conversationId).catch(() => {});
      let started = false;
      if (start) {
        try {
          await startSession(switch_.newConversationId, client);
          started = true;
        } catch (error) {
          // The session then starts when the user opens the chat.
          deps.logger.warn('Project Agent: the moved chat did not start', {
            conversationId: switch_.newConversationId,
            error: errorMessage(error),
          });
        }
      }
      if (!worker) {
        const moved = getAgent(db, identity.projectAgent.id);
        if (moved) observer.watchAgent(moved, client);
      } else if (started || worker.status === 'reported') {
        const moved = getWorker(db, worker.id);
        if (moved) observer.watch(moved, client, { mode: started ? 'resumed' : 'reattached' });
      }
      return started;
    },
  };
}
