import type { SendMessageInput } from '@emdash/core/runtimes/agent-channel/api';
import { err, ok, type Result } from '@emdash/shared';
import { KeyedMutex } from '@emdash/shared/concurrency';
import { wrapAgentMessage } from '@core/primitives/project-agent/api/prompts';
import type {
  AgentMessage,
  AgentRef,
  ProjectAgent,
  Worker,
} from '@core/primitives/project-agent/api/types';
import { isTerminalWorkerStatus } from '@core/primitives/project-agent/api/worker-state';
import { getAgent } from '../repo/agents-repo';
import { countSince, insertMessage, listUndelivered, markDelivered } from '../repo/messages-repo';
import { getWorker } from '../repo/workers-repo';
import type { EventLabel } from './event-labels';
import {
  errorMessage,
  toolFailure,
  type Failure,
  type TeamRuntime,
  type ToolContext,
  type ToolResult,
} from './ports';
import type { SessionObserver, StartedSession } from './session-observer';
import { fitWorkerToJob } from './worker-options';
import { applyWorkerEvent } from './worker-updates';

/** Loop guard (spec 5.7): messages one agent may send another per minute. */
export const PAIR_LIMIT_PER_MINUTE = 6;
/** Loop guard (spec 5.7): messages a whole team may send per hour. */
export const TEAM_LIMIT_PER_HOUR = 600;

const MANAGER_ADDRESS = 'project-agent';
const MANAGER_PREFIX = 'project-agent:';

export type RecipientLookup = {
  getWorker(id: string): Worker | null;
  getAgent(id: string): ProjectAgent | null;
};

type RecipientError = { code: 'unknown-recipient' | 'not-allowed'; message: string };

/**
 * Who `to` names for this sender (spec 5.7): a worker reaches its own Project Agent and its
 * peers; a Project Agent reaches its own workers and any other Project Agent.
 */
export function resolveRecipient(
  from: Pick<ToolContext, 'projectAgent' | 'worker'>,
  to: string,
  lookup: RecipientLookup
): Result<AgentRef, RecipientError> {
  const refuse = (message: string) => err<RecipientError>({ code: 'not-allowed', message });
  const unknown = (message: string) => err<RecipientError>({ code: 'unknown-recipient', message });
  const target = to.trim();

  if (target === MANAGER_ADDRESS) {
    if (!from.worker) {
      return refuse(
        'You are the Project Agent. Address a worker by its id, or another Project Agent as project-agent:<id>.'
      );
    }
    return ok({ kind: 'project-agent', id: from.projectAgent.id });
  }
  if (target.startsWith(MANAGER_PREFIX)) {
    if (from.worker) {
      return refuse(
        'A worker can message only its own Project Agent ("project-agent") and its peers.'
      );
    }
    const id = target.slice(MANAGER_PREFIX.length);
    if (id === from.projectAgent.id) return refuse('That is you.');
    if (!lookup.getAgent(id)) {
      return unknown(`There is no Project Agent ${id}. Call list_project_agents for the ids.`);
    }
    return ok({ kind: 'project-agent', id });
  }
  const worker = lookup.getWorker(target);
  if (!worker) {
    return unknown(
      from.worker
        ? `There is no worker ${target}. Call list_peers for the ids.`
        : `There is no worker ${target}. Call list_workers for the ids.`
    );
  }
  if (worker.projectAgentId !== from.projectAgent.id) {
    return refuse('That worker belongs to another team.');
  }
  if (worker.id === from.worker?.id) return refuse('That is you.');
  return ok({ kind: 'worker', id: worker.id });
}

function refKey(ref: AgentRef): string {
  return `${ref.kind}:${ref.id}`;
}

function sameRef(a: AgentRef, b: AgentRef): boolean {
  return a.kind === b.kind && a.id === b.id;
}

