import { LOCAL_HOST_REF, type HostRef } from '@emdash/core/primitives/host/api';
import {
  acpApiContract,
  type SessionConfigState,
  type SessionState,
  type SessionUsage,
} from '@emdash/core/runtimes/acp/api';
import {
  agentChannelContract,
  TOOLSETS,
  type ChannelCall,
  type ChannelSession,
  type InjectedServer,
  type RespondOutcome,
  type ToolDelivery,
} from '@emdash/core/runtimes/agent-channel/api';
import { err, ok } from '@emdash/shared';
import { createStubLogger, waitFor } from '@emdash/shared/testing';
import { defineContract, WireError } from '@emdash/wire/rpc';
import { cell, expose, snapshot, type Cell } from '@emdash/wire/state';
import { createTestWire } from '@emdash/wire/testing';
import { sessionMcpServerProviders } from '@core/features/conversations/api/node/session-mcp-servers';
import type { CreateTaskParams } from '@core/primitives/tasks/api';
import type { PublishNotification } from '@core/services/notifications/api/schemas';
import { ProjectAgentService } from '../../api/node/project-agent-service';
import { openTempProjectAgentStore, type TempProjectAgentStore } from '../store/test-support';
import type {
  AcpStartInput,
  ChannelClient,
  HostClient,
  OrchestratorDeps,
  OrchestratorTaskType,
  ProjectInfo,
} from './ports';
import { createFakeUsage } from './fake-usage';

/**
 * Test double for everything the orchestrator talks to: an in-memory agent channel and ACP
 * runtime served over a real in-process Wire (so contracts and schemas are exercised), plus
 * in-memory task, conversation and project ports. Session states are scripted by the test.
 */

const fakeAcpContract = defineContract({
  attach: acpApiContract.attach,
  startSession: acpApiContract.startSession,
  sendPrompt: acpApiContract.sendPrompt,
  cancelTurn: acpApiContract.cancelTurn,
  terminate: acpApiContract.terminate,
  setOption: acpApiContract.setOption,
  loadHistory: acpApiContract.loadHistory,
  session: acpApiContract.session,
});

export function idleSessionState(patch: Partial<SessionState> = {}): SessionState {
  return {
    lifecycle: 'ready',
    activeTurnId: null,
    transcript: {
      generation: 'g1',
      historyRevision: 0,
      lastCommittedTurnSeq: null,
      activeTurn: null,
    },
    pendingPermissions: [],
    lastStopReason: null,
    lastTurnErrored: false,
    queuedPrompts: [],
    agentTurnActive: false,
    backgroundAgentCount: 0,
    isGenerating: false,
    canSubmit: true,
    canCancel: false,
    ...patch,
  };
}

function permissionRequest(index: number): SessionState['pendingPermissions'][number] {
  return {
    requestId: `perm-${index}`,
    toolCall: {
      kind: 'unknown-tool-call',
      id: `tool-${index}`,
      seq: index,
      toolCallId: `tool-${index}`,
      title: 'Run a command',
      status: 'running',
      toolKind: null,
      name: 'bash',
    },
    options: [{ optionId: 'allow', name: 'Yes', kind: 'allow_once' }],
  };
}

export type FakeAcp = ReturnType<typeof createFakeAcp>;

