import { ok, err } from '@emdash/shared';
import type { Logger } from '@emdash/shared/logger';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { providerSwitchHooks } from '@core/features/conversations/api/node/provider-switch';
import type { ConversationsHostRuntimesClient } from '../api/runtime-adapter';
import {
  CONTINUE_TEXT,
  exportedTurns,
  HANDOFF_OUTPUT_LIMIT,
  handoffMarkdown,
  switchConversationProvider,
  type SwitchProviderDeps,
} from './switch-provider';

const turn = (seq: number, items: unknown[], extra: Record<string, unknown> = {}) => ({
  id: `t${seq}`,
  seq,
  initiator: 'user',
  items,
  outcome: { kind: 'done' },
  ...extra,
});
const message = (seq: number, role: 'user' | 'assistant', text: string) => ({
  kind: 'message',
  id: `m${seq}`,
  seq,
  role,
  text,
});
const exported = (committed: unknown[], active: unknown = null) =>
  JSON.stringify({ meta: { exportedAt: '2026-12-08T10:00:00.000Z' }, committed, active });
const copiedAt = new Date('2026-12-08T10:00:00.000Z');
const markdownOf = (json: string, info: { fromProvider: string; title: string }) => {
  const turns = exportedTurns(json, 'old-chat');
  if (!turns.success) throw new Error(turns.error.message);
  return handoffMarkdown(turns.data, { ...info, copiedAt });
};

describe('handoffMarkdown', () => {
  it('keeps messages whole, leaves out reasoning and cuts long tool output', () => {
    const longOutput = 'x'.repeat(HANDOFF_OUTPUT_LIMIT + 50);
    const markdown = markdownOf(
      exported([
        turn(0, [
          message(0, 'user', 'Fix the build'),
          {
            kind: 'thinking',
            id: 'th',
            seq: 1,
            segmentId: 's',
            text: 'SECRET PLAN',
            status: 'done',
            startedAt: 0,
          },
          {
            kind: 'execute-tool-call',
            id: 'c1',
            seq: 2,
            toolCallId: 'c1',
            title: 'Run tests',
            status: 'error',
            command: 'pnpm test',
            outputText: longOutput,
          },
          message(3, 'assistant', 'The tests fail in parser.ts.'),
        ]),
      ]),
      { fromProvider: 'claude', title: 'Build fix' }
    );
    expect(markdown).toContain('# Chat handoff: Build fix');
    expect(markdown).toContain('a Claude chat');
    expect(markdown).toContain('**User:**\n\nFix the build');
    expect(markdown).toContain('**Assistant:**\n\nThe tests fail in parser.ts.');
    expect(markdown).not.toContain('SECRET PLAN');
    expect(markdown).toContain('- Tool: Run tests (failed)');
    expect(markdown).toContain('Command: pnpm test');
    expect(markdown).toContain('(50 more characters cut)');
    expect(markdown).not.toContain('x'.repeat(HANDOFF_OUTPUT_LIMIT + 1));
  });

  it('lists the calls inside a tool group and fences output that holds backticks', () => {
    const markdown = markdownOf(
      exported([
        turn(0, [
          {
            kind: 'tool-group',
            id: 'g',
            seq: 0,
            label: 'Read 2 files',
            groupKind: 'read-batch',
            status: 'done',
            children: [
              {
                kind: 'create-file-tool-call',
                id: 'c',
                seq: 0,
                toolCallId: 'c',
                title: 'Write notes',
                status: 'done',
                path: '/w/notes.md',
                content: 'before\n```\ncode\n```\nafter',
              },
            ],
          },
        ]),
      ]),
      { fromProvider: 'codex', title: 'Notes' }
    );
    expect(markdown).toContain('- Read 2 files');
    expect(markdown).toContain('  - Tool: Write notes');
    expect(markdown).toContain('    File: /w/notes.md');
    expect(markdown).toContain('    ````');
  });

  it('marks a turn that was still running', () => {
    const markdown = markdownOf(
      exported([], turn(0, [message(0, 'user', 'Keep going')], { outcome: undefined })),
      { fromProvider: 'claude', title: 'T' }
    );
    expect(markdown).toContain('_This turn was still running when the chat was moved._');
  });
});

describe('exportedTurns', () => {
  it('refuses history it cannot read', () => {
    expect(exportedTurns('not json', 'c').success).toBe(false);
    expect(exportedTurns('{"committed": 3}', 'c').success).toBe(false);
  });

  it('puts the chat id in front of every id, however deep', () => {
    const result = exportedTurns(
      exported([
        turn(0, [
          {
            kind: 'tool-group',
            id: 'g',
            seq: 0,
            label: 'Read',
            groupKind: 'read-batch',
            status: 'done',
            children: [
              {
                kind: 'read-tool-call',
                id: 'r',
                seq: 0,
                toolCallId: 'r',
                title: 'Read',
                status: 'done',
              },
            ],
          },
        ]),
      ]),
      'old-chat'
    );
    expect(result.success).toBe(true);
    if (!result.success) return;
    const [first] = result.data;
    expect(first?.id).toBe('old-chat:t0');
    const group = first?.items[0];
    expect(group).toMatchObject({
      id: 'old-chat:g',
      children: [{ id: 'old-chat:r', toolCallId: 'r' }],
    });
  });
});