/** Stores and delivers the messages agents send each other (spec 5.7). */
export function createMessageRouter(runtime: TeamRuntime, observer: SessionObserver) {
  const { deps } = runtime;
  const { db } = deps.service;
  const lanes = new KeyedMutex();
  const lookup: RecipientLookup = {
    getWorker: (id) => getWorker(db, id),
    getAgent: (id) => getAgent(db, id),
  };

  function senderLabel(ref: AgentRef): { fromName: string; fromRole: string } {
    if (ref.kind === 'worker') {
      const worker = getWorker(db, ref.id);
      return { fromName: worker?.title ?? 'A worker', fromRole: worker?.role ?? 'worker' };
    }
    return { fromName: getAgent(db, ref.id)?.name ?? 'A Project Agent', fromRole: 'Project Agent' };
  }

  /** Delivers one message. `drop` means the recipient is gone and it never can be. */
  async function deliverOne(message: AgentMessage): Promise<Result<void, Failure> | 'drop'> {
    const text = [
      wrapAgentMessage({ ...senderLabel(message.from), body: message.body }),
      `(Message id ${message.id}. Answer with send_message and inReplyTo set to this id.)`,
    ].join('\n');
    const label: EventLabel = {
      kind: 'agent-message',
      fromAgentId: message.from.id,
      messageId: message.id,
    };
    if (message.to.kind === 'project-agent') {
      const agent = getAgent(db, message.to.id);
      if (!agent) return 'drop';
      // Into its inbox: it reads the message with whatever else arrived, between turns.
      const stored = await observer.notifyProjectAgent(agent, label, text);
      return stored ? ok<void>(undefined) : err({ message: 'The message could not be stored.' });
    }
    const worker = getWorker(db, message.to.id);
    if (!worker) return 'drop';
    const fromOwnManager =
      message.from.kind === 'project-agent' && message.from.id === worker.projectAgentId;
    if (!fromOwnManager) {
      return observer.deliver(worker.projectId, worker.conversationId, label, text);
    }
    // A message from its Project Agent is work: it owes a report, and it brings a stopped or
    // failed worker back (the prompt wakes its saved session).
    const fit = (session: StartedSession) =>
      fitWorkerToJob(runtime, observer, worker, message, session);
    if (isTerminalWorkerStatus(worker.status)) {
      const access = await runtime.access(worker.projectId);
      if (!access.success) return err({ message: access.error.message });
      const resumed = applyWorkerEvent(deps, worker.id, 'resumed');
      if (resumed) observer.watch(resumed, access.data.client, { mode: 'resumed' });
      const sent = await observer.sendAssigned(resumed ?? worker, label, text, fit);
      if (!sent.success && resumed) {
        observer.unwatch(worker.id);
        applyWorkerEvent(deps, worker.id, 'stopped', worker.statusReason);
      }
      return sent;
    }
    return observer.sendAssigned(worker, label, text, fit);
  }

  /** Delivers a recipient's undelivered messages in send order, stopping at the first failure. */
  function drain(to: AgentRef): Promise<void> {
    return lanes.runExclusive(refKey(to), async () => {
      for (const message of listUndelivered(db)) {
        if (!sameRef(message.to, to)) continue;
        let result: Result<void, Failure> | 'drop';
        try {
          result = await deliverOne(message);
        } catch (error) {
          result = err({ message: errorMessage(error) });
        }
        if (result !== 'drop' && !result.success) {
          deps.logger.warn('Project Agent: a message is waiting for its recipient', {
            messageId: message.id,
            error: result.error.message,
          });
          return;
        }
        markDelivered(db, message.id, deps.now());
        deps.service.pokeTeam(message.projectId);
      }
    });
  }

  /** The `send_message` tool. */
  async function send(ctx: ToolContext, input: SendMessageInput): Promise<ToolResult> {
    const recipient = resolveRecipient(ctx, input.to, lookup);
    if (!recipient.success) return err(recipient.error);
    const to = recipient.data;
    const from: AgentRef = ctx.worker
      ? { kind: 'worker', id: ctx.worker.id }
      : { kind: 'project-agent', id: ctx.projectAgent.id };
    const team = ctx.projectAgent;
    if (to.kind === 'worker' && ctx.worker) {
      const peer = getWorker(db, to.id);
      if (peer && isTerminalWorkerStatus(peer.status)) {
        return err(
          toolFailure(
            'recipient-stopped',
            `That worker is ${peer.status}. Tell your Project Agent instead.`
          )
        );
      }
    }

    const now = deps.now();
    const sender = senderLabel(from).fromName;
    if (
      countSince(db, { projectAgentId: team.id, from, to }, now - 60_000) >= PAIR_LIMIT_PER_MINUTE
    ) {
      deps.service.addWarning(
        team.projectId,
        `"${sender}" sent more than ${PAIR_LIMIT_PER_MINUTE} messages to one agent within a minute; further ones are refused. The agents may be stuck in a loop.`
      );
      return err(
        toolFailure(
          'rate-limited',
          `You sent this agent ${PAIR_LIMIT_PER_MINUTE} messages within a minute. Wait for its answer before sending more.`
        )
      );
    }
    if (countSince(db, { projectAgentId: team.id }, now - 3_600_000) >= TEAM_LIMIT_PER_HOUR) {
      deps.service.addWarning(
        team.projectId,
        `${team.name} and its workers used their budget of ${TEAM_LIMIT_PER_HOUR} messages per hour; further ones are refused until earlier ones age out.`
      );
      return err(
        toolFailure(
          'rate-limited',
          `Your team sent ${TEAM_LIMIT_PER_HOUR} messages within the last hour, the limit. Carry on without messaging, or report to the user.`
        )
      );
    }

    const message: AgentMessage = {
      id: deps.newId(),
      projectId: team.projectId,
      projectAgentId: team.id,
      from,
      to,
      body: input.body,
      inReplyTo: input.inReplyTo ?? null,
      createdAt: now,
      deliveredAt: null,
      tier: input.tier,
      effort: input.effort,
    };
    const result = ok({ messageId: message.id });
    if (!ctx.commit(result, () => insertMessage(db, message))) return result;
    deps.service.pokeTeam(team.projectId);
    // Stored is sent, as far as the sender is concerned: a recipient that cannot be reached
    // now gets it when its host is back.
    await drain(to);
    return result;
  }

  /** Delivers every undelivered message whose recipient can be reached. */
  async function deliverPending(): Promise<void> {
    const recipients = new Map<string, AgentRef>();
    for (const message of listUndelivered(db)) recipients.set(refKey(message.to), message.to);
    await Promise.all([...recipients.values()].map((to) => drain(to)));
  }

  return { send, deliverPending };
}

export type MessageRouter = ReturnType<typeof createMessageRouter>;