/** An ACP runtime whose sessions do nothing on their own: the test sets every state. */
export function createFakeAcp() {
  const states = new Map<string, Cell<SessionState>>();
  const configs = new Map<string, Cell<SessionConfigState>>();
  const usages = new Map<string, Cell<SessionUsage | null>>();
  const turnSeq = new Map<string, number>();
  const stateOf = (conversationId: string) => {
    let node = states.get(conversationId);
    if (!node) states.set(conversationId, (node = cell(idleSessionState())));
    return node;
  };
  const configOf = (conversationId: string) => {
    let node = configs.get(conversationId);
    if (!node) {
      configs.set(conversationId, (node = cell<SessionConfigState>({ availableCommands: [] })));
    }
    return node;
  };
  const usageOf = (conversationId: string) => {
    let node = usages.get(conversationId);
    if (!node) usages.set(conversationId, (node = cell<SessionUsage | null>(null)));
    return node;
  };
  const fake = {
    attached: [] as AcpStartInput[],
    started: [] as Array<AcpStartInput & { mode: 'resume' | 'fresh' }>,
    prompts: [] as Array<{
      conversationId: string;
      promptId: string;
      text: string;
    }>,
    cancelled: [] as string[],
    terminated: [] as string[],
    optionsSet: [] as Array<{
      conversationId: string;
      configId: string;
      value: string | boolean;
    }>,
    /** Calls in the order they arrived, as `<procedure>:<conversationId>`. */
    log: [] as string[],
    /** The last assistant text `loadHistory` returns per conversation. */
    lastAssistantText: new Map<string, string>(),
    failStart: null as string | null,
    failPrompts: false,
    /** Runs inside `startSession` before it answers, as a slow provider start does. */
    onStart: null as ((conversationId: string) => void | Promise<void>) | null,
    state: stateOf,
    config: configOf,
    usage: usageOf,
    /** Options `setOption` refuses, by id. */
    refusedOptions: new Set<string>(),
    /** Reports the session's model option, as a provider does after the session starts. */
    reportModel(conversationId: string, value: string, id = 'model'): void {
      configOf(conversationId).set({
        availableCommands: [],
        options: [
          {
            type: 'select',
            id,
            name: 'Model',
            category: 'model',
            currentValue: value,
            options: [{ value, name: value }],
          },
        ],
      });
    },
    /** A turn opened by the prompt `promptId` (a user turn when it was never recorded). */
    beginTurn(conversationId: string, promptId: string): void {
      const seq = (turnSeq.get(conversationId) ?? 0) + 1;
      turnSeq.set(conversationId, seq);
      stateOf(conversationId).update((previous) => ({
        ...previous,
        lifecycle: 'working',
        isGenerating: true,
        lastTurnErrored: false,
        activeTurnId: `turn-${seq}`,
        transcript: {
          generation: 'g1',
          historyRevision: previous.transcript?.historyRevision ?? 0,
          lastCommittedTurnSeq: previous.transcript?.lastCommittedTurnSeq ?? null,
          activeTurn: {
            id: `turn-${seq}`,
            seq,
            initiator: 'user',
            items: [
              {
                kind: 'message',
                id: `m-${seq}`,
                seq: 0,
                role: 'user',
                promptId,
                text: 'prompt',
              },
            ],
          },
        },
      }));
    },
    endTurn(conversationId: string, options: { errored?: boolean } = {}): void {
      stateOf(conversationId).update((previous) => ({
        ...previous,
        lifecycle: 'ready',
        isGenerating: false,
        activeTurnId: null,
        lastTurnErrored: options.errored === true,
        transcript: {
          generation: 'g1',
          historyRevision: (previous.transcript?.historyRevision ?? 0) + 1,
          lastCommittedTurnSeq: turnSeq.get(conversationId) ?? null,
          activeTurn: null,
        },
      }));
    },
    setPermissions(conversationId: string, count: number): void {
      stateOf(conversationId).update((previous) => ({
        ...previous,
        pendingPermissions: Array.from({ length: count }, (_, index) => permissionRequest(index)),
      }));
    },
    close(conversationId: string): void {
      stateOf(conversationId).update((previous) => ({
        ...previous,
        lifecycle: 'closed',
        isGenerating: false,
        activeTurnId: null,
      }));
    },
  };
  const wire = createTestWire(fakeAcpContract, {
    attach: async (input) => {
      fake.log.push(`attach:${input.conversationId}`);
      fake.attached.push(input);
      const live = fake.started.some((entry) => entry.conversationId === input.conversationId);
      return ok({ sessionId: live ? `session-${input.conversationId}` : null });
    },
    startSession: async (input) => {
      fake.log.push(`startSession:${input.conversationId}`);
      if (fake.failStart !== null) {
        return err({
          type: 'spawn_failed',
          cause: { name: 'Error', message: fake.failStart },
        });
      }
      await fake.onStart?.(input.conversationId);
      fake.started.push(input);
      return ok({ sessionId: `session-${input.conversationId}` });
    },
    sendPrompt: async (input) => {
      fake.log.push(`sendPrompt:${input.conversationId}`);
      if (fake.failPrompts) {
        return err({
          type: 'conversation_not_found',
          conversationId: input.conversationId,
        });
      }
      fake.prompts.push({
        conversationId: input.conversationId,
        promptId: input.promptId,
        text: input.prompt.text,
      });
      return ok({ queued: false });
    },
    cancelTurn: async ({ conversationId }) => {
      fake.log.push(`cancelTurn:${conversationId}`);
      fake.cancelled.push(conversationId);
      return ok<void>(undefined);
    },
    terminate: async ({ conversationId }) => {
      fake.log.push(`terminate:${conversationId}`);
      fake.terminated.push(conversationId);
      return ok<void>(undefined);
    },
    setOption: async (input) => {
      fake.log.push(`setOption:${input.conversationId}`);
      if (fake.refusedOptions.has(input.configId)) {
        return err({
          type: 'set_config_failed',
          cause: { name: 'Error', message: 'not offered' },
        });
      }
      fake.optionsSet.push(input);
      return ok({ reapplyFailures: [] });
    },
    loadHistory: async ({ conversationId }) => {
      const text = fake.lastAssistantText.get(conversationId);
      return ok({
        kind: 'available' as const,
        turns:
          text === undefined
            ? []
            : [
                {
                  id: 'turn-last',
                  seq: 1,
                  initiator: 'user' as const,
                  items: [
                    {
                      kind: 'message' as const,
                      id: 'a1',
                      seq: 1,
                      role: 'assistant' as const,
                      text,
                    },
                  ],
                },
              ],
        nextCursor: null,
        position: {
          generation: 'g1',
          historyRevision: 0,
          lastCommittedTurnSeq: 1,
        },
        coverage: { fromSeq: null, beforeSeq: null },
      });
    },
    session: expose(acpApiContract.session, {
      state: ({ conversationId }) => stateOf(conversationId),
      config: ({ conversationId }) => configOf(conversationId),
      usage: ({ conversationId }) => usageOf(conversationId),
      plan: () => cell(null),
      agents: () => cell([]),
      terminals: () => cell([]),
      mcpServers: () => cell([]),
    }),
  });
  return Object.assign(fake, {
    client: wire.client as unknown as HostClient['acp'],
    dispose: () => wire.dispose(),
  });
}

