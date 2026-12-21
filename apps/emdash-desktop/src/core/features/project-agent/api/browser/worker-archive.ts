import type { PlanItem, Worker } from '@core/primitives/project-agent/api/types';

/** The user's own say on single workers, which wins over the automatic rule. */
export type WorkerArchiveOverrides = {
  /** Workers put away by hand. */
  archivedIds: ReadonlySet<string>;
  /** Workers brought back by hand. */
  keptIds: ReadonlySet<string>;
};

export const NO_ARCHIVE_OVERRIDES: WorkerArchiveOverrides = {
  archivedIds: new Set(),
  keptIds: new Set(),
};

const OPEN_ITEM_STATUSES: ReadonlySet<PlanItem['status']> = new Set([
  'planned',
  'in-progress',
  'in-review',
  'blocked',
]);

/**
 * How long a finished worker stays in view after it last worked. Its Project Agent's
 * follow-ups come soon or not at all: of 2,410 measured, 92% came within an hour of the
 * worker's report and 98% within six hours. A later one still reaches the worker, and brings
 * it back into view by making it work again.
 */
export const WORKER_FOLLOW_UP_WINDOW_MS = 6 * 60 * 60 * 1000;

/**
 * True when a worker is done and unlikely to be used again, so the lists put it away. A
 * worker that is working or waiting is never put away. One that has finished stays in view
 * while the task item it was assigned to is still open and it last worked within
 * {@link WORKER_FOLLOW_UP_WINDOW_MS}, because its Project Agent tends to send it follow-ups;
 * once the item is done or dropped, when it had none, or once it has sat idle past the
 * window (an item can stay open for days), it is put away. A failed or stopped worker is put
 * away once a newer worker took its item over. Putting away only moves the row: the worker,
 * its chat and its reports are untouched, and a message from its Project Agent brings it back
 * by making it work again.
 */
export function isWorkerArchived(
  worker: Pick<Worker, 'id' | 'status' | 'planItemId'> &
    Partial<Pick<Worker, 'lastActiveAt' | 'endedAt' | 'createdAt'>>,
  plan: ReadonlyArray<Pick<PlanItem, 'id' | 'status' | 'workerIds'>>,
  overrides: WorkerArchiveOverrides = NO_ARCHIVE_OVERRIDES,
  now: number = Date.now()
): boolean {
  const ended = worker.status === 'stopped' || worker.status === 'failed';
  if (worker.status !== 'reported' && !ended) return false;
  if (overrides.keptIds.has(worker.id)) return false;
  if (overrides.archivedIds.has(worker.id)) return true;
  const item = worker.planItemId ? plan.find((entry) => entry.id === worker.planItemId) : null;
  if (!item || !OPEN_ITEM_STATUSES.has(item.status)) return true;
  if (!ended) {
    const lastWorked = worker.lastActiveAt ?? worker.endedAt ?? worker.createdAt;
    return lastWorked !== undefined && now - lastWorked >= WORKER_FOLLOW_UP_WINDOW_MS;
  }
  // An item lists its workers in the order they were given it.
  const at = item.workerIds.indexOf(worker.id);
  return at !== -1 && at < item.workerIds.length - 1;
}
