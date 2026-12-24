import { LOCAL_HOST_REF } from '@emdash/core/primitives/host/api';
import {
  PLAN_DETAIL_MAX as CHANNEL_DETAIL_MAX,
  PLAN_MAX_ITEMS as CHANNEL_MAX_ITEMS,
  PLAN_NOTE_MAX as CHANNEL_NOTE_MAX,
  PLAN_TITLE_MAX as CHANNEL_TITLE_MAX,
} from '@emdash/core/runtimes/agent-channel/api';
import { waitFor } from '@emdash/shared/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseEnvelope } from '@core/primitives/project-agent/api/event-envelope';
import {
  PLAN_DETAIL_MAX,
  PLAN_MAX_ITEMS,
  PLAN_NOTE_MAX,
  PLAN_TITLE_MAX,
  type PlanItem,
  type ProjectAgent,
  type Worker,
} from '@core/primitives/project-agent/api/types';
import { listFindings } from '../repo/findings-repo';
import { listForTeam } from '../repo/messages-repo';
import { getPlanItem, listPlan } from '../repo/plan-repo';
import { getWorker, listWorkers } from '../repo/workers-repo';
import { ProjectAgentOrchestrator } from './orchestrator';
import { callTool, callToolOk, createFakeHost, type FakeHost } from './test-support';

const REPORT = { summary: 'Found it.', outcome: 'done', evidence: [] };

