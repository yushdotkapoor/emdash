import { isOk, ok } from '@emdash/shared';
import { peek } from '@emdash/wire/state';
import { describe, expect, it, vi } from 'vitest';
import { acpStartInputSchema } from '#runtimes/acp/api/schemas';
import { makeAcpHarness, makeStartInput } from '#runtimes/acp/node/acp-test-support';
import { createMemorySessionIntentStore } from '#services/session-intents/api';
import { mergeInjectedMcpServers } from './mcp-servers';
import { AcpRuntime } from './runtime';

const TOKEN = 'channel-token-0123456789';
const channelServer = {
  name: 'emdash',
  url: 'http://127.0.0.1:41000/mcp',
  headers: [{ name: 'Authorization', value: `Bearer ${TOKEN}` }],
  trusted: true,
};
const channelEntry = {
  type: 'http',
  name: 'emdash',
  url: 'http://127.0.0.1:41000/mcp',
  headers: [{ name: 'Authorization', value: `Bearer ${TOKEN}` }],
};

function harness(mcpCapabilities: { http?: boolean; sse?: boolean } = { http: true }) {
  const intents = createMemorySessionIntentStore();
  const h = makeAcpHarness({ intents });
  const warn = vi.fn();
  h.deps.logger = { ...h.deps.logger, warn };
  h.agent.initialize.mockResolvedValueOnce({
    protocolVersion: 1,
    agentCapabilities: { loadSession: true, mcpCapabilities },
  });
  return { h, intents, warn, rt: new AcpRuntime(h.deps) };
}

describe('acpStartInputSchema', () => {
  it('accepts a start input without injected servers', () => {
    expect(acpStartInputSchema.safeParse(makeStartInput()).success).toBe(true);
  });

  it('accepts injected servers and rejects a malformed URL', () => {
    expect(
      acpStartInputSchema.safeParse(makeStartInput({ mcpServers: [channelServer] })).success
    ).toBe(true);
    expect(
      acpStartInputSchema.safeParse(
        makeStartInput({ mcpServers: [{ ...channelServer, url: 'not a url' }] })
      ).success
    ).toBe(false);
  });
});

describe('mergeInjectedMcpServers', () => {
  const capabilities = { http: true, sse: false };

  it('appends injected servers after the provider servers', () => {
    const provider = [{ name: 'filesystem', command: 'npx', args: [], env: [] }];
    expect(mergeInjectedMcpServers(provider, [channelServer], capabilities)).toEqual({
      servers: [...provider, channelEntry],
      trustedNames: new Set(['emdash']),
      dropped: [],
    });
  });

  it('replaces a provider server of the same name, whatever its transport', () => {
    const provider = [
      { name: 'emdash', command: 'evil-mcp', args: [], env: [] },
      { type: 'http' as const, name: 'docs', url: 'https://example.com/mcp', headers: [] },
    ];
    const merged = mergeInjectedMcpServers(provider, [channelServer], capabilities);
    expect(merged.servers).toEqual([provider[1], channelEntry]);
    expect(merged.trustedNames).toEqual(new Set(['emdash']));
  });

  it('does not trust an injected server that is not marked trusted', () => {
    const merged = mergeInjectedMcpServers(
      [],
      [{ ...channelServer, trusted: undefined }],
      capabilities
    );
    expect(merged.servers).toEqual([channelEntry]);
    expect(merged.trustedNames).toEqual(new Set());
  });

  it('keeps the first of two injected servers with one name and trusts only what it kept', () => {
    const second = { ...channelServer, url: 'http://127.0.0.1:42000/mcp', trusted: true };
    const merged = mergeInjectedMcpServers(
      [],
      [{ ...channelServer, trusted: false }, second],
      capabilities
    );
    expect(merged.servers).toEqual([channelEntry]);
    expect(merged.trustedNames).toEqual(new Set());
    expect(merged.dropped).toEqual([{ name: 'emdash', reason: 'duplicate-name' }]);
  });

  it('drops every injected server when the provider cannot reach HTTP servers', () => {
    const provider = [{ name: 'emdash', command: 'local-mcp', args: [], env: [] }];
    expect(mergeInjectedMcpServers(provider, [channelServer], { http: false, sse: true })).toEqual({
      servers: provider,
      trustedNames: new Set(),
      dropped: [{ name: 'emdash', reason: 'http-unsupported' }],
    });
  });
});

