import type { Worker, WorkerStatus } from '@core/primitives/project-agent/api/types';
import {
  isTerminalWorkerStatus,
  transitionWorker,
  type WorkerEvent,
} from '@core/primitives/project-agent/api/worker-state';
import { getWorker, updateWorker } from '../repo/workers-repo';
import type { OrchestratorDeps } from './ports';

/** Statuses of a worker whose session is doing, or about to do, work. */
const WORKING_STATUSES: ReadonlySet<WorkerStatus> = new Set([
  'spawning',
  'running',
  'awaiting-input',
]);

export function isWorkingStatus(status: WorkerStatus): boolean {
  return WORKING_STATUSES.has(status);
}

/**
 * Moves a worker through its state machine and tells the team view. Returns the updated
 * worker, or null when the worker is gone or the event is illegal in its status (the worker
 * is left as it is).
 */
export function applyWorkerEvent(
  deps: Pick<OrchestratorDeps, 'now' | 'service'>,
  workerId: string,
  event: WorkerEvent,
  reason: string | null = null
): Worker | null {
  const { db } = deps.service;
  const worker = getWorker(db, workerId);
  if (!worker) return null;
  const status = transitionWorker(worker.status, event);
  if (status === null) return null;
  const terminal = isTerminalWorkerStatus(status);
  const patch = {
    status,
    statusReason: terminal ? reason : null,
    endedAt: terminal ? deps.now() : null,
  };
  updateWorker(db, workerId, patch);
  deps.service.pokeTeam(worker.projectId);
  return { ...worker, ...patch };
}
