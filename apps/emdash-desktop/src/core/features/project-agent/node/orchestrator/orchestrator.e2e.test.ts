import { LOCAL_HOST_REF } from '@emdash/core/primitives/host/api';
import { afterEach, describe, expect, it } from 'vitest';
import { sessionMcpServerProviders } from '@core/features/conversations/api/node/session-mcp-servers';
import { parseEnvelope } from '@core/primitives/project-agent/api/event-envelope';
import { listFindings } from '../repo/findings-repo';
import { listWorkers } from '../repo/workers-repo';
import { startE2e, type E2e } from './e2e-support';
import { ProjectAgentOrchestrator } from './orchestrator';
import { NO_OUTPUT_SUMMARY, REMINDER_TEXT } from './session-observer';
import { createFakeHost } from './test-support';

const report = (summary: string) => ({
  summary,
  outcome: 'done',
  evidence: [{ claim: summary, source: 'src/retry.ts:42' }],
});

describe('orchestration end to end, on the real agent channel', () => {
  let e2e: E2e | undefined;

  afterEach(async () => {
    await e2e?.dispose();
    e2e = undefined;
  });

  it('runs investigate, implement, review and report through real tool calls', async () => {
    e2e = await startE2e();
    const { host } = e2e;
    await e2e.attach();
    const manager = await e2e.createAgent();
    const managerClient = await e2e.agentOf(manager.conversationId, manager.taskId);
    expect(await managerClient.listToolNames()).toContain('spawn_worker');

    const investigator = await e2e.spawn(manager, {
      role: 'investigator',
      title: 'Find the cause',
      brief: 'Find why the retry loop never stops.',
    });
    const investigatorClient = await e2e.agentOf(investigator.conversationId, investigator.taskId);
    expect(await investigatorClient.listToolNames()).not.toContain('spawn_worker');
    await e2e.call(investigator, 'report_findings', report('The counter is never reset.'));
    await e2e.waitFor(() => e2e?.promptsTo(manager.conversationId).length === 1);

    const implementerBrief = 'Reset the retry counter after a success.';
    const implementer = await e2e.spawn(manager, {
      role: 'implementer',
      title: 'Fix the retry loop',
      brief: implementerBrief,
    });
    expect(implementer.ownsTask).toBe(true);
    const reviewNote = 'I rewrote the loop as a state machine; please check the backoff path.';
    await e2e.call(implementer, 'request_review', { note: reviewNote });
    await e2e.waitFor(() => e2e?.promptsTo(manager.conversationId).length === 2);
    const implementerSummary = 'Counter reset added in one commit.';
    await e2e.call(implementer, 'report_findings', report(implementerSummary));
    await e2e.waitFor(() => e2e?.promptsTo(manager.conversationId).length === 3);

    const reviewer = await e2e.spawn(manager, {
      role: 'reviewer',
      title: 'Review the fix',
      brief: 'Review the retry fix.',
      targetWorkerId: implementer.id,
    });
    // Every worker is its own task; the reviewer's is attached to the implementer's worktree.
    expect(reviewer.ownsTask).toBe(true);
    expect(investigator.ownsTask).toBe(true);
    expect(
      new Set([manager.taskId, investigator.taskId, implementer.taskId, reviewer.taskId]).size
    ).toBe(4);
    expect(host.tasks.get(reviewer.taskId)?.workspaceId).toBe(
      host.tasks.get(implementer.taskId)?.workspaceId
    );
    await e2e.call(reviewer, 'report_findings', report('The change is correct.'));
    await e2e.waitFor(() => e2e?.promptsTo(manager.conversationId).length === 4);
    await e2e.orchestrator.settled();

    const workers = listWorkers(host.store.db, manager.id);
    expect(workers.map((worker) => `${worker.role}:${worker.status}`).sort()).toEqual([
      'implementer:reported',
      'investigator:reported',
      'reviewer:reported',
    ]);
    expect(workers.flatMap((worker) => listFindings(host.store.db, worker.id))).toHaveLength(3);

    // The reviewer is independent: it gets the goal, never how the implementer got there.
    const reviewerPrompt = JSON.stringify(
      host.acp.started.find((entry) => entry.conversationId === reviewer.conversationId)
        ?.initialQueue ?? []
    );
    expect(reviewerPrompt.split(implementerBrief)).toHaveLength(2);
    expect(reviewerPrompt).not.toContain(reviewNote);
    expect(reviewerPrompt).not.toContain(implementerSummary);

    const notices = e2e.promptsTo(manager.conversationId).map((prompt) => prompt.text);
    expect(notices).toHaveLength(4);
    expect(notices[0]).toContain('The counter is never reset.');
    expect(notices[1]).toContain('asks for an independent review');
    expect(notices[1]).toContain(implementer.id);
    expect(notices[2]).toContain(implementerSummary);
    expect(notices[3]).toContain('The change is correct.');
  });

  it('reminds a worker that ends its turn without reporting, then captures its last words', async () => {
    e2e = await startE2e();
    const { host } = e2e;
    await e2e.attach();
    const manager = await e2e.createAgent();
    const worker = await e2e.spawn(manager, {
      role: 'investigator',
      title: 'Find the cause',
    });

    host.acp.beginTurn(worker.conversationId, 'brief');
    host.acp.endTurn(worker.conversationId);
    await e2e.waitFor(() => e2e?.promptsTo(worker.conversationId).length === 1);
    const reminder = e2e.promptsTo(worker.conversationId)[0];
    expect(parseEnvelope(reminder?.text ?? '')).toEqual({
      event: { kind: 'reminder', id: expect.any(String), workerId: worker.id },
      body: REMINDER_TEXT,
    });
    expect(listFindings(host.store.db, worker.id)).toEqual([]);

    host.acp.lastAssistantText.set(worker.conversationId, 'I think the counter is the cause.');
    host.acp.beginTurn(worker.conversationId, reminder?.promptId ?? '');
    host.acp.endTurn(worker.conversationId);
    await e2e.waitFor(() => e2e?.promptsTo(manager.conversationId).length === 1);

    expect(listFindings(host.store.db, worker.id)).toMatchObject([
      {
        source: 'captured',
        outcome: 'needs-decision',
        summary: 'I think the counter is the cause.',
      },
    ]);
    expect(e2e.worker(worker.id).status).toBe('reported');
    expect(e2e.promptsTo(worker.conversationId)).toHaveLength(1);
    expect(NO_OUTPUT_SUMMARY).not.toBe('');
  });

  it('answers a manager tool with coordinator-offline while the desktop is away', async () => {
    e2e = await startE2e({ waitTimeoutMs: 300 });
    await e2e.attach();
    const manager = await e2e.createAgent();
    const client = await e2e.agentOf(manager.conversationId, manager.taskId);
    e2e.detach();
    const result = await client.call('list_workers', {});
    expect(result.isError).toBe(true);
    expect(result.text).toContain('coordinator-offline');
  });
});

