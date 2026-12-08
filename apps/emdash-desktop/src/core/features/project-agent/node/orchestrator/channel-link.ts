import {
  agentChannelContract,
  type ChannelCall,
  type ChannelSession,
  type InjectedServer,
  type RespondOutcome,
  type ToolsetId,
} from '@emdash/core/runtimes/agent-channel/api';
import type { Scope } from '@emdash/shared/concurrency';
import type { Logger } from '@emdash/shared/logger';
import { observe, remote, whenReady } from '@emdash/wire/state';
import type { ProjectAgent, Worker } from '@core/primitives/project-agent/api/types';
import {
  errorMessage,
  type ChannelClient,
  type ToolContext,
  type ToolHandlers,
  type ToolResult,
} from './ports';

export type ProcessedCallStore = {
  /** The outcome a call was answered with, when it was already applied. */
  getProcessed(callId: string): { outcome: unknown } | null;
  /**
   * Runs `writes` and records the call in one synchronous transaction. Returns false,
   * running nothing, when the call is already recorded.
   */
  markProcessed(callId: string, outcome: RespondOutcome, writes?: () => void): boolean;
};

export type ChannelLinkOptions = {
  client: ChannelClient;
  handlers: ToolHandlers;
  store: ProcessedCallStore;
  /** Who a conversation is; null for a conversation the orchestrator does not know. */
  identify(conversationId: string): { projectAgent: ProjectAgent; worker: Worker | null } | null;
  /**
   * Calls being handled right now, shared by every link of the process, so a call that is
   * still pending when a host re-attaches is not handled a second time.
   */
  inFlight: Map<string, Promise<void>>;
  /**
   * Told the answer to a call of a known conversation, just before the channel is. It runs
   * for every answer, also one repeated from the record of applied calls. A throw is logged
   * and the call is answered all the same.
   */
  onAnswered?(
    call: ChannelCall,
    identity: { projectAgent: ProjectAgent; worker: Worker | null },
    outcome: RespondOutcome
  ): void;
  /** An acknowledged call (its agent was told "accepted") turned out to be refused. */
  onRefused?(call: ChannelCall, outcome: Extract<RespondOutcome, { ok: false }>): void;
  /** Overrides `STRANGER_GRACE_MS`; tests shorten it. */
  strangerGraceMs?: number;
  logger: Logger;
  scope: Scope;
};

/**
 * How long a held call of a conversation this emdash does not know is left alone before it
 * is refused. A host can have more than one emdash attached to it (two machines, or two
 * installs on one machine), each with its own teams: the one that knows the conversation
 * answers within moments, so a refusal from any other would beat it to the agent.
 */
export const STRANGER_GRACE_MS = 20_000;

function toOutcome(result: ToolResult): RespondOutcome {
  return result.success
    ? { ok: true, result: result.data ?? null }
    : { ok: false, code: result.error.code, message: result.error.message };
}

function isOutcome(value: unknown): value is RespondOutcome {
  return typeof value === 'object' && value !== null && 'ok' in value;
}

/**
 * The orchestrator's end of one host's agent channel: it registers conversations, and answers
 * the tool calls the channel holds. Calls of one conversation are handled strictly in `seq`
 * order; conversations do not wait for each other.
 */
export class ChannelLink {
  private readonly lanes = new Map<string, Promise<void>>();
  /** Calls this link has taken up, and how often. */
  private readonly seen = new Map<string, { settled: boolean; attempts: number }>();
  private sessions: ChannelSession[] = [];
  /** The calls in the channel's latest list. */
  private present: ReadonlySet<string> = new Set();
  private started: Promise<void> | undefined;

  constructor(private readonly options: ChannelLinkOptions) {}

  /** Starts answering calls. Resolves once the channel's queue and sessions were read. */
  start(): Promise<void> {
    this.started ??= this.doStart();
    return this.started;
  }

  private async doStart(): Promise<void> {
    const { client, scope } = this.options;
    const sessions = remote(agentChannelContract.sessions, client.sessions, {
      scope,
    })(undefined).states.list;
    observe(
      sessions,
      (snapshot) => {
        if (snapshot.status !== 'loading') this.sessions = snapshot.value ?? [];
      },
      { scope }
    );
    const pending = remote(agentChannelContract.pendingCalls, client.pendingCalls, { scope })(
      undefined
    ).states.list;
    observe(
      pending,
      (snapshot) => {
        if (snapshot.status !== 'loading') this.onPending(snapshot.value ?? []);
      },
      { scope }
    );
    await Promise.all([whenReady(sessions, { scope }), whenReady(pending, { scope })]);
  }

  /** Conversations whose running session can no longer reach the channel. */
  lostSessions(): string[] {
    return this.sessions
      .filter((session) => session.state === 'channel-lost')
      .map((session) => session.conversationId);
  }

  /** The tool-server entry of a conversation. Idempotent while the channel process lives. */
  async ensureRegistered(
    conversationId: string,
    toolset: ToolsetId,
    displayName: string
  ): Promise<InjectedServer> {
    const result = await this.options.client.registerSession({
      conversationId,
      toolset,
      displayName,
    });
    if (!result.success) throw new Error(result.error.message);
    return result.data.server;
  }

  async unregister(conversationId: string): Promise<void> {
    const result = await this.options.client.unregisterSession({
      conversationId,
    });
    if (!result.success) throw new Error(result.error.message);
  }

  /** Resolves once every call taken up so far is settled. */
  async idle(): Promise<void> {
    for (;;) {
      const lanes = [...this.lanes.values()];
      if (lanes.length === 0) return;
      await Promise.all(lanes);
    }
  }

