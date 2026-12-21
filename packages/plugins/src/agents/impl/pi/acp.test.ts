import { PassThrough } from 'node:stream';
import type { SessionUpdate } from '@agentclientprotocol/sdk';
import { AcpTranscriptParser } from '@emdash/core/runtimes/acp/api';
import { describe, expect, it, vi } from 'vitest';
import { adapterAssets } from '../../adapter-manifest';
import { pluginRegistry } from '../../registry';
import { piAdapter } from './adapter';

const acp = () => pluginRegistry.get('pi')!.behavior.acp!;

/** The `session/update` payloads emdash receives for what pi-acp writes. */
async function receive(messages: object[], count: number): Promise<SessionUpdate[]> {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const sessionUpdate = vi.fn();
  acp().connect({ stdin, stdout }, () => ({
    sessionUpdate,
    requestPermission: async () => ({ outcome: { outcome: 'cancelled' } }),
  }));
  try {
    for (const message of messages)
      stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
    await vi.waitFor(() => expect(sessionUpdate.mock.calls.length).toBeGreaterThanOrEqual(count));
    return sessionUpdate.mock.calls.map(([params]) => params.update);
  } finally {
    stdout.end();
    stdin.end();
  }
}

const update = (value: object, sessionId = 's') => ({
  method: 'session/update',
  params: { sessionId, update: value },
});
const say = (text: string, sessionId?: string) =>
  update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }, sessionId);
const bash = (toolCallId = 'b') =>
  update({
    sessionUpdate: 'tool_call',
    toolCallId,
    title: 'ls',
    kind: 'execute',
    status: 'in_progress',
    content: [{ type: 'terminal', terminalId: toolCallId }],
    _meta: { terminal_info: { terminal_id: toolCallId, cwd: '/repo' } },
  });
const output = (data: string, status = 'in_progress', toolCallId = 'b') =>
  update({
    sessionUpdate: 'tool_call_update',
    toolCallId,
    status,
    _meta: { terminal_output: { terminal_id: toolCallId, data } },
  });

/** What the chat shows for these updates. */
function shown(updates: SessionUpdate[]) {
  const parser = new AcpTranscriptParser({ conversationId: 'c', enrich: acp().enrich });
  updates.forEach((value, at) => parser.push(value, at));
  return parser.activeTurn?.items ?? [];
}

/** The output the chat shows for the last command. */
function shownOutput(updates: SessionUpdate[]): string | undefined {
  const commands = shown(updates).filter((item) => item.kind === 'execute-tool-call');
  return commands.at(-1)?.outputText;
}

