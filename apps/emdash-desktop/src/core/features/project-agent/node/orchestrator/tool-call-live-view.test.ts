import { LOCAL_HOST_REF } from '@emdash/core/primitives/host/api';
import { createScope, type Scope } from '@emdash/shared/concurrency';
import { observe, remote } from '@emdash/wire/state';
import { createTestWire } from '@emdash/wire/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PlanItem, ProjectAgent } from '@core/primitives/project-agent/api/types';
import { projectAgentContract, type TeamView } from '../../api/contract';
import { createProjectAgentWireController } from '../wire-controller';
import { ProjectAgentOrchestrator } from './orchestrator';
import { callTool, createFakeHost, type FakeHost } from './test-support';

const SPAWN = {
  role: 'implementer',
  title: 'Fix retry',
  brief: 'Fix it.',
  tier: 'light',
  tierReason: 'Small.',
  ruleIds: [],
};

/**
 * The chat draws the card of an emdash tool call from the call's record, which it reads from
 * the team live model. So the model has to push a view that carries the record as soon as the
 * call is answered, with nothing else happening in the team afterwards.
 */
describe('the team live model after a card tool call is answered', () => {
  let host: FakeHost;
  let orchestrator: ProjectAgentOrchestrator;
  let agent: ProjectAgent;
  let scope: Scope;
  let pushed: TeamView[];
  const cleanups: Array<() => Promise<void>> = [];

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

    // The renderer's own path: the wire controller's live model, observed through a remote.
    const owner = createProjectAgentWireController({ service: host.deps.service });
    const wire = createTestWire(projectAgentContract, owner.impl);
    scope = createScope({ label: 'tool-call-live-view-test' });
    pushed = [];
    const team = remote(projectAgentContract.team, wire.client.team);
    observe(
      team({ projectId: 'p1' }).states.value,
      (snapshot) => {
        if (snapshot.value !== undefined) pushed.push(snapshot.value);
      },
      { scope }
    );
    cleanups.push(async () => {
      await scope.dispose();
      await team.dispose();
      await wire.dispose();
      await owner.dispose();
    });
    await until(() => pushed.length > 0);
  });

  afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()?.();
    await orchestrator.dispose();
    await host.dispose();
  });

  async function until(check: () => boolean): Promise<void> {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      if (check()) return;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error('The team live model never pushed what was expected');
  }

  const viewedRecord = (toolUseId: string) =>
    pushed
      .at(-1)
      ?.agents.find((entry) => entry.id === agent.id)
      ?.toolCalls.find((record) => record.toolUseId === toolUseId);

  /** Answers the call and waits for the pushed view to carry its record; nothing else happens. */
  async function answered(conversationId: string, tool: string, input: unknown, id: string) {
    const outcome = await callTool(host, conversationId, tool, input, undefined, id);
    await until(() => viewedRecord(id) !== undefined);
    return outcome;
  }

  it('pushes the record of spawn_worker together with the worker it names', async () => {
    const outcome = await answered(agent.conversationId, 'spawn_worker', SPAWN, 'toolu_spawn');
    expect(outcome.ok).toBe(true);
    const record = viewedRecord('toolu_spawn');
    expect(record).toMatchObject({ tool: 'spawn_worker', ok: true, label: 'Fix retry' });
    const view = pushed.at(-1)?.agents.find((entry) => entry.id === agent.id);
    expect(view?.workers.map((worker) => worker.id)).toEqual([record?.workerId]);
  });

  it('pushes the records of the other card tools', async () => {
    const spawned = await answered(agent.conversationId, 'spawn_worker', SPAWN, 'toolu_s');
    const { workerId, conversationId: workerConversation } = (
      spawned as { result: { workerId: string; conversationId?: string } }
    ).result;
    const worker = host.deps.service
      .teamView('p1')
      .agents[0]?.workers.find((entry) => entry.id === workerId);
    const set = await answered(
      agent.conversationId,
      'plan_set',
      { items: [{ title: 'Write the fix' }] },
      'toolu_set'
    );
    const [item] = (set as { result: { items: PlanItem[] } }).result.items;
    await answered(
      agent.conversationId,
      'plan_update',
      { itemId: item!.id, status: 'in-review' },
      'toolu_update'
    );
    await answered(
      worker?.conversationId ?? workerConversation ?? '',
      'request_review',
      {},
      'toolu_review'
    );
    await answered(
      agent.conversationId,
      'escalate_worker',
      { workerId, tier: 'max', reason: 'Harder.' },
      'toolu_escalate'
    );
    await answered(agent.conversationId, 'stop_worker', { workerId }, 'toolu_stop');
    expect(
      pushed
        .at(-1)
        ?.agents.find((entry) => entry.id === agent.id)
        ?.toolCalls.map((record) => [record.tool, record.ok])
    ).toEqual([
      ['spawn_worker', true],
      ['plan_set', true],
      ['plan_update', true],
      ['request_review', true],
      ['escalate_worker', true],
      ['stop_worker', true],
    ]);
  });

  it('pushes the record of a refused call', async () => {
    const outcome = await answered(
      agent.conversationId,
      'stop_worker',
      { workerId: 'nobody' },
      'toolu_refused'
    );
    expect(outcome.ok).toBe(false);
    expect(viewedRecord('toolu_refused')).toMatchObject({ ok: false, errorCode: 'unknown-worker' });
  });
});
