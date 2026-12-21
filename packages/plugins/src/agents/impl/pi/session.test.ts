import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type {
  Client,
  RequestPermissionRequest,
  RequestPermissionResponse,
  SessionConfigOption,
} from '@agentclientprotocol/sdk';
import type { AcpAgentApi } from '@emdash/core/services/agent-plugins/api/plugins';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connectPi } from './acp-session';
import emdashSession, { PERMISSION_TITLE } from './session-extension';

const h = vi.hoisted(() => ({
  agent: {} as Record<string, unknown>,
  client: undefined as unknown,
}));
vi.mock('../../helpers/acp-stdio', () => ({
  connectStdioAcp: (_io: unknown, toClient: (connection: unknown) => unknown) => {
    h.client = toClient({});
    return h.agent;
  },
}));

const THOUGHT: SessionConfigOption = {
  id: 'thought_level',
  name: 'Thinking',
  category: 'thought_level',
  type: 'select',
  currentValue: 'off',
  options: [{ value: 'off', name: 'Off' }],
};
const OPTIONS: RequestPermissionRequest['options'] = [
  { optionId: 'yes', name: 'Yes', kind: 'allow_once' },
  { optionId: 'no', name: 'No', kind: 'reject_once' },
];

describe('the permission mode of a Pi chat', () => {
  let agent: AcpAgentApi;
  let asked: RequestPermissionRequest[];
  let updates: unknown[];
  const client = () => h.client as Client;
  const modeOf = (options: SessionConfigOption[] | null | undefined) =>
    options?.find((option) => option.id === 'mode')?.currentValue;
  const ask = async (
    toolName: string,
    input: object,
    title = PERMISSION_TITLE
  ): Promise<RequestPermissionResponse> =>
    client().requestPermission({
      sessionId: 's1',
      options: OPTIONS,
      toolCall: {
        toolCallId: 'pi-ui-1',
        title,
        rawInput: { message: JSON.stringify({ toolCallId: 'call-1', toolName, input }) },
      },
    });

  beforeEach(async () => {
    asked = [];
    updates = [];
    h.agent = {
      newSession: async () => ({ sessionId: 's1', configOptions: [THOUGHT] }),
      loadSession: async () => ({ configOptions: [THOUGHT] }),
      setSessionConfigOption: async () => ({ configOptions: [THOUGHT] }),
    };
    agent = connectPi({} as never, () => ({
      sessionUpdate: async (params) => void updates.push(params.update),
      requestPermission: async (params) => {
        asked.push(params);
        return { outcome: { outcome: 'selected', optionId: 'no' } };
      },
    }));
    const session = await agent.newSession({ cwd: '/repo', mcpServers: [] });
    expect(session.configOptions?.map((option) => option.id)).toEqual(['thought_level', 'mode']);
    expect(modeOf(session.configOptions)).toBe('full');
  });

  const setMode = (value: string) =>
    agent.setSessionConfigOption!({ sessionId: 's1', configId: 'mode', value });

  it('allows every action without asking until the chat is set to ask', async () => {
    await expect(ask('bash', { command: 'ls' })).resolves.toEqual({
      outcome: { outcome: 'selected', optionId: 'yes' },
    });
    expect(asked).toEqual([]);
  });

  it('shows the command or file when it asks, and returns the answer', async () => {
    expect(modeOf((await setMode('ask')).configOptions)).toBe('ask');
    await expect(ask('bash', { command: 'rm -rf build' })).resolves.toEqual({
      outcome: { outcome: 'selected', optionId: 'no' },
    });
    await ask('write', { path: 'a.txt', content: 'x' });
    expect(
      asked.map(({ toolCall }) => [toolCall.toolCallId, toolCall.kind, toolCall.title])
    ).toEqual([
      ['call-1', 'execute', 'rm -rf build'],
      ['call-1', 'other', 'write a.txt'],
    ]);
  });

  it('never answers a question of another extension', async () => {
    await ask('bash', { command: 'ls' }, 'Deploy to production?');
    expect(asked[0]?.toolCall.title).toBe('Deploy to production?');
  });

  it('keeps the mode when another option changes or Pi reports its options', async () => {
    await setMode('ask');
    const other = await agent.setSessionConfigOption!({
      sessionId: 's1',
      configId: 'thought_level',
      value: 'off',
    });
    expect(modeOf(other.configOptions)).toBe('ask');
    await client().sessionUpdate({
      sessionId: 's1',
      update: { sessionUpdate: 'config_option_update', configOptions: [THOUGHT] },
    });
    expect(modeOf((updates[0] as { configOptions: SessionConfigOption[] }).configOptions)).toBe(
      'ask'
    );
    await expect(setMode('sometimes')).rejects.toThrow('Unknown permission mode');
  });
});