const home = { root: { kind: 'posix' as const }, segments: ['home', 'me'] };

function fakeRuntime(options: { existingDirectory?: boolean; earlier?: string } = {}) {
  const written: { path: unknown; content: string }[] = [];
  const directories: unknown[] = [];
  const runtime = {
    acp: {
      attach: vi.fn(async () => ok({})),
      exportAcpTranscript: vi.fn(async () =>
        ok({ transcript: exported([turn(0, [message(0, 'user', 'Hello')])]) })
      ),
      terminate: vi.fn(async () => ok(undefined)),
    },
    files: {
      getHomeDir: vi.fn(async () => ({ path: home })),
      fs: {
        createDirectory: vi.fn(async ({ path }: { path: unknown }) => {
          directories.push(path);
          return options.existingDirectory
            ? err({ type: 'already-exists' as const, path: '' })
            : ok(undefined);
        }),
        createFile: vi.fn(async () => ok(undefined)),
        readText: vi.fn(async ({ path }: { path: { segments: string[] } }) =>
          options.earlier !== undefined && path.segments.at(-1) === 'old-chat.turns.json'
            ? ok({ content: options.earlier, truncated: false })
            : err({ type: 'not-found' as const, path: '' })
        ),
        writeFile: vi.fn(async ({ path, content }: { path: unknown; content: string }) => {
          written.push({ path, content });
          return ok(undefined);
        }),
      },
    },
  };
  return {
    runtime,
    written,
    directories,
    client: runtime as unknown as ConversationsHostRuntimesClient,
  };
}

const logger = {
  warn: vi.fn(),
  info: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
} as unknown as Logger;

function deps(
  client: ConversationsHostRuntimesClient,
  overrides: Partial<SwitchProviderDeps> = {}
): SwitchProviderDeps & { created: unknown[]; removed: string[] } {
  const created: unknown[] = [];
  const removed: string[] = [];
  return {
    created,
    removed,
    conversation: async (conversationId) => ({
      conversationId,
      projectId: 'p1',
      taskId: 't1',
      provider: 'claude',
      type: 'acp',
      title: 'Build fix',
      options: { mode: 'default' },
    }),
    client: async () => ok(client),
    startInput: async (conversationId) => ({
      conversationId,
      providerId: 'claude',
      cwd: '/w',
      sessionId: null,
    }),
    createConversation: async (params) => {
      created.push(params);
      return ok({ id: params.id } as never);
    },
    removeConversation: async (conversation) => {
      removed.push(conversation.conversationId);
    },
    newId: () => 'new-chat',
    now: () => new Date('2026-12-08T10:00:00.000Z'),
    logger,
    ...overrides,
  };
}

