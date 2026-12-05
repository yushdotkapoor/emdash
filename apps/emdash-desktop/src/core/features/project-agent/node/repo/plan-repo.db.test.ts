import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PlanItem } from '@core/primitives/project-agent/api/types';
import type { ProjectAgentDb } from '../store/open-store';
import {
  agentFixture,
  openTempProjectAgentStore,
  workerFixture,
  type TempProjectAgentStore,
} from '../store/test-support';
import { insertAgent } from './agents-repo';
import {
  assignPlanWorker,
  getPlanItem,
  listPlan,
  setPlan,
  updatePlanItem,
  type SetPlanResult,
} from './plan-repo';
import { deleteAgentData, deleteProjectData } from './project-data';
import { getWorker, insertWorker, updateWorker } from './workers-repo';

let store: TempProjectAgentStore;
let db: ProjectAgentDb;
let counter: number;
let clock: number;

const options = () => ({ newId: () => `item-${(counter += 1)}`, now: () => clock });

function set(
  agentId: string,
  items: { id?: string; title: string; detail?: string }[],
  maxItems?: number
): Extract<SetPlanResult, { ok: true }> {
  const result = setPlan(db, agentId, items, {
    ...options(),
    ...(maxItems === undefined ? {} : { maxItems }),
  });
  if (!result.ok) throw new Error(`setPlan failed: ${result.reason}`);
  return result;
}

const titles = (items: PlanItem[]) => items.map((item) => item.title);
const positions = (items: PlanItem[]) => items.map((item) => item.position);

beforeEach(() => {
  store = openTempProjectAgentStore();
  db = store.db;
  counter = 0;
  clock = 1_000;
});

afterEach(() => {
  store.cleanup();
});