export type FakeChannel = ReturnType<typeof createFakeChannel>;

/** An agent channel held in memory: the test pushes calls and reads the responses. */
export function createFakeChannel() {
  const pending = cell<ChannelCall[]>([]);
  const sessions = cell<ChannelSession[]>([]);
  let seq = 0;
  const fake = {
    registered: new Map<string, { toolset: string; displayName: string; registrations: number }>(),
    unregistered: [] as string[],
    responses: [] as Array<{ callId: string; outcome: RespondOutcome }>,
    /** False makes `describe` fail as it does on a workspace server without the runtime. */
    supported: true,
    /** Undefined, as from a workspace server that predates pi workers. */
    providers: ['claude', 'codex', 'pi'] as string[] | undefined,
    /** When true, `respond` fails and the call stays pending, as when the answer is lost. */
    failRespond: false,
    pending,
    sessions,
    pushCall(
      conversationId: string,
      tool: string,
      input: unknown,
      delivery: ToolDelivery = 'wait',
      callId?: string,
      toolUseId?: string
    ): ChannelCall {
      seq += 1;
      const call: ChannelCall = {
        callId: callId ?? `call-${seq}`,
        seq,
        conversationId,
        tool,
        input,
        delivery,
        receivedAt: seq,
        ...(toolUseId !== undefined ? { toolUseId } : {}),
      };
      pending.update((list) => [...list, call]);
      return call;
    },
    responseTo(callId: string): RespondOutcome | undefined {
      return fake.responses.find((entry) => entry.callId === callId)?.outcome;
    },
    async waitForResponse(callId: string): Promise<RespondOutcome> {
      await waitFor(() => fake.responseTo(callId) !== undefined, {
        message: `No response to ${callId}`,
      });
      return fake.responseTo(callId) as RespondOutcome;
    },
  };
  const wire = createTestWire(agentChannelContract, {
    describe: async () => {
      if (!fake.supported) throw new WireError('UNKNOWN_PROCEDURE', 'agentChannel.describe');
      return {
        version: 1 as const,
        toolsets: ['manager' as const, 'worker' as const],
        ...(fake.providers ? { providers: fake.providers } : {}),
      };
    },
    registerSession: async ({ conversationId, toolset, displayName }) => {
      const known = fake.registered.get(conversationId);
      fake.registered.set(conversationId, {
        toolset,
        displayName,
        registrations: (known?.registrations ?? 0) + 1,
      });
      if (!snapshot(sessions).value.some((entry) => entry.conversationId === conversationId)) {
        sessions.update((list) => [...list, { conversationId, state: 'ok' }]);
      }
      const server: InjectedServer = {
        name: 'emdash',
        url: 'http://127.0.0.1:1/mcp',
        headers: [{ name: 'Authorization', value: `Bearer token-${conversationId}` }],
        trusted: true,
      };
      return ok({ server });
    },
    unregisterSession: async ({ conversationId }) => {
      fake.unregistered.push(conversationId);
      fake.registered.delete(conversationId);
      sessions.update((list) => list.filter((entry) => entry.conversationId !== conversationId));
      return ok<void>(undefined);
    },
    respond: async ({ callId, outcome }) => {
      if (fake.failRespond) return err({ type: 'channel-unavailable', message: 'lost' });
      fake.responses.push({ callId, outcome });
      pending.update((list) => list.filter((call) => call.callId !== callId));
      return ok<void>(undefined);
    },
    pendingCalls: expose(agentChannelContract.pendingCalls, {
      list: () => pending,
    }),
    sessions: expose(agentChannelContract.sessions, { list: () => sessions }),
  });
  return Object.assign(fake, {
    client: wire.client as unknown as ChannelClient,
    dispose: () => wire.dispose(),
  });
}

