import { randomUUID } from 'node:crypto';
import { err, ok, type Result } from '@emdash/shared';
import type { Logger } from '@emdash/shared/logger';
import type { LeasedLiveModelProvider } from '@emdash/wire/rpc';
import { cell, expose, type Cell } from '@emdash/wire/state';
import {
  agentChannelContract,
  CHANNEL_SERVER_NAME,
  MAX_QUEUED_CALLS_PER_CONVERSATION,
  TOOLSETS,
  WAIT_TIMEOUT_MS,
  type AgentChannelError,
  type ChannelCall,
  type ChannelDescription,
  type ChannelSession,
  type ChannelToolDef,
  type InjectedServer,
  type RegisterSessionInput,
  type RespondOutcome,
  type ToolsetId,
} from '../api';
import { ChannelStore } from './channel-store';
import { generateToken, hashToken, tokenMatchesHash } from './tokens';
import {
  TOOL_SERVER_PATH,
  ToolServer,
  type ToolCallMeta,
  type ToolCallResult,
  type ToolServerSession,
} from './tool-server';

export type AgentChannelRuntimeOptions = {
  stateFile: string;
  logger: Logger;
  /** Overrides `WAIT_TIMEOUT_MS`; tests shorten it. */
  waitTimeoutMs?: number;
  /** Overrides `MAX_QUEUED_CALLS_PER_CONVERSATION`; tests lower it. */
  maxQueuedCallsPerConversation?: number;
};

type HeldCall = {
  call: ChannelCall;
  settle(result: ToolCallResult): void;
};

const COORDINATOR_OFFLINE: ToolCallResult = {
  ok: false,
  code: 'coordinator-offline',
  message: 'the Project Agent coordinator is not reachable; retry later',
};

/**
 * Host-scoped agent channel. It owns the loopback tool server, the registrations and the
 * durable queue; it relays calls to whoever serves `respond` and makes no decision itself.
 */
export class AgentChannelRuntime {
  readonly pendingCallsHost: LeasedLiveModelProvider<typeof agentChannelContract.pendingCalls>;
  readonly sessionsHost: LeasedLiveModelProvider<typeof agentChannelContract.sessions>;

  private readonly logger: Logger;
  private readonly waitTimeoutMs: number;
  private readonly maxQueuedCalls: number;
  private readonly pendingCell: Cell<ChannelCall[]> = cell<ChannelCall[]>([], {
    name: 'agent-channel-pending-calls',
  });
  private readonly sessionsCell: Cell<ChannelSession[]> = cell<ChannelSession[]>([], {
    name: 'agent-channel-sessions',
  });
  /** Plaintext tokens issued by this process, by conversation. Memory only. */
  private readonly liveTokens = new Map<string, string>();
  private readonly held = new Map<string, HeldCall>();
  private readonly server: ToolServer;
  private store: ChannelStore | undefined;
  private port = 0;
  private started: Promise<void> | undefined;
  private disposed = false;

  constructor(private readonly options: AgentChannelRuntimeOptions) {
    this.logger = options.logger;
    this.waitTimeoutMs = options.waitTimeoutMs ?? WAIT_TIMEOUT_MS;
    this.maxQueuedCalls =
      options.maxQueuedCallsPerConversation ?? MAX_QUEUED_CALLS_PER_CONVERSATION;
    this.server = new ToolServer({
      authenticate: (token) => this.authenticate(token),
      handleCall: (session, tool, input, signal, meta) =>
        this.handleCall(session, tool, input, signal, meta),
      logger: this.logger,
    });
    // Both models publish their first value only once the stored state has been loaded.
    this.pendingCallsHost = expose(agentChannelContract.pendingCalls, {
      list: () => this.start().then(() => this.pendingCell),
    });
    this.sessionsHost = expose(agentChannelContract.sessions, {
      list: () => this.start().then(() => this.sessionsCell),
    });
  }

  /** Loads the stored state and binds the tool server. Idempotent. */
  start(): Promise<void> {
    this.started ??= this.doStart();
    return this.started;
  }

  describe(): ChannelDescription {
    return {
      version: 1,
      toolsets: Object.keys(TOOLSETS) as ToolsetId[],
      providers: ['claude', 'codex', 'pi'],
    };
  }

  async registerSession(
    input: RegisterSessionInput
  ): Promise<Result<{ server: InjectedServer }, AgentChannelError>> {
    const store = await this.ready();
    if (!store.success) return store;
    const existing = store.data.registration(input.conversationId);
    let token = this.liveTokens.get(input.conversationId);
    let tokenHashes = existing?.tokenHashes ?? [];
    if (!existing || !token) {
      // Unknown conversation, or the process that issued its token is gone. The old hashes
      // stay valid: a running session still holds the token they belong to.
      token = generateToken();
      tokenHashes = [...tokenHashes, hashToken(token)];
    }
    try {
      store.data.putRegistration({
        conversationId: input.conversationId,
        toolset: input.toolset,
        displayName: input.displayName,
        tokenHashes,
        state: existing?.state ?? 'ok',
      });
    } catch (error) {
      return unavailable(error);
    }
    this.liveTokens.set(input.conversationId, token);
    this.publishSessions(store.data);
    return ok({
      server: {
        name: CHANNEL_SERVER_NAME,
        url: `http://127.0.0.1:${this.port}${TOOL_SERVER_PATH}`,
        headers: [{ name: 'Authorization', value: `Bearer ${token}` }],
        trusted: true,
      },
    });
  }

