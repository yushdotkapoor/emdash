import { describe, expect, it } from 'vitest';
import { nestAgentRows } from './sidebar-rows';
import { isWorkerArchived, WORKER_FOLLOW_UP_WINDOW_MS } from './worker-archive';

const HOUR = 60 * 60 * 1000;

const plan = [
  { id: 'open', status: 'in-progress' as const, workerIds: ['w'] },
  { id: 'closed', status: 'done' as const, workerIds: ['w'] },
  { id: 'retried', status: 'in-review' as const, workerIds: ['first', 'second'] },
];
const none = { archivedIds: new Set<string>(), keptIds: new Set<string>() };

describe('isWorkerArchived', () => {
  it('never puts away a worker that is working or waiting', () => {
    for (const status of ['spawning', 'running', 'awaiting-input'] as const) {
      expect(isWorkerArchived({ id: 'w', status }, plan)).toBe(false);
      expect(
        isWorkerArchived({ id: 'w', status }, plan, { ...none, archivedIds: new Set(['w']) })
      ).toBe(false);
    }
  });

  it('keeps a finished worker in view while its task item is open', () => {
    expect(isWorkerArchived({ id: 'w', status: 'reported', planItemId: 'open' }, plan)).toBe(false);
  });

  it('puts a finished worker away once its item is closed, or when it has none', () => {
    expect(isWorkerArchived({ id: 'w', status: 'reported', planItemId: 'closed' }, plan)).toBe(
      true
    );
    expect(isWorkerArchived({ id: 'w', status: 'stopped' }, plan)).toBe(true);
    expect(isWorkerArchived({ id: 'w', status: 'failed', planItemId: 'gone' }, plan)).toBe(true);
  });

  it('puts a failed or stopped worker away once a newer worker took its open item over', () => {
    for (const status of ['failed', 'stopped'] as const) {
      expect(isWorkerArchived({ id: 'first', status, planItemId: 'retried' }, plan)).toBe(true);
      expect(isWorkerArchived({ id: 'second', status, planItemId: 'retried' }, plan)).toBe(false);
    }
    // A worker that reported may still get follow-ups while the item is open.
    expect(isWorkerArchived({ id: 'first', status: 'reported', planItemId: 'retried' }, plan)).toBe(
      false
    );
  });

  it('puts a finished worker away once it has sat idle past the follow-up window, item open or not', () => {
    const now = 100 * HOUR;
    const idle = (lastActiveAt: number) =>
      isWorkerArchived(
        { id: 'w', status: 'reported', planItemId: 'open', lastActiveAt },
        plan,
        none,
        now
      );
    expect(idle(now - HOUR)).toBe(false);
    expect(idle(now - WORKER_FOLLOW_UP_WINDOW_MS + 1)).toBe(false);
    expect(idle(now - WORKER_FOLLOW_UP_WINDOW_MS)).toBe(true);
    expect(idle(now - 3 * 24 * HOUR)).toBe(true);
  });

  it('puts away the finished workers an item kept open for days has piled up', () => {
    // A Project Agent kept one item open (blocked) for 9 days and ran 49 workers on it;
    // only the one that finished an hour ago is still likely to get a follow-up.
    const now = 10 * 24 * HOUR;
    const ids = Array.from({ length: 49 }, (_, index) => `w${index}`);
    const umbrella = [{ id: 'umbrella', status: 'blocked' as const, workerIds: ids }];
    const lastActiveAt = (index: number) => (index === 48 ? now - HOUR : (index + 1) * 4 * HOUR);
    const inView = ids.filter(
      (id, index) =>
        !isWorkerArchived(
          { id, status: 'reported', planItemId: 'umbrella', lastActiveAt: lastActiveAt(index) },
          umbrella,
          none,
          now
        )
    );
    expect(inView).toEqual(['w48']);
  });

  it('judges idleness by when the worker last worked, else when it ended or started', () => {
    const now = 100 * HOUR;
    const reported = { id: 'w', status: 'reported' as const, planItemId: 'open' };
    expect(isWorkerArchived({ ...reported, createdAt: now - 7 * HOUR }, plan, none, now)).toBe(
      true
    );
    expect(
      isWorkerArchived(
        { ...reported, createdAt: now - 7 * HOUR, endedAt: now - HOUR },
        plan,
        none,
        now
      )
    ).toBe(false);
    expect(
      isWorkerArchived(
        { ...reported, createdAt: now - 7 * HOUR, lastActiveAt: now - HOUR },
        plan,
        none,
        now
      )
    ).toBe(false);
  });

  it('lets the user overrule it either way', () => {
    expect(
      isWorkerArchived({ id: 'w', status: 'reported' }, plan, { ...none, keptIds: new Set(['w']) })
    ).toBe(false);
    expect(
      isWorkerArchived({ id: 'w', status: 'reported', planItemId: 'open' }, plan, {
        ...none,
        archivedIds: new Set(['w']),
      })
    ).toBe(true);
  });
});

describe('nestAgentRows with an archive', () => {
  const worker = (id: string, status: string, createdAt: number) => ({
    id,
    status,
    createdAt,
    projectId: 'p',
    taskId: `task-${id}`,
    conversationId: `conv-${id}`,
    ownsTask: true,
  });
  const team = {
    agents: [
      {
        id: 'agent',
        projectId: 'p',
        taskId: 'task-agent',
        plan: [],
        workers: [worker('a', 'reported', 1), worker('b', 'running', 2), worker('c', 'stopped', 3)],
      },
    ],
  } as unknown as Parameters<typeof nestAgentRows>[1];
  const rows = [{ kind: 'task', projectId: 'p', taskId: 'task-agent' }];
  const shape = (shown: boolean) =>
    nestAgentRows(rows, team, new Set(), {
      overrides: none,
      shownAgentIds: new Set(shown ? ['agent'] : []),
    }).map((row) =>
      row.kind === 'worker' && 'workerId' in row
        ? `${row.workerId}${row.archived ? '*' : ''}`
        : row.kind === 'archived-workers' && 'count' in row
          ? `finished:${row.count}`
          : row.kind
    );

  it('stands one row for the finished workers, after the ones in view', () => {
    expect(shape(false)).toEqual(['project-agent', 'b', 'finished:2']);
  });

  it('lists them beneath that row when it is open', () => {
    expect(shape(true)).toEqual(['project-agent', 'b', 'finished:2', 'a*', 'c*']);
  });

  it('judges idleness at the time the archive gives', () => {
    const openTeam = {
      agents: [
        {
          id: 'agent',
          projectId: 'p',
          taskId: 'task-agent',
          plan: [{ id: 'item', status: 'in-progress', workerIds: ['a'] }],
          workers: [{ ...worker('a', 'reported', 1), planItemId: 'item', lastActiveAt: 10 * HOUR }],
        },
      ],
    } as unknown as Parameters<typeof nestAgentRows>[1];
    const at = (now: number) =>
      nestAgentRows(rows, openTeam, new Set(), {
        overrides: none,
        shownAgentIds: new Set(),
        now,
      }).map((row) => ('workerId' in row ? row.workerId : row.kind));
    expect(at(11 * HOUR)).toEqual(['project-agent', 'a']);
    expect(at(17 * HOUR)).toEqual(['project-agent', 'archived-workers']);
  });

  it('lists every worker when no archive is given', () => {
    expect(
      nestAgentRows(rows, team, new Set()).map((row) =>
        'workerId' in row ? row.workerId : row.kind
      )
    ).toEqual(['project-agent', 'a', 'b', 'c']);
  });
});