describe('planRepo.setPlan', () => {
  it('creates the items in input order, planned, with positions 0..n-1', () => {
    const { items, keptItemIds } = set('pa1', [
      { title: 'Investigate', detail: 'Find the cause.' },
      { title: 'Fix' },
      { title: 'Review' },
    ]);

    expect(keptItemIds).toEqual([]);
    expect(items).toEqual([
      {
        id: 'item-1',
        projectAgentId: 'pa1',
        title: 'Investigate',
        detail: 'Find the cause.',
        status: 'planned',
        position: 0,
        workerIds: [],
        note: null,
        createdAt: 1_000,
        updatedAt: 1_000,
      },
      expect.objectContaining({ id: 'item-2', title: 'Fix', detail: '', position: 1 }),
      expect.objectContaining({ id: 'item-3', title: 'Review', detail: '', position: 2 }),
    ]);
    expect(listPlan(db, 'pa1')).toEqual(items);
    expect(getPlanItem(db, 'item-2')).toEqual(items[1]);
    expect(getPlanItem(db, 'nope')).toBeNull();
  });

  it('keeps the row, status, workers and note of an item whose id is given', () => {
    const [first, second] = set('pa1', [{ title: 'A', detail: 'a' }, { title: 'B' }]).items;
    updatePlanItem(db, second?.id ?? '', { status: 'done', note: 'Merged.' }, 1_500);
    assignPlanWorker(db, second?.id ?? '', 'w1', { now: 1_600, start: false });

    clock = 2_000;
    const { items } = set('pa1', [
      { id: second?.id, title: 'B renamed', detail: 'new detail' },
      { title: 'C' },
      { id: first?.id, title: 'A' },
    ]);

    expect(items).toEqual([
      {
        id: second?.id,
        projectAgentId: 'pa1',
        title: 'B renamed',
        detail: 'new detail',
        status: 'done',
        position: 0,
        workerIds: ['w1'],
        note: 'Merged.',
        createdAt: 1_000,
        updatedAt: 2_000,
      },
      expect.objectContaining({ title: 'C', status: 'planned', position: 1, createdAt: 2_000 }),
      // Its detail was not given again, so it is kept.
      expect.objectContaining({ id: first?.id, title: 'A', detail: 'a', position: 2 }),
    ]);
  });

  it('takes an item without an id for the existing item of the same title', () => {
    const [a, b] = set('pa1', [{ title: 'A' }, { title: 'B' }, { title: 'C' }]).items;
    updatePlanItem(db, a?.id ?? '', { status: 'done', note: 'Merged.' }, 1_500);
    assignPlanWorker(db, b?.id ?? '', 'w1', { now: 1_600, start: true });

    const { items } = set('pa1', [{ title: 'A' }, { title: 'B' }, { title: 'C' }, { title: 'D' }]);

    expect(items.map((item) => [item.title, item.status])).toEqual([
      ['A', 'done'],
      ['B', 'in-progress'],
      ['C', 'planned'],
      ['D', 'planned'],
    ]);
    expect(items[0]).toMatchObject({ id: a?.id, note: 'Merged.' });
    expect(items[1]).toMatchObject({ id: b?.id, workerIds: ['w1'] });
  });

  it('matches a title once, and never an item another entry names by id', () => {
    const [a] = set('pa1', [{ title: 'A' }]).items;
    updatePlanItem(db, a?.id ?? '', { status: 'done' }, 1_500);

    const { items } = set('pa1', [{ title: 'A' }, { id: a?.id, title: 'A' }, { title: 'A' }]);

    expect(items.map((item) => item.status)).toEqual(['planned', 'done', 'planned']);
    expect(items[1]?.id).toBe(a?.id);
    expect(new Set(items.map((item) => item.id)).size).toBe(3);
  });

  it('creates a new planned row for an unknown id and never takes the id it was given', () => {
    const { items } = set('pa1', [{ id: 'made-up', title: 'A' }]);
    expect(items).toMatchObject([{ id: 'item-1', title: 'A', status: 'planned' }]);
  });

  it("treats another agent's item id as unknown and leaves that item alone", () => {
    const [theirs] = set('pa2', [{ title: 'Theirs' }]).items;
    updatePlanItem(db, theirs?.id ?? '', { status: 'in-progress' }, 1_100);

    const { items } = set('pa1', [{ id: theirs?.id, title: 'Mine now' }]);

    expect(items).toMatchObject([{ title: 'Mine now', status: 'planned', projectAgentId: 'pa1' }]);
    expect(items[0]?.id).not.toBe(theirs?.id);
    expect(listPlan(db, 'pa2')).toMatchObject([
      { id: theirs?.id, title: 'Theirs', status: 'in-progress', position: 0 },
    ]);
  });

  it('uses an id once: a second item with the same id is a new row', () => {
    const [only] = set('pa1', [{ title: 'A' }]).items;
    const { items } = set('pa1', [
      { id: only?.id, title: 'A' },
      { id: only?.id, title: 'A again' },
    ]);
    expect(items.map((item) => item.id)).toEqual([only?.id, 'item-2']);
    expect(positions(items)).toEqual([0, 1]);
  });

  it('removes the rows that are not in the input unless they are being worked on', () => {
    const made = set('pa1', [
      { title: 'planned' },
      { title: 'in-progress' },
      { title: 'in-review' },
      { title: 'done' },
      { title: 'blocked' },
      { title: 'dropped' },
    ]).items;
    for (const item of made) {
      if (item.title !== 'planned') {
        updatePlanItem(db, item.id, { status: item.title as PlanItem['status'] }, 1_100);
      }
    }

    const { items, keptItemIds } = set('pa1', [{ title: 'New start' }]);

    expect(titles(items)).toEqual(['New start', 'in-progress', 'in-review']);
    expect(positions(items)).toEqual([0, 1, 2]);
    expect(keptItemIds).toEqual([made[1]?.id, made[2]?.id]);
    expect(titles(listPlan(db, 'pa1'))).toEqual(['New start', 'in-progress', 'in-review']);
    expect(getPlanItem(db, made[0]?.id ?? '')).toBeNull();
    expect(getPlanItem(db, made[3]?.id ?? '')).toBeNull();
  });

  it('empties a plan that has nothing in progress', () => {
    set('pa1', [{ title: 'A' }, { title: 'B' }]);
    expect(set('pa1', [])).toEqual({ ok: true, items: [], keptItemIds: [] });
    expect(listPlan(db, 'pa1')).toEqual([]);
  });

  it('changes nothing when the result would be over the limit', () => {
    const [busy] = set('pa1', [{ title: 'Busy' }, { title: 'Idle' }]).items;
    updatePlanItem(db, busy?.id ?? '', { status: 'in-progress' }, 1_100);
    const before = listPlan(db, 'pa1');

    // Two new items plus the kept one make three.
    const result = setPlan(db, 'pa1', [{ title: 'X' }, { title: 'Y' }], {
      ...options(),
      maxItems: 2,
    });

    expect(result).toEqual({ ok: false, reason: 'too-large', size: 3 });
    expect(listPlan(db, 'pa1')).toEqual(before);
    expect(set('pa1', [{ title: 'X' }], 2).items).toHaveLength(2);
  });

  it('does not touch the plan of another agent', () => {
    set('pa2', [{ title: 'Theirs' }]);
    set('pa1', [{ title: 'Mine' }]);
    set('pa1', []);
    expect(titles(listPlan(db, 'pa2'))).toEqual(['Theirs']);
  });
});

