import { LOCAL_HOST_REF } from '@emdash/core/primitives/host/api';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectAgent } from '@core/primitives/project-agent/api/types';
import { getWorker } from '../repo/workers-repo';
import { ProjectAgentOrchestrator } from './orchestrator';
import { callToolOk, createFakeHost, type FakeHost } from './test-support';

describe('restarting from the UI', () => {
  let host: FakeHost;
  let orchestrator: ProjectAgentOrchestrator;
  let agent: ProjectAgent;

  const settle = async () => {
    await orchestrator.settled();
    await new Promise((resolve) => setTimeout(resolve, 20));
    await orchestrator.settled();
  };
  const spawn = async (title: string) => {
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
      }
    );
    const worker = getWorker(host.store.db, result.workerId);
    if (!worker) throw new Error('worker missing');
    return worker;
  };
  const promptsTo = (conversationId: string) =>
    host.acp.prompts.filter((prompt) => prompt.conversationId === conversationId);
  const lastPrompt = (conversationId: string) => promptsTo(conversationId).at(-1)?.text;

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
    await orchestrator.dispose();
    await host.dispose();
  });

  it('ends a running worker session, starts it again and tells it to carry on', async () => {
    const worker = await spawn('Look around');
    const before = promptsTo(worker.conversationId).length;

    expect(await host.service.restartWorker({ workerId: worker.id })).toMatchObject({
      success: true,
    });
    await settle();

    expect(host.acp.terminated).toContain(worker.conversationId);
    expect(getWorker(host.store.db, worker.id)).toMatchObject({
      status: 'running',
      statusReason: null,
      endedAt: null,
    });
    expect(promptsTo(worker.conversationId)).toHaveLength(before + 1);
    expect(lastPrompt(worker.conversationId)).toContain('restarted');
  });

  it('brings a stopped worker back', async () => {
    const worker = await spawn('Look around');
    await callToolOk(host, agent.conversationId, 'stop_worker', { workerId: worker.id });
    expect(getWorker(host.store.db, worker.id)?.status).toBe('stopped');

    expect(await host.service.restartWorker({ workerId: worker.id })).toMatchObject({
      success: true,
    });
    await settle();
    expect(getWorker(host.store.db, worker.id)?.status).toBe('running');
  });

  it('restarts the Project Agent session without touching its workers', async () => {
    const worker = await spawn('Look around');
    const before = promptsTo(agent.conversationId).length;

    expect(await host.service.restartProjectAgent({ projectAgentId: agent.id })).toMatchObject({
      success: true,
    });
    await settle();

    expect(host.acp.terminated).toContain(agent.conversationId);
    expect(host.acp.terminated).not.toContain(worker.conversationId);
    expect(getWorker(host.store.db, worker.id)?.status).toBe('running');
    expect(promptsTo(agent.conversationId)).toHaveLength(before + 1);
    expect(lastPrompt(agent.conversationId)).toContain('restarted');
  });

  it('removes a worker: its session ends, it leaves the team and the agent is told', async () => {
    const worker = await spawn('Look around');
    const kept = await spawn('Stays');
    const before = promptsTo(agent.conversationId).length;

    expect(await host.service.removeWorker({ workerId: worker.id })).toMatchObject({
      success: true,
    });
    await settle();

    expect(host.acp.terminated).toContain(worker.conversationId);
    expect(getWorker(host.store.db, worker.id)).toBeNull();
    expect(getWorker(host.store.db, kept.id)?.status).toBe('running');
    expect(promptsTo(agent.conversationId)).toHaveLength(before + 1);
    expect(lastPrompt(agent.conversationId)).toContain('removed your worker "Look around"');
    expect(await host.service.removeWorker({ workerId: worker.id })).toMatchObject({
      success: false,
      error: { type: 'not-found' },
    });
  });

  it('says so when the worker or the agent is gone', async () => {
    expect(await host.service.restartWorker({ workerId: 'nope' })).toMatchObject({
      success: false,
      error: { type: 'not-found' },
    });
    expect(await host.service.restartProjectAgent({ projectAgentId: 'nope' })).toMatchObject({
      success: false,
      error: { type: 'not-found' },
    });
  });
});
