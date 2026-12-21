import { createStubLogger } from '@emdash/shared/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TOOLSETS, type InjectedServer, type ToolsetId } from '../api';
import { connectAgent, validReport } from './channel-test-support';
import {
  ToolServer,
  type ToolCallResult,
  type ToolServerOptions,
  type ToolServerSession,
} from './tool-server';

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});

const TOKENS: Record<string, ToolServerSession> = {
  'worker-token': { conversationId: 'conv-worker', toolset: 'worker' },
  'manager-token': { conversationId: 'conv-manager', toolset: 'manager' },
};

async function startServer(
  handleCall = vi.fn(
    async (..._args: Parameters<ToolServerOptions['handleCall']>): Promise<ToolCallResult> => ({
      ok: true,
      value: { accepted: true, callId: 'c1' },
    })
  )
) {
  const server = new ToolServer({
    authenticate: (token) => TOKENS[token] ?? null,
    handleCall,
    logger: createStubLogger().logger,
  });
  const { port } = await server.listen(null);
  cleanup.push(() => server.close());
  const url = `http://127.0.0.1:${port}/mcp`;
  const entry = (token: string): InjectedServer => ({
    name: 'emdash',
    url,
    headers: [{ name: 'Authorization', value: `Bearer ${token}` }],
    trusted: true,
  });
  const connect = async (toolset: ToolsetId) => {
    const agent = await connectAgent(entry(`${toolset}-token`));
    cleanup.push(() => agent.close().catch(() => {}));
    return agent;
  };
  return { server, port, url, handleCall, connect };
}

const initialize = JSON.stringify({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2025-03-26',
    capabilities: {},
    clientInfo: { name: 'probe', version: '1' },
  },
});
const mcpHeaders = {
  'Content-Type': 'application/json',
  Accept: 'application/json, text/event-stream',
};

