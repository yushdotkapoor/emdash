import * as chatUi from '@emdash/chat-ui';
import '@emdash/chat-ui/style.css';
import type { HistoryPage, SessionState } from '@emdash/core/runtimes/acp/api/client';
import { ok } from '@emdash/shared';
import '@emdash/ui/style.css';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { chatEventActions } from '@core/features/conversations/api/browser/chat-item-mappers';
import { installChatUiRuntime } from '@core/features/conversations/api/browser/chat/chat-ui-runtime';
import { teamDirectory } from '@core/features/project-agent/api/browser/team-directory';
import {
  makeAgent,
  makeTeam,
  makeWorker,
  seedProjectAgentsSetting,
  seedProjectAgentWire,
  type ProjectAgentWireFake,
} from '@core/features/project-agent/api/browser/testing/fixtures';
import { registerProjectAgentChat } from '@core/features/project-agent/contributions/chat';
import { withEnvelope } from '@core/primitives/project-agent/api/event-envelope';
import { AcpChatPanel } from './acp-chat-panel';
import { AcpChatStore } from './acp-chat-store';
import { AcpLiveSession } from './acp-live-session';

// The real chat panel, chat store, chat-ui view and Project Agent mapper. A chat is loaded
// through the store's own bootstrap (attach, start, load history, follow the live session);
// only the session's wire, the team's wire and the surrounding task context are stubbed.
const fixture = vi.hoisted(() => ({
  context: undefined as unknown,
  store: undefined as unknown,
  openTeamPanel: vi.fn(),
  openAgentChat: vi.fn(),
}));

vi.mock('@core/features/project-agent/api/browser/open-worker-chat', () => ({
  openTeamPanel: fixture.openTeamPanel,
  openAgentChat: fixture.openAgentChat,
}));
vi.mock('@core/features/conversations/api/browser/client', () => ({
  getConversationsClient: async () => undefined,
}));
vi.mock('@core/features/conversations/api/browser/provider-preferences', () => ({
  useProviderSettings: () => ({ settings: { catalogs: {} }, ready: true }),
}));
vi.mock('@core/features/conversations/api/browser/chat/shared-chat-context', () => ({
  getSharedChatContext: () => fixture.context,
}));
vi.mock('@core/features/conversations/api/browser/stores/conversation-registry', () => ({
  conversationRegistry: {
    get: () => ({
      conversations: {
        get: () => ({
          seen: true,
          data: { providerId: 'claude', options: {}, sessionId: 's1' },
        }),
        has: () => true,
      },
    }),
  },
}));
vi.mock('@core/primitives/mementos/browser', () => ({
  getMementoClient: () => ({
    reportError: vi.fn(),
    subject: () => ({
      ready: Promise.resolve(),
      release: async () => {},
      handle: () => ({
        value: { version: '1', text: '', attachments: [] },
        autoPersist: () => () => {},
      }),
    }),
  }),
}));
vi.mock('@core/primitives/workbench-shell/browser/tabs/pane-context', () => ({
  usePaneContext: () => ({
    pane: {
      resolvedTabs: [
        {
          isActive: true,
          kind: 'acp-chat',
          resource: { store: fixture.store },
        },
      ],
    },
  }),
}));
vi.mock('@core/features/agents/api/browser/use-agents', () => ({
  useAgents: () => ({ data: [] }),
}));
vi.mock('@core/features/agents/api/browser/use-agent-metadata', () => ({
  useAgentMetadata: () => ({ data: [] }),
}));
vi.mock('@core/features/agents/contributions/browser/agent-icon', () => ({
  AgentIcon: () => null,
}));
vi.mock('./agent-icon-src', () => ({
  useAgentIconSrc: () => undefined,
}));
vi.mock('@core/features/integrations/api/browser/use-connected-issue-providers', () => ({
  useConnectedIssueProviders: () => ({
    connectedProviders: [],
    isProviderUsable: () => false,
  }),
}));
vi.mock('@core/features/integrations/contributions/browser/integration-icon', () => ({
  IntegrationIcon: () => null,
}));
vi.mock('@core/features/library/api/browser/prompts/use-prompt-library', () => ({
  usePromptLibrary: () => ({ value: [] }),
}));
vi.mock('@core/features/projects/api/browser/stores/project-selectors', () => ({
  getProjectHostAccess: () => undefined,
  getProjectSshConnectionId: () => undefined,
  getProjectStore: () => undefined,
  getProjectViewStore: () => undefined,
  projectData: () => undefined,
}));
vi.mock('@core/features/tasks/api/browser/task-state/task-selectors', () => ({
  asProvisioned: () => undefined,
  getTaskStore: () => undefined,
  getRegisteredTaskData: () => undefined,
}));
vi.mock('@core/features/source-control/api/browser/stores/source-control-selectors', () => ({
  getGitRepositoryStore: () => undefined,
}));
vi.mock('@core/manifests/browser/project-availability-ui', () => ({
  projectAvailabilityUi: { getLiveActionDisabledReason: () => undefined },
}));
vi.mock('@core/manifests/browser/modal-api', () => ({ openModal: vi.fn() }));
vi.mock('./transcript-file-commands', () => ({
  createTranscriptFileCommands: () => ({}),
}));