describe('switchConversationProvider', () => {
  const undo: (() => void)[] = [];
  afterEach(() => {
    for (const fn of undo.splice(0)) fn();
  });

  it('copies the turns, starts a new chat that reads them unseen, and deletes the old chat', async () => {
    const fake = fakeRuntime();
    const d = deps(fake.client);
    const result = await switchConversationProvider(d, 'old-chat', 'codex');

    expect(result).toEqual({ success: true, data: { conversationId: 'new-chat', started: false } });
    expect(fake.directories).toEqual([
      { root: { kind: 'posix' }, segments: ['home', 'me', '.emdash'] },
      { root: { kind: 'posix' }, segments: ['home', 'me', '.emdash', 'handoffs'] },
    ]);
    const path = '/home/me/.emdash/handoffs/old-chat-2026-12-08T10-00-00-000Z.md';
    expect(fake.written).toHaveLength(2);
    expect(fake.written[0]?.content).toContain('**User:**\n\nHello');
    expect(fake.written[1]?.path).toMatchObject({
      segments: ['home', 'me', '.emdash', 'handoffs', 'new-chat.turns.json'],
    });
    const shown = JSON.parse(fake.written[1]?.content ?? '{}') as {
      turns: { id: string; items: { kind: string; title?: string }[] }[];
    };
    expect(shown.turns.map((t) => t.id)).toEqual(['old-chat:t0', 'new-chat:switch']);
    expect(shown.turns[1]?.items[0]).toMatchObject({
      kind: 'notification',
      title: 'Continued on Codex',
    });
    expect(d.created).toEqual([
      {
        id: 'new-chat',
        projectId: 'p1',
        taskId: 't1',
        provider: 'codex',
        title: 'Build fix',
        type: 'acp',
        initialQueue: [{ text: CONTINUE_TEXT, hiddenContext: expect.stringContaining(path) }],
      },
    ]);
    expect(fake.runtime.acp.terminate).toHaveBeenCalledWith({ conversationId: 'old-chat' });
    expect(d.removed).toEqual(['old-chat']);
  });

  it('brings along the turns of the chats the old chat continued', async () => {
    const earlier = JSON.stringify({
      turns: [turn(0, [message(0, 'user', 'From the first chat')], { id: 'first:t0' })],
    });
    const fake = fakeRuntime({ earlier });
    const result = await switchConversationProvider(deps(fake.client), 'old-chat', 'codex');
    expect(result.success).toBe(true);
    expect(fake.written[0]?.content).toContain('From the first chat');
    const shown = JSON.parse(fake.written[1]?.content ?? '{}') as { turns: { id: string }[] };
    expect(shown.turns.map((t) => t.id)).toEqual(['first:t0', 'old-chat:t0', 'new-chat:switch']);
  });

  it('stops when the earlier turns cannot be read, before it makes anything', async () => {
    const fake = fakeRuntime({ earlier: 'not json' });
    const d = deps(fake.client);
    const result = await switchConversationProvider(d, 'old-chat', 'codex');
    expect(result.success).toBe(false);
    expect(fake.written).toEqual([]);
    expect(d.created).toEqual([]);
    expect(d.removed).toEqual([]);
  });

  it('takes the options from the slice that owns the chat and reports a started session', async () => {
    const switched = vi.fn(async () => true);
    undo.push(
      providerSwitchHooks.register({
        prepare: async (ctx) =>
          ctx.conversationId === 'old-chat'
            ? { options: { mode: 'full-access', model: 'gpt' }, hiddenContext: 'BRIEF' }
            : null,
        switched,
      })
    );
    const fake = fakeRuntime({ existingDirectory: true });
    const d = deps(fake.client);
    const result = await switchConversationProvider(d, 'old-chat', 'codex', 'gpt-6-sol');

    expect(result).toEqual({ success: true, data: { conversationId: 'new-chat', started: true } });
    expect(d.created[0]).toMatchObject({
      // The model the user picked wins over the slice's.
      options: { mode: 'full-access', model: 'gpt-6-sol' },
      initialQueue: [{ text: CONTINUE_TEXT, hiddenContext: expect.stringContaining('BRIEF') }],
    });
    expect(switched).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: 'old-chat',
        newConversationId: 'new-chat',
        fromProvider: 'claude',
        toProvider: 'codex',
        fromOptions: { mode: 'default' },
      })
    );
  });

  it('refuses a switch it cannot make and changes nothing', async () => {
    const fake = fakeRuntime();
    const same = await switchConversationProvider(deps(fake.client), 'old-chat', 'claude');
    expect(same).toEqual({
      success: false,
      error: { message: 'The chat already runs on Claude.' },
    });
    const other = await switchConversationProvider(deps(fake.client), 'old-chat', 'pi');
    expect(other.success).toBe(false);
    const terminal = await switchConversationProvider(
      deps(fake.client, {
        conversation: async (conversationId) => ({
          conversationId,
          projectId: 'p1',
          taskId: 't1',
          provider: 'claude',
          type: 'pty',
          title: 'T',
          options: {},
        }),
      }),
      'old-chat',
      'codex'
    );
    expect(terminal).toEqual({
      success: false,
      error: { message: 'Only chat-mode chats can change provider.' },
    });
    expect(fake.runtime.acp.attach).not.toHaveBeenCalled();
    expect(fake.runtime.acp.terminate).not.toHaveBeenCalled();
  });

  it('resumes a chat whose session is not running before it copies the history', async () => {
    const fake = fakeRuntime();
    let running = false;
    const startSession = vi.fn(async () => {
      running = true;
      return ok({ sessionId: 's1' });
    });
    Object.assign(fake.runtime.acp, {
      startSession,
      exportAcpTranscript: vi.fn(async () =>
        running
          ? ok({ transcript: exported([turn(0, [message(0, 'user', 'Hello')])]) })
          : err({ type: 'conversation_not_found' })
      ),
    });
    const result = await switchConversationProvider(
      deps(fake.client, {
        startInput: async (conversationId) => ({
          conversationId,
          providerId: 'claude',
          cwd: '/w',
          sessionId: 'provider-session',
        }),
      }),
      'old-chat',
      'codex'
    );
    expect(result.success).toBe(true);
    expect(startSession).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: 'old-chat', mode: 'resume' }),
      { timeoutMs: 0 }
    );
    expect(fake.written[0]?.content).toContain('Hello');
  });

  it('keeps the old chat and its session when the new chat cannot be made', async () => {
    const fake = fakeRuntime();
    const d = deps(fake.client, {
      createConversation: async () => err({ message: 'host offline' }),
    });
    const result = await switchConversationProvider(d, 'old-chat', 'codex');
    expect(result).toEqual({
      success: false,
      error: { message: 'The new chat could not be made: host offline' },
    });
    expect(fake.runtime.acp.terminate).not.toHaveBeenCalled();
    expect(d.removed).toEqual([]);
  });
});
