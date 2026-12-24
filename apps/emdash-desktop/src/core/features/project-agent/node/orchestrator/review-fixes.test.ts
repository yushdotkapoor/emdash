import { LOCAL_HOST_REF } from '@emdash/core/primitives/host/api';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectAgent } from '@core/primitives/project-agent/api/types';
import { getWorker, listWorkers } from '../repo/workers-repo';
import { ProjectAgentOrchestrator } from './orchestrator';
import { callTool, callToolOk, createFakeHost, type FakeHost } from './test-support';

/** Regressions found by the whole-branch review. */
describe('review regressions', () => {
  let host: FakeHost;
  let orchestrator: ProjectAgentOrchestrator;
  let agent: ProjectAgent;

  const REPORT = { summary: 'Done.', outcome: 'done', evidence: [] };
  const settle = async () => {
    await orchestrator.settled();
    await new Promise((resolve) => setTimeout(resolve, 20));
    await orchestrator.settled();
  };
  const spawn = async (title: string, role = 'implementer') => {
    const result = await callToolOk<{ workerId: string }>(
      host,
      agent.conversationId,
      'spawn_worker',
      { role, title, brief: 'Do it.', tier: 'light', tierReason: 'small', ruleIds: [] }
    );
    const worker = getWorker(host.store.db, result.workerId);
    if (!worker) throw new Error('worker missing');
    return worker;
  };
  const promptsTo = (conversationId: string) =>
    host.acp.prompts.filter((prompt) => prompt.conversationId === conversationId);
  const status = (workerId: string) => getWorker(host.store.db, workerId)?.status;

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

  it('a message brings a stopped worker back although its old session is closed', async () => {
    const worker = await spawn('Fix');
    await callToolOk(host, agent.conversationId, 'stop_worker', { workerId: worker.id });
    host.acp.close(worker.conversationId);
    const before = promptsTo(agent.conversationId).length;

    await callTool(host, agent.conversationId, 'send_message', { to: worker.id, body: 'Go on.' });
    await settle();

    expect(status(worker.id)).toBe('running');
    expect(promptsTo(agent.conversationId)).toHaveLength(before);
  });

  it('a message brings a failed worker back although its last turn errored', async () => {
    const worker = await spawn('Fix');
    host.acp.beginTurn(worker.conversationId, 'initial');
    host.acp.endTurn(worker.conversationId, { errored: true });
    await settle();
    expect(status(worker.id)).toBe('failed');
    const before = promptsTo(agent.conversationId).length;

    await callTool(host, agent.conversationId, 'send_message', { to: worker.id, body: 'Retry.' });
    await settle();

    expect(status(worker.id)).toBe('running');
    expect(promptsTo(agent.conversationId)).toHaveLength(before);

    // Once the resumed session has worked, a new error counts again.
    const prompt = promptsTo(worker.conversationId).at(-1);
    host.acp.beginTurn(worker.conversationId, prompt?.promptId ?? '');
    host.acp.endTurn(worker.conversationId, { errored: true });
    await settle();
    expect(status(worker.id)).toBe('failed');
  });

  it('a worker that reported stays reported after a permission prompt clears', async () => {
    const worker = await spawn('Fix');
    host.acp.beginTurn(worker.conversationId, 'initial');
    await callTool(host, worker.conversationId, 'report_findings', REPORT);
    await settle();
    expect(status(worker.id)).toBe('reported');

    host.acp.setPermissions(worker.conversationId, 1);
    await settle();
    expect(status(worker.id)).toBe('awaiting-input');
    host.acp.setPermissions(worker.conversationId, 0);
    await settle();
    expect(status(worker.id)).toBe('reported');
  });

  it('does not run a held call the channel has already given up on', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    host.acp.onStart = async () => {
      await gate;
    };
    const input = (title: string) => ({
      role: 'investigator',
      title,
      brief: 'b',
      tier: 'light',
      tierReason: 's',
      ruleIds: [],
    });
    const first = host.channel.pushCall(agent.conversationId, 'spawn_worker', input('A'));
    const second = host.channel.pushCall(agent.conversationId, 'spawn_worker', input('B'));
    await new Promise((resolve) => setTimeout(resolve, 30));
    // The channel timed the second call out: its agent was told to retry later.
    host.channel.pending.update((list) => list.filter((call) => call.callId !== second.callId));
    await new Promise((resolve) => setTimeout(resolve, 30));
    host.acp.onStart = null;
    release();
    await host.channel.waitForResponse(first.callId);
    await settle();

    expect(listWorkers(host.store.db, agent.id).map((worker) => worker.title)).toEqual(['A']);
  });

  it('tells the sender when a message it was told was accepted is refused', async () => {
    const before = promptsTo(agent.conversationId).length;
    await callTool(host, agent.conversationId, 'send_message', { to: 'no-such-id', body: 'hi' });
    await settle();

    const notices = promptsTo(agent.conversationId).slice(before);
    expect(notices).toHaveLength(1);
    expect(notices[0]?.text).toContain('emdash notice');
    expect(notices[0]?.text).toContain('was not delivered');
  });

  it('ends the session and the registration of a worker whose start failed', async () => {
    host.acp.failStart = 'claude: command not found';
    const result = await callTool(host, agent.conversationId, 'spawn_worker', {
      role: 'implementer',
      provider: 'claude',
      title: 'Broken',
      brief: 'b',
      tier: 'light',
      tierReason: 's',
      ruleIds: [],
    });
    expect(result).toMatchObject({ ok: false, code: 'spawn-failed' });
    expect(listWorkers(host.store.db, agent.id)).toEqual([]);
    // Only the agent's own session is left: the worker's was ended and taken off the channel.
    expect(host.acp.terminated).toHaveLength(1);
    expect([...host.channel.registered.keys()]).toEqual([agent.conversationId]);
  });
});