describe('the Pi session extension', () => {
  type Tool = Parameters<Parameters<typeof emdashSession>[0]['registerTool']>[0];
  let server: Server;
  let requests: Array<{ authorization?: string; method: string; params: unknown }>;
  let tools: Map<string, Tool>;
  let active: string[];
  let handlers: Record<string, (...args: never[]) => unknown>;

  beforeEach(async () => {
    requests = [];
    tools = new Map();
    active = ['read'];
    handlers = {};
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        const { method, params } = JSON.parse(body);
        requests.push({ authorization: req.headers.authorization, method, params });
        const refused = params.name === 'refuse';
        const result =
          method === 'tools/list'
            ? { tools: ['report', 'refuse'].map((name) => ({ name, inputSchema: {} })) }
            : { content: [{ type: 'text', text: refused ? 'not now' : 'ok' }], isError: refused };
        res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
    process.env.PI_ACP_MCP_SERVERS = JSON.stringify([
      { name: 'emdash', url, headers: [{ name: 'Authorization', value: 'Bearer secret' }] },
    ]);
    await emdashSession({
      registerTool: (tool) => void tools.set(tool.name, tool),
      getActiveTools: () => active,
      setActiveTools: (names) => void (active = names),
      on: (event: string, handler: (...args: never[]) => unknown) => {
        handlers[event] = handler;
      },
    });
  });

  afterEach(() => {
    server.close();
    delete process.env.PI_ACP_MCP_SERVERS;
    delete (globalThis as { emdashMcpServers?: unknown }).emdashMcpServers;
  });

  it('offers the tools, turns them on, and hides the token from commands', async () => {
    expect([...tools.keys()]).toEqual(['mcp__emdash__report', 'mcp__emdash__refuse']);
    expect(process.env.PI_ACP_MCP_SERVERS).toBeUndefined();
    handlers.session_start!();
    expect(active).toEqual(['read', 'mcp__emdash__report', 'mcp__emdash__refuse']);
  });

  it('calls a tool under the id Pi gave the call, and fails when the tool does', async () => {
    const result = await tools.get('mcp__emdash__report')!.execute('call-7', { summary: 'done' });
    expect(result.content).toEqual([{ type: 'text', text: 'ok' }]);
    expect(requests.at(-1)).toEqual({
      authorization: 'Bearer secret',
      method: 'tools/call',
      params: {
        name: 'report',
        arguments: { summary: 'done' },
        _meta: { 'claudecode/toolUseId': 'call-7' },
      },
    });
    await expect(tools.get('mcp__emdash__refuse')!.execute('call-8', {})).rejects.toThrow(
      'not now'
    );
  });

  it('asks before anything but reads and its own tools, and blocks what is refused', async () => {
    const confirm = vi.fn(async () => false);
    const gate = (toolName: string) =>
      (handlers.tool_call as (event: object, ctx: object) => Promise<unknown>)(
        { toolCallId: 'call-1', toolName, input: {} },
        { ui: { confirm } }
      );
    for (const name of ['read', 'grep', 'find', 'ls', 'mcp__emdash__report'])
      await expect(gate(name)).resolves.toBeUndefined();
    expect(confirm).not.toHaveBeenCalled();
    for (const name of ['bash', 'write', 'subagent', 'mcp__other__report'])
      await expect(gate(name)).resolves.toMatchObject({ block: true });
    confirm.mockResolvedValue(true);
    await expect(gate('bash')).resolves.toBeUndefined();
  });
});