describe('pi chat mode', () => {
  it('declares ACP support and ships its adapter', () => {
    expect(pluginRegistry.get('pi')!.capabilities.acp.kind).toBe('supported');
    expect(adapterAssets).toContain(piAdapter);
  });

  it('runs the bundled adapter as Node against the resolved pi, without its npm version check', () => {
    const spawn = acp().buildSpawn({ cwd: '/repo', env: {}, cli: '/opt/pi' });
    expect(spawn.command).toBe(process.execPath);
    expect(spawn.args[0]).toContain('pi-acp');
    expect(spawn.env).toEqual({
      ELECTRON_RUN_AS_NODE: '1',
      PI_ACP_PI_COMMAND: '/opt/pi',
      PI_ACP_EXTENSION: expect.stringMatching(/(pi-session\.mjs|session-extension\.ts)$/),
      PI_SKIP_VERSION_CHECK: '1',
    });
  });

  it('shows command output, which pi-acp sends as deltas for a client-side terminal', async () => {
    const updates = await receive([bash(), output('one\n'), output('two\n', 'completed')], 3);
    expect(shownOutput(updates)).toBe('one\ntwo\n');
  });

  it('keeps the output when the final update adds none', async () => {
    const done = update({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'b',
      status: 'completed',
      _meta: { terminal_exit: { terminal_id: 'b', exit_code: 0, signal: null } },
    });
    expect(shownOutput(await receive([bash(), output('one\n'), done], 3))).toBe('one\n');
  });

  it('replaces the output once pi sends its whole truncated window instead of a delta', async () => {
    const lines = (from: number, to: number) =>
      Array.from({ length: to - from }, (_, i) => `${from + i}\n`).join('');
    const updates = await receive([bash(), output(lines(0, 1500)), output(lines(500, 2500))], 3);
    expect(shownOutput(updates)).toBe(lines(500, 2500));

    const wide = await receive([bash(), output('a'.repeat(40_000)), output('b'.repeat(50_000))], 3);
    expect(shownOutput(wide)).toBe('b'.repeat(50_000));
  });

  it('starts over when history is replayed, and keeps sessions with equal call ids apart', async () => {
    const replayed = await receive([bash(), output('one'), bash(), output('one')], 4);
    expect(shownOutput(replayed)).toBe('one');

    const other = output('other');
    other.params.sessionId = 't';
    const updates = await receive([bash(), output('one'), other], 3);
    expect(updates[2]).toMatchObject({ content: [{ content: { text: 'other' } }] });
  });

  describe('file edits', () => {
    const edit = (sessionUpdate: string, fields: object) =>
      update({ sessionUpdate, toolCallId: 'e', ...fields });
    const start = edit('tool_call', { title: 'edit', kind: 'edit', status: 'pending' });
    const running = edit('tool_call_update', { status: 'in_progress', rawInput: { path: 'a.ts' } });
    const text = [{ type: 'content', content: { type: 'text', text: 'details' } }];

    it('shows a live edit once, as its diff', async () => {
      const diff = { type: 'diff', path: 'a.ts', oldText: 'a', newText: 'b' };
      const done = edit('tool_call_update', { status: 'completed', content: [diff] });
      expect(shown(await receive([start, running], 2))).toEqual([]);
      expect(shown(await receive([start, running, done], 3))).toMatchObject([
        { kind: 'modify-file-tool-call', path: 'a.ts', status: 'done' },
      ]);
    });

    it('shows a failed edit as a failed tool', async () => {
      const failed = edit('tool_call_update', { status: 'failed', content: text });
      expect(shown(await receive([start, running, failed], 3))).toMatchObject([
        { kind: 'unknown-tool-call', name: 'edit', status: 'error' },
      ]);
    });

    it.each([
      [
        'edit',
        {
          path: 'a.ts',
          edits: [
            { oldText: 'a', newText: 'b' },
            { oldText: 'c', newText: 'd' },
          ],
        },
        { kind: 'modify-file-tool-call', oldText: 'a\nc', newText: 'b\nd' },
      ],
      [
        'write',
        { path: 'a.ts', content: 'all' },
        { kind: 'create-file-tool-call', content: 'all' },
      ],
    ])('rebuilds a replayed %s from its arguments', async (title, rawInput, expected) => {
      const status = 'completed';
      const replayed = edit('tool_call', { title, kind: 'edit', status, rawInput });
      const result = edit('tool_call_update', { status, content: text });
      expect(shown(await receive([replayed, result], 2))).toMatchObject([
        { ...expected, path: 'a.ts', status: 'done' },
      ]);
    });
  });

  it('hides the context Pi stored together with the message, in history and titles', async () => {
    const hidden =
      '<emdash-hidden-context>\nsecret <emdash-hidden-context>\n</emdash-hidden-context>';
    const user = (text: string) =>
      update({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text } });
    const title = (value: string) => update({ sessionUpdate: 'session_info_update', title: value });
    const typed = 'What is <emdash-hidden-context>\n?';
    const updates = await receive(
      [
        user(`Fix it.${hidden}`),
        user(typed),
        title('Fix it. <emdash-hidden-context> secret <emdash-hid'),
        title('Fix <div>'),
      ],
      4
    );
    expect(updates.slice(0, 2)).toMatchObject([
      { content: { text: 'Fix it.' } },
      { content: { text: typed } },
    ]);
    expect(updates.slice(2)).toMatchObject([{ title: 'Fix it.' }, { title: 'Fix <div>' }]);
  });

  it("drops only pi-acp's own startup banner", async () => {
    const banner = 'pi v1.10.0\n---\n\n## Skills\n- /skills/a\n';
    const created = {
      id: 0,
      result: { sessionId: 's', _meta: { piAcp: { startupInfo: banner } } },
    };
    const updates = await receive([created, say(banner), say('hi'), say(banner)], 2);
    expect(updates.map((value) => 'content' in value && value.content)).toEqual([
      { type: 'text', text: 'hi' },
      { type: 'text', text: banner },
    ]);
  });

  it("shows an extension's notice as a notice, not as Pi's reply", () => {
    const parser = new AcpTranscriptParser({ conversationId: 'c', enrich: acp().enrich });
    parser.push(
      {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: '\n\nExtension "x" error: boom\n\n' },
        _meta: { piAcp: { notify: { level: 'error' } } },
      },
      0
    );
    expect(parser.activeTurn).toBeNull();
    expect(parser.history.at(-1)?.items).toMatchObject([
      { kind: 'notification', title: 'Pi error', text: 'Extension "x" error: boom' },
    ]);
  });

  it("recognizes pi-acp's unknown-session error only for the requested session", () => {
    const missing = { code: -32602, message: 'Invalid params', data: 'Unknown sessionId: saved' };
    expect(acp().isSessionNotFound?.(missing, 'saved')).toBe(true);
    expect(acp().isSessionNotFound?.(missing, 'other')).toBe(false);
    expect(acp().isSessionNotFound?.({ ...missing, data: 'cwd' }, 'saved')).toBe(false);
  });
});