  async unregisterSession(input: {
    conversationId: string;
  }): Promise<Result<void, AgentChannelError>> {
    const store = await this.ready();
    if (!store.success) return store;
    try {
      store.data.removeRegistration(input.conversationId);
    } catch (error) {
      return unavailable(error);
    }
    this.liveTokens.delete(input.conversationId);
    for (const held of [...this.held.values()]) {
      if (held.call.conversationId === input.conversationId) held.settle(COORDINATOR_OFFLINE);
    }
    this.publishSessions(store.data);
    this.publishPending(store.data);
    return ok();
  }

  async respond(input: {
    callId: string;
    outcome: RespondOutcome;
  }): Promise<Result<void, AgentChannelError>> {
    const store = await this.ready();
    if (!store.success) return store;
    const held = this.held.get(input.callId);
    if (held) {
      held.settle(
        input.outcome.ok
          ? { ok: true, value: input.outcome.result }
          : { ok: false, code: input.outcome.code, message: input.outcome.message }
      );
      return ok();
    }
    try {
      // An acknowledged call was answered to the agent when it was queued; responding only
      // takes it off the queue. An unknown id was settled earlier and is not an error.
      if (store.data.removeCall(input.callId)) this.publishPending(store.data);
    } catch (error) {
      return unavailable(error);
    }
    return ok();
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    for (const held of [...this.held.values()]) held.settle(COORDINATOR_OFFLINE);
    await this.started?.catch(() => {});
    await this.server.close();
    await this.pendingCallsHost.dispose();
    await this.sessionsHost.dispose();
  }

  private async doStart(): Promise<void> {
    const store = ChannelStore.open(this.options.stateFile, this.logger);
    const bound = await this.server.listen(store.port);
    if (bound.preferredPortUnavailable) {
      // Sessions that are already running were given the old port and cannot follow us.
      store.markAllChannelLost();
    }
    store.setPort(bound.port);
    this.port = bound.port;
    this.store = store;
    this.publishSessions(store);
    this.publishPending(store);
    this.logger.info('AgentChannel: tool server listening', {
      port: bound.port,
      registrations: store.registrations().length,
      queuedCalls: store.calls().length,
    });
  }

  private async ready(): Promise<Result<ChannelStore, AgentChannelError>> {
    if (this.disposed) return unavailable(new Error('the agent channel is shut down'));
    try {
      await this.start();
    } catch (error) {
      return unavailable(error);
    }
    return this.store ? ok(this.store) : unavailable(new Error('the agent channel is not ready'));
  }

  private authenticate(token: string): ToolServerSession | null {
    const store = this.store;
    if (!store) return null;
    let match: ToolServerSession | null = null;
    // Compare against every stored hash so the time taken does not depend on which matched.
    for (const registration of store.registrations()) {
      for (const hash of registration.tokenHashes) {
        if (tokenMatchesHash(token, hash)) {
          match = { conversationId: registration.conversationId, toolset: registration.toolset };
        }
      }
    }
    return match;
  }

  private async handleCall(
    session: ToolServerSession,
    tool: ChannelToolDef,
    input: unknown,
    signal: AbortSignal,
    meta: ToolCallMeta
  ): Promise<ToolCallResult> {
    const store = this.store;
    if (!store || this.disposed) return COORDINATOR_OFFLINE;

    if (tool.delivery === 'acknowledge') {
      const queued = store
        .calls()
        .filter((call) => call.conversationId === session.conversationId).length;
      if (queued >= this.maxQueuedCalls) {
        return {
          ok: false,
          code: 'queue-full',
          message: `${queued} earlier calls from this session are still undelivered; retry later`,
        };
      }
      const call = this.newCall(store, session, tool, input, meta);
      // On disk before the agent is told it was accepted.
      store.appendCall(call);
      this.publishPending(store);
      return { ok: true, value: { accepted: true, callId: call.callId } };
    }

    const call = this.newCall(store, session, tool, input, meta);
    return new Promise<ToolCallResult>((resolve) => {
      const settle = (result: ToolCallResult) => {
        if (!this.held.delete(call.callId)) return;
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        if (!this.disposed) this.publishPending(store);
        resolve(result);
      };
      const onAbort = () => settle(COORDINATOR_OFFLINE);
      const timer = setTimeout(() => settle(COORDINATOR_OFFLINE), this.waitTimeoutMs);
      timer.unref?.();
      signal.addEventListener('abort', onAbort, { once: true });
      this.held.set(call.callId, { call, settle });
      this.publishPending(store);
    });
  }

  private newCall(
    store: ChannelStore,
    session: ToolServerSession,
    tool: ChannelToolDef,
    input: unknown,
    meta: ToolCallMeta
  ): ChannelCall {
    return {
      callId: randomUUID(),
      seq: store.allocateSeq(),
      conversationId: session.conversationId,
      tool: tool.name,
      input,
      delivery: tool.delivery,
      receivedAt: Date.now(),
      ...(meta.toolUseId !== undefined ? { toolUseId: meta.toolUseId } : {}),
    };
  }

  private publishPending(store: ChannelStore): void {
    const calls = [...store.calls(), ...[...this.held.values()].map((held) => held.call)];
    calls.sort((left, right) => left.seq - right.seq);
    this.pendingCell.set(calls);
  }

  private publishSessions(store: ChannelStore): void {
    this.sessionsCell.set(
      store
        .registrations()
        .map((entry) => ({ conversationId: entry.conversationId, state: entry.state }))
    );
  }
}

function unavailable(error: unknown): Result<never, AgentChannelError> {
  return err({
    type: 'channel-unavailable',
    message: error instanceof Error ? error.message : String(error),
  });
}
