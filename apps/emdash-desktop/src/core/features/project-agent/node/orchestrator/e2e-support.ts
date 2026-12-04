import { LOCAL_HOST_REF } from '@emdash/core/primitives/host/api';
import type { InjectedServer } from '@emdash/core/runtimes/agent-channel/api';
import { waitFor } from '@emdash/shared/testing';
import { sessionMcpServerProviders } from '@core/features/conversations/api/node/session-mcp-servers';
import type { ProjectAgent, Worker } from '@core/primitives/project-agent/api/types';
// The channel's own test harness: the real component and a real MCP client. It is not part of
// the package's public surface, so tests reach it by path.
import {
  connectAgent,
  startChannel,
  tempStateFile,
  type AgentClient,
  type ChannelHarness,
} from '../../../../../../../../packages/core/src/runtimes/agent-channel/node/channel-test-support';
import { getWorker } from '../repo/workers-repo';
import { ProjectAgentOrchestrator } from './orchestrator';
import type { ChannelClient } from './ports';
import { createFakeHost } from './test-support';

export type E2e = Awaited<ReturnType<typeof startE2e>>;

/**
 * The real orchestrator on the real agent channel (its HTTP tool server included) and the
 * real store; only the ACP runtime is the scripted fake. Agents are real MCP clients.
 */
export async function startE2e(options: { waitTimeoutMs?: number } = {}) {
  const state = tempStateFile();
  const channelOptions = { stateFile: state.file, waitTimeoutMs: options.waitTimeoutMs ?? 5_000 };
  let channel: ChannelHarness = await startChannel(channelOptions);
  const host = createFakeHost({
    channel: {
      client: channel.client as unknown as ChannelClient,
      dispose: async () => {},
    },
  });
  const orchestrator = new ProjectAgentOrchestrator(host.deps);
  orchestrator.start();
  const servers = new Map<string, InjectedServer>();
  const clients = new Map<string, AgentClient>();

  async function attach(): Promise<void> {
    host.state.online = true;
    await orchestrator.attachHost(LOCAL_HOST_REF);
    await orchestrator.settled();
  }

  /** The desktop loses the host: nothing answers the channel until `attach`. */
  function detach(): void {
    host.state.online = false;
    orchestrator.detachHost(LOCAL_HOST_REF);
  }

  /** The tool-server entry a session of the conversation is started with. */
  async function serverOf(conversationId: string, taskId: string): Promise<InjectedServer> {
    const known = servers.get(conversationId);
    if (known) return known;
    const [server] = await sessionMcpServerProviders.resolve({
      conversationId,
      projectId: 'p1',
      taskId,
      host: LOCAL_HOST_REF,
    });
    if (!server) throw new Error(`No tool server was injected for ${conversationId}`);
    servers.set(conversationId, server as InjectedServer);
    return server as InjectedServer;
  }

  /** The agent of a conversation, as a provider CLI holding the injected server entry. */
  async function agentOf(conversationId: string, taskId: string): Promise<AgentClient> {
    const known = clients.get(conversationId);
    if (known) return known;
    const client = await connectAgent(await serverOf(conversationId, taskId));
    clients.set(conversationId, client);
    return client;
  }

  async function closeClients(): Promise<void> {
    for (const client of clients.values()) await client.close().catch(() => undefined);
    clients.clear();
  }

  return {
    host,
    orchestrator,
    attach,
    detach,
    agentOf,
    channel: () => channel,
    async createAgent(name = 'Release manager'): Promise<ProjectAgent> {
      const created = await orchestrator.createProjectAgent({
        projectId: 'p1',
        name,
        provider: 'claude',
        mode: 'auto',
      });
      if (!created.success) throw new Error(created.error.message);
      return created.data;
    },
    /** A successful tool call's result, parsed. */
    async call<T = Record<string, unknown>>(
      party: { conversationId: string; taskId: string },
      tool: string,
      input: unknown
    ): Promise<T> {
      const agent = await agentOf(party.conversationId, party.taskId);
      const result = await agent.call(tool, input);
      if (result.isError) throw new Error(`${tool} failed: ${result.text}`);
      return JSON.parse(result.text) as T;
    },
    async spawn(manager: ProjectAgent, input: Record<string, unknown>): Promise<Worker> {
      const agent = await agentOf(manager.conversationId, manager.taskId);
      const result = await agent.call('spawn_worker', {
        brief: 'Do it.',
        tier: 'standard',
        tierReason: 'Needs care.',
        ruleIds: [],
        ...input,
      });
      if (result.isError) throw new Error(`spawn_worker failed: ${result.text}`);
      const { workerId } = JSON.parse(result.text) as { workerId: string };
      const worker = getWorker(host.store.db, workerId);
      if (!worker) throw new Error(`Worker ${workerId} was not stored`);
      return worker;
    },
    worker: (id: string) => getWorker(host.store.db, id) as Worker,
    promptsTo: (conversationId: string) =>
      host.acp.prompts.filter((prompt) => prompt.conversationId === conversationId),
    /**
     * The channel process dies and comes back on its stored state, as after a host reboot.
     * The desktop's connection goes with it; agents reconnect with the entry they hold.
     */
    async restartChannel(): Promise<void> {
      detach();
      await closeClients();
      await channel.dispose();
      channel = await startChannel(channelOptions);
      host.setChannelClient(channel.client as unknown as ChannelClient);
    },
    waitFor,
    async dispose(): Promise<void> {
      await closeClients();
      await orchestrator.dispose();
      await channel.dispose();
      await host.dispose();
      state.cleanup();
    },
  };
}