describe('planRepo.updatePlanItem', () => {
  it('changes only the fields given and returns the item', () => {
    const [item] = set('pa1', [{ title: 'A', detail: 'a' }]).items;
    const updated = updatePlanItem(db, item?.id ?? '', { status: 'blocked', note: 'CI down' }, 5);
    expect(updated).toEqual({ ...item, status: 'blocked', note: 'CI down', updatedAt: 5 });
    expect(
      updatePlanItem(db, item?.id ?? '', { title: 'A2', detail: 'a2', note: null }, 6)
    ).toEqual({ ...item, title: 'A2', detail: 'a2', status: 'blocked', note: null, updatedAt: 6 });
    expect(getPlanItem(db, item?.id ?? '')).toMatchObject({ title: 'A2', note: null });
  });

  it('returns null for an item that does not exist', () => {
    expect(updatePlanItem(db, 'nope', { status: 'done' }, 5)).toBeNull();
  });

  it.each([
    [0, 3, ['B', 'C', 'D', 'A']],
    [3, 0, ['D', 'A', 'B', 'C']],
    [1, 2, ['A', 'C', 'B', 'D']],
    [2, 2, ['A', 'B', 'C', 'D']],
    [1, 99, ['A', 'C', 'D', 'B']],
  ])('moves the item at %i to %i and renumbers without gaps', (from, to, expected) => {
    const items = set('pa1', [
      { title: 'A' },
      { title: 'B' },
      { title: 'C' },
      { title: 'D' },
    ]).items;
    const moved = updatePlanItem(db, items[from]?.id ?? '', { position: to }, 5);
    const after = listPlan(db, 'pa1');
    expect(titles(after)).toEqual(expected);
    expect(positions(after)).toEqual([0, 1, 2, 3]);
    expect(moved?.position).toBe(expected.indexOf(items[from]?.title ?? ''));
  });

  it('moves within its own plan only', () => {
    const mine = set('pa1', [{ title: 'A' }, { title: 'B' }]).items;
    set('pa2', [{ title: 'X' }, { title: 'Y' }]);
    updatePlanItem(db, mine[1]?.id ?? '', { position: 0 }, 5);
    expect(titles(listPlan(db, 'pa2'))).toEqual(['X', 'Y']);
    expect(positions(listPlan(db, 'pa2'))).toEqual([0, 1]);
  });
});

describe('planRepo.assignPlanWorker', () => {
  it('adds the worker once and starts a planned item when asked to', () => {
    const [item] = set('pa1', [{ title: 'A' }]).items;
    const id = item?.id ?? '';
    expect(assignPlanWorker(db, id, 'w1', { now: 5, start: true })).toMatchObject({
      workerIds: ['w1'],
      status: 'in-progress',
      updatedAt: 5,
    });
    expect(assignPlanWorker(db, id, 'w1', { now: 6, start: true })?.workerIds).toEqual(['w1']);
    expect(assignPlanWorker(db, id, 'w2', { now: 7, start: false })?.workerIds).toEqual([
      'w1',
      'w2',
    ]);
    expect(assignPlanWorker(db, 'nope', 'w1', { now: 8, start: true })).toBeNull();
  });

  it('leaves the status alone when not starting, and when the item is past planned', () => {
    const [first, second] = set('pa1', [{ title: 'A' }, { title: 'B' }]).items;
    expect(assignPlanWorker(db, first?.id ?? '', 'w1', { now: 5, start: false })?.status).toBe(
      'planned'
    );
    updatePlanItem(db, second?.id ?? '', { status: 'done' }, 5);
    expect(assignPlanWorker(db, second?.id ?? '', 'w1', { now: 6, start: true })?.status).toBe(
      'done'
    );
  });
});

describe('plan rows and the rest of the store', () => {
  it('reads an unreadable worker list as empty', () => {
    const [item] = set('pa1', [{ title: 'A' }]).items;
    db.run(sql`UPDATE plan_items SET worker_ids = 'not json'`);
    expect(getPlanItem(db, item?.id ?? '')?.workerIds).toEqual([]);
  });

  it('go with their agent, and with their project', () => {
    insertAgent(db, agentFixture());
    insertAgent(
      db,
      agentFixture({ id: 'pa2', taskId: 'task-pa2', conversationId: 'conv-pa2', projectId: 'p2' })
    );
    insertAgent(db, agentFixture({ id: 'pa3', taskId: 'task-pa3', conversationId: 'conv-pa3' }));
    set('pa1', [{ title: 'One' }]);
    set('pa2', [{ title: 'Two' }]);
    set('pa3', [{ title: 'Three' }]);

    deleteAgentData(db, 'pa1');
    expect(listPlan(db, 'pa1')).toEqual([]);
    expect(titles(listPlan(db, 'pa3'))).toEqual(['Three']);

    deleteProjectData(db, 'p1');
    expect(listPlan(db, 'pa3')).toEqual([]);
    expect(titles(listPlan(db, 'pa2'))).toEqual(['Two']);
  });

  it("stores a worker's plan item, and reads a worker without one as before", () => {
    insertWorker(db, workerFixture());
    expect(getWorker(db, 'w1')).toEqual(workerFixture());
    insertWorker(db, workerFixture({ id: 'w2', planItemId: 'item-9' }));
    expect(getWorker(db, 'w2')?.planItemId).toBe('item-9');
    updateWorker(db, 'w1', { planItemId: 'item-3' });
    expect(getWorker(db, 'w1')?.planItemId).toBe('item-3');
  });
});
