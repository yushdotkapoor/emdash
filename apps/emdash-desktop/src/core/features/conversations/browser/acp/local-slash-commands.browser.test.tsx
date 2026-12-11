import * as chatUi from '@emdash/chat-ui';
import '@emdash/chat-ui/style.css';
import { ok } from '@emdash/shared';
import '@emdash/ui/style.css';
import { runInAction } from 'mobx';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { installChatUiRuntime } from '@core/features/conversations/api/browser/chat/chat-ui-runtime';
import {
  localSlashCommands,
  type LocalSlashCommandContext,
} from '@core/features/conversations/api/browser/local-slash-commands';
import { AcpChatPanel } from './acp-chat-panel';
import { AcpChatStore } from './acp-chat-store';
import type { AcpLiveSession } from './acp-live-session';

// The real chat panel, composer, slash menu and store submission path. Only the live session
// boundary and the surrounding task, project and pane context are stubbed.
const fixture = vi.hoisted(() => ({
  context: undefined as unknown,
  store: undefined as unknown,
  prompts: [] as Array<{ id: string; title: string; prompt: string }>,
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
      conversations: new Map([
        ['conversation-1', { seen: true, data: { providerId: 'claude', options: {} } }],
      ]),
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
      resolvedTabs: [{ isActive: true, kind: 'acp-chat', resource: { store: fixture.store } }],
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
  useConnectedIssueProviders: () => ({ connectedProviders: [], isProviderUsable: () => false }),
}));
vi.mock('@core/features/integrations/contributions/browser/integration-icon', () => ({
  IntegrationIcon: () => null,
}));
vi.mock('@core/features/library/api/browser/prompts/use-prompt-library', () => ({
  usePromptLibrary: () => ({ value: fixture.prompts }),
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
vi.mock('@core/features/dictation/browser/use-dictation-status', () => ({
  useDictationStatus: () => undefined,
}));
vi.mock('@core/features/project-agent/api/browser/use-project-agent-team', () => ({
  useProjectAgentTeam: () => undefined,
}));
vi.mock('./transcript-file-commands', () => ({
  createTranscriptFileCommands: () => ({}),
}));

beforeAll(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
});

type Harness = {
  store: AcpChatStore;
  sendPrompt: ReturnType<typeof vi.fn<AcpLiveSession['sendPrompt']>>;
  parent: HTMLElement;
};

const cleanup: Array<() => void | Promise<void>> = [];

/** Mounts the chat panel on a conversation whose provider reported `providerCommands`. */
async function mount(providerCommands: Array<{ name: string; description: string }>) {
  await page.viewport(1100, 800);
  installChatUiRuntime(chatUi);
  const context = chatUi.createChatContext();
  fixture.context = context;
  const sendPrompt = vi.fn<AcpLiveSession['sendPrompt']>(async () => ok({ queued: false }));
  const store = new AcpChatStore('conversation-1', 'project-1', 'task-1');
  fixture.store = store;
  runInAction(() => {
    store.historyLoading = false;
    store.session = {
      usable: true,
      sessionState: {
        current: () => ({ canSubmit: true, pendingPermissions: [], queuedPrompts: [] }),
      },
      config: { current: () => ({ availableCommands: providerCommands }) },
      usage: { current: () => null },
      mcpServers: { current: () => [] },
      sendPrompt,
      dispose: () => {},
    } as unknown as AcpLiveSession;
  });
  const parent = document.createElement('div');
  parent.style.cssText = 'width:1000px;height:700px;position:relative;font-family:system-ui';
  parent.className = 'emlight';
  document.body.append(parent);
  const root: Root = createRoot(parent);
  await act(async () => root.render(<AcpChatPanel />));
  cleanup.push(async () => {
    await act(async () => root.unmount());
    store.dispose();
    context.dispose();
    parent.remove();
  });
  return { store, sendPrompt, parent } satisfies Harness;
}

const type = (store: AcpChatStore, keys: string) =>
  act(async () => {
    store.composerModel.focus();
    await userEvent.keyboard(keys);
  });
const send = () => act(async () => page.getByRole('button', { name: 'Send message' }).click());
const optionLabels = () =>
  [...document.querySelectorAll('[role="listbox"] [role="option"]')].map(
    (option) => option.textContent ?? ''
  );
const sectionTitles = () =>
  [...document.querySelectorAll('[role="listbox"] [role="presentation"]')].map(
    (header) => header.textContent ?? ''
  );
/** Lets a wrongly started submission reach the session stub before asserting it did not. */
const settle = () => act(async () => new Promise<void>((resolve) => setTimeout(resolve, 50)));

const providerCommands = [
  { name: 'compact', description: 'Compact the conversation' },
  { name: 'usage', description: 'The provider’s own usage command' },
];

let run: ReturnType<typeof vi.fn<(ctx: LocalSlashCommandContext) => void>>;

beforeEach(() => {
  fixture.prompts = [];
  run = vi.fn<(ctx: LocalSlashCommandContext) => void>();
  cleanup.push(
    localSlashCommands.register({
      name: 'usage',
      description: 'Show usage for this provider',
      available: () => true,
      run,
    }),
    localSlashCommands.register({
      name: 'team',
      description: 'Open the team',
      available: () => false,
      run: () => {},
    })
  );
});

afterEach(async () => {
  for (const undo of cleanup.splice(0).reverse()) await undo();
});

describe('emdash slash commands in the chat composer', () => {
  it('lists available local commands in an Emdash section ahead of the provider’s', async () => {
    fixture.prompts = [{ id: 'p1', title: 'Usage report', prompt: 'Write a usage report' }];
    const { store } = await mount(providerCommands);
    await type(store, '/');
    await expect.element(page.getByRole('option', { name: /\/compact/ })).toBeVisible();
    expect(sectionTitles()).toEqual(['Emdash', 'Commands', 'Prompts']);
    // The local `/usage` replaces the provider's command of the same name; `/team` is not
    // available in this chat.
    expect(optionLabels().filter((label) => label.includes('/usage'))).toEqual([
      '/usageShow usage for this provider',
    ]);
    expect(optionLabels().some((label) => label.includes('/team'))).toBe(false);
    expect(optionLabels()[0]).toContain('/usage');

    // The typed query filters the Emdash section like the others.
    await type(store, 'comp');
    await vi.waitFor(() => expect(sectionTitles()).toEqual(['Commands']));
    expect(optionLabels()).toHaveLength(1);
    await type(store, '{Backspace}{Backspace}{Backspace}{Backspace}usa');
    await vi.waitFor(() => expect(sectionTitles()).toEqual(['Emdash', 'Prompts']));
  });

  it('runs a picked local command in the renderer and sends nothing', async () => {
    const { store, sendPrompt } = await mount(providerCommands);
    await type(store, '/usa');
    const item = page.getByRole('option', { name: /\/usage/ });
    await expect.element(item).toBeVisible();
    await act(async () => item.click());
    expect(run).toHaveBeenCalledExactlyOnceWith({
      conversationId: 'conversation-1',
      taskId: 'task-1',
      projectId: 'project-1',
      providerId: 'claude',
    });
    expect(store.draftText.trim()).toBe('');
    await settle();
    expect(sendPrompt).not.toHaveBeenCalled();
  });

  it('runs a submitted local command, clears the composer and sends nothing', async () => {
    const { store, sendPrompt, parent } = await mount(providerCommands);
    await act(async () => store.setDraftText('/usage  '));
    await send();
    expect(run).toHaveBeenCalledOnce();
    expect(store.draftText).toBe('');
    await settle();
    expect(sendPrompt).not.toHaveBeenCalled();
    expect(parent.textContent).not.toContain('Unknown command');

    // Typed and submitted with the keyboard: the menu's highlighted entry is the command.
    await type(store, '/usage{Enter}');
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2));
    expect(store.draftText.trim()).toBe('');
    await settle();
    expect(sendPrompt).not.toHaveBeenCalled();
  });

  it('holds back an unknown command with a hint that clears on the next edit', async () => {
    const { store, sendPrompt } = await mount(providerCommands);
    await act(async () => store.setDraftText('/nope'));
    await send();
    const hint = page.getByText(
      'Unknown command /nope. Press Enter again to send it as a message.',
      {
        exact: true,
      }
    );
    await expect.element(hint).toBeVisible();
    expect(store.draftText).toBe('/nope');
    await settle();
    expect(sendPrompt).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();

    await type(store, '!');
    await expect.element(hint).not.toBeInTheDocument();
    expect(store.draftText).toBe('/nope!');
  });

  it('sends an unknown command as a message when it is submitted a second time', async () => {
    const { store, sendPrompt } = await mount(providerCommands);
    await act(async () => store.setDraftText('/tmp'));
    await send();
    await settle();
    expect(sendPrompt).not.toHaveBeenCalled();

    await send();
    await vi.waitFor(() =>
      expect(sendPrompt.mock.calls.map((call) => call[0].text)).toContain('/tmp')
    );
  });

  it('still sends provider commands, paths and ordinary messages', async () => {
    const { store, sendPrompt, parent } = await mount(providerCommands);
    const sent = () => sendPrompt.mock.calls.map((call) => call[0].text);
    for (const text of [
      '/compact now',
      '/Users/me/file.ts is broken',
      '/tmp/x',
      '/login page crashes on submit',
      'hello',
    ]) {
      await act(async () => store.setDraftText(text));
      await send();
      await vi.waitFor(() => expect(sent()).toContain(text));
      expect(store.draftText).toBe('');
    }
    expect(sendPrompt).toHaveBeenCalledTimes(5);
    expect(parent.textContent).not.toContain('Unknown command');
    expect(run).not.toHaveBeenCalled();
  });

  it('does not hold anything back before the provider has reported its commands', async () => {
    const { store, sendPrompt, parent } = await mount([]);
    await act(async () => store.setDraftText('/nope'));
    await send();
    await vi.waitFor(() => expect(sendPrompt).toHaveBeenCalledOnce());
    expect(sendPrompt.mock.calls[0]?.[0].text).toBe('/nope');
    expect(parent.textContent).not.toContain('Unknown command');
  });
});
