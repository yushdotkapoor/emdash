import { LOCAL_HOST_REF } from '@emdash/core/primitives/host/api';
import { waitFor } from '@emdash/shared/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '@core/primitives/project-agent/api/tiers';
import type { ProjectAgent, Worker } from '@core/primitives/project-agent/api/types';
import { listUndelivered } from '../repo/messages-repo';
import { getWorker } from '../repo/workers-repo';
import { readyUsage } from './fake-usage';
import { ProjectAgentOrchestrator } from './orchestrator';
import { callTool, callToolOk, createFakeHost, type FakeHost } from './test-support';

const MINUTE = 60_000;

describe('giving a worker its next job', () => {
  let host: FakeHost;
  let orchestrator: ProjectAgentOrchestrator;
  let agent: ProjectAgent;

  beforeEach(async () => {
    host = createFakeHost();
    orchestrator = new ProjectAgentOrchestrator(host.deps);
    orchestrator.start();
    await orchestrator.attachHost(LOCAL_HOST_REF);
    const created = await orchestrator.createProjectAgent({
      projectId: 'p1',
      name: 'Release manager',
      provider: 'claude',
      mode: 'auto',
    });
    if (!created.success) throw new Error(created.error.message);
    agent = created.data;
  });

  afterEach(async () => {
    await orchestrator.dispose();
    await host.dispose();
  });

  const fresh = (id: string) => getWorker(host.store.db, id) as Worker;
  const tool = (name: string, input: unknown) => callTool(host, agent.conversationId, name, input);

  async function spawn(input: Record<string, unknown> = {}): Promise<Worker> {
    const { workerId } = await callToolOk<{ workerId: string }>(
      host,
      agent.conversationId,
      'spawn_worker',
      {
        role: 'implementer',
        title: 'Fix retry',
        brief: 'Fix it.',
        tier: 'standard',
        tierReason: 'A change.',
        ruleIds: [],
        ...input,
      }
    );
    return fresh(workerId);
  }

  /** Runs the worker's current job to its end, leaving it idle with `contextTokens` read. */
  async function finishJob(worker: Worker, contextTokens = 240_000): Promise<void> {
    const { conversationId } = worker;
    host.acp.beginTurn(conversationId, 'job');
    host.acp
      .usage(conversationId)
      .set({ contextUsed: contextTokens, contextSize: 1e6, cost: null });
    await callTool(host, conversationId, 'report_findings', {
      summary: 'Done.',
      outcome: 'done',
      evidence: [],
    });
    host.acp.endTurn(conversationId);
    await waitFor(() => fresh(worker.id).status === 'reported');
    await orchestrator.settled();
  }

  /** Sends the job and returns the options set on the session for it, in order. */
  async function give(worker: Worker, job: Record<string, unknown> = {}): Promise<string[]> {
    host.acp.optionsSet.length = 0;
    const before = host.acp.prompts.length;
    expect(await tool('send_message', { to: worker.id, body: 'Next.', ...job })).toMatchObject({
      ok: true,
    });
    await waitFor(() => host.acp.prompts.length > before);
    return host.acp.optionsSet.map(({ configId, value }) => `${configId}=${value}`);
  }

  it('runs a small job on the cheaper model, set before the job is sent', async () => {
    host.service.updateSettings({
      projectId: 'p1',
      settings: {
        ...DEFAULT_SETTINGS,
        tierMap: { ...DEFAULT_SETTINGS.tierMap, claude: { light: 'haiku', standard: 'opus' } },
      },
    });
    const worker = await spawn();
    await finishJob(worker);
    expect(await give(worker, { tier: 'light' })).toEqual(['model=haiku', 'effort=medium']);
    expect(fresh(worker.id)).toMatchObject({ tier: 'light', requestedModel: 'haiku' });
    const mine = host.acp.log.filter((entry) => entry.endsWith(worker.conversationId));
    expect(mine.slice(-3).map((entry) => entry.split(':')[0])).toEqual([
      'setOption',
      'setOption',
      'sendPrompt',
    ]);
  });

  it('keeps a model whose cached history makes it cheaper, and lets go once the cache is cold', async () => {
    const worker = await spawn({ tier: 'max' });
    await finishJob(worker);
    expect(await give(worker, { tier: 'standard' })).toEqual(['effort=medium']);
    expect(fresh(worker.id)).toMatchObject({ tier: 'max', requestedModel: 'fable' });
    await finishJob(worker);
    host.advance(90 * MINUTE);
    expect(await give(worker, { tier: 'standard' })).toEqual(['model=opus', 'effort=medium']);
    expect(fresh(worker.id)).toMatchObject({ tier: 'standard', requestedModel: 'opus' });
  });

  it('moves a stopped worker up, and it comes back on that model after another stop', async () => {
    const worker = await spawn({ tier: 'light' });
    await tool('stop_worker', { workerId: worker.id });
    expect(await give(worker, { tier: 'max' })).toEqual(['model=fable', 'effort=high']);
    expect(fresh(worker.id)).toMatchObject({ tier: 'max', status: 'running' });
    await tool('stop_worker', { workerId: worker.id });
    expect(await give(worker)).toEqual([]);
    expect(host.acp.started.at(-1)?.options).toMatchObject({ model: 'fable', effort: 'high' });
  });

  it('saves an escalation with the chat', async () => {
    const worker = await spawn();
    await tool('escalate_worker', { workerId: worker.id, tier: 'max', reason: 'Harder.' });
    expect(host.conversations.get(worker.conversationId)?.options).toMatchObject({
      model: 'fable',
      effort: 'high',
    });
  });

  it('escalates to the ranked model of its harness, and warns when every one is out', async () => {
    const worker = await spawn();
    const settings = host.service.getSettings('p1');
    const saved = host.service.updateSettings({
      projectId: 'p1',
      settings: {
        ...settings,
        workerRouting: {
          reviewSkipsWorkHarness: true,
          kinds: {
            implementation: {
              all: [{ provider: 'claude' }],
              max: [{ provider: 'claude', model: 'sonnet' }],
            },
          },
        },
      },
    });
    expect(saved.success).toBe(true);
    await tool('escalate_worker', { workerId: worker.id, tier: 'max', reason: 'Harder.' });
    expect(fresh(worker.id)).toMatchObject({ tier: 'max', requestedModel: 'sonnet' });

    host.usage.set([
      readyUsage('claude', host.now(), [
        { id: 'model:sonnet', label: 'Weekly · Sonnet', usedPercent: 100, resetsAt: null },
      ]),
    ]);
    await tool('escalate_worker', { workerId: worker.id, tier: 'max', reason: 'Again.' });
    expect(fresh(worker.id).requestedModel).toBe('sonnet');
    expect(host.service.teamView('p1').warnings.at(-1)).toContain('out of usage');
  });

  it('takes the effort it is given', async () => {
    const worker = await spawn();
    await finishJob(worker);
    expect(await give(worker, { effort: 'high' })).toEqual(['effort=high']);
    expect(await give(worker, { tier: 'standard', effort: 'low' })).toEqual(['effort=low']);
  });

  it('gives a worker from before efforts its tier’s one, but not in the middle of a job', async () => {
    const worker = await spawn();
    const chat = host.conversations.get(worker.conversationId)!;
    chat.options = { mode: 'auto', model: 'opus' };
    expect(await give(worker)).toEqual([]);
    await finishJob(worker);
    expect(await give(worker)).toEqual(['effort=medium']);
    await finishJob(worker);
    expect(await give(worker)).toEqual([]);
  });

  it('does the job anyway when a model is refused, and tells the Project Agent', async () => {
    const worker = await spawn();
    await finishJob(worker);
    host.acp.refusedOptions.add('model');
    expect(await give(worker, { tier: 'max' })).toEqual(['effort=high']);
    expect(fresh(worker.id)).toMatchObject({ tier: 'standard', requestedModel: 'opus' });
    await waitFor(() =>
      host.acp.prompts.some(
        (prompt) =>
          prompt.conversationId === agent.conversationId &&
          prompt.text.includes('could not be moved to the max tier')
      )
    );
  });

  it('keeps what a message asked for until its host is back', async () => {
    const worker = await spawn();
    await finishJob(worker);
    host.acp.failStart = 'host is away';
    await tool('send_message', { to: worker.id, body: 'Next.', tier: 'max', effort: 'xhigh' });
    await orchestrator.settled();
    expect(listUndelivered(host.store.db)).toMatchObject([{ tier: 'max', effort: 'xhigh' }]);
    host.acp.failStart = null;
    host.acp.optionsSet.length = 0;
    await orchestrator.attachHost(LOCAL_HOST_REF);
    await waitFor(() => listUndelivered(host.store.db).length === 0);
    expect(host.acp.optionsSet.map(({ value }) => value)).toEqual(['fable', 'xhigh']);
  });

  it('is only for a Project Agent and its own workers', async () => {
    const worker = await spawn();
    expect(
      await callTool(host, worker.conversationId, 'send_message', {
        to: 'project-agent',
        body: 'Hi.',
        tier: 'max',
      })
    ).toMatchObject({ ok: false, code: 'not-allowed' });
  });

  it('shows the effort a worker runs at, also once it has stopped', async () => {
    const worker = await spawn();
    host.acp.config(worker.conversationId).set({
      availableCommands: [],
      options: [
        {
          type: 'select',
          id: 'effort',
          name: 'Effort',
          category: 'thought_level',
          currentValue: 'xhigh',
          options: [{ value: 'xhigh', name: 'Extra high' }],
        },
      ],
    });
    await waitFor(() => fresh(worker.id).effort === 'xhigh');
    await tool('stop_worker', { workerId: worker.id });
    expect(await tool('list_workers', {})).toMatchObject({
      ok: true,
      result: { workers: [{ id: worker.id, status: 'stopped', effort: 'xhigh' }] },
    });
  });

  it('remembers how much a worker had read and when it last worked', async () => {
    const worker = await spawn();
    host.advance(MINUTE);
    await finishJob(worker, 123_456);
    expect(fresh(worker.id)).toMatchObject({ contextTokens: 123_456, lastActiveAt: host.now() });
    const stopped = await spawn();
    host.acp.beginTurn(stopped.conversationId, 'job');
    host.acp
      .usage(stopped.conversationId)
      .set({ contextUsed: 5_000, contextSize: 1e6, cost: null });
    await orchestrator.settled();
    host.advance(MINUTE);
    await tool('stop_worker', { workerId: stopped.id });
    expect(fresh(stopped.id)).toMatchObject({ contextTokens: 5_000, lastActiveAt: host.now() });
  });
});