const TOOL_DELIVERY = new Map<string, ToolDelivery>(
  [...TOOLSETS.manager, ...TOOLSETS.worker].map((tool) => [tool.name, tool.delivery])
);

export type FakeTask = {
  id: string;
  projectId: string;
  type: OrchestratorTaskType;
  params: CreateTaskParams;
  /** The workspace the task is attached to: the project's root, or a worktree. */
  workspaceId: string;
  provisioned: boolean;
  archived: boolean;
};

export type FakeConversation = {
  id: string;
  projectId: string;
  taskId: string;
  provider: string;
  title: string;
  options: Record<string, string | boolean>;
  initialQueue: { text: string; hiddenContext?: string }[];
};

export type FakeHost = ReturnType<typeof createFakeHost>;

export const TEST_PROJECT: ProjectInfo = {
  id: 'p1',
  name: 'Demo project',
  host: LOCAL_HOST_REF,
  repositoryWorkspaceId: 'ws-root',
  baseRef: {
    type: 'remote',
    branch: 'main',
    remote: { name: 'origin', url: '' },
  },
  branchPrefix: 'emdash',
};

export function createFakeHost(
  options: {
    store?: TempProjectAgentStore;
    channel?: { client: ChannelClient; dispose(): Promise<void> };
    project?: Partial<ProjectInfo>;
  } = {}
) {
  const store = options.store ?? openTempProjectAgentStore();
  const acp = createFakeAcp();
  const usage = createFakeUsage();
  /** Per provider: the model ids the host reported. */
  const models = new Map<string, string[]>();
  const notifications: PublishNotification[] = [];
  const fakeChannel = options.channel ? null : createFakeChannel();
  let channelClient: ChannelClient = options.channel?.client ?? (fakeChannel as FakeChannel).client;
  const { logger, calls: logCalls } = createStubLogger();
  let counter = 0;
  let clock = 1_000_000;
  const tasks = new Map<string, FakeTask>();
  const conversations = new Map<string, FakeConversation>();
  /** The worktree workspaces created for tasks. A project's root workspace is not listed. */
  const worktrees = new Set<string>();
  const projects = new Map<string, ProjectInfo>([
    [TEST_PROJECT.id, { ...TEST_PROJECT, ...options.project }],
  ]);
  const service = new ProjectAgentService({
    db: store.db,
    newId: () => `id-${(counter += 1)}`,
    now: () => clock,
    logger,
  });
  const state = {
    online: true,
    enabled: true,
    failTaskCreate: null as string | null,
    failProvision: null as string | null,
    /** Task ids whose delete reports a worktree left behind, or throws. */
    deleteLeftovers: new Map<string, string>(),
    deleteThrows: new Map<string, string>(),
    deleted: [] as string[],
    /** The worktree workspaces a task delete removed from the host, in order. */
    removedWorktrees: [] as string[],
    archivedTasks: [] as string[],
  };
  const hostClient = (): HostClient => ({
    agentChannel: channelClient,
    acp: acp.client,
    conversations: {
      // As the host: the chat's saved options, which its session starts with the next time.
      patchConfig: (async ({
        conversationId,
        mapPatch,
      }: Parameters<HostClient['conversations']['patchConfig']>[0]) => {
        const conversation = conversations.get(conversationId);
        if (conversation) {
          conversation.options = {
            ...conversation.options,
            ...(mapPatch?.entries as Record<string, string>),
          };
        }
        return ok({ record: {}, skippedKeys: [] });
      }) as unknown as HostClient['conversations']['patchConfig'],
    },
    providerUsage: usage.client,
  });
  const deps: OrchestratorDeps = {
    service,
    tasks: {
      async create(params, type) {
        if (state.failTaskCreate !== null) return err({ message: state.failTaskCreate });
        // As `prepareCreateTask`: a task attaches to a registered workspace of its project,
        // or gets a new worktree, which needs a branch.
        const { git, workspace } = params.workspaceConfig;
        let workspaceId: string;
        if (workspace.kind === 'repository-instance') {
          const root = projects.get(params.projectId)?.repositoryWorkspaceId;
          if (workspace.workspaceId !== root && !worktrees.has(workspace.workspaceId)) {
            return err({
              message: 'The selected workspace is no longer registered.',
            });
          }
          workspaceId = workspace.workspaceId;
        } else {
          if (git.kind === 'none') {
            return err({
              message: 'A Git branch is required when creating a worktree.',
            });
          }
          workspaceId = `ws-${params.id}`;
          worktrees.add(workspaceId);
        }
        tasks.set(params.id, {
          id: params.id,
          projectId: params.projectId,
          type,
          params,
          workspaceId,
          provisioned: false,
          archived: false,
        });
        const initial = params.taskConfig.initialConversation;
        if (initial) {
          conversations.set(initial.id, {
            id: initial.id,
            projectId: params.projectId,
            taskId: params.id,
            provider: initial.provider,
            title: initial.title ?? '',
            options: initial.options ?? {},
            initialQueue: initial.initialQueue ?? [],
          });
        }
        return ok<void>(undefined);
      },
      async provision(taskId) {
        if (state.failProvision !== null) return err({ message: state.failProvision });
        const task = tasks.get(taskId);
        if (!task) return err({ message: `Task not found: ${taskId}` });
        task.provisioned = true;
        return ok<void>(undefined);
      },
      exists: async (taskId) => tasks.has(taskId),
      workspaceOf: async (taskId) => tasks.get(taskId)?.workspaceId ?? null,
      async baseRefOf(taskId) {
        const git = tasks.get(taskId)?.params.workspaceConfig.git;
        if (git?.kind !== 'create-branch') return null;
        return git.fromBranch.type === 'remote'
          ? `${git.fromBranch.remote.name}/${git.fromBranch.branch}`
          : git.fromBranch.branch;
      },
      async archive(_projectId, taskId) {
        state.archivedTasks.push(taskId);
        const task = tasks.get(taskId);
        if (task) task.archived = true;
      },
      async delete(_projectId, taskId, deleteOptions) {
        acp.log.push(`deleteTask:${taskId}`);
        const failure = state.deleteThrows.get(taskId);
        if (failure !== undefined) throw new Error(failure);
        state.deleted.push(taskId);
        const workspaceId = tasks.get(taskId)?.workspaceId;
        tasks.delete(taskId);
        // As `deleteTask`: only a worktree made for a task is removed from the host, and only
        // with the last task on it. A project's root workspace is never removed.
        const shared = [...tasks.values()].some((task) => task.workspaceId === workspaceId);
        if (
          workspaceId !== undefined &&
          worktrees.has(workspaceId) &&
          !shared &&
          deleteOptions?.deleteWorktree !== false
        ) {
          worktrees.delete(workspaceId);
          state.removedWorktrees.push(workspaceId);
        }
        for (const conversation of [...conversations.values()]) {
          if (conversation.taskId === taskId) conversations.delete(conversation.id);
        }
        return state.deleteLeftovers.get(taskId) ?? null;
      },
    },
    conversations: {
      async moveToTask(conversationId, taskId) {
        const conversation = conversations.get(conversationId);
        if (conversation) conversation.taskId = taskId;
      },
      async resolveStart(conversationId) {
        const conversation = conversations.get(conversationId);
        if (!conversation) return err({ message: `Conversation '${conversationId}' not found` });
        const project = projects.get(conversation.projectId);
        // The same registration point the conversations wire controller asks.
        const mcpServers = await sessionMcpServerProviders.resolve({
          conversationId,
          projectId: conversation.projectId,
          taskId: conversation.taskId,
          host: project?.host ?? LOCAL_HOST_REF,
        });
        return ok({
          conversationId,
          providerId: conversation.provider,
          cwd: `/work/${tasks.get(conversation.taskId)?.workspaceId ?? conversation.taskId}`,
          sessionId: null,
          options: conversation.options,
          ...(conversation.initialQueue.length > 0
            ? { initialQueue: conversation.initialQueue }
            : {}),
          env: { EMDASH_TASK_ID: conversation.taskId },
          ...(mcpServers.length > 0 ? { mcpServers } : {}),
        });
      },
    },
    projects: {
      get: async (projectId) => projects.get(projectId) ?? null,
      listOnHost: async (host: HostRef) =>
        [...projects.values()]
          .filter((project) => project.host.type === host.type && project.host.id === host.id)
          .map((project) => project.id),
    },
    clientFor: async () => (state.online ? ok(hostClient()) : err({ message: 'host offline' })),
    settingsEnabled: async () => state.enabled,
    modelsOf: async (_host, providerId) => models.get(providerId) ?? [],
    notify: (notification) => {
      notifications.push(notification);
    },
    newId: () => `id-${(counter += 1)}`,
    now: () => clock,
    logger,
    modelCheckTimeoutMs: 0,
    strangerGraceMs: 20,
    inboxSettleMs: 0,
  };
  return {
    store,
    service,
    acp,
    /** The in-memory channel; absent when a real channel client was supplied. */
    channel: fakeChannel as FakeChannel,
    logger,
    /** Every line the orchestrator logged. */
    logCalls,
    deps,
    state,
    tasks,
    conversations,
    projects,
    client: hostClient,
    /** The host's usage readings; none by default. */
    usage,
    models,
    /** Every notification raised for the user, in order. */
    notifications,
    setChannelClient(client: ChannelClient): void {
      channelClient = client;
    },
    advance(ms: number): void {
      clock += ms;
    },
    /** Counts the pokes of a project's team view from now on. */
    recordPokes(projectId: string): { count: number } {
      const seen = { count: 0 };
      service.teamPokes
        .subscription((poke) => poke.projectId === projectId)
        .subscribe(() => {
          seen.count += 1;
        });
      return seen;
    },
    now: () => clock,
    async dispose(): Promise<void> {
      await acp.dispose();
      await usage.dispose();
      await fakeChannel?.dispose();
      await options.channel?.dispose();
      if (!options.store) store.cleanup();
    },
  };
}

/** The outcome the channel answers a tool call of `conversationId` with. */
export async function callTool(
  host: FakeHost,
  conversationId: string,
  tool: string,
  input: unknown,
  delivery: ToolDelivery = TOOL_DELIVERY.get(tool) ?? 'wait',
  toolUseId?: string
): Promise<RespondOutcome> {
  const call = host.channel.pushCall(conversationId, tool, input, delivery, undefined, toolUseId);
  return host.channel.waitForResponse(call.callId);
}

/** The result of a tool call that must succeed. */
export async function callToolOk<T = Record<string, unknown>>(
  host: FakeHost,
  conversationId: string,
  tool: string,
  input: unknown
): Promise<T> {
  const outcome = await callTool(host, conversationId, tool, input);
  if (!outcome.ok) throw new Error(`${tool} failed: ${outcome.code}: ${outcome.message}`);
  return outcome.result as T;
}