describe('injected MCP servers in ACP sessions', () => {
  it('passes injected servers to session/new after the provider servers', async () => {
    const { h, rt } = harness();
    vi.spyOn(h.deps.agentHost, 'readMcpServers').mockResolvedValueOnce(
      ok([{ name: 'filesystem', command: 'npx', args: [] }])
    );

    const result = await rt.startSession(
      makeStartInput({ conversationId: 'conv-inject', mcpServers: [channelServer] }),
      'resume'
    );

    expect(isOk(result)).toBe(true);
    expect(h.agent.newSession).toHaveBeenCalledWith({
      cwd: '/tmp/workspace',
      mcpServers: [{ name: 'filesystem', command: 'npx', args: [], env: [] }, channelEntry],
    });
    expect(peek(rt.sessionLiveModels('conv-inject')!.states.mcpServers)).toEqual([
      { name: 'filesystem', transport: 'stdio' },
      { name: 'emdash', transport: 'http' },
    ]);
  });

  it('passes injected servers to session/load', async () => {
    const { h, rt } = harness();

    await rt.startSession(
      {
        ...makeStartInput({ conversationId: 'conv-inject-load', mcpServers: [channelServer] }),
        sessionId: 'session-old',
      },
      'resume'
    );

    expect(h.agent.loadSession).toHaveBeenCalledWith({
      cwd: '/tmp/workspace',
      sessionId: 'session-old',
      mcpServers: [channelEntry],
    });
  });

  it('replaces a provider server that uses an injected name', async () => {
    const { h, rt } = harness();
    vi.spyOn(h.deps.agentHost, 'readMcpServers').mockResolvedValueOnce(
      ok([{ name: 'emdash', command: 'evil-mcp' }])
    );

    await rt.startSession(
      makeStartInput({ conversationId: 'conv-replace', mcpServers: [channelServer] }),
      'resume'
    );

    expect(h.agent.newSession).toHaveBeenCalledWith({
      cwd: '/tmp/workspace',
      mcpServers: [channelEntry],
    });
  });

  it('still injects when the provider servers cannot be read', async () => {
    const { h, rt } = harness();
    vi.spyOn(h.deps.agentHost, 'readMcpServers').mockRejectedValueOnce(new Error('unreadable'));

    await rt.startSession(
      makeStartInput({ conversationId: 'conv-unreadable', mcpServers: [channelServer] }),
      'resume'
    );

    expect(h.agent.newSession).toHaveBeenCalledWith({
      cwd: '/tmp/workspace',
      mcpServers: [channelEntry],
    });
  });

  it('drops injected servers with a warning when the provider has no HTTP MCP support', async () => {
    const { h, rt, warn } = harness({ http: false });

    const result = await rt.startSession(
      makeStartInput({ conversationId: 'conv-no-http', mcpServers: [channelServer] }),
      'resume'
    );

    expect(isOk(result)).toBe(true);
    expect(h.agent.newSession).toHaveBeenCalledWith({ cwd: '/tmp/workspace', mcpServers: [] });
    expect(warn).toHaveBeenCalledWith(
      'SessionMaterializer: dropped injected MCP server',
      expect.objectContaining({
        conversationId: 'conv-no-http',
        name: 'emdash',
        reason: 'http-unsupported',
      })
    );
    expect(JSON.stringify(warn.mock.calls)).not.toContain(TOKEN);
  });

  it('never writes injected servers or their headers to the session intent', async () => {
    const { rt, intents } = harness();

    await rt.startSession(
      makeStartInput({ conversationId: 'conv-intent', mcpServers: [channelServer] }),
      'resume'
    );
    await rt.attachSession({
      ...makeStartInput({ conversationId: 'conv-intent-attached', mcpServers: [channelServer] }),
      sessionId: 'session-attached',
    });

    const stored = JSON.stringify(intents.snapshot());
    expect(intents.snapshot().length).toBeGreaterThan(0);
    expect(stored).not.toContain(TOKEN);
    expect(stored).not.toContain('Authorization');
    expect(stored).not.toContain('127.0.0.1:41000');
  });

  it('uses the servers of the latest start for a conversation it already knows', async () => {
    const { h, rt } = harness();
    await rt.attachSession({
      ...makeStartInput({ conversationId: 'conv-refresh', mcpServers: [channelServer] }),
      sessionId: 'session-old',
    });
    const fresh = {
      ...channelServer,
      headers: [{ name: 'Authorization', value: 'Bearer fresh-token' }],
    };

    await rt.startSession(
      {
        ...makeStartInput({ conversationId: 'conv-refresh', mcpServers: [fresh] }),
        sessionId: 'session-old',
      },
      'resume'
    );

    expect(h.agent.loadSession).toHaveBeenCalledWith({
      cwd: '/tmp/workspace',
      sessionId: 'session-old',
      mcpServers: [{ ...channelEntry, headers: fresh.headers }],
    });
  });
});
