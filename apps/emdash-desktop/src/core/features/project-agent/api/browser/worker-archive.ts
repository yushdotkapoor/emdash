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
 * True when a worker is done and unlikely to be used again, so the lists put it away. A
 * worker that is working or waiting is never put away. One that has finished stays in view
 * while the task item it was assigned to is still open, because its Project Agent tends to
 * send it follow-ups; once the item is done or dropped, or when it had none, it is put away.
 * A failed or stopped worker is also put away once a newer worker took its item over.
 * Putting away only moves the row: the worker, its chat and its reports are untouched, and
 * a message from its Project Agent brings it back by making it work again.
 */
export function isWorkerArchived(
  worker: Pick<Worker, 'id' | 'status' | 'planItemId'>,
  plan: ReadonlyArray<Pick<PlanItem, 'id' | 'status' | 'workerIds'>>,
  overrides: WorkerArchiveOverrides = NO_ARCHIVE_OVERRIDES
): boolean {
  const ended = worker.status === 'stopped' || worker.status === 'failed';
  if (worker.status !== 'reported' && !ended) return false;
  if (overrides.keptIds.has(worker.id)) return false;
  if (overrides.archivedIds.has(worker.id)) return true;
  const item = worker.planItemId ? plan.find((entry) => entry.id === worker.planItemId) : null;
  if (!item || !OPEN_ITEM_STATUSES.has(item.status)) return true;
  // An item lists its workers in the order they were given it.
  const at = item.workerIds.indexOf(worker.id);
  return ended && at !== -1 && at < item.workerIds.length - 1;
}
