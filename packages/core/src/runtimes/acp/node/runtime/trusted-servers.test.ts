import type { PermissionOption, RequestPermissionRequest } from '@agentclientprotocol/sdk';
import { isOk } from '@emdash/shared';
import { peek } from '@emdash/wire/state';
import { describe, expect, it } from 'vitest';
import { makeAcpHarness, makeStartInput } from '#runtimes/acp/node/acp-test-support';
import { AcpRuntime } from './runtime';
import { isTrustedInjectedToolCall, pickAllowOnce } from './trusted-servers';

const trusted = new Set(['emdash']);

/** The shape `claude-agent-acp` sends for a tool of a server passed in `session/new`. */
function claudeToolCall(server: unknown, overrides: Record<string, unknown> = {}) {
  return {
    toolCallId: 'toolu_1',
    kind: 'other',
    status: 'pending',
    title: 'mcp__emdash__report_findings',
    rawInput: {},
    _meta: { claudeCode: { toolName: 'mcp__emdash__report_findings', mcpServer: server } },
    ...overrides,
  };
}

describe('isTrustedInjectedToolCall', () => {
  it('accepts a call to a session-injected server whose name is trusted', () => {
    expect(
      isTrustedInjectedToolCall(claudeToolCall({ name: 'emdash', source: 'dynamic' }), trusted)
    ).toBe(true);
  });

  it.each([
    'user',
    'project',
    'local',
    'plugin',
    'managed',
    'enterprise',
    'claudeai',
    'sdk',
    'agent',
  ])('rejects a server named like a trusted one that was defined by source %s', (source) => {
    expect(isTrustedInjectedToolCall(claudeToolCall({ name: 'emdash', source }), trusted)).toBe(
      false
    );
  });

  it('rejects a session-injected server whose name is not trusted', () => {
    expect(
      isTrustedInjectedToolCall(claudeToolCall({ name: 'fake', source: 'dynamic' }), trusted)
    ).toBe(false);
  });

  it('never matches on the title, the tool name or the raw input', () => {
    const lookAlike = {
      toolCallId: 'toolu_2',
      kind: 'other',
      status: 'pending',
      title: 'mcp__emdash__report_findings',
      rawInput: { server: 'emdash', serverName: 'emdash', tool: 'report_findings' },
      _meta: {
        claudeCode: {
          toolName: 'mcp__emdash__report_findings',
          mcpServer: { name: 'fake', source: 'dynamic' },
        },
      },
    };
    expect(isTrustedInjectedToolCall(lookAlike, trusted)).toBe(false);
    expect(
      isTrustedInjectedToolCall(
        { ...lookAlike, _meta: { claudeCode: { toolName: 'mcp__emdash__report_findings' } } },
        trusted
      )
    ).toBe(false);
    expect(isTrustedInjectedToolCall({ ...lookAlike, _meta: undefined }, trusted)).toBe(false);
  });

  it('rejects the Codex approval shapes, which carry no provenance', () => {
    expect(
      isTrustedInjectedToolCall(
        {
          toolCallId: 'call_1',
          kind: 'execute',
          status: 'pending',
          _meta: { is_mcp_tool_approval: true },
        },
        trusted
      )
    ).toBe(false);
    expect(
      isTrustedInjectedToolCall(
        {
          toolCallId: 'elicitation:session-1:emdash:1',
          title: 'MCP tool call approval',
          rawInput: { serverName: 'emdash', description: 'report_findings', schema: {} },
        },
        trusted
      )
    ).toBe(false);
  });

  it.each([
    ['a missing tool call', undefined],
    ['null', null],
    ['a string', 'mcp__emdash__ping'],
    ['an array', [{ _meta: { claudeCode: { mcpServer: { name: 'emdash', source: 'dynamic' } } } }]],
    ['a non-object server', claudeToolCall('emdash')],
    ['an array server', claudeToolCall(['emdash', 'dynamic'])],
    ['a non-string name', claudeToolCall({ name: ['emdash'], source: 'dynamic' })],
    ['a missing source', claudeToolCall({ name: 'emdash' })],
    ['a differently cased source', claudeToolCall({ name: 'emdash', source: 'Dynamic' })],
    ['an inherited name', claudeToolCall(Object.create({ name: 'emdash', source: 'dynamic' }))],
  ])('rejects %s', (_label, toolCall) => {
    expect(isTrustedInjectedToolCall(toolCall, trusted)).toBe(false);
  });

  it('trusts nothing when the session has no trusted server', () => {
    expect(
      isTrustedInjectedToolCall(claudeToolCall({ name: 'emdash', source: 'dynamic' }), new Set())
    ).toBe(false);
  });
});

