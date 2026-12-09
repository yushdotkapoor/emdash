import type { Result } from '@emdash/shared';
import { KeyedMutex } from '@emdash/shared/concurrency';
import {
  composeDigest,
  isEnvelopeId,
  withEnvelope,
  type EmdashEvent,
} from '@core/primitives/project-agent/api/event-envelope';
import type { ProjectAgent } from '@core/primitives/project-agent/api/types';
import { getAgent } from '../repo/agents-repo';
import {
  deleteInboxEvents,
  insertInboxEvent,
  listInbox,
  listInboxAgentIds,
  type StoredInboxEvent,
} from '../repo/inbox-repo';
import type { ProjectAgentDb } from '../store/open-store';
import type { EventLabel } from './event-labels';
import { errorMessage, type Failure } from './ports';

/** Most events handed to an agent in one prompt; the rest follow in its next one. */
export const INBOX_BATCH_MAX = 25;
/** Most text handed over in one prompt. A single longer event still goes, alone. */
export const INBOX_BATCH_CHARS = 60_000;
/**
 * How long a prompt just sent is given to show up as a running turn. Past that the agent is
 * taken to be free again, so a session that never reports being busy cannot hold its inbox.
 */
export const INBOX_SETTLE_MS = 15_000;

const REFERENCES = ['workerId', 'findingId', 'planItemId', 'fromAgentId', 'messageId'] as const;

/** A label as it can be written into an envelope: references that cannot be carried are left out. */
function carried(label: EventLabel): EventLabel {
  const event: EventLabel = { kind: label.kind };
  for (const key of REFERENCES) {
    const value = label[key];
    if (value !== undefined && isEnvelopeId(value)) event[key] = value;
  }
  return event;
}

/** The prompt that hands over `events`: one event as itself, several as one digest. */
export function composeInboxPrompt(events: readonly StoredInboxEvent[], digestId: string): string {
  const [only] = events;
  if (events.length === 1 && only) {
    const event: EmdashEvent = { ...carried(only.label), id: digestId };
    return withEnvelope(event, only.body);
  }
  return composeDigest(
    digestId,
    `emdash: ${events.length} updates arrived while you were busy. They follow, oldest first, each behind its own label line. Read them all, then act on them together in this turn.`,
    events.map((event) => ({ event: carried(event.label), body: event.body }))
  );
}

/** The oldest events that fit one prompt; always at least one. */
export function takeBatch(events: readonly StoredInboxEvent[]): StoredInboxEvent[] {
  const batch: StoredInboxEvent[] = [];
  let chars = 0;
  for (const event of events) {
    if (batch.length >= INBOX_BATCH_MAX) break;
    if (batch.length > 0 && chars + event.body.length > INBOX_BATCH_CHARS) break;
    batch.push(event);
    chars += event.body.length;
  }
  return batch;
}

type SessionView = {
  busy: boolean;
  /** The last committed turn the session reported. */
  seq: number | null;
  /** A prompt was sent and its turn has not been seen yet; `sentSeq` is the turn before it. */
  awaiting: boolean;
  sentSeq: number | null;
  timer: ReturnType<typeof setTimeout> | null;
};

export type AgentInboxOptions = {
  db: ProjectAgentDb;
  now(): number;
  newId(): string;
  logger: { warn(message: string, meta?: Record<string, unknown>): void };
  pokeTeam(projectId: string): void;
  addWarning(projectId: string, text: string): void;
  /** Sends a prompt to the agent's session, starting or waking it. */
  send(agent: ProjectAgent, text: string): Promise<Result<void, Failure>>;
  settleMs?: number;
  /** Told of each hand-over the inbox starts by itself, so the owner can wait for them. */
  track?(work: Promise<void>): void;
};

/**
 * A Project Agent's inbox. Whatever its team has to tell it (a worker's report, a message,
 * a notice) is stored here and handed to its session only between turns: at once when the
 * agent is free, otherwise all together when its turn ends. So an event never sits in the
 * session's prompt queue, where it would cost a turn of its own and stand in the way of
 * what the user typed.
 */
