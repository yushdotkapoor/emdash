import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { workerArchiveStore } from './worker-archive-store';

describe('workerArchiveStore clock', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    workerArchiveStore.resetForTests();
  });
  afterEach(() => {
    workerArchiveStore.resetForTests();
    vi.useRealTimers();
  });

  it('moves on every five minutes once attached, so idle workers are put away on time', () => {
    workerArchiveStore.attach();
    expect(workerArchiveStore.now).toBe(0);
    vi.advanceTimersByTime(5 * 60 * 1000);
    expect(workerArchiveStore.now).toBe(5 * 60 * 1000);
    workerArchiveStore.attach();
    vi.advanceTimersByTime(5 * 60 * 1000);
    expect(workerArchiveStore.now).toBe(10 * 60 * 1000);
  });
});