beforeAll(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
});

const PROJECT = 'project-1';
const worker = makeWorker({
  id: 'w-fix',
  title: 'Fix retry logic',
  conversationId: 'conversation-w-fix',
});
const agent = makeAgent({ workers: [worker] });

type Turn = Extract<HistoryPage, { kind: 'available' }>['turns'][number];

function userTurn(seq: number, id: string, text: string): Turn {
  return {
    id: `turn-${id}`,
    seq,
    initiator: 'user',
    items: [
      { kind: 'message', id, seq: 0, role: 'user', text },
      {
        kind: 'message',
        id: `${id}-reply`,
        seq: 1,
        role: 'assistant',
        text: 'Understood.',
      },
    ],
    outcome: { kind: 'done' },
  };
}

const NOTICE = withEnvelope(
  { kind: 'team-change', id: 'event-1' },
  'emdash notice: the app restarted and one worker was stopped.'
);

function liveValue<T>(initial: T) {
  let value = initial;
  const listeners = new Set<(next: T) => void>();
  return {
    ready: Promise.resolve(),
    current: () => value,
    onChange(listener: (next: T) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set(next: T) {
      value = next;
      for (const listener of [...listeners]) listener(next);
    },
    dispose: async () => {},
  };
}

function sessionStateOf(
  turns: Turn[],
  activeTurn: Turn | null = null,
  historyRevision = 1
): SessionState {
  return {
    lifecycle: 'ready',
    canSubmit: true,
    pendingPermissions: [],
    queuedPrompts: [],
    transcript: {
      generation: 'g1',
      historyRevision,
      lastCommittedTurnSeq: turns.at(-1)?.seq ?? null,
      activeTurn,
    },
  } as unknown as SessionState;
}

const cleanup: Array<() => void | Promise<void>> = [];
let wire: ProjectAgentWireFake;

/** Loads a chat of `conversationId` whose history is `turns`, through the store's bootstrap. */
async function openChat(conversationId: string, turns: Turn[]) {
  await page.viewport(1100, 800);
  installChatUiRuntime(chatUi);
  const context = chatUi.createChatContext();
  fixture.context = context;
  const sessionState = liveValue(sessionStateOf(turns));
  // What the runtime's history holds now; a test commits a turn by replacing it.
  const history = { turns, revision: 1 };
  const loadHistory = vi.fn(async () =>
    ok({
      kind: 'available',
      turns: history.turns,
      nextCursor: null,
      position: {
        generation: 'g1',
        historyRevision: history.revision,
        lastCommittedTurnSeq: history.turns.at(-1)?.seq ?? null,
      },
      coverage: { fromSeq: null, beforeSeq: null },
    } as HistoryPage)
  );
  const session = {
    usable: true,
    conversationId,
    sessionState,
    config: liveValue({ availableCommands: [] }),
    usage: liveValue(null),
    plan: liveValue(null),
    terminals: liveValue([]),
    mcpServers: liveValue([]),
    startSession: async () => ok({ sessionId: 's1' }),
    loadHistory,
    sendPrompt: async () => ok({ queued: false }),
    dispose: () => {},
  } as unknown as AcpLiveSession;
  const create = vi.spyOn(AcpLiveSession, 'create').mockResolvedValue(session);
  const store = new AcpChatStore(conversationId, PROJECT, 'task-1');
  fixture.store = store;
  const parent = document.createElement('div');
  parent.style.cssText = 'width:1000px;height:700px;position:relative;font-family:system-ui';
  parent.className = 'emlight';
  document.body.append(parent);
  const root: Root = createRoot(parent);
  await act(async () => root.render(<AcpChatPanel />));
  await act(async () => {
    store.bootstrap();
    await vi.waitFor(() => expect(store.historyLoading).toBe(false));
  });
  cleanup.push(async () => {
    await act(async () => root.unmount());
    store.dispose();
    context.dispose();
    parent.remove();
    create.mockRestore();
  });
  return { store, parent, sessionState, history, loadHistory };
}

const cardOf = (parent: HTMLElement, itemId: string) =>
  parent.querySelector<HTMLElement>(`[data-event-card="${itemId}"]`);

beforeEach(() => {
  vi.clearAllMocks();
  seedProjectAgentsSetting(true);
  wire = seedProjectAgentWire({}, makeTeam({ agents: [agent] }));
  cleanup.push(registerProjectAgentChat());
});

afterEach(async () => {
  for (const undo of cleanup.splice(0).reverse()) await undo();
  await wire.dispose();
});

describe('event cards in the chat transcript', () => {
  it('draws a notice emdash sent to a Project Agent as a card, and runs its button', async () => {
    const { parent, store } = await openChat(agent.conversationId, [
      userTurn(1, 'm-goal', 'Please ship the retry fix.'),
      userTurn(2, 'm-notice', NOTICE),
    ]);

    // The team arrives after the history: the row turns into a card under the same id.
    await vi.waitFor(() => expect(cardOf(parent, 'm-notice')).not.toBeNull());
    const card = cardOf(parent, 'm-notice') as HTMLElement;
    expect(card.dataset.tone).toBe('warning');
    expect(card.querySelector('[data-event-card-title]')?.textContent).toBe('Workers changed');
    expect(card.textContent).toContain('the app restarted and one worker was stopped.');
    // Neither the label line nor the lead-in for the agent is shown anywhere.
    expect(parent.textContent).not.toContain('[emdash-event');
    expect(parent.textContent).not.toContain('emdash notice:');
    // The user's own message is still a user bubble, and the only one.
    expect(parent.textContent).toContain('Please ship the retry fix.');
    expect(cardOf(parent, 'm-goal')).toBeNull();
    const committed = store.chatState.transcript.state.displayTurns.flatMap((turn) => turn.items);
    expect(committed.map((item) => `${item.kind}:${item.id}`)).toEqual([
      'message:m-goal',
      'message:m-goal-reply',
      'event-card:m-notice',
      'message:m-notice-reply',
    ]);

    const button = card.querySelector<HTMLButtonElement>('[data-event-action]');
    expect(button?.textContent).toBe('Open tasks');
    await act(async () => button?.click());
    expect(fixture.openTeamPanel).toHaveBeenCalledTimes(1);
    expect(fixture.openTeamPanel.mock.calls[0]?.[0]).toMatchObject({
      id: agent.id,
    });
  });

  it('hands a card button to the registered handlers with the conversation it is in', async () => {
    const handler = vi.fn(() => true);
    // Registered behind the feature's own handler. The button's id is the feature's, so the
    // feature answers and this one is never asked.
    cleanup.push(chatEventActions.register(handler));
    const { parent } = await openChat(agent.conversationId, [userTurn(1, 'm-notice', NOTICE)]);
    await vi.waitFor(() => expect(cardOf(parent, 'm-notice')).not.toBeNull());
    const run = vi.spyOn(chatEventActions, 'run');
    cleanup.push(() => run.mockRestore());
    await act(async () =>
      cardOf(parent, 'm-notice')?.querySelector<HTMLButtonElement>('[data-event-action]')?.click()
    );
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]?.[0]).toMatchObject({
      itemId: 'm-notice',
      conversationId: agent.conversationId,
    });
    expect(handler).not.toHaveBeenCalled();
  });

  it('draws a live notice as a card and keeps it when its turn is committed', async () => {
    const first = userTurn(1, 'm-goal', 'Please ship the retry fix.');
    const { parent, store, sessionState, history, loadHistory } = await openChat(
      agent.conversationId,
      [first]
    );
    await vi.waitFor(() => expect(parent.textContent).toContain('Please ship the retry fix.'));
    const live: Turn = {
      id: 'turn-live',
      seq: 2,
      initiator: 'user',
      items: [{ kind: 'message', id: 'm-live', seq: 0, role: 'user', text: NOTICE }],
    };
    await act(async () => sessionState.set(sessionStateOf([first], live)));
    await vi.waitFor(() => expect(cardOf(parent, 'm-live')).not.toBeNull());
    expect(parent.textContent).not.toContain('[emdash-event');

    // The turn ends: the runtime commits it and the store reads the history again.
    const committed: Turn = { ...live, outcome: { kind: 'done' } };
    history.turns = [first, committed];
    history.revision = 2;
    const loadsBefore = loadHistory.mock.calls.length;
    await act(async () => sessionState.set(sessionStateOf([first, committed], null, 2)));
    await vi.waitFor(() => expect(loadHistory.mock.calls.length).toBeGreaterThan(loadsBefore));
    await vi.waitFor(() =>
      expect(
        store.chatState.transcript.state.displayTurns
          .flatMap((turn) => turn.items)
          .map((item) => `${item.kind}:${item.id}`)
      ).toEqual(['message:m-goal', 'message:m-goal-reply', 'event-card:m-live'])
    );
    expect(store.chatState.transcript.state.activeTurnSnapshot).toBeNull();
    const card = cardOf(parent, 'm-live') as HTMLElement;
    expect(card.querySelector('[data-event-card-title]')?.textContent).toBe('Workers changed');
    expect(parent.querySelectorAll('[data-event-card="m-live"]')).toHaveLength(1);
    expect(parent.textContent).not.toContain('[emdash-event');
    expect(parent.textContent).not.toContain('emdash notice:');
  });

  it('maps nothing and watches no team while the Project Agents setting is off', async () => {
    seedProjectAgentsSetting(false);
    const membership = vi.spyOn(teamDirectory, 'membership');
    cleanup.push(() => membership.mockRestore());
    const { parent } = await openChat(agent.conversationId, [userTurn(1, 'm-notice', NOTICE)]);
    await vi.waitFor(() => expect(parent.textContent).toContain('[emdash-event kind=team-change'));
    await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 150)));
    expect(parent.querySelector('[data-event-card]')).toBeNull();
    // Neither the prewarm nor the mapper asked for the team, so no watch was started.
    expect(membership).not.toHaveBeenCalled();
    expect(teamDirectory.loaded(PROJECT)).toBe(false);

    // Turned on: the open chat is mapped again and the notice becomes a card.
    await act(async () => seedProjectAgentsSetting(true));
    await vi.waitFor(() => expect(cardOf(parent, 'm-notice')).not.toBeNull());
    expect(parent.textContent).not.toContain('[emdash-event');
  });

  it("starts watching the team when the chat's store is created, before any page is read", async () => {
    const membership = vi.spyOn(teamDirectory, 'membership');
    cleanup.push(() => membership.mockRestore());
    const store = new AcpChatStore(agent.conversationId, PROJECT, 'task-1');
    cleanup.push(() => store.dispose());
    expect(membership).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: agent.conversationId, projectId: PROJECT })
    );
    // Nothing was bootstrapped, and the team still arrives.
    await vi.waitFor(() => expect(teamDirectory.loaded(PROJECT)).toBe(true));
  });

  it('leaves an ordinary chat alone, even when a message starts with an envelope', async () => {
    const { parent, store } = await openChat('conversation-plain', [
      userTurn(1, 'm-goal', 'Please ship the retry fix.'),
      userTurn(2, 'm-typed', NOTICE),
    ]);
    await vi.waitFor(() => expect(parent.textContent).toContain('[emdash-event kind=team-change'));
    // Give the team model time to arrive; it changes nothing for this chat.
    await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 150)));
    expect(parent.querySelector('[data-event-card]')).toBeNull();
    expect(parent.textContent).toContain('[emdash-event kind=team-change');
    const items = store.chatState.transcript.state.displayTurns.flatMap((turn) => turn.items);
    expect(items.every((item) => item.kind === 'message')).toBe(true);
  });

  it('draws a completed spawn_worker call as a card that names the worker and opens it', async () => {
    const toolItemId = `${agent.conversationId}:turn:2:tool:toolu_01Spawn`;
    const spawnTurn = (toolCallId: string, id: string): Turn =>
      ({
        id: `turn-${id}`,
        seq: 2,
        initiator: 'user',
        items: [
          { kind: 'message', id: `${id}-ask`, seq: 0, role: 'user', text: 'Start on the fix.' },
          {
            kind: 'mcp-tool-call',
            id,
            seq: 1,
            toolCallId,
            title: 'spawn_worker',
            tool: 'spawn_worker',
            server: 'emdash',
            status: 'done',
          },
        ],
        outcome: { kind: 'done' },
      }) as Turn;
    // The record the orchestrator kept for that tool use, as the team view carries it.
    wire.team.set(
      makeTeam({
        agents: [
          makeAgent({
            workers: [worker],
            toolCalls: [
              {
                toolUseId: 'toolu_01Spawn',
                conversationId: agent.conversationId,
                projectAgentId: agent.id,
                tool: 'spawn_worker',
                ok: true,
                workerId: worker.id,
                planItemId: null,
                label: worker.title,
                planStatus: null,
                itemCount: null,
                errorCode: null,
                errorMessage: null,
                createdAt: 2_000,
              },
            ],
          }),
        ],
      })
    );
    const { parent } = await openChat(agent.conversationId, [
      userTurn(1, 'm-goal', 'Please ship the retry fix.'),
      spawnTurn('toolu_01Spawn', toolItemId),
      // A call the team has no record of keeps the plain card.
      { ...spawnTurn('toolu_02Unknown', 'tool-unknown'), id: 'turn-3', seq: 3 },
    ]);

    await vi.waitFor(() =>
      expect(
        cardOf(parent, toolItemId)?.querySelector('[data-event-card-title]')?.textContent
      ).toBe('Worker created: Fix retry logic')
    );
    const card = cardOf(parent, toolItemId) as HTMLElement;
    expect(card.textContent).toContain('Investigator · Light · sonnet');
    expect(card.textContent).toContain('Find out why the retry test is flaky.');
    const button = card.querySelector<HTMLButtonElement>('[data-event-action]');
    expect(button?.textContent).toBe('Open worker');
    await act(async () => button?.click());
    expect(fixture.openAgentChat).toHaveBeenCalledTimes(1);
    expect(fixture.openAgentChat.mock.calls[0]?.[0]).toMatchObject({
      id: worker.id,
      conversationId: worker.conversationId,
    });
    expect(fixture.openTeamPanel).not.toHaveBeenCalled();

    const plain = cardOf(parent, 'tool-unknown') as HTMLElement;
    expect(plain.querySelector('[data-event-card-title]')?.textContent).toBe('Worker created');
    expect(plain.querySelector('[data-event-action]')?.textContent).toBe('Open tasks');
  });

  it('draws spawn_worker as a card as soon as the call completes, while its turn still runs', async () => {
    const first = userTurn(1, 'm-goal', 'Please ship the retry fix.');
    const { parent, store, sessionState } = await openChat(agent.conversationId, [first]);
    await vi.waitFor(() => expect(parent.textContent).toContain('Please ship the retry fix.'));
    // No worker yet, and no record of any call.
    await act(async () => wire.team.set(makeTeam({ agents: [makeAgent({ workers: [] })] })));

    // The call as claude-agent-acp reports it: one name, "<server>: <tool>".
    const toolItemId = `${agent.conversationId}:turn:2:tool:toolu_01Live`;
    const liveTurn = (status: 'running' | 'done'): Turn =>
      ({
        id: 'turn-live',
        seq: 2,
        initiator: 'user',
        items: [
          { kind: 'message', id: 'm-ask', seq: 0, role: 'user', text: 'Start on the fix.' },
          {
            kind: 'unknown-tool-call',
            id: toolItemId,
            seq: 1,
            toolCallId: 'toolu_01Live',
            title: 'emdash: spawn_worker',
            name: 'emdash: spawn_worker',
            toolKind: 'other',
            status,
          },
        ],
      }) as Turn;
    const titleOf = () =>
      cardOf(parent, toolItemId)?.querySelector('[data-event-card-title]')?.textContent;

    await act(async () => sessionState.set(sessionStateOf([first], liveTurn('running'))));
    await vi.waitFor(() => expect(parent.textContent).toContain('Start on the fix.'));
    expect(cardOf(parent, toolItemId)).toBeNull();

    // The call completes before the team view with its record has arrived: a plain card.
    await act(async () => sessionState.set(sessionStateOf([first], liveTurn('done'))));
    await vi.waitFor(() => expect(titleOf()).toBe('Worker created'));
    expect(store.chatState.transcript.state.activeTurnSnapshot?.id).toBe('turn-live');

    // The team view arrives a moment later; nothing else happens in the chat.
    await act(async () =>
      wire.team.set(
        makeTeam({
          agents: [
            makeAgent({
              workers: [worker],
              toolCalls: [
                {
                  toolUseId: 'toolu_01Live',
                  conversationId: agent.conversationId,
                  projectAgentId: agent.id,
                  tool: 'spawn_worker',
                  ok: true,
                  workerId: worker.id,
                  planItemId: null,
                  label: worker.title,
                  planStatus: null,
                  itemCount: null,
                  errorCode: null,
                  errorMessage: null,
                  createdAt: 2_000,
                },
              ],
            }),
          ],
        })
      )
    );
    await vi.waitFor(() => expect(titleOf()).toBe('Worker created: Fix retry logic'));
    const card = cardOf(parent, toolItemId) as HTMLElement;
    expect(card.textContent).toContain('Investigator · Light · sonnet');
    expect(card.textContent).toContain('Find out why the retry test is flaky.');
    expect(card.querySelector('[data-event-action]')?.textContent).toBe('Open worker');
    // One row under the call's id, and the turn is still the live one.
    expect(parent.querySelectorAll(`[data-event-card="${toolItemId}"]`)).toHaveLength(1);
    expect(parent.textContent).not.toContain('emdash: spawn_worker');
    expect(store.chatState.transcript.state.activeTurnSnapshot?.id).toBe('turn-live');
    expect(store.chatState.transcript.state.activeTurnSnapshot?.outcome).toBeUndefined();
  });
});