  private onPending(calls: ChannelCall[]): void {
    const present = new Set(calls.map((call) => call.callId));
    this.present = present;
    for (const [callId, taken] of this.seen) {
      if (taken.settled && !present.has(callId)) this.seen.delete(callId);
    }
    for (const call of [...calls].sort((a, b) => a.seq - b.seq)) {
      const taken = this.seen.get(call.callId);
      // Still queued after it was settled: its answer was lost or its handler threw. It is
      // taken up again, a bounded number of times; the record of applied calls keeps that safe.
      if (taken && (!taken.settled || taken.attempts >= 5)) continue;
      const entry = { settled: false, attempts: (taken?.attempts ?? 0) + 1 };
      this.seen.set(call.callId, entry);
      const previous = this.lanes.get(call.conversationId) ?? Promise.resolve();
      const lane = previous
        .then(() => this.process(call))
        .catch((error: unknown) => {
          this.options.logger.warn('ChannelLink: failed to settle a call', {
            callId: call.callId,
            tool: call.tool,
            error: errorMessage(error),
          });
        })
        .finally(() => {
          entry.settled = true;
          if (this.lanes.get(call.conversationId) === lane) {
            this.lanes.delete(call.conversationId);
          }
        });
      this.lanes.set(call.conversationId, lane);
    }
  }

  private async process(call: ChannelCall): Promise<void> {
    const { inFlight } = this.options;
    // Another link (before a re-attach) may still be handling this very call.
    const running = inFlight.get(call.callId);
    if (running) await running.catch(() => {});
    let finish: () => void = () => {};
    inFlight.set(call.callId, new Promise<void>((resolve) => (finish = resolve)));
    try {
      await this.handle(call);
    } finally {
      inFlight.delete(call.callId);
      finish();
    }
  }

  private async handle(call: ChannelCall): Promise<void> {
    const { store, handlers, logger } = this.options;
    const processed = store.getProcessed(call.callId);
    if (processed) {
      // Applied before (the answer was lost, or the host queued it again): answer the same.
      await this.respond(
        call,
        isOutcome(processed.outcome) ? processed.outcome : { ok: true, result: null },
        this.options.identify(call.conversationId)
      );
      return;
    }
    // A held call the channel no longer lists timed out or was abandoned while it waited its
    // turn: its agent was told to retry, so running it now would do the work twice.
    if (call.delivery === 'wait' && !this.present.has(call.callId)) return;
    let identity = this.options.identify(call.conversationId);
    if (!identity) {
      // An accepted call is only ever taken off the host's queue by the emdash that knows
      // its conversation; answering it from here would drop a report that is not ours.
      if (call.delivery === 'acknowledge') return;
      await this.strangerGrace();
      // Answered or timed out meanwhile, or the team was created while we waited.
      if (!this.present.has(call.callId)) return;
      identity = this.options.identify(call.conversationId);
    }
    if (!identity) {
      await this.respond(call, {
        ok: false,
        code: 'unknown-session',
        message: 'This session is not part of a Project Agent team any more.',
      });
      return;
    }
    const handler = handlers[call.tool];
    if (!handler) {
      await this.respond(
        call,
        {
          ok: false,
          code: 'unknown-tool',
          message: `The tool ${call.tool} is not available.`,
        },
        identity
      );
      return;
    }
    let committed: RespondOutcome | null = null;
    const ctx: ToolContext = {
      call,
      projectAgent: identity.projectAgent,
      worker: identity.worker,
      commit: (result, writes) => {
        const outcome = toOutcome(result);
        const applied = store.markProcessed(call.callId, outcome, writes);
        committed = outcome;
        return applied;
      },
    };
    let result: ToolResult;
    try {
      result = await handler(ctx, call.input as never);
    } catch (error) {
      logger.error('ChannelLink: tool handler threw', {
        callId: call.callId,
        tool: call.tool,
        error: errorMessage(error),
      });
      // An acknowledged call was already accepted from the agent; answering would drop it
      // from the host's durable queue. It stays queued and is tried again on the next attach.
      if (call.delivery === 'acknowledge') return;
      await this.respond(
        call,
        {
          ok: false,
          code: 'internal-error',
          message: 'The coordinator failed to handle this call. Retry it.',
        },
        identity
      );
      return;
    }
    const outcome = committed ?? toOutcome(result);
    if (committed === null) store.markProcessed(call.callId, outcome);
    // The agent of an acknowledged call was answered "accepted" long ago; a refusal has to
    // reach it some other way.
    if (call.delivery === 'acknowledge' && !outcome.ok) this.options.onRefused?.(call, outcome);
    await this.respond(call, outcome, identity);
  }

  private strangerGrace(): Promise<void> {
    const ms = this.options.strangerGraceMs ?? STRANGER_GRACE_MS;
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      timer.unref?.();
    });
  }

  private async respond(
    call: ChannelCall,
    outcome: RespondOutcome,
    identity: { projectAgent: ProjectAgent; worker: Worker | null } | null = null
  ): Promise<void> {
    if (identity && this.options.onAnswered) {
      try {
        this.options.onAnswered(call, identity, outcome);
      } catch (error) {
        this.options.logger.warn('ChannelLink: onAnswered failed', {
          callId: call.callId,
          tool: call.tool,
          error: errorMessage(error),
        });
      }
    }
    const result = await this.options.client.respond({
      callId: call.callId,
      outcome,
    });
    if (!result.success) throw new Error(result.error.message);
  }
}