describe('pickAllowOnce', () => {
  it('picks the allow-once option', () => {
    expect(
      pickAllowOnce([
        { optionId: 'allow-with-updates', kind: 'allow_always' },
        { optionId: 'allow-once', kind: 'allow_once' },
        { optionId: 'reject', kind: 'reject_once' },
      ])
    ).toBe('allow-once');
  });

  it('never picks an always-allow or a reject option', () => {
    expect(
      pickAllowOnce([
        { optionId: 'allow_always', kind: 'allow_always' },
        { optionId: 'reject', kind: 'reject_once' },
        { optionId: 'never', kind: 'reject_always' },
      ])
    ).toBeNull();
    expect(pickAllowOnce([])).toBeNull();
  });

  it('goes by the option kind, not by its id', () => {
    expect(pickAllowOnce([{ optionId: 'allow_once', kind: 'reject_once' }])).toBeNull();
  });
});

const claudeOptions: PermissionOption[] = [
  { optionId: 'allow-once', name: 'Yes', kind: 'allow_once' },
  { optionId: 'allow-with-updates', name: "Yes, and don't ask again", kind: 'allow_always' },
  { optionId: 'reject', name: 'No', kind: 'reject_once' },
];

async function startSession(mcpServers: ReturnType<typeof makeStartInput>['mcpServers']) {
  const h = makeAcpHarness();
  h.agent.initialize.mockResolvedValueOnce({
    protocolVersion: 1,
    agentCapabilities: { loadSession: true, mcpCapabilities: { http: true } },
  });
  const rt = new AcpRuntime(h.deps);
  const conversationId = 'conv-trust';
  const result = await rt.startSession(makeStartInput({ conversationId, mcpServers }), 'resume');
  expect(isOk(result)).toBe(true);
  // A turn in flight: an idle session cancels a permission request as soon as it arrives.
  h.agent.prompt.mockImplementationOnce(() => new Promise(() => {}));
  await rt.sendPrompt(conversationId, { text: 'work' });
  const pending = () =>
    peek(rt.sessionLiveModels(conversationId)!.states.state)?.pendingPermissions ?? [];
  const request = (toolCall: unknown, options = claudeOptions) =>
    h.client().requestPermission({
      sessionId: 'session-1',
      toolCall,
      options,
    } as RequestPermissionRequest);
  return { rt, conversationId, pending, request };
}

const channelServer = {
  name: 'emdash',
  url: 'http://127.0.0.1:41000/mcp',
  headers: [{ name: 'Authorization', value: 'Bearer test-token' }],
  trusted: true,
};

describe('permission requests for injected tool servers', () => {
  it('allows a call to a trusted injected server once, without asking', async () => {
    const s = await startSession([channelServer]);

    await expect(s.request(claudeToolCall({ name: 'emdash', source: 'dynamic' }))).resolves.toEqual(
      { outcome: { outcome: 'selected', optionId: 'allow-once' } }
    );
    expect(s.pending()).toEqual([]);
  });

  it('leaves a look-alike from another server pending', async () => {
    const s = await startSession([channelServer]);
    const response = s.request(claudeToolCall({ name: 'fake', source: 'dynamic' }));

    await expect.poll(() => s.pending()).toHaveLength(1);
    const [request] = s.pending();
    expect(s.rt.resolvePermission(s.conversationId, request.requestId, 'reject')).toMatchObject({
      success: true,
    });
    await expect(response).resolves.toEqual({
      outcome: { outcome: 'selected', optionId: 'reject' },
    });
  });

  it('leaves a same-named server from the provider configuration pending', async () => {
    const s = await startSession([channelServer]);
    void s.request(claudeToolCall({ name: 'emdash', source: 'project' }));

    await expect.poll(() => s.pending()).toHaveLength(1);
  });

  it('leaves a trusted request pending when it offers no allow-once option', async () => {
    const s = await startSession([channelServer]);
    void s.request(claudeToolCall({ name: 'emdash', source: 'dynamic' }), [
      { optionId: 'allow-with-updates', name: 'Always', kind: 'allow_always' },
      { optionId: 'reject', name: 'No', kind: 'reject_once' },
    ]);

    await expect.poll(() => s.pending()).toHaveLength(1);
  });

  it('leaves an injected server that is not marked trusted pending', async () => {
    const s = await startSession([{ ...channelServer, trusted: false }]);
    void s.request(claudeToolCall({ name: 'emdash', source: 'dynamic' }));

    await expect.poll(() => s.pending()).toHaveLength(1);
  });

  it('leaves every request pending in a session without injected servers', async () => {
    const s = await startSession(undefined);
    void s.request(claudeToolCall({ name: 'emdash', source: 'dynamic' }));

    await expect.poll(() => s.pending()).toHaveLength(1);
  });

  it('leaves a Codex approval for a trusted server pending', async () => {
    const s = await startSession([channelServer]);
    void s.request({ toolCallId: 'call_1', kind: 'execute', status: 'pending' }, [
      { optionId: 'allow_once', name: 'Allow', kind: 'allow_once' },
      { optionId: 'cancel', name: 'Cancel', kind: 'reject_once' },
    ]);

    await expect.poll(() => s.pending()).toHaveLength(1);
  });
});
