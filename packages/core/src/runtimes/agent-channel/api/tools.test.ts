import { describe, expect, it } from 'vitest';
import {
  PLAN_DETAIL_MAX,
  PLAN_MAX_ITEMS,
  PLAN_NOTE_MAX,
  PLAN_TITLE_MAX,
  planSetInputSchema,
  planUpdateInputSchema,
  sendMessageInputSchema,
  spawnWorkerInputSchema,
  TOOLSETS,
} from './tools';

const tool = (toolset: 'manager' | 'worker', name: string) =>
  TOOLSETS[toolset].find((definition) => definition.name === name);

describe('plan tools', () => {
  it('are offered to a Project Agent only, and wait for the coordinator', () => {
    for (const name of ['plan_set', 'plan_update', 'get_plan']) {
      expect(tool('manager', name)?.delivery).toBe('wait');
      expect(tool('worker', name)).toBeUndefined();
    }
  });

  it('pins the limits', () => {
    expect([PLAN_MAX_ITEMS, PLAN_TITLE_MAX, PLAN_DETAIL_MAX, PLAN_NOTE_MAX]).toEqual([
      200, 200, 4_000, 2_000,
    ]);
  });

  it('plan_set accepts a plan at the limits', () => {
    const items = Array.from({ length: PLAN_MAX_ITEMS }, (_, index) => ({
      id: `item-${index}`,
      title: 't'.repeat(PLAN_TITLE_MAX),
      detail: 'd'.repeat(PLAN_DETAIL_MAX),
    }));
    expect(planSetInputSchema.safeParse({ items }).success).toBe(true);
    expect(planSetInputSchema.safeParse({ items: [] }).success).toBe(true);
    expect(planSetInputSchema.safeParse({ items: [{ title: 'Only a title' }] }).success).toBe(true);
  });

  it.each([
    [
      'too many items',
      { items: Array.from({ length: PLAN_MAX_ITEMS + 1 }, () => ({ title: 't' })) },
    ],
    ['a title that is too long', { items: [{ title: 't'.repeat(PLAN_TITLE_MAX + 1) }] }],
    ['an empty title', { items: [{ title: '' }] }],
    ['a detail that is too long', { items: [{ title: 't', detail: 'd'.repeat(4_001) }] }],
    ['an id that is too long', { items: [{ id: 'i'.repeat(201), title: 't' }] }],
    ['an item without a title', { items: [{ detail: 'd' }] }],
    ['no items field', {}],
  ])('plan_set rejects %s', (_name, input) => {
    expect(planSetInputSchema.safeParse(input).success).toBe(false);
  });

  it('plan_update accepts each field on its own, at its limit', () => {
    const accepted = [
      { itemId: 'i1', status: 'in-review' },
      { itemId: 'i1', title: 't'.repeat(PLAN_TITLE_MAX) },
      { itemId: 'i1', detail: 'd'.repeat(PLAN_DETAIL_MAX) },
      { itemId: 'i1', note: 'n'.repeat(PLAN_NOTE_MAX) },
      { itemId: 'i1', note: '' },
      { itemId: 'i1', position: 0 },
      { itemId: 'i1', position: PLAN_MAX_ITEMS - 1 },
    ];
    for (const input of accepted) {
      expect(planUpdateInputSchema.safeParse(input).success).toBe(true);
    }
  });

  it.each([
    ['no item id', { status: 'done' }],
    ['an unknown status', { itemId: 'i1', status: 'finished' }],
    ['a title that is too long', { itemId: 'i1', title: 't'.repeat(PLAN_TITLE_MAX + 1) }],
    ['an empty title', { itemId: 'i1', title: '' }],
    ['a detail that is too long', { itemId: 'i1', detail: 'd'.repeat(PLAN_DETAIL_MAX + 1) }],
    ['a note that is too long', { itemId: 'i1', note: 'n'.repeat(PLAN_NOTE_MAX + 1) }],
    ['a negative position', { itemId: 'i1', position: -1 }],
    ['a fractional position', { itemId: 'i1', position: 1.5 }],
    ['a position past the largest plan', { itemId: 'i1', position: PLAN_MAX_ITEMS }],
  ])('plan_update rejects %s', (_name, input) => {
    expect(planUpdateInputSchema.safeParse(input).success).toBe(false);
  });

  it('get_plan takes no input', () => {
    expect(tool('manager', 'get_plan')?.input.safeParse({}).success).toBe(true);
  });
});

describe('tier and effort on send_message', () => {
  const message = { to: 'w1', body: 'Next.' };

  it('are optional and checked', () => {
    expect(sendMessageInputSchema.parse(message)).toEqual(message);
    const job = { ...message, tier: 'light', effort: 'high' };
    expect(sendMessageInputSchema.parse(job)).toEqual(job);
    expect(sendMessageInputSchema.safeParse({ ...message, tier: 'huge' }).success).toBe(false);
    expect(sendMessageInputSchema.safeParse({ ...message, effort: 'huge' }).success).toBe(false);
  });
});

describe('planItemId on spawn_worker and send_message', () => {
  const spawn = {
    role: 'implementer',
    title: 'Fix',
    brief: 'Fix it.',
    tier: 'light',
    tierReason: 'Small.',
    ruleIds: [],
  };

  it('is optional and bounded', () => {
    expect(spawnWorkerInputSchema.safeParse(spawn).success).toBe(true);
    expect(spawnWorkerInputSchema.parse({ ...spawn, planItemId: 'item-1' }).planItemId).toBe(
      'item-1'
    );
    expect(spawnWorkerInputSchema.safeParse({ ...spawn, planItemId: '' }).success).toBe(false);
    expect(
      spawnWorkerInputSchema.safeParse({ ...spawn, planItemId: 'i'.repeat(201) }).success
    ).toBe(false);

    const message = { to: 'w1', body: 'Go on.' };
    expect(sendMessageInputSchema.safeParse(message).success).toBe(true);
    expect(sendMessageInputSchema.parse({ ...message, planItemId: 'item-1' }).planItemId).toBe(
      'item-1'
    );
    expect(sendMessageInputSchema.safeParse({ ...message, planItemId: '' }).success).toBe(false);
  });
});

describe('tool descriptions', () => {
  it('tell the model what a plan item is and when to update it', () => {
    expect(tool('manager', 'plan_set')?.description).toMatch(/unit of work/);
    expect(tool('manager', 'plan_update')?.description).toMatch(/status/);
    expect(tool('manager', 'spawn_worker')?.description).toMatch(/planItemId/);
  });
});

describe('kind on spawn_worker', () => {
  const spawn = {
    role: 'custom',
    title: 'Check the fix',
    brief: 'Review it.',
    tier: 'standard',
    tierReason: 'A review.',
    ruleIds: [],
  };

  it('accepts a kind', () => {
    expect(spawnWorkerInputSchema.parse({ ...spawn, kind: 'review' }).kind).toBe('review');
    expect(spawnWorkerInputSchema.parse(spawn).kind).toBeUndefined();
  });

  it('rejects an unknown kind', () => {
    expect(spawnWorkerInputSchema.safeParse({ ...spawn, kind: 'design' }).success).toBe(false);
  });

  it('says the ranking picks the harness for the kind of work', () => {
    const description = tool('manager', 'spawn_worker')?.description;
    expect(description).toMatch(/kind of work/);
    expect(description).not.toMatch(/reviewed on codex/);
  });
});
