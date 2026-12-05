// Law: for any sequence of plan_set, plan_update and spawn-assign calls on the plans of two
// Project Agents (real SQLite), after every call each plan's positions are exactly 0..n-1 in
// list order, ids are unique, the plan is within its limit, a call on one agent's plan never
// changes the other's, and an item that is in-progress or in-review is never lost: only
// plan_set removes items, and only ones that are not under way. A refused plan_set (too
// large) changes nothing.
import fc from 'fast-check';
import { describe, it } from 'vitest';
import {
  planItemStatusSchema,
  type PlanItem,
  type PlanItemStatus,
} from '@core/primitives/project-agent/api/types';
import type { ProjectAgentDb } from '../store/open-store';
import { openTempProjectAgentStore } from '../store/test-support';
import { assignPlanWorker, listPlan, setPlan, updatePlanItem } from './plan-repo';

const AGENTS = ['pa1', 'pa2'] as const;
const MAX_ITEMS = 6;
const UNDER_WAY: ReadonlySet<PlanItemStatus> = new Set(['in-progress', 'in-review']);

type Op =
  | {
      kind: 'set';
      agent: number;
      /** Each entry names an existing item by index (of either agent), a made-up id, or none. */
      items: { ref: number | 'bogus' | null; title: string; detail: string | null }[];
    }
  | {
      kind: 'update';
      agent: number;
      item: number;
      status: PlanItemStatus | null;
      position: number | null;
      title: string | null;
      note: string | null;
    }
  | { kind: 'assign'; agent: number; item: number; worker: number; start: boolean };

const agent = fc.integer({ min: 0, max: AGENTS.length - 1 });
const op: fc.Arbitrary<Op> = fc.oneof(
  fc.record({
    kind: fc.constant('set' as const),
    agent,
    items: fc.array(
      fc.record({
        ref: fc.oneof(
          fc.constant(null),
          fc.constant('bogus' as const),
          fc.integer({ min: 0, max: 11 })
        ),
        title: fc.string({ minLength: 1, maxLength: 8 }),
        detail: fc.option(fc.string({ maxLength: 8 }), { nil: null }),
      }),
      { maxLength: MAX_ITEMS + 2 }
    ),
  }),
  fc.record({
    kind: fc.constant('update' as const),
    agent,
    item: fc.nat({ max: 11 }),
    status: fc.option(fc.constantFrom(...planItemStatusSchema.options), { nil: null }),
    position: fc.option(fc.integer({ min: 0, max: MAX_ITEMS + 3 }), { nil: null }),
    title: fc.option(fc.string({ minLength: 1, maxLength: 8 }), { nil: null }),
    note: fc.option(fc.string({ maxLength: 8 }), { nil: null }),
  }),
  fc.record({
    kind: fc.constant('assign' as const),
    agent,
    item: fc.nat({ max: 11 }),
    worker: fc.nat({ max: 3 }),
    start: fc.boolean(),
  })
);

function fail(message: string): never {
  throw new Error(message);
}

function checkShape(agentId: string, plan: PlanItem[]): void {
  plan.forEach((item, index) => {
    if (item.position !== index) {
      fail(`${agentId}: positions are ${plan.map((entry) => entry.position).join(',')}`);
    }
    if (item.projectAgentId !== agentId) fail(`${agentId} lists an item of ${item.projectAgentId}`);
    if (new Set(item.workerIds).size !== item.workerIds.length) {
      fail(`${agentId}: a worker is assigned twice to ${item.id}`);
    }
  });
  if (new Set(plan.map((item) => item.id)).size !== plan.length) fail(`${agentId}: duplicate id`);
  if (plan.length > MAX_ITEMS) fail(`${agentId}: ${plan.length} items, over the limit`);
}