export function createAgentInbox(options: AgentInboxOptions) {
  const { db } = options;
  const settleMs = options.settleMs ?? INBOX_SETTLE_MS;
  const sessions = new Map<string, SessionView>();
  const lanes = new KeyedMutex();
  /** Agents whose inbox could not be handed over, so the warning is given once. */
  const unreachable = new Set<string>();
  let disposed = false;

  function clearTimer(view: SessionView): void {
    if (view.timer) clearTimeout(view.timer);
    view.timer = null;
  }

  /** A hand-over nobody awaits: started by a session going free, or by the settle timer. */
  function kick(projectAgentId: string): void {
    const work = pump(projectAgentId).catch((error: unknown) => {
      options.logger.warn('Project Agent: handing over an inbox failed', {
        projectAgentId,
        error: errorMessage(error),
      });
    });
    options.track?.(work);
  }

  function pump(projectAgentId: string): Promise<void> {
    return lanes.runExclusive(projectAgentId, async () => {
      for (;;) {
        if (disposed) return;
        const view = sessions.get(projectAgentId);
        if (view && (view.busy || view.awaiting)) return;
        const waiting = listInbox(db, projectAgentId);
        if (waiting.length === 0) return;
        const agent = getAgent(db, projectAgentId);
        if (!agent) {
          deleteInboxEvents(
            db,
            waiting.map((event) => event.id)
          );
          return;
        }
        const batch = takeBatch(waiting);
        let sent: Result<void, Failure>;
        try {
          sent = await options.send(agent, composeInboxPrompt(batch, options.newId()));
        } catch (error) {
          sent = { success: false, error: { message: errorMessage(error) } };
        }
        if (!sent.success) {
          options.logger.warn('Project Agent: its inbox is waiting for its session', {
            projectAgentId,
            waiting: waiting.length,
            error: sent.error.message,
          });
          if (!unreachable.has(projectAgentId)) {
            unreachable.add(projectAgentId);
            options.addWarning(
              agent.projectId,
              `${agent.name} could not be told what its workers sent: ${sent.error.message}. It will be told when its session can be reached.`
            );
          }
          return;
        }
        unreachable.delete(projectAgentId);
        deleteInboxEvents(
          db,
          batch.map((event) => event.id)
        );
        options.pokeTeam(agent.projectId);
        const current = sessions.get(projectAgentId);
        // A session nobody watches says nothing about being busy: there is nothing to wait for.
        if (!current) continue;
        current.awaiting = true;
        current.sentSeq = current.seq;
        clearTimer(current);
        current.timer = setTimeout(() => {
          current.timer = null;
          if (sessions.get(projectAgentId) !== current || !current.awaiting) return;
          current.awaiting = false;
          kick(projectAgentId);
        }, settleMs);
        return;
      }
    });
  }

  return {
    /** Stores an event for the agent and hands it over as soon as the agent is free. */
    post(agent: ProjectAgent, label: EventLabel, body: string): Promise<void> {
      insertInboxEvent(db, {
        id: options.newId(),
        projectId: agent.projectId,
        projectAgentId: agent.id,
        label,
        body,
        createdAt: options.now(),
      });
      options.pokeTeam(agent.projectId);
      return pump(agent.id);
    },

    /** What the agent's session says it is doing; a free session takes its inbox. */
    onSession(projectAgentId: string, state: { busy: boolean; seq: number | null }): void {
      let view = sessions.get(projectAgentId);
      if (!view) {
        view = { busy: state.busy, seq: state.seq, awaiting: false, sentSeq: null, timer: null };
        sessions.set(projectAgentId, view);
      }
      view.busy = state.busy;
      view.seq = state.seq;
      if (view.awaiting && (state.busy || state.seq !== view.sentSeq)) {
        // The turn of the prompt that was sent is running, or already over.
        view.awaiting = false;
        clearTimer(view);
      }
      if (!view.busy && !view.awaiting) kick(projectAgentId);
    },

    /** Hands over what waits, if the agent is free; resolves when that attempt is over. */
    pump,

    /** The agent's session is no longer watched: its state is unknown again. */
    forget(projectAgentId: string): void {
      const view = sessions.get(projectAgentId);
      if (!view) return;
      clearTimer(view);
      sessions.delete(projectAgentId);
    },

    /** Tries again every inbox of these projects that holds something, as after a host came back. */
    async retry(projectIds: ReadonlySet<string>): Promise<void> {
      const agentIds = new Set<string>();
      for (const projectId of projectIds) {
        for (const id of listInboxAgentIds(db, projectId)) agentIds.add(id);
      }
      await Promise.all([...agentIds].map((id) => pump(id)));
    },

    dispose(): void {
      disposed = true;
      for (const view of sessions.values()) clearTimer(view);
      sessions.clear();
    },
  };
}

export type AgentInbox = ReturnType<typeof createAgentInbox>;
