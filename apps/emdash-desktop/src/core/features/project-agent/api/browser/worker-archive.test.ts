import { describe, expect, it } from 'vitest';
import { nestAgentRows } from './sidebar-rows';
import { isWorkerArchived } from './worker-archive';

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

  it('lists every worker when no archive is given', () => {
    expect(
      nestAgentRows(rows, team, new Set()).map((row) =>
        'workerId' in row ? row.workerId : row.kind
      )
    ).toEqual(['project-agent', 'a', 'b', 'c']);
  });
});
