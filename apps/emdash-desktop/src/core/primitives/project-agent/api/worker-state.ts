import type { WorkerStatus } from './types';

export const WORKER_EVENTS = [
  'session-started',
  'turn-started',
  'permission-pending',
  'permission-cleared',
  'finding-stored',
  'errored',
  'stopped',
  'resumed',
] as const;
export type WorkerEvent = (typeof WORKER_EVENTS)[number];

/** Statuses a worker only leaves through `resumed`. */
export const TERMINAL_WORKER_STATUSES = ['failed', 'stopped'] as const satisfies WorkerStatus[];

export const NON_TERMINAL_WORKER_STATUSES = [
  'spawning',
  'running',
  'awaiting-input',
  'reported',
] as const satisfies WorkerStatus[];

export function isTerminalWorkerStatus(status: WorkerStatus): boolean {
  return status === 'failed' || status === 'stopped';
}

const TRANSITIONS: Record<WorkerStatus, Partial<Record<WorkerEvent, WorkerStatus>>> = {
  spawning: { 'session-started': 'running' },
  running: { 'permission-pending': 'awaiting-input', 'finding-stored': 'reported' },
  'awaiting-input': { 'permission-cleared': 'running', 'finding-stored': 'reported' },
  reported: { 'permission-pending': 'awaiting-input', 'turn-started': 'running' },
  failed: { resumed: 'running' },
  stopped: { resumed: 'running' },
};

/**
 * The worker state machine. Returns the next status, or `null` when the event is illegal in
 * the current status (the caller leaves the worker as it is).
 */
export function transitionWorker(status: WorkerStatus, event: WorkerEvent): WorkerStatus | null {
  if (!isTerminalWorkerStatus(status)) {
    if (event === 'errored') return 'failed';
    if (event === 'stopped') return 'stopped';
  }
  return TRANSITIONS[status][event] ?? null;
}
