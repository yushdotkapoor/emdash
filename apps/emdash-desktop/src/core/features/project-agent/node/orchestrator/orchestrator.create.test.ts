import { LOCAL_HOST_REF } from '@emdash/core/primitives/host/api';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sessionMcpServerProviders } from '@core/features/conversations/api/node/session-mcp-servers';
import { MANAGER_BRIEF } from '@core/primitives/project-agent/api/prompts';
import { listAgents } from '../repo/agents-repo';
import { ProjectAgentOrchestrator } from './orchestrator';
import { createFakeHost, type FakeHost } from './test-support';

const INPUT = { projectId: 'p1', name: 'Release manager', provider: 'claude', mode: 'auto' };

describe('ProjectAgentOrchestrator.createProjectAgent', () => {
  let host: FakeHost;
  let orchestrator: ProjectAgentOrchestrator;

  beforeEach(() => {
    host = createFakeHost();
    orchestrator = new ProjectAgentOrchestrator(host.deps);
    orchestrator.start();
  });

  afterEach(async () => {
    await orchestrator.dispose();
    await host.dispose();
  });

  it('creates a Project Agent task on the repository root with the manager brief queued', async () => {
    await orchestrator.attachHost(LOCAL_HOST_REF);
    const result = await orchestrator.createProjectAgent(INPUT);
    if (!result.success) throw new Error(result.error.message);
    const agent = result.data;

    expect([...host.tasks.values()]).toHaveLength(1);
    const task = host.tasks.get(agent.taskId);
    expect(task?.type).toBe('project-agent');
    expect(task?.provisioned).toBe(true);
    expect(task?.params.workspaceConfig).toEqual({
      version: '2',
      git: { kind: 'none' },
      workspace: { kind: 'repository-instance', workspaceId: 'ws-root' },
    });

    expect([...host.conversations.values()]).toHaveLength(1);
    const conversation = host.conversations.get(agent.conversationId);
    expect(conversation).toMatchObject({
      taskId: agent.taskId,
      provider: 'claude',
      title: 'Release manager',
      // The Project Agent runs on the standard tier's model, not the provider default.
      options: { mode: 'auto', model: 'opus', effort: 'high' },
    });
    expect(conversation?.initialQueue).toHaveLength(1);
    expect(conversation?.initialQueue[0]?.hiddenContext).toBe(MANAGER_BRIEF);
    expect(conversation?.initialQueue[0]?.text).toContain('"Release manager"');

    expect(listAgents(host.store.db, 'p1')).toEqual([agent]);
    expect(host.service.teamView('p1').agents.map((entry) => entry.id)).toEqual([agent.id]);
    expect(host.service.teamView('p1').hostSupport).toBe('supported');
    // Nothing was started: the session opens when the user opens the chat.
    expect(host.acp.started).toEqual([]);
  });

  it('starts a Project Agent on the newest model of the family its tier names', async () => {
    await orchestrator.attachHost(LOCAL_HOST_REF);
    host.models.set('codex', ['gpt-6.3-astra', 'gpt-6.2-sol']);
    const settings = host.service.getSettings('p1');
    host.service.updateSettings({
      projectId: 'p1',
      settings: {
        ...settings,
        tierMap: { ...settings.tierMap, codex: { standard: 'latest:sol' } },
      },
    });
    const result = await orchestrator.createProjectAgent({
      ...INPUT,
      provider: 'codex',
      mode: 'agent',
    });
    if (!result.success) throw new Error(result.error.message);
    expect(host.conversations.get(result.data.conversationId)?.options).toMatchObject({
      model: 'gpt-6.2-sol',
    });
  });

  it('leaves a Project Agent on the provider default when its standard tier is unmapped', async () => {
    await orchestrator.attachHost(LOCAL_HOST_REF);
    // Codex tiers start unmapped.
    const result = await orchestrator.createProjectAgent({
      ...INPUT,
      provider: 'codex',
      mode: 'agent',
    });
    if (!result.success) throw new Error(result.error.message);
    expect(host.conversations.get(result.data.conversationId)?.options).toEqual({
      mode: 'agent',
      reasoning_effort: 'high',
    });
  });

  it('serves the wire procedure through the service once started', async () => {
    await orchestrator.attachHost(LOCAL_HOST_REF);
    const result = await host.service.createProjectAgent(INPUT);
    expect(result.success).toBe(true);
  });

  it('injects the channel tool server into the sessions of its own conversations only', async () => {
    await orchestrator.attachHost(LOCAL_HOST_REF);
    const result = await orchestrator.createProjectAgent(INPUT);
    if (!result.success) throw new Error(result.error.message);
    const context = { projectId: 'p1', taskId: result.data.taskId, host: LOCAL_HOST_REF };

    const servers = await sessionMcpServerProviders.resolve({
      ...context,
      conversationId: result.data.conversationId,
    });
    expect(servers).toEqual([
      {
        name: 'emdash',
        url: 'http://127.0.0.1:1/mcp',
        headers: [{ name: 'Authorization', value: `Bearer token-${result.data.conversationId}` }],
        trusted: true,
      },
    ]);
    expect(host.channel.registered.get(result.data.conversationId)).toMatchObject({
      toolset: 'manager',
      displayName: 'Release manager',
    });
    expect(orchestrator.identityOf(result.data.conversationId)).toEqual({
      projectAgentId: result.data.id,
      workerId: null,
      toolset: 'manager',
    });

    expect(
      await sessionMcpServerProviders.resolve({ ...context, conversationId: 'conv-ordinary' })
    ).toEqual([]);
    expect(orchestrator.identityOf('conv-ordinary')).toBeNull();
  });

  it('refuses a host whose workspace server lacks the channel and creates nothing', async () => {
    host.channel.supported = false;
    await orchestrator.attachHost(LOCAL_HOST_REF);
    const result = await orchestrator.createProjectAgent(INPUT);
    expect(result).toMatchObject({ success: false, error: { type: 'host-unsupported' } });
    expect(host.tasks.size).toBe(0);
    expect(host.conversations.size).toBe(0);
    expect(listAgents(host.store.db)).toEqual([]);
    expect(host.service.teamView('p1').hostSupport).toBe('needs-update');
  });

  it('refuses while the host is offline', async () => {
    host.state.online = false;
    await orchestrator.attachHost(LOCAL_HOST_REF);
    const result = await orchestrator.createProjectAgent(INPUT);
    expect(result).toMatchObject({ success: false, error: { type: 'host-offline' } });
    expect(host.tasks.size).toBe(0);
    expect(host.service.teamView('p1').hostSupport).toBe('offline');
  });

  it('answers disabled when the app setting is off, without touching the channel', async () => {
    host.state.enabled = false;
    await orchestrator.attachHost(LOCAL_HOST_REF);
    const result = await orchestrator.createProjectAgent(INPUT);
    expect(result).toMatchObject({ success: false, error: { type: 'disabled' } });
    expect(host.tasks.size).toBe(0);
    expect(host.channel.registered.size).toBe(0);
  });

  it('attaches the host on demand when the setting was switched on after start', async () => {
    host.state.enabled = false;
    await orchestrator.attachHost(LOCAL_HOST_REF);
    host.state.enabled = true;
    const result = await orchestrator.createProjectAgent(INPUT);
    expect(result.success).toBe(true);
  });

  it('creates a Project Agent on pi, but not on a host that cannot give it the tools', async () => {
    await orchestrator.attachHost(LOCAL_HOST_REF);
    host.channel.providers = undefined;
    const refused = await orchestrator.createProjectAgent({ ...INPUT, provider: 'pi' });
    expect(refused).toMatchObject({ success: false, error: { type: 'host-unsupported' } });
    expect(host.tasks.size).toBe(0);
    expect(listAgents(host.store.db)).toEqual([]);

    host.channel.providers = ['claude', 'codex', 'pi'];
    const created = await orchestrator.createProjectAgent({
      ...INPUT,
      provider: 'pi',
      mode: 'full',
    });
    if (!created.success) throw new Error(created.error.message);
    expect(host.conversations.get(created.data.conversationId)).toMatchObject({
      provider: 'pi',
      options: { mode: 'full' },
    });
  });

  it('rejects a provider that has no team support', async () => {
    await orchestrator.attachHost(LOCAL_HOST_REF);
    const result = await orchestrator.createProjectAgent({ ...INPUT, provider: 'gemini' });
    expect(result).toMatchObject({ success: false, error: { type: 'invalid' } });
    expect(host.tasks.size).toBe(0);
  });

  it('leaves no Project Agent behind when its task cannot be created', async () => {
    await orchestrator.attachHost(LOCAL_HOST_REF);
    host.state.failTaskCreate = 'The project is not available.';
    const result = await orchestrator.createProjectAgent(INPUT);
    expect(result).toMatchObject({ success: false, error: { type: 'invalid' } });
    expect(listAgents(host.store.db)).toEqual([]);
  });

  it('answers disabled after it is disposed', async () => {
    await orchestrator.dispose();
    const result = await host.service.createProjectAgent(INPUT);
    expect(result).toMatchObject({ success: false, error: { type: 'disabled' } });
  });
});