function apply(db: ProjectAgentDb, step: Op, ids: () => string, now: number): void {
  const agentId = AGENTS[step.agent] ?? AGENTS[0];
  const otherId = AGENTS.find((id) => id !== agentId) ?? AGENTS[0];
  const before = listPlan(db, agentId);
  const otherBefore = listPlan(db, otherId);
  // Ids a caller could name: its own items first, then the other agent's.
  const known = [...before, ...otherBefore].map((item) => item.id);
  const target =
    before.length === 0 ? undefined : before[step.kind === 'set' ? 0 : step.item % before.length];

  let removalAllowed = false;
  if (step.kind === 'set') {
    const input = step.items.map((entry) => ({
      ...(entry.ref === null
        ? {}
        : {
            id:
              entry.ref === 'bogus'
                ? 'no-such-item'
                : (known[entry.ref % (known.length || 1)] ?? 'no-such-item'),
          }),
      title: entry.title,
      ...(entry.detail === null ? {} : { detail: entry.detail }),
    }));
    const result = setPlan(db, agentId, input, { newId: ids, now: () => now, maxItems: MAX_ITEMS });
    if (!result.ok) {
      if (JSON.stringify(listPlan(db, agentId)) !== JSON.stringify(before)) {
        fail('a refused plan_set changed the plan');
      }
    } else {
      removalAllowed = true;
      if (JSON.stringify(result.items) !== JSON.stringify(listPlan(db, agentId))) {
        fail('plan_set returned something other than the stored plan');
      }
      const beforeById = new Map(before.map((item) => [item.id, item]));
      for (const item of result.items) {
        const old = beforeById.get(item.id);
        if (!old && item.status !== 'planned') fail(`new item ${item.id} is ${item.status}`);
        if (old && (old.status !== item.status || old.note !== item.note)) {
          fail(`plan_set changed the status or note of ${item.id}`);
        }
      }
      for (const id of result.keptItemIds) {
        const old = beforeById.get(id);
        if (!old || !UNDER_WAY.has(old.status))
          fail(`plan_set kept ${id}, which was not under way`);
      }
    }
  } else if (step.kind === 'update') {
    const updated = updatePlanItem(
      db,
      target?.id ?? 'no-such-item',
      {
        ...(step.status === null ? {} : { status: step.status }),
        ...(step.position === null ? {} : { position: step.position }),
        ...(step.title === null ? {} : { title: step.title }),
        ...(step.note === null ? {} : { note: step.note }),
      },
      now
    );
    if ((updated === null) !== (target === undefined)) fail('plan_update found the wrong item');
  } else {
    const assigned = assignPlanWorker(db, target?.id ?? 'no-such-item', `w${step.worker}`, {
      now,
      start: step.start,
    });
    if ((assigned === null) !== (target === undefined)) fail('assign found the wrong item');
    if (assigned && !assigned.workerIds.includes(`w${step.worker}`)) fail('worker not assigned');
    if (
      assigned &&
      step.start &&
      target?.status === 'planned' &&
      assigned.status !== 'in-progress'
    ) {
      fail('a spawn did not start a planned item');
    }
  }

  const after = listPlan(db, agentId);
  checkShape(agentId, after);
  const afterIds = new Set(after.map((item) => item.id));
  for (const item of before) {
    if (afterIds.has(item.id)) continue;
    if (!removalAllowed) fail(`${step.kind} removed ${item.id}`);
    if (UNDER_WAY.has(item.status)) fail(`plan_set lost ${item.id}, which was ${item.status}`);
  }
  if (JSON.stringify(listPlan(db, otherId)) !== JSON.stringify(otherBefore)) {
    fail(`a ${step.kind} on ${agentId} changed the plan of ${otherId}`);
  }
}

describe('plan repository (property)', () => {
  it('keeps positions gapless and never loses an item that is under way', () => {
    fc.assert(
      fc.property(fc.array(op, { maxLength: 40 }), (steps) => {
        const store = openTempProjectAgentStore();
        try {
          let counter = 0;
          const ids = () => `item-${(counter += 1)}`;
          steps.forEach((step, index) => apply(store.db, step, ids, 1_000 + index));
        } finally {
          store.cleanup();
        }
      })
    );
  });
});
