import { LOCAL_HOST_REF } from '@emdash/core/primitives/host/api';
import { ok } from '@emdash/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  conversationProviderSwitch,
  providerSwitchHooks,
  type ProviderSwitchContext,
} from '@core/features/conversations/api/node/provider-switch';
import { MANAGER_BRIEF } from '@core/primitives/project-agent/api/prompts';
import type { ProjectAgent, Worker } from '@core/primitives/project-agent/api/types';
import { getAgent } from '../repo/agents-repo';
import { getWorker, updateWorker } from '../repo/workers-repo';
import { ProjectAgentOrchestrator } from './orchestrator';
import { callToolOk, createFakeHost, type FakeHost } from './test-support';

describe('moving a team chat to another provider', () => {
  let host: FakeHost;
  let orchestrator: ProjectAgentOrchestrator;
  let agent: ProjectAgent;
  const undo: (() => void)[] = [];

  const spawn = async (title: string, provider?: string) => {
    const result = await callToolOk<{ workerId: string }>(
      host,
      agent.conversationId,
      'spawn_worker',
      {
        role: 'investigator',
        title,
        brief: 'Look.',
        tier: 'light',
        tierReason: 'small',
        ruleIds: [],
        ...(provider ? { provider } : {}),
      }
    );
    const worker = getWorker(host.store.db, result.workerId);
    if (!worker) throw new Error('worker missing');
    return worker;
  };
  const contextOf = (
    chat: { conversationId: string; taskId: string },
    fromOptions: Record<string, string> = { mode: 'auto' }
  ): ProviderSwitchContext => ({
    conversationId: chat.conversationId,
    projectId: 'p1',
    taskId: chat.taskId,
    fromProvider: 'claude',
    toProvider: 'codex',
    fromOptions,
  });
  /** What the conversations slice does: makes the new chat, then tells the hooks. */
  const switchChat = async (ctx: ProviderSwitchContext, newConversationId: string) => {
    const setup = await providerSwitchHooks.prepare(ctx);
    host.conversations.set(newConversationId, {
      id: newConversationId,
      projectId: ctx.projectId,
      taskId: ctx.taskId,
      provider: ctx.toProvider,
      title: 'Moved',
      options: setup?.options ?? {},
      initialQueue: [{ text: 'Read the handoff.' }],
    });
    return { setup, started: await providerSwitchHooks.switched({ ...ctx, newConversationId }) };
  };
  const startedChats = () => host.acp.started.map((entry) => entry.conversationId);

  beforeEach(async () => {
    host = createFakeHost();
    orchestrator = new ProjectAgentOrchestrator(host.deps);
    orchestrator.start();
    await orchestrator.attachHost(LOCAL_HOST_REF);
    const created = await orchestrator.createProjectAgent({
      projectId: 'p1',
      name: 'PA',
      provider: 'claude',
      mode: 'auto',
    });
    if (!created.success) throw new Error('could not create the Project Agent');
    agent = created.data;
  });

  afterEach(async () => {
    for (const fn of undo.splice(0)) fn();
    await orchestrator.dispose();
    await host.dispose();
  });

  it('moves a working worker to the new chat and starts it there', async () => {
    const worker = await spawn('Look around');
    const { setup, started } = await switchChat(contextOf(worker), 'new-chat');

    // Without the host's model list Codex's light tier (its newest Sol) is the provider's own
    // model, in the team's autonomy.
    expect(setup).toEqual({ options: { mode: 'agent', reasoning_effort: 'medium' } });
    expect(started).toBe(true);
    expect(getWorker(host.store.db, worker.id)).toMatchObject({
      conversationId: 'new-chat',
      provider: 'codex',
      requestedModel: null,
      effectiveModel: null,
    });
    expect(host.channel.unregistered).toContain(worker.conversationId);
    expect(host.channel.registered.has('new-chat')).toBe(true);
    expect(startedChats()).toContain('new-chat');
    expect(orchestrator.identityOf('new-chat')).toMatchObject({ workerId: worker.id });
    expect(orchestrator.identityOf(worker.conversationId)).toBeNull();
  });

  it("sends the newest model of a family the tier names on the new provider's list", async () => {
    host.models.set('codex', ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6.1-sol']);
    const worker = await spawn('Look around');
    const { setup } = await switchChat(contextOf(worker), 'new-chat');
    expect(setup).toEqual({
      options: { mode: 'agent', model: 'gpt-6.2-sol', reasoning_effort: 'medium' },
    });
    expect(getWorker(host.store.db, worker.id)?.requestedModel).toBe('gpt-6.2-sol');
  });

  it('moves a worker that already reported without starting it', async () => {
    const worker: Worker = await spawn('Look around');
    updateWorker(host.store.db, worker.id, { status: 'reported' });
    const { started } = await switchChat(contextOf(worker), 'new-chat');

    expect(started).toBe(false);
    expect(getWorker(host.store.db, worker.id)?.conversationId).toBe('new-chat');
    expect(startedChats()).not.toContain('new-chat');
  });

  it('gives the Project Agent its hidden brief and the autonomy its chat had', async () => {
    const { setup, started } = await switchChat(
      contextOf(agent, { mode: 'bypassPermissions' }),
      'new-agent-chat'
    );

    expect(setup).toEqual({
      options: { mode: 'agent-full-access', reasoning_effort: 'high' },
      hiddenContext: MANAGER_BRIEF,
    });
    expect(started).toBe(true);
    expect(getAgent(host.store.db, agent.id)).toMatchObject({
      conversationId: 'new-agent-chat',
      provider: 'codex',
    });
    expect(startedChats()).toContain('new-agent-chat');
    expect(orchestrator.identityOf('new-agent-chat')).toMatchObject({ workerId: null });
  });

  it('leaves chats of no team to the conversations slice', async () => {
    expect(
      await providerSwitchHooks.prepare(contextOf({ conversationId: 'other', taskId: 't' }))
    ).toBeNull();
  });

  it('leaves pi workers where they are when the team moves', async () => {
    const worker = await spawn('On pi', 'pi');
    const moved: string[] = [];
    undo.push(
      conversationProviderSwitch.set(async (conversationId) => {
        moved.push(conversationId);
        return ok({ conversationId: `${conversationId}-codex`, started: true });
      })
    );

    const result = await host.service.switchTeamProvider({
      projectAgentId: agent.id,
      provider: 'codex',
    });

    expect(moved).toEqual([agent.conversationId]);
    expect(moved).not.toContain(worker.conversationId);
    expect(result).toMatchObject({ success: true, data: { moved: 1, failures: [] } });
  });

  it('moves the workers still at work first, then the Project Agent', async () => {
    const working = await spawn('Working', 'claude');
    const reported = await spawn('Done', 'claude');
    updateWorker(host.store.db, reported.id, { status: 'reported' });
    const moved: string[] = [];
    undo.push(
      conversationProviderSwitch.set(async (conversationId) => {
        moved.push(conversationId);
        return ok({ conversationId: `${conversationId}-codex`, started: true });
      })
    );

    const result = await host.service.switchTeamProvider({
      projectAgentId: agent.id,
      provider: 'codex',
    });

    expect(moved).toEqual([working.conversationId, agent.conversationId]);
    expect(result).toEqual({
      success: true,
      data: { conversationId: `${agent.conversationId}-codex`, moved: 2, failures: [] },
    });
  });
});
