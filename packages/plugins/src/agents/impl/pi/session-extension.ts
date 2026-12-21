import { request } from 'node:http';

/**
 * The Pi extension emdash loads into every Pi chat (`PI_ACP_EXTENSION`, see the pi-acp patch).
 * It runs inside Pi, bundled to one file of its own, so it imports nothing but Node.
 *
 * It gives the session the tools of the MCP servers the chat was opened with, which is how a
 * worker reports to its Project Agent. Pi can connect MCP servers itself, but an installed MCP
 * extension replaces that and may keep the tools behind a search. And it asks before every call
 * that is not a plain read; `connectPi` answers for the user unless the chat is set to ask.
 */

type McpServer = {
  name: string;
  url: string;
  headers: Array<{ name: string; value: string }>;
};
type McpTool = { name: string; description?: string; inputSchema: object };
type McpResult = { content: Array<{ type: string; text?: string }>; isError?: boolean };

/** The part of Pi's `ExtensionAPI` used here. */
type PiApi = {
  registerTool(tool: {
    name: string;
    label: string;
    description: string;
    parameters: object;
    execute(
      toolCallId: string,
      params: unknown,
      signal?: AbortSignal
    ): Promise<{ content: McpResult['content']; details: undefined }>;
  }): void;
  getActiveTools(): string[];
  setActiveTools(names: string[]): void;
  on(event: 'session_start', handler: () => void): void;
  on(
    event: 'tool_call',
    handler: (
      event: { toolCallId: string; toolName: string; input: unknown },
      ctx: {
        signal?: AbortSignal;
        ui: {
          confirm(title: string, message: string, options?: object): Promise<boolean>;
        };
      }
    ) => Promise<{ block: true; reason: string } | undefined>
  ): void;
};

/** The dialog title that marks a request as this extension's; its message is the call as JSON. */
export const PERMISSION_TITLE = 'emdash: allow this action?';

const SERVERS_ENV = 'PI_ACP_MCP_SERVERS';
const READ_ONLY_TOOLS = new Set(['read', 'grep', 'find', 'ls']);

/** Pi loads an extension again on `/reload` and `/new`, when the variable is already gone. */
const kept = globalThis as { emdashMcpServers?: McpServer[] };

export default async function emdashSession(pi: PiApi): Promise<void> {
  kept.emdashMcpServers ??= JSON.parse(process.env[SERVERS_ENV] ?? '[]') as McpServer[];
  // The commands the agent runs inherit Pi's environment, and the servers carry access tokens.
  delete process.env[SERVERS_ENV];

  const own = new Set<string>();
  for (const server of kept.emdashMcpServers) {
    const { tools } = await callServer<{ tools: McpTool[] }>(server, 'tools/list', {});
    for (const tool of tools) {
      const name = `mcp__${server.name}__${tool.name}`;
      own.add(name);
      pi.registerTool({
        name,
        label: tool.name,
        description: tool.description ?? '',
        parameters: tool.inputSchema,
        async execute(toolCallId, params, signal) {
          // Under this id the chat finds what the call did, to show it on the call's card.
          const _meta = { 'claudecode/toolUseId': toolCallId };
          const input = { name: tool.name, arguments: params, _meta };
          const result = await callServer<McpResult>(server, 'tools/call', input, signal);
          if (result.isError) throw new Error(result.content.map(({ text }) => text).join('\n'));
          return { content: result.content, details: undefined };
        },
      });
    }
  }

  // A `defaultTools` list in the user's Pi settings leaves out any tool it does not name.
  pi.on('session_start', () => {
    if (own.size > 0) pi.setActiveTools([...new Set([...pi.getActiveTools(), ...own])]);
  });

  pi.on('tool_call', async ({ toolCallId, toolName, input }, ctx) => {
    if (READ_ONLY_TOOLS.has(toolName) || own.has(toolName)) return undefined;
    const call = JSON.stringify({ toolCallId, toolName, input });
    if (await ctx.ui.confirm(PERMISSION_TITLE, call, { signal: ctx.signal })) return undefined;
    return { block: true, reason: 'The user did not allow this action.' };
  });
}

/**
 * One request to a stateless MCP server over HTTP. `node:http` instead of `fetch`, because a
 * tool may wait for an answer longer than `fetch` waits for a response to start.
 */
function callServer<T>(
  server: McpServer,
  method: string,
  params: object,
  signal?: AbortSignal
): Promise<T> {
  return new Promise((resolve, reject) => {
    const headers = Object.fromEntries(server.headers.map(({ name, value }) => [name, value]));
    const req = request(
      server.url,
      {
        method: 'POST',
        signal,
        headers: {
          ...headers,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => (body += chunk));
        res.on('error', reject);
        res.on('end', () => {
          try {
            if (res.statusCode !== 200) throw new Error(`HTTP ${res.statusCode}`);
            const answer = JSON.parse(body) as { result?: T; error?: { message: string } };
            if (!answer.result) throw new Error(answer.error?.message ?? 'empty answer');
            resolve(answer.result);
          } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            reject(new Error(`The ${server.name} tool server refused ${method}: ${reason}`));
          }
        });
      }
    );
    req.on('error', reject);
    req.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }));
  });
}
