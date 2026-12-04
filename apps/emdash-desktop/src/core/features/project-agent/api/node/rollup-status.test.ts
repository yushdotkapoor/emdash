import { describe, expect, it } from 'vitest';
import type { Worker } from '@core/primitives/project-agent/api/types';
import { workerFixture } from '../../node/store/test-support';
import { rollupStatus } from './rollup-status';

describe('rollupStatus', () => {
  const worker = (status: Worker['status']) => workerFixture({ status });

  it('ranks awaiting-input over working over error over completed', () => {
    expect(
      rollupStatus(
        [worker('reported'), worker('failed'), worker('running'), worker('awaiting-input')],
        'completed'
      )
    ).toBe('awaiting-input');
    expect(rollupStatus([worker('reported'), worker('failed'), worker('spawning')], null)).toBe(
      'working'
    );
    expect(rollupStatus([worker('reported'), worker('failed')], 'idle')).toBe('error');
    expect(rollupStatus([worker('reported'), worker('stopped')], 'idle')).toBe('completed');
  });

  it("lets the Project Agent's own status take part", () => {
    expect(rollupStatus([worker('running')], 'awaiting-input')).toBe('awaiting-input');
    expect(rollupStatus([worker('reported')], 'working')).toBe('working');
    expect(rollupStatus([worker('reported')], 'error')).toBe('error');
  });

  it('falls back to the own status when no worker counts', () => {
    expect(rollupStatus([], null)).toBeNull();
    expect(rollupStatus([], 'idle')).toBe('idle');
    expect(rollupStatus([worker('stopped')], null)).toBeNull();
    expect(rollupStatus([worker('stopped')], 'completed')).toBe('completed');
  });
});
