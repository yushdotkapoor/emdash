import { LOCAL_HOST_REF } from '@emdash/core/primitives/host/api';
import { waitFor } from '@emdash/shared/testing';
import { snapshot } from '@emdash/wire/state';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseEnvelope } from '@core/primitives/project-agent/api/event-envelope';
import type { ProjectAgent, Worker } from '@core/primitives/project-agent/api/types';
import { listFindings } from '../repo/findings-repo';
import { getWorker } from '../repo/workers-repo';
import { readyUsage } from './fake-usage';
import { ProjectAgentOrchestrator } from './orchestrator';
import { isTurnFinished, REMINDER_TEXT } from './session-observer';
import {
  callTool,
  callToolOk,
  createFakeHost,
  idleSessionState,
  type FakeHost,
} from './test-support';

const REPORT = {
  summary: 'The retry loop never stops.',
  outcome: 'done',
  evidence: [{ claim: 'no attempt counter', source: 'src/retry.ts:42' }],
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 40));

describe('session observer', () => {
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

  async function spawn(input: Record<string, unknown> = {}): Promise<Worker> {
    const result = await callToolOk<{ workerId: string }>(
      host,
      agent.conversationId,
      'spawn_worker',
      {
        role: 'investigator',
        title: 'Find the cause',
        brief: 'Find out why the retry loops.',
        tier: 'standard',
        tierReason: 'Needs a careful read.',
        ruleIds: [],
        ...input,
      }
    );
    return fresh(result.workerId);
  }
  const fresh = (workerId: string): Worker => {
    const worker = getWorker(host.store.db, workerId);
    if (!worker) throw new Error(`no worker ${workerId}`);
    return worker;
  };
  const promptsTo = (conversationId: string) =>
    host.acp.prompts.filter((prompt) => prompt.conversationId === conversationId);
  const status = (worker: Worker) => fresh(worker.id).status;

  it('knows a finished turn from a busy, queued or blocked one', () => {
    expect(isTurnFinished(idleSessionState())).toBe(true);
    expect(isTurnFinished(idleSessionState({ isGenerating: true }))).toBe(false);
    expect(
      isTurnFinished(idleSessionState({ queuedPrompts: [{ id: 'q1', text: 'next' }] as never }))
    ).toBe(false);
    host.acp.setPermissions('c', 1);
    expect(isTurnFinished(snapshot(host.acp.state('c')).value)).toBe(false);
  });

  it('tells the Project Agent once when a worker reports, and sends no reminder', async () => {
    const worker = await spawn();
    host.acp.beginTurn(worker.conversationId, 'initial');
    expect(await callTool(host, worker.conversationId, 'report_findings', REPORT)).toEqual({
      ok: true,
      result: { accepted: true },
    });
    host.acp.endTurn(worker.conversationId);
    await waitFor(() => promptsTo(agent.conversationId).length === 1);
    await settle();

    expect(status(worker)).toBe('reported');
    expect(listFindings(host.store.db, worker.id)).toMatchObject([
      { summary: REPORT.summary, outcome: 'done', source: 'reported' },
    ]);
    const [notice] = promptsTo(agent.conversationId);
    expect(notice?.text).toContain('Worker report from');
    expect(notice?.text).toContain(REPORT.summary);
    expect(promptsTo(agent.conversationId)).toHaveLength(1);
    expect(promptsTo(worker.conversationId)).toEqual([]);
    // The notice woke the Project Agent's session through the normal start path.
    expect(host.acp.started.some((entry) => entry.conversationId === agent.conversationId)).toBe(
      true
    );
  });

  it('reminds a worker that ended without a report once, then captures its last message', async () => {
    const worker = await spawn();
    host.acp.beginTurn(worker.conversationId, 'initial');
    host.acp.endTurn(worker.conversationId);
    await waitFor(() => promptsTo(worker.conversationId).length === 1);
    const [reminder] = promptsTo(worker.conversationId);
    expect(parseEnvelope(reminder?.text ?? '')).toEqual({
      event: { kind: 'reminder', id: expect.any(String), workerId: worker.id },
      body: REMINDER_TEXT,
    });
    expect(status(worker)).toBe('running');
    expect(listFindings(host.store.db, worker.id)).toEqual([]);

    host.acp.lastAssistantText.set(worker.conversationId, 'I think the counter is missing.');
    host.acp.beginTurn(worker.conversationId, reminder?.promptId ?? '');
    host.acp.endTurn(worker.conversationId);
    await waitFor(() => status(worker) === 'reported');
    await waitFor(() => promptsTo(agent.conversationId).length === 1);
    await settle();

    expect(promptsTo(worker.conversationId)).toHaveLength(1);
    expect(listFindings(host.store.db, worker.id)).toMatchObject([
      {
        summary: 'I think the counter is missing.',
        outcome: 'needs-decision',
        source: 'captured',
        evidence: [],
      },
    ]);
    expect(promptsTo(agent.conversationId)[0]?.text).toContain('without calling report_findings');
  });

  it('captures a placeholder when the silent worker said nothing at all', async () => {
    const worker = await spawn();
    host.acp.beginTurn(worker.conversationId, 'initial');
    host.acp.endTurn(worker.conversationId);
    await waitFor(() => promptsTo(worker.conversationId).length === 1);
    host.acp.beginTurn(worker.conversationId, promptsTo(worker.conversationId)[0]?.promptId ?? '');
    host.acp.endTurn(worker.conversationId);
    await waitFor(() => listFindings(host.store.db, worker.id).length === 1);
    expect(listFindings(host.store.db, worker.id)[0]?.summary).toBe('Worker ended without output');
  });

  it('expects nothing of a turn the user started', async () => {
    const worker = await spawn();
    host.acp.beginTurn(worker.conversationId, 'initial');
    await callTool(host, worker.conversationId, 'report_findings', REPORT);
    host.acp.endTurn(worker.conversationId);
    await waitFor(() => promptsTo(agent.conversationId).length === 1);

    host.acp.beginTurn(worker.conversationId, 'typed-by-the-user');
    await settle();
    host.acp.endTurn(worker.conversationId);
    await settle();
    host.acp.beginTurn(worker.conversationId, 'typed-by-the-user-again');
    host.acp.endTurn(worker.conversationId);
    await settle();

    expect(promptsTo(worker.conversationId)).toEqual([]);
    expect(promptsTo(agent.conversationId)).toHaveLength(1);
    expect(listFindings(host.store.db, worker.id)).toHaveLength(1);
    expect(status(worker)).toBe('reported');
  });

  it('shows a worker that waits for a permission as awaiting input, and back', async () => {
    const worker = await spawn({ provider: 'codex' });
    host.acp.beginTurn(worker.conversationId, 'initial');
    host.acp.setPermissions(worker.conversationId, 1);
    await waitFor(() => status(worker) === 'awaiting-input');
    expect(host.service.teamView('p1').agents[0]?.rollup).toBe('awaiting-input');
    host.acp.setPermissions(worker.conversationId, 0);
    await waitFor(() => status(worker) === 'running');
    // Waiting for the user is not a finished turn: nobody was reminded.
    expect(promptsTo(worker.conversationId)).toEqual([]);
  });

  it('marks a worker failed when its turn errors and tells the Project Agent', async () => {
    const worker = await spawn();
    host.acp.beginTurn(worker.conversationId, 'initial');
    host.acp.endTurn(worker.conversationId, { errored: true });
    await waitFor(() => status(worker) === 'failed');
    await waitFor(() => promptsTo(agent.conversationId).length === 1);
    expect(fresh(worker.id).statusReason).toBeTruthy();
    expect(fresh(worker.id).endedAt).not.toBeNull();
    expect(promptsTo(agent.conversationId)[0]?.text).toContain(worker.id);
    expect(promptsTo(agent.conversationId)[0]?.text).toContain('failed');
    expect(promptsTo(worker.conversationId)).toEqual([]);
  });

  it('a turn that ends on a usage limit says so', async () => {
    const worker = await spawn();
    expect(worker.provider).toBe('codex');
    host.usage.set([
      readyUsage('codex', host.now(), [
        {
          id: 'codex:primary',
          label: '5-hour',
          usedPercent: 100,
          resetsAt: host.now() + 3_600_000,
        },
      ]),
    ]);
    host.acp.beginTurn(worker.conversationId, 'initial');
    host.acp.endTurn(worker.conversationId, { errored: true });
    await waitFor(() => status(worker) === 'failed');
    await waitFor(() => promptsTo(agent.conversationId).length === 1);
    expect(fresh(worker.id).statusReason).toContain('codex is out of usage (5-hour');
    expect(promptsTo(agent.conversationId)[0]?.text).toContain('codex is out of usage');
    expect(host.usage.refreshes.count).toBe(1);
    expect(host.notifications).toHaveLength(1);
  });

  it('an error without a full window keeps the old reason', async () => {
    const worker = await spawn();
    host.acp.beginTurn(worker.conversationId, 'initial');
    host.acp.endTurn(worker.conversationId, { errored: true });
    await waitFor(() => status(worker) === 'failed');
    expect(fresh(worker.id).statusReason).toBe('The last turn ended with an error.');
    expect(host.notifications).toEqual([]);
  });

  it('marks a worker failed when its session closes', async () => {
    const worker = await spawn();
    host.acp.close(worker.conversationId);
    await waitFor(() => status(worker) === 'failed');
    await waitFor(() => promptsTo(agent.conversationId).length === 1);
  });

  it('keeps a worker that already reported as reported when its session closes', async () => {
    const worker = await spawn();
    host.acp.beginTurn(worker.conversationId, 'initial');
    await callTool(host, worker.conversationId, 'report_findings', REPORT);
    host.acp.endTurn(worker.conversationId);
    await waitFor(() => status(worker) === 'reported');
    const told = promptsTo(agent.conversationId).length;
    host.acp.close(worker.conversationId);
    await settle();
    expect(status(worker)).toBe('reported');
    // No "worker failed" notice for the Project Agent.
    expect(promptsTo(agent.conversationId)).toHaveLength(told);
  });

  it('leaves a worker alone while its idle session is only suspended', async () => {
    const worker = await spawn();
    host.acp
      .state(worker.conversationId)
      .update((previous) => ({ ...previous, lifecycle: 'closed', suspended: true }));
    await settle();
    expect(status(worker)).toBe('running');
  });

  it('records the model a session really runs on and warns when it is not the one asked for', async () => {
    host.deps.modelCheckTimeoutMs = 2_000;
    host.acp.onStart = (conversationId) => {
      if (conversationId !== agent.conversationId) host.acp.reportModel(conversationId, 'default');
    };
    const result = await callToolOk<{
      workerId: string;
      requestedModel: string;
      effectiveModel: string;
    }>(host, agent.conversationId, 'spawn_worker', {
      role: 'investigator',
      provider: 'claude',
      title: 'Find the cause',
      brief: 'Find out why.',
      tier: 'standard',
      tierReason: 'Needs care.',
      ruleIds: [],
    });
    // The Project Agent is told in the spawn result.
    expect(result).toMatchObject({ requestedModel: 'opus', effectiveModel: 'default' });
    expect(fresh(result.workerId)).toMatchObject({
      requestedModel: 'opus',
      effectiveModel: 'default',
    });
    const { warnings } = host.service.teamView('p1');
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('opus');
    expect(warnings[0]).toContain('default');
    expect(warnings[0]).toContain('Find the cause');
  });

  it('records a matching model without a warning', async () => {
    const worker = await spawn();
    host.acp.reportModel(worker.conversationId, 'opus');
    await waitFor(() => fresh(worker.id).effectiveModel === 'opus');
    expect(host.service.teamView('p1').warnings).toEqual([]);
  });

  it('stores one finding for a report delivered twice', async () => {
    const worker = await spawn();
    host.acp.beginTurn(worker.conversationId, 'initial');
    host.channel.pushCall(worker.conversationId, 'report_findings', REPORT, 'acknowledge', 'dup-1');
    await host.channel.waitForResponse('dup-1');
    host.channel.responses.length = 0;
    host.channel.pushCall(worker.conversationId, 'report_findings', REPORT, 'acknowledge', 'dup-1');
    expect(await host.channel.waitForResponse('dup-1')).toEqual({
      ok: true,
      result: { accepted: true },
    });
    await settle();
    expect(listFindings(host.store.db, worker.id)).toHaveLength(1);
    expect(promptsTo(agent.conversationId)).toHaveLength(1);
  });

  it('keeps every report of a worker that reports more than once', async () => {
    const worker = await spawn();
    host.acp.beginTurn(worker.conversationId, 'initial');
    await callTool(host, worker.conversationId, 'report_findings', REPORT);
    await callTool(host, worker.conversationId, 'report_findings', {
      ...REPORT,
      summary: 'Second report.',
    });
    await waitFor(() => promptsTo(agent.conversationId).length === 2);
    expect(listFindings(host.store.db, worker.id).map((finding) => finding.summary)).toEqual([
      REPORT.summary,
      'Second report.',
    ]);
    // A second report changes no status; the team view still changes, so the UI reads again.
    const shown = host.service.teamView('p1').agents[0]?.workers[0];
    expect(shown).toMatchObject({ status: 'reported', findingCount: 2 });
  });

  it("rolls the Project Agent's own session into its status", async () => {
    host.acp.beginTurn(agent.conversationId, 'typed-by-the-user');
    await waitFor(() => host.service.teamView('p1').agents[0]?.rollup === 'working');
    host.acp.endTurn(agent.conversationId);
    await waitFor(() => host.service.teamView('p1').agents[0]?.rollup === null);
  });
});
