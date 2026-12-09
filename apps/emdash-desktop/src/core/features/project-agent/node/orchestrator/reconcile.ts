import type { ProjectAgent, Worker } from '@core/primitives/project-agent/api/types';
import { getAgent, listAgents } from '../repo/agents-repo';
import { getWorker, listNonTerminal } from '../repo/workers-repo';
import type { MessageRouter } from './message-router';
import { errorMessage, type TeamAccess, type TeamRuntime } from './ports';
import type { SessionObserver } from './session-observer';
import { applyWorkerEvent } from './worker-updates';

export const INTERRUPTED_SPAWN_REASON = 'interrupted before the session started';
export const APP_RESTART_REASON = 'app-restart';
export const CHANNEL_LOST_REASON =
  'Its session lost the agent channel on the host and can no longer report.';

/** A worker whose status reconciliation changed, for the notice to its Project Agent. */
export type ChangedWorker = { worker: Worker; status: 'failed' | 'stopped'; reason: string };

export type ReconcileContext = {
  runtime: TeamRuntime;
  observer: SessionObserver;
  router: MessageRouter;
  isSpawning(workerId: string): boolean;
  /** The host's fresh attachment. */
  client: TeamAccess['client'];
  link: TeamAccess['link'];
  projectIds: ReadonlySet<string>;
  /**
   * True for the first attach of the local host in this process: sessions of an earlier run
   * are gone with it. A remote host keeps its sessions, so it is never an app start.
   */
  appStart: boolean;
  /** False once the attachment was replaced or dropped; later steps then stop. */
  isCurrent(): boolean;
  /** Tells a Project Agent what changed; at app start this waits until its chat is opened. */
  notify(agent: ProjectAgent, text: string): Promise<void>;
};

/** One notice for all the workers of a Project Agent that reconciliation changed. */
export function composeReconcileNotice(changed: ChangedWorker[], appStart: boolean): string {
  const lines = changed.map(
    ({ worker, status, reason }) =>
      `- "${worker.title}" (id ${worker.id}, ${worker.role}): ${status}, ${reason}`
  );
  return [
    appStart
      ? 'emdash notice: emdash was restarted. These workers of yours are no longer running:'
      : 'emdash notice: emdash reconnected to the host. These workers of yours are no longer running:',
    ...lines,
    'Their transcripts and worktrees are kept. Decide whether to replace them, message them to resume, or tell the user.',
  ].join('\n');
}

/**
 * Steps 1 and 2 of spec 5.13, before the channel's queue is read: a worker still `spawning`
 * with no spawn in flight never got a session, and after an app restart no local session of
 * an earlier run is alive.
 */
export function settleInterruptedWorkers(ctx: ReconcileContext): ChangedWorker[] {
  const { deps } = ctx.runtime;
  const changed: ChangedWorker[] = [];
  for (const worker of listNonTerminal(deps.service.db)) {
    if (!ctx.projectIds.has(worker.projectId) || ctx.isSpawning(worker.id)) continue;
    if (worker.status === 'spawning') {
      if (applyWorkerEvent(deps, worker.id, 'errored', INTERRUPTED_SPAWN_REASON)) {
        changed.push({ worker, status: 'failed', reason: INTERRUPTED_SPAWN_REASON });
      }
    } else if (ctx.appStart) {
      if (applyWorkerEvent(deps, worker.id, 'stopped', APP_RESTART_REASON)) {
        changed.push({ worker, status: 'stopped', reason: APP_RESTART_REASON });
      }
    }
  }
  return changed;
}

/**
 * Step 3, once the link has read the channel's sessions: every live identity is registered
 * again, a worker whose session lost the channel fails, and a Project Agent that lost it is
 * registered anew. `channel-lost` is sticky, so it is cleared by unregister then register.
 */
export async function registerIdentities(
  ctx: ReconcileContext,
  settled: ChangedWorker[]
): Promise<ChangedWorker[]> {
  const { deps } = ctx.runtime;
  const { db } = deps.service;
  const changed: ChangedWorker[] = [];
  const lost = new Set(ctx.link.lostSessions());
  const attempt = async (what: string, conversationId: string, work: () => Promise<unknown>) => {
    try {
      await work();
    } catch (error) {
      deps.logger.warn(`Project Agent: could not ${what} a channel session`, {
        conversationId,
        error: errorMessage(error),
      });
    }
  };

  // Sessions that are gone keep no way into the channel.
  for (const { worker } of settled) {
    await attempt('unregister', worker.conversationId, () =>
      ctx.link.unregister(worker.conversationId)
    );
  }
  for (const agent of listAgents(db)) {
    if (!ctx.projectIds.has(agent.projectId)) continue;
    if (lost.has(agent.conversationId)) {
      await attempt('unregister', agent.conversationId, () =>
        ctx.link.unregister(agent.conversationId)
      );
      deps.service.addWarning(
        agent.projectId,
        `${agent.name} lost its connection to the agent channel on its host. Restart its session to give it its emdash tools back.`
      );
    }
    await attempt('register', agent.conversationId, () =>
      ctx.link.ensureRegistered(agent.conversationId, 'manager', agent.name)
    );
  }
  for (const worker of listNonTerminal(db)) {
    if (!ctx.projectIds.has(worker.projectId) || ctx.isSpawning(worker.id)) continue;
    if (lost.has(worker.conversationId)) {
      if (applyWorkerEvent(deps, worker.id, 'errored', CHANNEL_LOST_REASON)) {
        changed.push({ worker, status: 'failed', reason: CHANNEL_LOST_REASON });
      }
      // Its session can report nothing any more; ending it is best effort.
      await attempt('end', worker.conversationId, () =>
        ctx.client.acp.terminate({ conversationId: worker.conversationId })
      );
      await attempt('unregister', worker.conversationId, () =>
        ctx.link.unregister(worker.conversationId)
      );
      continue;
    }
    await attempt('register', worker.conversationId, () =>
      ctx.link.ensureRegistered(worker.conversationId, 'worker', worker.title)
    );
  }
  return changed;
}

/**
 * Steps 4 to 7: once the calls queued on the channel are applied, each live worker is watched
 * from the state its session is in, undelivered messages go out in order, and every Project
 * Agent hears once about the workers that changed.
 */
export async function resumeTeams(ctx: ReconcileContext, changed: ChangedWorker[]): Promise<void> {
  const { deps } = ctx.runtime;
  const { db } = deps.service;
  await ctx.link.idle();
  if (!ctx.isCurrent()) return;
  for (const listed of listNonTerminal(db)) {
    if (!ctx.projectIds.has(listed.projectId) || ctx.isSpawning(listed.id)) continue;
    // A watch that exists was started since the attach, by a spawn or a new assignment.
    if (ctx.observer.isWatching(listed.id)) continue;
    const worker = getWorker(db, listed.id);
    if (worker) ctx.observer.watch(worker, ctx.client, { mode: 'reattached' });
  }
  await ctx.router.deliverPending();
  await ctx.observer.retryInboxes(ctx.projectIds);

  const byAgent = new Map<string, ChangedWorker[]>();
  for (const entry of changed) {
    const list = byAgent.get(entry.worker.projectAgentId) ?? [];
    list.push(entry);
    byAgent.set(entry.worker.projectAgentId, list);
  }
  for (const [projectAgentId, entries] of byAgent) {
    const agent = getAgent(db, projectAgentId);
    if (agent) await ctx.notify(agent, composeReconcileNotice(entries, ctx.appStart));
  }
}
