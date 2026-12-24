import { LOCAL_HOST_REF } from '@emdash/core/primitives/host/api';
import { TOOLSETS } from '@emdash/core/runtimes/agent-channel/api';
import { waitFor } from '@emdash/shared/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectAgent, Worker } from '@core/primitives/project-agent/api/types';
import { getWorker } from '../repo/workers-repo';
import { ProjectAgentOrchestrator } from './orchestrator';
import { callTool, callToolOk, createFakeHost, type FakeHost } from './test-support';

const REPORT = { summary: 'Found it.', outcome: 'done', evidence: [] };

/** A schema-valid input per tool, as the channel would let through. */
const SAMPLE_INPUT: Record<string, unknown> = {
  spawn_worker: {
    role: 'investigator',
    title: 'Sample',
    brief: 'Look.',
    tier: 'light',
    tierReason: 'Small.',
    ruleIds: [],
  },
  report_findings: REPORT,
  send_message: { to: 'nobody', body: 'Hello.' },
  get_findings: { workerId: 'nobody' },
  stop_worker: { workerId: 'nobody' },
  escalate_worker: { workerId: 'nobody', tier: 'max', reason: 'Harder.' },
  propose_rule_change: { kind: 'add', rationale: 'Because.' },
};

describe('team tools', () => {
  let host: FakeHost;
  let orchestrator: ProjectAgentOrchestrator;
  let agent: ProjectAgent;
  let other: ProjectAgent;

  beforeEach(async () => {
    host = createFakeHost();
    host.projects.set('p2', {
      ...host.projects.get('p1')!,
      id: 'p2',
      name: 'Second project',
    });
    orchestrator = new ProjectAgentOrchestrator(host.deps);
    orchestrator.start();
    await orchestrator.attachHost(LOCAL_HOST_REF);
    agent = await createAgent('p1', 'Release manager');
    other = await createAgent('p2', 'Docs manager');
  });

  afterEach(async () => {
    await orchestrator.dispose();
    await host.dispose();
  });

  async function createAgent(projectId: string, name: string): Promise<ProjectAgent> {
    const created = await orchestrator.createProjectAgent({
      projectId,
      name,
      provider: 'claude',
      mode: 'auto',
    });
    if (!created.success) throw new Error(created.error.message);
    return created.data;
  }
  async function spawn(owner: ProjectAgent, input: Record<string, unknown> = {}): Promise<Worker> {
    const result = await callToolOk<{ workerId: string }>(
      host,
      owner.conversationId,
      'spawn_worker',
      {
        role: 'implementer',
        title: 'Fix retry',
        brief: 'Fix it.',
        tier: 'light',
        tierReason: 'Small.',
        ruleIds: [],
        ...input,
      }
    );
    return fresh(result.workerId);
  }
  const fresh = (id: string) => getWorker(host.store.db, id) as Worker;
  const promptsTo = (conversationId: string) =>
    host.acp.prompts.filter((prompt) => prompt.conversationId === conversationId);
  const manager = <T = Record<string, unknown>>(tool: string, input: unknown = {}) =>
    callToolOk<T>(host, agent.conversationId, tool, input);

  it('has a real handler for every tool of both toolsets', async () => {
    const worker = await spawn(agent);
    for (const [toolset, conversationId] of [
      ['manager', agent.conversationId],
      ['worker', worker.conversationId],
    ] as const) {
      for (const definition of TOOLSETS[toolset]) {
        const outcome = await callTool(
          host,
          conversationId,
          definition.name,
          SAMPLE_INPUT[definition.name] ?? {}
        );
        if (!outcome.ok) expect(outcome.code, definition.name).not.toBe('not-implemented');
      }
    }
  });

  it('list_workers shows role, status, tier and both models', async () => {
    const worker = await spawn(agent);
    host.acp.reportModel(worker.conversationId, 'default');
    await waitFor(() => fresh(worker.id).effectiveModel === 'default');
    expect(await manager('list_workers')).toEqual({
      workers: [
        expect.objectContaining({
          id: worker.id,
          title: 'Fix retry',
          role: 'implementer',
          status: 'running',
          tier: 'light',
          requestedModel: 'sonnet',
          effectiveModel: 'default',
          planItemId: null,
        }),
      ],
    });
    expect(await callTool(host, worker.conversationId, 'list_workers', {})).toMatchObject({
      ok: false,
      code: 'not-allowed',
    });
  });

  it("get_findings reads a worker's reports, and only of the caller's own team", async () => {
    const worker = await spawn(agent);
    await callTool(host, worker.conversationId, 'report_findings', REPORT);
    expect(await manager('get_findings', { workerId: worker.id })).toMatchObject({
      findings: [{ summary: 'Found it.', outcome: 'done', source: 'reported' }],
    });
    expect(
      await callTool(host, other.conversationId, 'get_findings', {
        workerId: worker.id,
      })
    ).toMatchObject({ ok: false, code: 'unknown-worker' });
  });

  it('read_messages lists what an agent sent and received, after sinceId', async () => {
    const worker = await spawn(agent);
    const first = await callToolOk<{ messageId: string }>(
      host,
      worker.conversationId,
      'send_message',
      { to: 'project-agent', body: 'one' }
    );
    await manager('send_message', { to: worker.id, body: 'two' });
    const all = await manager<{
      messages: Array<{ body: string; from: string }>;
    }>('read_messages');
    expect(all.messages.map((message) => message.body)).toEqual(['one', 'two']);
    expect(all.messages[0]?.from).toBe(worker.id);
    const later = await manager<{ messages: Array<{ body: string }> }>('read_messages', {
      sinceId: first.messageId,
    });
    expect(later.messages.map((message) => message.body)).toEqual(['two']);
    // Another team sees none of it.
    expect(
      await callToolOk<{ messages: unknown[] }>(host, other.conversationId, 'read_messages', {})
    ).toEqual({ messages: [] });
  });

  it('list_rules gives the enabled rules of the project with their hints', async () => {
    expect((await manager<{ rules: unknown[] }>('list_rules')).rules).toHaveLength(3);
    const disabled = host.service.createRule({
      projectId: 'p1',
      title: 'Disabled rule',
      body: 'Not in force.',
      category: 'general',
      appliesToRoles: [],
      appliesWhen: null,
    });
    if (!disabled.success) throw new Error('setup');
    host.service.updateRule({
      id: disabled.data.id,
      revision: disabled.data.revision,
      patch: { enabled: false },
    });
    const { rules } = await manager<{ rules: Array<Record<string, unknown>> }>('list_rules');
    expect(rules).toHaveLength(3);
    expect(rules[0]).toEqual({
      id: expect.any(String),
      title: expect.any(String),
      category: expect.any(String),
      appliesToRoles: expect.any(Array),
      appliesWhen: rules[0]?.appliesWhen ?? null,
      body: expect.any(String),
    });
    expect(rules.map((rule) => rule.title)).not.toContain('Disabled rule');
  });

  it('propose_rule_change records a pending proposal, and rejects an incomplete one', async () => {
    const result = await manager<{ proposalId: string }>('propose_rule_change', {
      kind: 'add',
      title: 'No force pushes',
      body: 'Never force-push a shared branch.',
      category: 'general',
      rationale: 'A worker almost did.',
    });
    expect(host.service.teamView('p1').pendingProposals).toMatchObject([
      {
        id: result.proposalId,
        kind: 'add',
        projectAgentId: agent.id,
        status: 'pending',
      },
    ]);
    expect(
      await callTool(host, agent.conversationId, 'propose_rule_change', {
        kind: 'add',
        rationale: 'No title or body.',
      })
    ).toMatchObject({ ok: false, code: 'invalid' });
  });

  it('list_project_agents names every Project Agent with its project', async () => {
    expect(await manager('list_project_agents')).toEqual({
      projectAgents: [
        {
          id: agent.id,
          name: 'Release manager',
          projectName: 'Demo project',
          you: true,
        },
        {
          id: other.id,
          name: 'Docs manager',
          projectName: 'Second project',
          you: false,
        },
      ],
    });
  });

  it('list_peers gives a worker the others on its team, and nobody else', async () => {
    const first = await spawn(agent, { title: 'First' });
    const second = await spawn(agent, { title: 'Second' });
    await spawn(other, { title: 'Foreign' });
    expect(await callToolOk(host, first.conversationId, 'list_peers', {})).toEqual({
      projectAgent: { address: 'project-agent', name: 'Release manager' },
      peers: [
        {
          id: second.id,
          title: 'Second',
          role: 'implementer',
          status: 'running',
        },
      ],
    });
    expect(await callTool(host, agent.conversationId, 'list_peers', {})).toMatchObject({
      ok: false,
      code: 'not-allowed',
    });
  });

  it('stop_worker cancels the turn, ends the session and keeps the task', async () => {
    const worker = await spawn(agent);
    await manager('stop_worker', { workerId: worker.id });
    expect(fresh(worker.id)).toMatchObject({
      status: 'stopped',
      endedAt: expect.any(Number),
    });
    const log = host.acp.log.filter((entry) => entry.endsWith(`:${worker.conversationId}`));
    expect(log.slice(-2)).toEqual([
      `cancelTurn:${worker.conversationId}`,
      `terminate:${worker.conversationId}`,
    ]);
    expect(host.tasks.has(worker.taskId)).toBe(true);
    expect(host.channel.unregistered).toContain(worker.conversationId);
    // Its session closing afterwards is not a failure.
    host.acp.close(worker.conversationId);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(fresh(worker.id).status).toBe('stopped');

    const foreign = await spawn(other);
    expect(
      await callTool(host, agent.conversationId, 'stop_worker', {
        workerId: foreign.id,
      })
    ).toMatchObject({ ok: false, code: 'unknown-worker' });
    expect(fresh(foreign.id).status).toBe('running');
  });

  it('stopWorker from the UI stops a worker and reports one that is gone', async () => {
    const worker = await spawn(agent);
    expect(await host.service.stopWorker({ workerId: worker.id })).toEqual({
      success: true,
      data: undefined,
    });
    expect(fresh(worker.id).status).toBe('stopped');
    expect(await host.service.stopWorker({ workerId: 'no-such-worker' })).toMatchObject({
      success: false,
      error: { type: 'not-found' },
    });
  });

  it('escalate_worker changes the model on the live session and tells the worker why', async () => {
    const worker = await spawn(agent);
    host.acp.reportModel(worker.conversationId, 'sonnet', 'model-select');
    await waitFor(() => fresh(worker.id).effectiveModel === 'sonnet');
    const result = await manager('escalate_worker', {
      workerId: worker.id,
      tier: 'max',
      reason: 'It keeps missing the race condition.',
    });
    expect(result).toMatchObject({
      workerId: worker.id,
      tier: 'max',
      requestedModel: 'fable',
    });
    expect(host.acp.optionsSet).toEqual([
      {
        conversationId: worker.conversationId,
        configId: 'model-select',
        value: 'fable',
      },
      { conversationId: worker.conversationId, configId: 'effort', value: 'high' },
    ]);
    expect(result).toMatchObject({ effort: 'high' });
    expect(fresh(worker.id)).toMatchObject({
      tier: 'max',
      requestedModel: 'fable',
    });
    await waitFor(() => promptsTo(worker.conversationId).length === 1);
    expect(promptsTo(worker.conversationId)[0]?.text).toContain(
      'It keeps missing the race condition.'
    );
  });

  it('escalate_worker raises only the effort when the tier stays the same', async () => {
    const worker = await spawn(agent, { provider: 'codex' });
    const result = await manager('escalate_worker', {
      workerId: worker.id,
      tier: worker.tier,
      effort: 'high',
      reason: 'The tests still fail.',
    });
    expect(result).toMatchObject({ tier: worker.tier, effort: 'high' });
    expect(host.acp.optionsSet).toEqual([
      { conversationId: worker.conversationId, configId: 'reasoning_effort', value: 'high' },
    ]);
    await waitFor(() => promptsTo(worker.conversationId).length === 1);
    const told = promptsTo(worker.conversationId)[0]?.text;
    expect(told).toContain('set your effort to high');
    expect(told).not.toContain('model tier');
    expect(told).toContain('The tests still fail.');
  });

  it('escalate_worker says so when the tier has no model for the provider', async () => {
    const worker = await spawn(agent, { provider: 'codex' });
    expect(
      await callTool(host, agent.conversationId, 'escalate_worker', {
        workerId: worker.id,
        tier: 'max',
        reason: 'Harder than expected.',
      })
    ).toMatchObject({ ok: false, code: 'no-model-for-tier' });
    expect(host.acp.optionsSet).toEqual([]);
    expect(fresh(worker.id).tier).toBe('light');
  });

  it('request_review tells the Project Agent which worker to review, with the note', async () => {
    const worker = await spawn(agent);
    await callToolOk(host, worker.conversationId, 'request_review', {
      note: 'Two commits on the branch.',
    });
    await waitFor(() => promptsTo(agent.conversationId).length === 1);
    const text = promptsTo(agent.conversationId)[0]?.text ?? '';
    expect(text).toContain(worker.id);
    expect(text).toContain('Two commits on the branch.');

    const investigator = await spawn(agent, { role: 'investigator' });
    expect(await callTool(host, investigator.conversationId, 'request_review', {})).toMatchObject({
      ok: false,
      code: 'not-reviewable',
    });
  });
});
