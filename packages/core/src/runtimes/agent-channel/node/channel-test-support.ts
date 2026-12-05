import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createScope, type Scope } from '@emdash/shared/concurrency';
import { waitFor } from '@emdash/shared/testing';
import { observe, remote, snapshot } from '@emdash/wire/state';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  agentChannelContract,
  type ChannelCall,
  type ChannelSession,
  type InjectedServer,
  type ToolsetId,
} from '../api';
import { createAgentChannelComponent } from './component';

/** Test-only helpers for driving the agent channel through Wire and a real MCP client. */

export type ChannelHarnessOptions = {
  stateFile: string;
  waitTimeoutMs?: number;
  maxQueuedCallsPerConversation?: number;
};

export type ChannelHarness = Awaited<ReturnType<typeof startChannel>>;

export function tempStateFile(): { file: string; cleanup: () => void } {
  const directory = mkdtempSync(join(tmpdir(), 'emdash-agent-channel-'));
  return {
    file: join(directory, 'agent-channel.json'),
    cleanup: () => rmSync(directory, { recursive: true, force: true }),
  };
}

export async function startChannel(options: ChannelHarnessOptions) {
  const scope: Scope = createScope({ label: 'agent-channel-test' });
  const instance = createAgentChannelComponent().create({
    scope,
    dependencies: {},
    config: options,
  });
  const client = instance.client;
  const view = scope.child('view');
  const pendingState = remote(agentChannelContract.pendingCalls, client.pendingCalls, {
    scope: view,
  })(undefined).states.list;
  const sessionsState = remote(agentChannelContract.sessions, client.sessions, {
    scope: view,
  })(undefined).states.list;
  observe(pendingState, () => {}, { scope: view });
  observe(sessionsState, () => {}, { scope: view });
  const pending = (): ChannelCall[] => snapshot(pendingState).value ?? [];
  const sessions = (): ChannelSession[] => snapshot(sessionsState).value ?? [];
  // Both models publish their first value once the channel has bound its port.
  await waitFor(
    () => snapshot(pendingState).value !== undefined && snapshot(sessionsState).value !== undefined
  );

  return {
    client,
    pending,
    sessions,
    async register(
      conversationId: string,
      toolset: ToolsetId,
      displayName = conversationId
    ): Promise<InjectedServer> {
      const result = await client.registerSession({
        conversationId,
        toolset,
        displayName,
      });
      if (!result.success) throw new Error(result.error.message);
      return result.data.server;
    },
    async waitForPending(predicate: (calls: ChannelCall[]) => boolean): Promise<ChannelCall[]> {
      await waitFor(() => predicate(pending()));
      return pending();
    },
    async dispose(): Promise<void> {
      await instance.dispose();
      await scope.dispose();
    },
  };
}

export type AgentClient = {
  listToolNames(): Promise<string[]>;
  /** `meta` is sent as the request's `_meta`, where a provider CLI puts its own fields. */
  call(
    tool: string,
    input: unknown,
    meta?: Record<string, unknown>
  ): Promise<{ isError: boolean; text: string }>;
  close(): Promise<void>;
};

/** A real MCP client speaking streamable HTTP to the channel, as a provider CLI would. */
export async function connectAgent(server: InjectedServer): Promise<AgentClient> {
  const transport = new StreamableHTTPClientTransport(new URL(server.url), {
    requestInit: {
      headers: Object.fromEntries(server.headers.map((header) => [header.name, header.value])),
    },
  });
  const client = new Client({ name: 'test-agent', version: '1.0.0' });
  await client.connect(transport);
  return {
    async listToolNames() {
      const listed = await client.listTools();
      return listed.tools.map((tool) => tool.name);
    },
    async call(tool, input, meta) {
      const result = await client.callTool({
        name: tool,
        arguments: input as Record<string, unknown>,
        ...(meta ? { _meta: meta } : {}),
      });
      const content = Array.isArray(result.content) ? result.content : [];
      const text = content
        .map((part) => (part.type === 'text' && typeof part.text === 'string' ? part.text : ''))
        .join('');
      return { isError: result.isError === true, text };
    },
    close: () => client.close(),
  };
}

export function portOf(server: InjectedServer): number {
  return Number(new URL(server.url).port);
}

export function tokenOf(server: InjectedServer): string {
  const header = server.headers.find((entry) => entry.name === 'Authorization');
  if (!header) throw new Error('Injected server has no Authorization header');
  return header.value.replace(/^Bearer /, '');
}

export const validReport = {
  summary: 'The retry loop never resets its counter',
  outcome: 'done',
  evidence: [{ claim: 'counter is not reset', source: 'src/retry.ts:42' }],
};
