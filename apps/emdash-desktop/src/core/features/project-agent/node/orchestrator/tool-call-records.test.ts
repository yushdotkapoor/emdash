import { LOCAL_HOST_REF } from '@emdash/core/primitives/host/api';
import type { ChannelCall } from '@emdash/core/runtimes/agent-channel/api';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  TOOL_CALL_ERROR_MESSAGE_MAX,
  type PlanItem,
  type ProjectAgent,
  type Worker,
} from '@core/primitives/project-agent/api/types';
import { listToolCalls } from '../repo/tool-calls-repo';
import { getWorker } from '../repo/workers-repo';
import { ProjectAgentOrchestrator } from './orchestrator';
import { callTool, createFakeHost, type FakeHost } from './test-support';
import { recordToolCall } from './tool-call-recorder';

const SPAWN = {
  role: 'implementer',
  title: 'Fix retry',
  brief: 'Fix it.',
  tier: 'light',
  tierReason: 'Small.',
  ruleIds: [],
};

describe('tool call records', () => {
  let host: FakeHost;
  let orchestrator: ProjectAgentOrchestrator;
  let agent: ProjectAgent;
  let other: ProjectAgent;

  beforeEach(async () => {
    host = createFakeHost();
    orchestrator = new ProjectAgentOrchestrator(host.deps);
    orchestrator.start();
    await orchestrator.attachHost(LOCAL_HOST_REF);
    agent = await createAgent('Release manager');
    other = await createAgent('Docs manager');
  });

  afterEach(async () => {
    await orchestrator.dispose();
    await host.dispose();
  });

  async function createAgent(name: string): Promise<ProjectAgent> {
    const created = await orchestrator.createProjectAgent({
      projectId: 'p1',
      name,
      provider: 'claude',
      mode: 'auto',
    });
    if (!created.success) throw new Error(created.error.message);
    return created.data;
  }

  /** A call as the channel hands it on when the provider sent `toolUseId` with it. */
  const call = (conversationId: string, tool: string, input: unknown, toolUseId?: string) =>
    callTool(host, conversationId, tool, input, undefined, toolUseId);
  const records = (owner: ProjectAgent = agent) => listToolCalls(host.store.db, owner.id);
  const viewed = (owner: ProjectAgent = agent) =>
    host.deps.service.teamView('p1').agents.find((entry) => entry.id === owner.id)?.toolCalls;

  async function spawn(toolUseId: string, input: Record<string, unknown> = {}): Promise<Worker> {
    const outcome = await call(
      agent.conversationId,
      'spawn_worker',
      { ...SPAWN, ...input },
      toolUseId
    );
    if (!outcome.ok) throw new Error(outcome.message);
    return getWorker(host.store.db, (outcome.result as { workerId: string }).workerId) as Worker;
  }

  async function plan(titles: string[]): Promise<PlanItem[]> {
    const outcome = await call(agent.conversationId, 'plan_set', {
      items: titles.map((title) => ({ title })),
    });
    if (!outcome.ok) throw new Error(outcome.message);
    return (outcome.result as { items: PlanItem[] }).items;
  }

  it('records the worker a spawn_worker call created, under the calling agent', async () => {
    const worker = await spawn('toolu_spawn1');
    expect(records()).toEqual([
      {
        toolUseId: 'toolu_spawn1',
        conversationId: agent.conversationId,
        projectAgentId: agent.id,
        tool: 'spawn_worker',
        ok: true,
        workerId: worker.id,
        planItemId: null,
        label: 'Fix retry',
        planStatus: null,
        itemCount: null,
        errorCode: null,
        errorMessage: null,
        createdAt: expect.any(Number),
      },
    ]);
    // The team view carries it for that agent and for no other.
    expect(viewed()).toEqual(records());
    expect(viewed(other)).toEqual([]);
    expect(records(other)).toEqual([]);
  });

  it('records the plan item a worker was spawned for', async () => {
    const [item] = await plan(['Write the fix']);
    const worker = await spawn('toolu_spawn2', { planItemId: item!.id });
    expect(records()).toMatchObject([
      { tool: 'spawn_worker', workerId: worker.id, planItemId: item!.id, label: 'Fix retry' },
    ]);
  });

  it('records the code and message a failed call was answered with', async () => {
    const outcome = await call(
      agent.conversationId,
      'stop_worker',
      { workerId: 'nobody' },
      'toolu_stop1'
    );
    expect(outcome).toMatchObject({ ok: false, code: 'unknown-worker' });
    expect(records()).toMatchObject([
      {
        toolUseId: 'toolu_stop1',
        tool: 'stop_worker',
        ok: false,
        workerId: null,
        label: null,
        errorCode: 'unknown-worker',
        errorMessage: (outcome as { message: string }).message,
      },
    ]);
  });

  it("never names another agent's worker or plan item", async () => {
    const worker = await spawn('toolu_spawn3');
    const [item] = await plan(['Write the fix']);
    await call(other.conversationId, 'stop_worker', { workerId: worker.id }, 'toolu_o1');
    await call(
      other.conversationId,
      'plan_update',
      { itemId: item!.id, status: 'done' },
      'toolu_o2'
    );
    expect(records(other)).toMatchObject([
      { tool: 'stop_worker', ok: false, workerId: null, label: null },
      { tool: 'plan_update', ok: false, planItemId: null, label: null, planStatus: null },
    ]);
    expect(records().map((record) => record.toolUseId)).toEqual(['toolu_spawn3']);
  });

  it('names the worker of stop_worker and escalate_worker', async () => {
    const worker = await spawn('toolu_spawn4');
    await call(
      agent.conversationId,
      'escalate_worker',
      { workerId: worker.id, tier: 'max', reason: 'Harder.' },
      'toolu_esc1'
    );
    await call(agent.conversationId, 'stop_worker', { workerId: worker.id }, 'toolu_stop2');
    expect(records().slice(1)).toMatchObject([
      { tool: 'escalate_worker', workerId: worker.id, label: 'Fix retry' },
      { tool: 'stop_worker', ok: true, workerId: worker.id, label: 'Fix retry' },
    ]);
  });

  it('records what the plan tools changed', async () => {
    const set = await call(
      agent.conversationId,
      'plan_set',
      { items: [{ title: 'Write the fix' }, { title: 'Review it' }] },
      'toolu_plan1'
    );
    const [first] = (set as { result: { items: PlanItem[] } }).result.items;
    await call(
      agent.conversationId,
      'plan_update',
      { itemId: first!.id, status: 'in-review' },
      'toolu_plan2'
    );
    await call(
      agent.conversationId,
      'plan_update',
      { itemId: first!.id, note: 'Waiting.' },
      'toolu_plan3'
    );
    expect(records()).toMatchObject([
      { tool: 'plan_set', ok: true, itemCount: 2, planItemId: null, label: null },
      {
        tool: 'plan_update',
        ok: true,
        planItemId: first!.id,
        label: 'Write the fix',
        planStatus: 'in-review',
      },
      { tool: 'plan_update', planItemId: first!.id, label: 'Write the fix', planStatus: null },
    ]);
  });

  it("records a worker's request_review under the worker's own conversation", async () => {
    const worker = await spawn('toolu_spawn5');
    await call(worker.conversationId, 'request_review', {}, 'toolu_rev1');
    expect(records().at(-1)).toMatchObject({
      toolUseId: 'toolu_rev1',
      conversationId: worker.conversationId,
      projectAgentId: agent.id,
      tool: 'request_review',
      workerId: worker.id,
      label: 'Fix retry',
    });
  });

  it('records nothing for a call without a well-formed tool-use id', async () => {
    await call(agent.conversationId, 'spawn_worker', SPAWN);
    await call(agent.conversationId, 'spawn_worker', SPAWN, 'not an id; DROP TABLE');
    await call(agent.conversationId, 'spawn_worker', SPAWN, 'a'.repeat(129));
    await call(agent.conversationId, 'stop_worker', { workerId: 'nobody' }, '');
    expect(records()).toEqual([]);
  });

  it('records a read-only or acknowledged call only when a held one failed', async () => {
    const worker = await spawn('toolu_spawn6');
    await call(agent.conversationId, 'list_workers', {}, 'toolu_r1');
    await call(agent.conversationId, 'get_findings', { workerId: 'nobody' }, 'toolu_r2');
    // Acknowledged: its agent was answered "accepted" before the coordinator saw it.
    await call(worker.conversationId, 'send_message', { to: 'nobody', body: 'Hi.' }, 'toolu_r3');
    expect(records().slice(1)).toMatchObject([
      { toolUseId: 'toolu_r2', tool: 'get_findings', ok: false, errorCode: 'unknown-worker' },
    ]);
  });

  it('keeps one record when a call is answered again from the record of applied calls', async () => {
    const pushed = host.channel.pushCall(
      agent.conversationId,
      'plan_set',
      { items: [{ title: 'One' }] },
      'wait',
      'call-again',
      'toolu_again'
    );
    await host.channel.waitForResponse(pushed.callId);
    host.channel.responses.length = 0;
    host.channel.pushCall(
      agent.conversationId,
      'plan_set',
      { items: [{ title: 'One' }] },
      'wait',
      'call-again',
      'toolu_again'
    );
    await host.channel.waitForResponse('call-again');
    expect(records()).toMatchObject([{ toolUseId: 'toolu_again', tool: 'plan_set', itemCount: 1 }]);
  });

  describe('recordToolCall', () => {
    const failing = (toolUseId: string, message = 'No.'): Parameters<typeof recordToolCall>[1] => ({
      call: {
        callId: `call-${toolUseId}`,
        seq: 1,
        conversationId: agent.conversationId,
        tool: 'stop_worker',
        input: { workerId: 'nobody' },
        delivery: 'wait',
        receivedAt: 1,
        toolUseId,
      } satisfies ChannelCall,
      projectAgent: agent,
      worker: null,
      outcome: { ok: false, code: 'unknown-worker', message },
      now: 5,
    });

    it('keeps only the newest records of an agent', () => {
      for (let index = 0; index < 5; index += 1) {
        expect(recordToolCall(host.store.db, failing(`toolu_${index}`), { keep: 3 })).toBe(true);
      }
      expect(records().map((record) => record.toolUseId)).toEqual([
        'toolu_2',
        'toolu_3',
        'toolu_4',
      ]);
    });

    it('bounds the error text it stores', () => {
      recordToolCall(host.store.db, failing('toolu_long', 'x'.repeat(5_000)));
      const [record] = records();
      expect(record?.errorMessage).toHaveLength(TOOL_CALL_ERROR_MESSAGE_MAX);
      expect(record?.errorMessage?.endsWith('…')).toBe(true);
    });

    it('stores nothing for an id the channel should not have let through', () => {
      expect(recordToolCall(host.store.db, failing('toolu 1'))).toBe(false);
      expect(records()).toEqual([]);
    });
  });
});