describe('plan tools', () => {
  let host: FakeHost;
  let orchestrator: ProjectAgentOrchestrator;
  let agent: ProjectAgent;
  let other: ProjectAgent;

  beforeEach(async () => {
    host = createFakeHost();
    host.projects.set('p2', { ...host.projects.get('p1')!, id: 'p2', name: 'Second project' });
    orchestrator = new ProjectAgentOrchestrator(host.deps);
    orchestrator.start();
    await orchestrator.attachHost(LOCAL_HOST_REF);
    agent = await createAgent('p1', 'Release manager');
    other = await createAgent('p2', 'Docs manager');
  });

  afterEach(async () => {
    await orchestrator.settled();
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
  const spawnInput = (input: Record<string, unknown> = {}) => ({
    role: 'implementer',
    title: 'Fix retry',
    brief: 'Fix it.',
    tier: 'light',
    tierReason: 'Small.',
    ruleIds: [],
    ...input,
  });
  async function spawn(owner: ProjectAgent, input: Record<string, unknown> = {}): Promise<Worker> {
    const result = await callToolOk<{ workerId: string }>(
      host,
      owner.conversationId,
      'spawn_worker',
      spawnInput(input)
    );
    return fresh(result.workerId);
  }
  const fresh = (id: string) => getWorker(host.store.db, id) as Worker;
  const promptsTo = (conversationId: string) =>
    host.acp.prompts.filter((prompt) => prompt.conversationId === conversationId);
  const as = (who: ProjectAgent | Worker, tool: string, input: unknown = {}) =>
    callTool(host, who.conversationId, tool, input);
  const plan = async (
    who: ProjectAgent,
    items: { id?: string; title: string; detail?: string }[]
  ) =>
    (await callToolOk<{ items: PlanItem[] }>(host, who.conversationId, 'plan_set', { items }))
      .items;
  const stored = (who: ProjectAgent) => listPlan(host.store.db, who.id);
  const viewOf = (who: ProjectAgent) =>
    host.service.teamView(who.projectId).agents.find((entry) => entry.id === who.id);

  it('keeps the limits of the channel and of the app the same', () => {
    expect([PLAN_MAX_ITEMS, PLAN_TITLE_MAX, PLAN_DETAIL_MAX, PLAN_NOTE_MAX]).toEqual([
      CHANNEL_MAX_ITEMS,
      CHANNEL_TITLE_MAX,
      CHANNEL_DETAIL_MAX,
      CHANNEL_NOTE_MAX,
    ]);
  });

  describe('plan_set and get_plan', () => {
    it('writes the plan of the calling Project Agent, shows it in the team view and pokes', async () => {
      const pokes = host.recordPokes('p1');
      const result = await callToolOk<{ items: PlanItem[]; keptItemIds: string[] }>(
        host,
        agent.conversationId,
        'plan_set',
        { items: [{ title: 'Investigate', detail: 'Find the cause.' }, { title: 'Fix' }] }
      );

      expect(result.keptItemIds).toEqual([]);
      expect(result.items).toMatchObject([
        {
          projectAgentId: agent.id,
          title: 'Investigate',
          detail: 'Find the cause.',
          status: 'planned',
          position: 0,
          workerIds: [],
          note: null,
        },
        { projectAgentId: agent.id, title: 'Fix', detail: '', status: 'planned', position: 1 },
      ]);
      expect(stored(agent)).toEqual(result.items);
      expect(await callToolOk(host, agent.conversationId, 'get_plan', {})).toEqual({
        items: result.items,
      });
      expect(viewOf(agent)?.plan).toEqual(result.items);
      expect(pokes.count).toBeGreaterThanOrEqual(1);
      // Another agent's plan is its own.
      expect(stored(other)).toEqual([]);
      expect(viewOf(other)?.plan).toEqual([]);
      expect(await callToolOk(host, other.conversationId, 'get_plan', {})).toEqual({ items: [] });
    });

    it('says which items it kept because work on them is under way', async () => {
      const [first, second] = await plan(agent, [{ title: 'A' }, { title: 'B' }]);
      await callToolOk(host, agent.conversationId, 'plan_update', {
        itemId: first?.id,
        status: 'in-review',
      });
      const result = await callToolOk<{ items: PlanItem[]; keptItemIds: string[]; note: string }>(
        host,
        agent.conversationId,
        'plan_set',
        { items: [{ title: 'C' }] }
      );
      expect(result.items.map((item) => item.title)).toEqual(['C', 'A']);
      expect(result.keptItemIds).toEqual([first?.id]);
      expect(result.note).toContain('in-progress or in-review');
      expect(getPlanItem(host.store.db, second?.id ?? '')).toBeNull();
    });

    it("cannot take over another agent's item by naming its id", async () => {
      const [theirs] = await plan(other, [{ title: 'Theirs' }]);
      const [mine] = await plan(agent, [{ id: theirs?.id, title: 'Mine now' }]);
      expect(mine?.id).not.toBe(theirs?.id);
      expect(stored(other)).toMatchObject([{ id: theirs?.id, title: 'Theirs' }]);
    });

    it('refuses a plan that would be too large and changes nothing', async () => {
      const [busy] = await plan(agent, [{ title: 'Busy' }]);
      await callToolOk(host, agent.conversationId, 'plan_update', {
        itemId: busy?.id,
        status: 'in-progress',
      });
      const before = stored(agent);
      const pokes = host.recordPokes('p1');
      // 200 new items and the one that is kept make 201.
      const full = Array.from({ length: PLAN_MAX_ITEMS }, (_, index) => ({
        title: `Step ${index}`,
      }));
      expect(await as(agent, 'plan_set', { items: full })).toMatchObject({
        ok: false,
        code: 'plan-too-large',
      });
      expect(stored(agent)).toEqual(before);
      expect(pokes.count).toBe(0);
    });

    it('enforces the limits itself, whatever the channel let through', async () => {
      const tooMany = Array.from({ length: PLAN_MAX_ITEMS + 1 }, () => ({ title: 't' }));
      expect(await as(agent, 'plan_set', { items: tooMany })).toMatchObject({
        ok: false,
        code: 'plan-too-large',
      });
      for (const items of [
        [{ title: 't'.repeat(PLAN_TITLE_MAX + 1) }],
        [{ title: 't', detail: 'd'.repeat(PLAN_DETAIL_MAX + 1) }],
        [{ title: '' }],
        [{}],
      ]) {
        expect(await as(agent, 'plan_set', { items })).toMatchObject({
          ok: false,
          code: 'invalid-input',
        });
      }
      expect(await as(agent, 'plan_set', {})).toMatchObject({ ok: false, code: 'invalid-input' });
      expect(stored(agent)).toEqual([]);
    });
  });

  describe('plan_update', () => {
    it('changes status, note, wording and place of an own item, and pokes', async () => {
      const [first, second] = await plan(agent, [{ title: 'A' }, { title: 'B' }]);
      const pokes = host.recordPokes('p1');
      const updated = await callToolOk<{ item: PlanItem }>(
        host,
        agent.conversationId,
        'plan_update',
        {
          itemId: second?.id,
          status: 'blocked',
          note: 'CI is down.',
          title: 'B2',
          detail: 'More.',
          position: 0,
        }
      );
      expect(updated.item).toMatchObject({
        id: second?.id,
        status: 'blocked',
        note: 'CI is down.',
        title: 'B2',
        detail: 'More.',
        position: 0,
      });
      expect(stored(agent).map((item) => [item.id, item.position])).toEqual([
        [second?.id, 0],
        [first?.id, 1],
      ]);
      expect(pokes.count).toBe(1);

      const cleared = await callToolOk<{ item: PlanItem }>(
        host,
        agent.conversationId,
        'plan_update',
        { itemId: second?.id, note: '  ' }
      );
      expect(cleared.item.note).toBeNull();
    });

    it("refuses another agent's item and leaves it alone", async () => {
      const [theirs] = await plan(other, [{ title: 'Theirs' }]);
      const pokes = host.recordPokes('p2');
      expect(
        await as(agent, 'plan_update', { itemId: theirs?.id, status: 'dropped', title: 'Hacked' })
      ).toMatchObject({ ok: false, code: 'not-allowed' });
      expect(stored(other)).toEqual([theirs]);
      expect(pokes.count).toBe(0);
    });

    it('says so when the item does not exist', async () => {
      expect(await as(agent, 'plan_update', { itemId: 'nope', status: 'done' })).toMatchObject({
        ok: false,
        code: 'unknown-plan-item',
      });
    });

    it('refuses a change of nothing and out-of-bounds fields', async () => {
      const [item] = await plan(agent, [{ title: 'A' }]);
      for (const patch of [
        {},
        { status: 'finished' },
        { title: '' },
        { title: 't'.repeat(PLAN_TITLE_MAX + 1) },
        { detail: 'd'.repeat(PLAN_DETAIL_MAX + 1) },
        { note: 'n'.repeat(PLAN_NOTE_MAX + 1) },
        { position: -1 },
      ]) {
        expect(await as(agent, 'plan_update', { itemId: item?.id, ...patch })).toMatchObject({
          ok: false,
          code: 'invalid-input',
        });
      }
      expect(stored(agent)).toEqual([item]);
    });
  });

  describe('who may call them', () => {
    it('refuses every plan tool to a worker', async () => {
      const [item] = await plan(agent, [{ title: 'A' }]);
      const worker = await spawn(agent, { planItemId: item?.id });
      const before = stored(agent);
      for (const [tool, input] of [
        ['plan_set', { items: [] }],
        ['plan_update', { itemId: item?.id, status: 'done' }],
        ['get_plan', {}],
      ] as const) {
        expect(await as(worker, tool, input), tool).toMatchObject({
          ok: false,
          code: 'not-allowed',
        });
      }
      expect(stored(agent)).toEqual(before);
    });

    it('answers a conversation of no team with unknown-session', async () => {
      expect(
        await callTool(host, 'some-other-conversation', 'plan_set', { items: [{ title: 'A' }] })
      ).toMatchObject({ ok: false, code: 'unknown-session' });
    });

    it('takes the plan from who is calling, never from the input', async () => {
      const [mine] = await plan(agent, [{ title: 'Mine' }]);
      // Fields a caller might add to name another plan are not part of any plan tool.
      await callToolOk(host, other.conversationId, 'plan_set', {
        projectAgentId: agent.id,
        items: [{ title: 'Theirs', projectAgentId: agent.id }],
      });
      expect(stored(agent)).toEqual([mine]);
      expect(stored(other)).toMatchObject([{ title: 'Theirs', projectAgentId: other.id }]);
    });
  });

  describe('spawn_worker with planItemId', () => {
    it('assigns the worker, starts a planned item and remembers the item on the worker', async () => {
      const [item] = await plan(agent, [{ title: 'Fix the retry' }]);
      const pokes = host.recordPokes('p1');
      const result = await callToolOk<{ workerId: string; planItemId: string }>(
        host,
        agent.conversationId,
        'spawn_worker',
        spawnInput({ planItemId: item?.id })
      );

      expect(result.planItemId).toBe(item?.id);
      expect(fresh(result.workerId).planItemId).toBe(item?.id);
      expect(stored(agent)).toMatchObject([
        { id: item?.id, status: 'in-progress', workerIds: [result.workerId] },
      ]);
      expect(viewOf(agent)?.plan[0]?.workerIds).toEqual([result.workerId]);
      expect(pokes.count).toBeGreaterThanOrEqual(1);
      const [brief] =
        host.conversations.get(fresh(result.workerId).conversationId)?.initialQueue ?? [];
      expect(parseEnvelope(brief?.text ?? '')?.event).toEqual({
        kind: 'brief',
        id: expect.any(String),
        workerId: result.workerId,
        planItemId: item?.id,
      });
    });

    it('adds a second worker without touching a status that is past planned', async () => {
      const [item] = await plan(agent, [{ title: 'Fix the retry' }]);
      const first = await spawn(agent, { planItemId: item?.id });
      await callToolOk(host, agent.conversationId, 'plan_update', {
        itemId: item?.id,
        status: 'in-review',
      });
      const second = await spawn(agent, { planItemId: item?.id, role: 'investigator' });
      expect(stored(agent)).toMatchObject([
        { status: 'in-review', workerIds: [first.id, second.id] },
      ]);
    });

    it('starts no worker for an unknown item', async () => {
      expect(await as(agent, 'spawn_worker', spawnInput({ planItemId: 'nope' }))).toMatchObject({
        ok: false,
        code: 'unknown-plan-item',
      });
      expect(listWorkers(host.store.db, agent.id)).toEqual([]);
    });

    it("starts no worker for another agent's item, and leaves that item alone", async () => {
      const [theirs] = await plan(other, [{ title: 'Theirs' }]);
      expect(await as(agent, 'spawn_worker', spawnInput({ planItemId: theirs?.id }))).toMatchObject(
        { ok: false, code: 'not-allowed' }
      );
      expect(listWorkers(host.store.db, agent.id)).toEqual([]);
      expect(stored(other)).toEqual([theirs]);
    });

    it('leaves the item as it was when the worker does not start', async () => {
      const [item] = await plan(agent, [{ title: 'Fix the retry' }]);
      host.acp.failStart = 'claude: command not found';
      const input = spawnInput({ planItemId: item?.id, provider: 'claude' });
      expect(await as(agent, 'spawn_worker', input)).toMatchObject({
        ok: false,
        code: 'spawn-failed',
      });
      expect(stored(agent)).toEqual([item]);
    });

    it('spawns as before without one', async () => {
      const worker = await spawn(agent);
      expect(worker).not.toHaveProperty('planItemId');
      const [brief] = host.conversations.get(worker.conversationId)?.initialQueue ?? [];
      expect(parseEnvelope(brief?.text ?? '')?.event).not.toHaveProperty('planItemId');
    });
  });

  describe('the report of a worker with a plan item', () => {
    const report = async (worker: Worker, expected: number) => {
      host.acp.beginTurn(worker.conversationId, 'initial');
      await callTool(host, worker.conversationId, 'report_findings', REPORT);
      await waitFor(() => promptsTo(agent.conversationId).length === expected);
      return parseEnvelope(promptsTo(agent.conversationId).at(-1)?.text ?? '');
    };

    it('names the item in the envelope and tells the agent to update it, and changes no status', async () => {
      const [item] = await plan(agent, [{ title: 'Fix the retry' }]);
      const worker = await spawn(agent, { planItemId: item?.id });
      const notice = await report(worker, 1);
      const [finding] = listFindings(host.store.db, worker.id);

      expect(notice?.event).toEqual({
        kind: 'worker-report',
        id: expect.any(String),
        workerId: worker.id,
        findingId: finding?.id,
        planItemId: item?.id,
      });
      expect(notice?.body.split('\n').at(-1)).toBe(
        `This worker is assigned to plan item ${item?.id}. Update that item with plan_update.`
      );
      // The report itself changes nothing in the plan: that is the agent's call.
      expect(stored(agent)).toMatchObject([{ id: item?.id, status: 'in-progress' }]);
    });

    it('does not name an item that is gone', async () => {
      const [item] = await plan(agent, [{ title: 'Fix the retry' }]);
      const worker = await spawn(agent, { planItemId: item?.id });
      await callToolOk(host, agent.conversationId, 'plan_update', {
        itemId: item?.id,
        status: 'dropped',
      });
      await plan(agent, []);
      const notice = await report(worker, 1);
      expect(notice?.event).not.toHaveProperty('planItemId');
      expect(notice?.body).not.toContain('plan item');
    });

    it('says nothing about plans for a worker without an item', async () => {
      const worker = await spawn(agent);
      const notice = await report(worker, 1);
      expect(notice?.event).not.toHaveProperty('planItemId');
      expect(notice?.body.split('\n').at(-1)).toMatch(
        /^Decide the next step\. The full report is stored as finding /
      );
    });
  });

  describe('send_message with planItemId', () => {
    it('assigns an own worker to the item without changing its status', async () => {
      const [item] = await plan(agent, [{ title: 'Check the timeout' }]);
      const worker = await spawn(agent);
      const pokes = host.recordPokes('p1');
      expect(
        await as(agent, 'send_message', {
          to: worker.id,
          body: 'Also check the timeout.',
          planItemId: item?.id,
        })
      ).toMatchObject({ ok: true });
      await orchestrator.settled();

      expect(stored(agent)).toMatchObject([
        { id: item?.id, status: 'planned', workerIds: [worker.id] },
      ]);
      expect(fresh(worker.id).planItemId).toBe(item?.id);
      expect(pokes.count).toBeGreaterThanOrEqual(1);
      expect(promptsTo(worker.conversationId)).toHaveLength(1);
    });

    it.each([
      ['an unknown item', 'unknown-plan-item', () => 'nope'],
      ["another agent's item", 'not-allowed', (theirs: PlanItem) => theirs.id],
    ])('stores no message and assigns nobody for %s', async (_name, code, pick) => {
      const [theirs] = await plan(other, [{ title: 'Theirs' }]);
      const worker = await spawn(agent);
      expect(
        await as(agent, 'send_message', {
          to: worker.id,
          body: 'Go on.',
          planItemId: pick(theirs as PlanItem),
        })
      ).toMatchObject({ ok: false, code });
      await orchestrator.settled();
      expect(listForTeam(host.store.db, agent.id, 10)).toEqual([]);
      expect(fresh(worker.id)).not.toHaveProperty('planItemId');
      expect(stored(other)).toEqual([theirs]);
    });

    it('is refused from a worker, and to anyone but an own worker', async () => {
      const [item] = await plan(agent, [{ title: 'A' }]);
      const worker = await spawn(agent);
      const peer = await spawn(agent, { title: 'Peer', role: 'investigator' });
      for (const [who, to] of [
        [worker, 'project-agent'],
        [worker, peer.id],
        [agent, `project-agent:${other.id}`],
      ] as const) {
        expect(
          await as(who, 'send_message', { to, body: 'Hi.', planItemId: item?.id })
        ).toMatchObject({ ok: false, code: 'not-allowed' });
      }
      await orchestrator.settled();
      expect(listForTeam(host.store.db, agent.id, 10)).toEqual([]);
      expect(stored(agent)).toEqual([item]);
    });
  });

  it('removes the plan with its Project Agent', async () => {
    await plan(agent, [{ title: 'A' }]);
    await plan(other, [{ title: 'B' }]);
    await orchestrator.taskLifecycle.delete({
      id: agent.taskId,
      projectId: agent.projectId,
      type: 'project-agent',
    });
    expect(stored(agent)).toEqual([]);
    expect(stored(other)).toHaveLength(1);
  });
});