describe('ToolServer', () => {
  it('binds the loopback interface only', async () => {
    const h = await startServer();
    expect(h.server.address()).toMatchObject({
      address: '127.0.0.1',
      port: h.port,
    });
  });

  it.each([
    ['no Authorization header', {}],
    ['an unknown token', { Authorization: 'Bearer not-a-token' }],
    ['a non-bearer scheme', { Authorization: 'Basic d29ya2VyLXRva2Vu' }],
    ['a malformed bearer value', { Authorization: 'Bearer worker-token extra' }],
  ])('answers 401 with no detail for %s', async (_label, auth) => {
    const h = await startServer();
    const response = await fetch(h.url, {
      method: 'POST',
      headers: { ...mcpHeaders, ...auth },
      body: initialize,
    });
    expect(response.status).toBe(401);
    expect(await response.text()).toBe('');
    expect(h.handleCall).not.toHaveBeenCalled();
  });

  it('accepts an authenticated MCP initialize', async () => {
    const h = await startServer();
    const response = await fetch(h.url, {
      method: 'POST',
      headers: { ...mcpHeaders, Authorization: 'Bearer worker-token' },
      body: initialize,
    });
    expect(response.status).toBe(200);
  });

  it('serves only POST on its one path', async () => {
    const h = await startServer();
    const headers = { ...mcpHeaders, Authorization: 'Bearer worker-token' };
    expect((await fetch(h.url, { method: 'GET', headers })).status).toBe(405);
    expect((await fetch(h.url, { method: 'DELETE', headers })).status).toBe(405);
    const elsewhere = `http://127.0.0.1:${h.port}/other`;
    expect((await fetch(elsewhere, { method: 'POST', headers, body: initialize })).status).toBe(
      404
    );
  });

  it('refuses an oversized body', async () => {
    const h = await startServer();
    const response = await fetch(h.url, {
      method: 'POST',
      headers: { ...mcpHeaders, Authorization: 'Bearer worker-token' },
      body: JSON.stringify({ padding: 'x'.repeat(2_000_000) }),
    }).catch(() => null);
    // The server may reset the connection before the response is read.
    if (response) expect(response.status).toBe(413);
    expect(h.handleCall).not.toHaveBeenCalled();
  });

  it('lists exactly the five worker tools for a worker token', async () => {
    const h = await startServer();
    const worker = await h.connect('worker');
    await expect(worker.listToolNames()).resolves.toEqual([
      'report_findings',
      'send_message',
      'read_messages',
      'list_peers',
      'request_review',
    ]);
  });

  it('lists the thirteen manager tools for a manager token', async () => {
    const h = await startServer();
    const manager = await h.connect('manager');
    await expect(manager.listToolNames()).resolves.toEqual([
      'spawn_worker',
      'list_workers',
      'get_findings',
      'send_message',
      'read_messages',
      'stop_worker',
      'escalate_worker',
      'list_rules',
      'propose_rule_change',
      'list_project_agents',
      'plan_set',
      'plan_update',
      'get_plan',
    ]);
  });

  it('refuses a plan tool called with a worker token', async () => {
    const h = await startServer();
    const worker = await h.connect('worker');
    for (const [name, input] of [
      ['plan_set', { items: [] }],
      ['plan_update', { itemId: 'i1', status: 'done' }],
      ['get_plan', {}],
    ] as const) {
      const result = await worker.call(name, input);
      expect(result.isError).toBe(true);
      expect(result.text).toMatch(/^unknown-tool: /);
    }
    expect(h.handleCall).not.toHaveBeenCalled();
  });

  it('rejects an oversized plan without invoking the handler', async () => {
    const h = await startServer();
    const manager = await h.connect('manager');
    const tooMany = await manager.call('plan_set', {
      items: Array.from({ length: 201 }, (_, index) => ({ title: `Step ${index}` })),
    });
    expect(tooMany.isError).toBe(true);
    expect(tooMany.text).toMatch(/^invalid-input: /);
    const tooLong = await manager.call('plan_update', { itemId: 'i1', note: 'n'.repeat(2_001) });
    expect(tooLong.isError).toBe(true);
    expect(tooLong.text).toMatch(/^invalid-input: /);
    expect(tooLong.text).toContain('note');
    expect(h.handleCall).not.toHaveBeenCalled();
  });

  it('refuses a manager tool called with a worker token', async () => {
    const h = await startServer();
    const worker = await h.connect('worker');
    const result = await worker.call('spawn_worker', {
      role: 'investigator',
      title: 't',
      brief: 'b',
      tier: 'light',
      tierReason: 'r',
      ruleIds: [],
    });
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/^unknown-tool: /);
    expect(h.handleCall).not.toHaveBeenCalled();
  });

  it('passes the validated input and the authenticated session to the handler', async () => {
    const h = await startServer();
    const worker = await h.connect('worker');
    const result = await worker.call('report_findings', {
      ...validReport,
      unexpected: true,
    });

    expect(result).toEqual({
      isError: false,
      text: JSON.stringify({ accepted: true, callId: 'c1' }),
    });
    expect(h.handleCall).toHaveBeenCalledOnce();
    const [session, tool, input] = h.handleCall.mock.calls[0] as unknown as [
      ToolServerSession,
      { name: string },
      unknown,
    ];
    expect(session).toEqual({
      conversationId: 'conv-worker',
      toolset: 'worker',
    });
    expect(tool.name).toBe('report_findings');
    expect(input).toEqual(validReport);
  });

  it('rejects an oversized report without invoking the handler', async () => {
    const h = await startServer();
    const worker = await h.connect('worker');
    const result = await worker.call('report_findings', {
      summary: 'x'.repeat(20_001),
      outcome: 'done',
      evidence: [],
    });
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/^invalid-input: /);
  });

  it('rejects input that fails its schema without invoking the handler', async () => {
    const h = await startServer();
    const worker = await h.connect('worker');
    const result = await worker.call('report_findings', {
      summary: '',
      outcome: 'maybe',
      evidence: [],
    });
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/^invalid-input: /);
    expect(result.text).toContain('summary');
    expect(result.text).toContain('outcome');
    expect(h.handleCall).not.toHaveBeenCalled();
  });

  it('turns a handler failure into a typed tool error', async () => {
    const h = await startServer(
      vi.fn(async (): Promise<ToolCallResult> => ({
        ok: false,
        code: 'queue-full',
        message: 'too many undelivered calls',
      }))
    );
    const worker = await h.connect('worker');
    await expect(worker.call('report_findings', validReport)).resolves.toEqual({
      isError: true,
      text: 'queue-full: too many undelivered calls',
    });
  });

  it('does not leak a thrown handler error to the agent', async () => {
    const h = await startServer(
      vi.fn(async (): Promise<ToolCallResult> => {
        throw new Error('secret internal detail');
      })
    );
    const worker = await h.connect('worker');
    const result = await worker.call('report_findings', validReport);
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/^internal-error: /);
    expect(result.text).not.toContain('secret internal detail');
  });

  it.each(['toolu_01AbC-xyz', 'call_abc|fc_123'])(
    'hands the tool-use id %s to the handler',
    async (id) => {
      const h = await startServer();
      const manager = await h.connect('manager');
      await manager.call('list_rules', {}, { 'claudecode/toolUseId': id });
      expect(h.handleCall).toHaveBeenCalledTimes(1);
      expect(h.handleCall.mock.calls[0]?.[4]).toEqual({ toolUseId: id });
    }
  );

  it.each([
    ['no _meta', undefined],
    ['another key only', { other: 'toolu_1' }],
    ['a non-string id', { 'claudecode/toolUseId': 42 }],
    ['an empty id', { 'claudecode/toolUseId': '' }],
    ['an id with other characters', { 'claudecode/toolUseId': 'toolu_1:turn:2 <b>' }],
    ['an overlong id', { 'claudecode/toolUseId': 'a'.repeat(129) }],
  ])('passes no tool-use id for %s, and still handles the call', async (_label, meta) => {
    const h = await startServer();
    const manager = await h.connect('manager');
    const result = await manager.call('list_rules', {}, meta);
    expect(result.isError).toBe(false);
    expect(h.handleCall.mock.calls[0]?.[4]).toEqual({});
  });

  it('publishes an object JSON schema for every tool', async () => {
    const h = await startServer();
    const response = await fetch(h.url, {
      method: 'POST',
      headers: { ...mcpHeaders, Authorization: 'Bearer manager-token' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/list',
        params: {},
      }),
    });
    const body = (await response.json()) as {
      result: {
        tools: {
          name: string;
          inputSchema: { type: string; required?: string[] };
        }[];
      };
    };
    expect(body.result.tools).toHaveLength(TOOLSETS.manager.length);
    for (const tool of body.result.tools) expect(tool.inputSchema.type).toBe('object');
    const spawn = body.result.tools.find((tool) => tool.name === 'spawn_worker');
    expect(spawn?.inputSchema.required).toEqual(
      expect.arrayContaining(['role', 'title', 'brief', 'tier', 'tierReason', 'ruleIds'])
    );
  });
});
