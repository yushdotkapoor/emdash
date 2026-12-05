import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Logger } from '@emdash/shared/logger';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
} from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import {
  CHANNEL_SERVER_NAME,
  parseToolUseId,
  TOOL_USE_ID_META_KEY,
  TOOLSETS,
  type ChannelToolDef,
  type ToolsetId,
} from '../api';
import { parseBearer } from './tokens';

export const TOOL_SERVER_PATH = '/mcp';
const LOOPBACK = '127.0.0.1';
const MAX_BODY_BYTES = 1_000_000;

export type ToolServerSession = { conversationId: string; toolset: ToolsetId };

export type ToolCallResult =
  | { ok: true; value: unknown }
  | { ok: false; code: string; message: string };

/** What a `tools/call` request said about itself, beyond the tool and its input. */
export type ToolCallMeta = {
  /** The caller's id of this tool use, when the request carried a well-formed one. */
  toolUseId?: string;
};

export type ToolServerOptions = {
  /** Maps a presented bearer token to its session, or `null` when it is not valid. */
  authenticate(token: string): ToolServerSession | null;
  /** Receives a call whose tool belongs to the session's toolset and whose input is valid. */
  handleCall(
    session: ToolServerSession,
    tool: ChannelToolDef,
    input: unknown,
    signal: AbortSignal,
    meta: ToolCallMeta
  ): Promise<ToolCallResult>;
  logger: Logger;
};

type ListedTool = {
  name: string;
  description: string;
  inputSchema: { type: 'object' };
};

/**
 * The loopback MCP tool server (streamable HTTP, stateless). It authenticates the caller,
 * exposes the tools of the caller's toolset and validates inputs; what a call means is
 * decided by `handleCall`.
 */
export class ToolServer {
  private readonly server: http.Server;
  private readonly listed: Record<ToolsetId, ListedTool[]> = {
    manager: TOOLSETS.manager.map(listTool),
    worker: TOOLSETS.worker.map(listTool),
  };

  constructor(private readonly options: ToolServerOptions) {
    this.server = http.createServer((req, res) => {
      // One connection per request: a client must never reuse a pooled connection to a
      // channel process that has since restarted on the same port.
      res.setHeader('Connection', 'close');
      void this.handle(req, res).catch((error: unknown) => {
        this.options.logger.warn('AgentChannel: tool server request failed', {
          error: error instanceof Error ? error.message : String(error),
        });
        if (!res.headersSent) res.writeHead(500);
        res.end();
      });
    });
  }

  /**
   * Binds `preferredPort` when given and free, otherwise an ephemeral port. Always loopback.
   */
  async listen(
    preferredPort: number | null
  ): Promise<{ port: number; preferredPortUnavailable: boolean }> {
    let preferredPortUnavailable = false;
    if (preferredPort !== null) {
      try {
        await this.listenOn(preferredPort);
      } catch (error) {
        preferredPortUnavailable = true;
        this.options.logger.warn('AgentChannel: could not rebind the stored port', {
          port: preferredPort,
          code: (error as NodeJS.ErrnoException).code,
        });
      }
    }
    if (preferredPort === null || preferredPortUnavailable) await this.listenOn(0);
    return {
      port: (this.server.address() as AddressInfo).port,
      preferredPortUnavailable,
    };
  }

  address(): AddressInfo | null {
    const address = this.server.address();
    return address && typeof address === 'object' ? address : null;
  }

  async close(): Promise<void> {
    if (!this.server.listening) return;
    await new Promise<void>((resolve) => {
      this.server.close(() => resolve());
      this.server.closeAllConnections();
    });
  }

  private listenOn(port: number): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => {
        this.server.off('listening', onListening);
        reject(error);
      };
      const onListening = () => {
        this.server.off('error', onError);
        resolve();
      };
      this.server.once('error', onError);
      this.server.once('listening', onListening);
      this.server.listen(port, LOOPBACK);
    });
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const token = parseBearer(req.headers.authorization);
    const session = token ? this.options.authenticate(token) : null;
    if (!session) {
      // No body and no detail: a caller without a valid token learns nothing.
      res.writeHead(401);
      res.end();
      return;
    }
    if (req.url !== TOOL_SERVER_PATH) {
      res.writeHead(404);
      res.end();
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { Allow: 'POST' });
      res.end();
      return;
    }
    const body = await readBody(req);
    if (body.kind === 'too-large') {
      res.writeHead(413, { Connection: 'close' });
      res.end();
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(body.text);
    } catch {
      res.writeHead(400);
      res.end();
      return;
    }

    const mcp = this.createMcpServer(session);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on('close', () => {
      void transport.close().catch(() => {});
      void mcp.close().catch(() => {});
    });
    await mcp.connect(transport);
    await transport.handleRequest(req, res, parsed);
  }

  private createMcpServer(session: ToolServerSession): Server {
    const mcp = new Server(
      { name: CHANNEL_SERVER_NAME, version: '1.0.0' },
      { capabilities: { tools: {} } }
    );
    mcp.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: this.listed[session.toolset],
    }));
    mcp.setRequestHandler(CallToolRequestSchema, async (request, extra) =>
      this.callTool(
        session,
        request.params.name,
        request.params.arguments ?? {},
        extra.signal,
        callMeta(request.params._meta)
      )
    );
    return mcp;
  }

  private async callTool(
    session: ToolServerSession,
    name: string,
    rawInput: unknown,
    signal: AbortSignal,
    meta: ToolCallMeta
  ): Promise<CallToolResult> {
    const tool = TOOLSETS[session.toolset].find((candidate) => candidate.name === name);
    if (!tool) return toolError('unknown-tool', 'this tool is not available to this session');

    const input = tool.input.safeParse(rawInput);
    if (!input.success) {
      const fields = input.error.issues
        .map((issue) => `${issue.path.join('.') || '(input)'} (${issue.message})`)
        .join(', ');
      return toolError('invalid-input', `invalid fields: ${fields}`);
    }

    let result: ToolCallResult;
    try {
      result = await this.options.handleCall(session, tool, input.data, signal, meta);
    } catch (error) {
      this.options.logger.error('AgentChannel: tool call handler failed', {
        tool: tool.name,
        conversationId: session.conversationId,
        error: error instanceof Error ? error.message : String(error),
      });
      return toolError('internal-error', 'the call could not be handled; retry later');
    }
    if (!result.ok) return toolError(result.code, result.message);
    return {
      content: [{ type: 'text', text: JSON.stringify(result.value ?? null) }],
    };
  }
}

function callMeta(meta: unknown): ToolCallMeta {
  if (typeof meta !== 'object' || meta === null) return {};
  const toolUseId = parseToolUseId((meta as Record<string, unknown>)[TOOL_USE_ID_META_KEY]);
  return toolUseId === undefined ? {} : { toolUseId };
}

function listTool(tool: ChannelToolDef): ListedTool {
  const { $schema: _schema, ...schema } = z.toJSONSchema(tool.input, {
    io: 'input',
  });
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: { ...schema, type: 'object' },
  };
}

function toolError(code: string, message: string): CallToolResult {
  return {
    isError: true,
    content: [{ type: 'text', text: `${code}: ${message}` }],
  };
}

function readBody(
  req: http.IncomingMessage
): Promise<{ kind: 'ok'; text: string } | { kind: 'too-large' }> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk: Buffer) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        tooLarge = true;
        chunks.length = 0;
        resolve({ kind: 'too-large' });
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!tooLarge) resolve({ kind: 'ok', text: Buffer.concat(chunks).toString('utf8') });
    });
    req.on('error', reject);
  });
}
