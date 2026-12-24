import type { ProviderUsage, UsageWindow } from '@emdash/core/primitives/provider-usage/api';
import { describe, expect, it } from 'vitest';
import { exhaustedWindow, limitNotice } from './usage-limits';

const now = Date.UTC(2026, 11, 23, 12);
const HOUR = 3_600_000;

function window(id: string, usedPercent: number | null, resetsAt: number | null = now + HOUR) {
  const label =
    id === 'five_hour' ? '5-hour' : id.startsWith('model:') ? 'Weekly · Fable' : 'Weekly';
  return { id, label, usedPercent, resetsAt } satisfies UsageWindow;
}

function reading(
  providerId: string,
  windows: UsageWindow[],
  overrides: Partial<ProviderUsage> = {}
): ProviderUsage {
  return {
    providerId,
    status: 'ready',
    refreshing: false,
    checkedAt: now,
    observedAt: now,
    windows,
    ...overrides,
  };
}

describe('exhaustedWindow', () => {
  it('a full harness-wide window exhausts the harness', () => {
    const fiveHour = window('five_hour', 100);
    expect(exhaustedWindow('claude', 'opus', reading('claude', [fiveHour]), now)).toEqual(fiveHour);
    const weekly = window('codex:secondary', 100);
    expect(exhaustedWindow('codex', null, reading('codex', [weekly]), now)).toEqual(weekly);
    expect(
      exhaustedWindow('claude', 'opus', reading('claude', [window('seven_day', 99)]), now)
    ).toBeNull();
  });

  it('a full Codex window without a reset time counts', () => {
    const primary = window('codex:primary', 100, null);
    expect(exhaustedWindow('codex', null, reading('codex', [primary]), now)).toEqual(primary);
  });

  it('a window that has reset does not count', () => {
    const past = window('five_hour', 100, now - 1);
    expect(exhaustedWindow('claude', 'opus', reading('claude', [past]), now)).toBeNull();
  });

  it('a model window counts only for its model', () => {
    const fable = window('model:fable', 100);
    const usage = reading('claude', [fable]);
    expect(exhaustedWindow('claude', 'fable', usage, now)).toEqual(fable);
    expect(exhaustedWindow('claude', 'claude-fable-5-2', usage, now)).toEqual(fable);
    expect(exhaustedWindow('claude', 'opus', usage, now)).toBeNull();
    expect(exhaustedWindow('claude', null, usage, now)).toBeNull();
  });

  it('a Codex bucket counts only for models named after it', () => {
    const spark = window('spark:primary', 100);
    const usage = reading('codex', [spark]);
    expect(exhaustedWindow('codex', 'gpt-6.3-astra-spark', usage, now)).toEqual(spark);
    expect(exhaustedWindow('codex', 'gpt-6.3-astra', usage, now)).toBeNull();
  });

  it('missing, unready or stale readings mean usable', () => {
    const full = [window('five_hour', 100)];
    expect(exhaustedWindow('claude', 'opus', undefined, now)).toBeNull();
    expect(exhaustedWindow('claude', 'opus', null, now)).toBeNull();
    for (const status of ['loading', 'unavailable', 'signed-out'] as const) {
      expect(
        exhaustedWindow('claude', 'opus', reading('claude', full, { status }), now)
      ).toBeNull();
    }
    const stale = reading('claude', full, { checkedAt: now - 11 * 60_000 });
    expect(exhaustedWindow('claude', 'opus', stale, now)).toBeNull();
  });

  it('the OAuth apps window is ignored', () => {
    const oauth = window('seven_day_oauth_apps', 100);
    expect(exhaustedWindow('claude', 'opus', reading('claude', [oauth]), now)).toBeNull();
  });
});

describe('limitNotice', () => {
  it('names the window and its reset', () => {
    expect(limitNotice('claude', window('model:fable', 100))).toContain(
      'claude is out of usage (Weekly · Fable, resets '
    );
    expect(limitNotice('codex', window('codex:secondary', 100, null))).toBe(
      'codex is out of usage (Weekly)'
    );
  });
});