describe('a host without the agent channel', () => {
  it('refuses to create a Project Agent and errors nowhere else', async () => {
    const host = createFakeHost();
    host.channel.supported = false;
    const orchestrator = new ProjectAgentOrchestrator(host.deps);
    orchestrator.start();
    try {
      await orchestrator.attachHost(LOCAL_HOST_REF);
      expect(host.service.teamView('p1').hostSupport).toBe('needs-update');
      const created = await orchestrator.createProjectAgent({
        projectId: 'p1',
        name: 'Release manager',
        provider: 'claude',
        mode: 'auto',
      });
      expect(created).toMatchObject({
        success: false,
        error: { type: 'host-unsupported' },
      });
      expect(host.tasks.size).toBe(0);
      // An ordinary conversation on that host starts as before, with nothing injected.
      await expect(
        sessionMcpServerProviders.resolve({
          conversationId: 'some-chat',
          projectId: 'p1',
          taskId: 'some-task',
          host: LOCAL_HOST_REF,
        })
      ).resolves.toEqual([]);
      await orchestrator.settled();
      expect(host.channel.registered.size).toBe(0);
      expect(host.logCalls.filter((entry) => entry.level === 'error')).toEqual([]);
    } finally {
      await orchestrator.dispose();
      await host.dispose();
    }
  });
});
