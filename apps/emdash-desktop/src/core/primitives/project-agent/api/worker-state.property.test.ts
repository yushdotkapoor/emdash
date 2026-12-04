// Law: whatever sequence of events a worker receives, its status stays one of the declared
// statuses, an illegal event never moves it, and a terminal status (failed, stopped) is only
// ever left through `resumed`.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { workerStatusSchema, type WorkerStatus } from './types';
import {
  isTerminalWorkerStatus,
  transitionWorker,
  WORKER_EVENTS,
  type WorkerEvent,
} from './worker-state';

const EVENTS: readonly WorkerEvent[] = WORKER_EVENTS;

describe('transitionWorker (property)', () => {
  it('for every event sequence, the status stays declared and terminal states only leave through resumed', () => {
    fc.assert(
      fc.property(fc.array(fc.constantFrom(...EVENTS)), (events) => {
        let s: WorkerStatus = 'spawning';
        for (const e of events) {
          const n = transitionWorker(s, e);
          if (n && isTerminalWorkerStatus(s)) expect(e).toBe('resumed');
          if (n) s = n;
        }
        expect(workerStatusSchema.options).toContain(s);
      })
    );
  });

  it('rejects finding-stored while spawning', () =>
    expect(transitionWorker('spawning', 'finding-stored')).toBeNull());

  it('reported returns to running on a new turn', () =>
    expect(transitionWorker('reported', 'turn-started')).toBe('running'));

  it('stopped only leaves through resumed', () => {
    for (const e of EVENTS) if (e !== 'resumed') expect(transitionWorker('stopped', e)).toBeNull();
    expect(transitionWorker('stopped', 'resumed')).toBe('running');
  });

  it('follows the pinned transition table exactly', () => {
    const table: Record<WorkerStatus, Partial<Record<WorkerEvent, WorkerStatus>>> = {
      spawning: { 'session-started': 'running', errored: 'failed', stopped: 'stopped' },
      running: {
        'permission-pending': 'awaiting-input',
        'finding-stored': 'reported',
        errored: 'failed',
        stopped: 'stopped',
      },
      'awaiting-input': {
        'permission-cleared': 'running',
        'finding-stored': 'reported',
        errored: 'failed',
        stopped: 'stopped',
      },
      reported: {
        'permission-pending': 'awaiting-input',
        'turn-started': 'running',
        errored: 'failed',
        stopped: 'stopped',
      },
      failed: { resumed: 'running' },
      stopped: { resumed: 'running' },
    };
    for (const status of workerStatusSchema.options) {
      for (const event of EVENTS) {
        expect(transitionWorker(status, event), `${status} -${event}->`).toBe(
          table[status][event] ?? null
        );
      }
    }
  });
});
