import { describe, expect, it } from 'vitest';
import { cheaperToSwitch, planReuse } from './reuse';
import { DEFAULT_SETTINGS } from './tiers';

const MINUTE = 60_000;
const warm = { contextTokens: 240_000, idleMs: 5 * MINUTE };
const cold = { contextTokens: 240_000, idleMs: 90 * MINUTE };

describe('cheaperToSwitch', () => {
  it.each([
    // While the history is cached, only a much cheaper model earns back reading it again.
    ['opus', 'haiku', warm, true],
    ['opus', 'sonnet', warm, false],
    ['fable', 'opus', warm, false],
    ['fable', 'haiku', warm, true],
    // Without a cache every model reads it again, so the cheaper one wins.
    ['opus', 'sonnet', cold, true],
    ['fable', 'opus', cold, true],
    ['haiku', 'opus', cold, false],
    // The same model by another name, and models without a known price.
    ['opus[1m]', 'opus', cold, false],
    ['claude-opus-5-5', 'claude-sonnet-5-5', cold, true],
    ['claude-opus-5-6', 'claude-sonnet-5-6', cold, true],
    ['claude-opus-5-6[1m]', 'haiku', warm, true],
    ['opus', 'claude-haiku-4-5', cold, false],
    ['gpt-6.2-sol', 'gpt-6.1-terra', cold, false],
  ])('from %s to %s', (from, to, session, expected) => {
    expect(cheaperToSwitch(from, to, session)).toBe(expected);
  });

  it('takes a worker of unknown size for a typical one', () => {
    expect(cheaperToSwitch('opus', 'haiku', { idleMs: 90 * MINUTE })).toBe(true);
    expect(cheaperToSwitch('opus', 'sonnet', { idleMs: 5 * MINUTE })).toBe(false);
  });
});

describe('planReuse', () => {
  const worker = {
    provider: 'claude',
    tier: 'standard' as const,
    requestedModel: 'opus',
    effectiveModel: 'opus',
  };
  const plan = (
    tier: 'light' | 'standard' | 'max',
    patch: object = {},
    session: object = {},
    settings = DEFAULT_SETTINGS
  ) => planReuse(settings, { ...worker, ...patch }, tier, { ...warm, ...session });
  const mapped = (claude: object) => ({ ...DEFAULT_SETTINGS, tierMap: { claude } });

  it('moves up whenever the job needs more, whatever it costs', () => {
    expect(plan('max')).toEqual({ tier: 'max', model: 'fable' });
  });

  it('moves down only when that is cheaper, and else keeps the tier it runs at', () => {
    const settings = mapped({ light: 'sonnet', standard: 'opus' });
    expect(plan('light', {}, {}, settings)).toEqual({ tier: 'standard', model: null });
    expect(plan('light', {}, cold, settings)).toEqual({ tier: 'light', model: 'sonnet' });
    const haiku = mapped({ light: 'haiku', standard: 'opus' });
    expect(plan('light', {}, {}, haiku)).toEqual({ tier: 'light', model: 'haiku' });
  });

  it('planReuse uses the wanted model it is given', () => {
    const worker = {
      provider: 'claude',
      tier: 'standard',
      requestedModel: 'opus',
      effectiveModel: null,
    } as const;
    expect(planReuse(DEFAULT_SETTINGS, worker, 'max', { idleMs: 0 }, 'opus')).toEqual({
      tier: 'max',
      model: null,
    });
    expect(planReuse(DEFAULT_SETTINGS, worker, 'max', { idleMs: 0 }, 'claude-fable-5-2')).toEqual({
      tier: 'max',
      model: 'claude-fable-5-2',
    });
  });

  it('changes nothing when the worker runs on the right model', () => {
    expect(plan('standard')).toEqual({ tier: 'standard', model: null });
  });

  it('follows a tier the user has mapped to another model since', () => {
    expect(plan('standard', {}, {}, mapped({ standard: 'sonnet' }))).toEqual({
      tier: 'standard',
      model: 'sonnet',
    });
  });

  it('leaves a model the user picked in the chat', () => {
    expect(plan('max', { effectiveModel: 'sonnet' }, { savedModel: 'sonnet' })).toEqual({
      tier: 'standard',
      model: null,
    });
  });

  it('sets again a model that was never saved with the chat', () => {
    const escalated = { tier: 'max', requestedModel: 'fable', effectiveModel: 'fable' };
    expect(plan('max', escalated, { savedModel: 'opus' })).toEqual({
      tier: 'max',
      model: 'fable',
    });
    expect(plan('standard', escalated, { savedModel: 'opus' })).toEqual({
      tier: 'standard',
      model: null,
    });
  });

  it('keeps the model of a provider whose tiers are not mapped', () => {
    const codex = { provider: 'codex', requestedModel: null, effectiveModel: 'gpt-6.2-sol' };
    expect(plan('max', codex)).toEqual({ tier: 'max', model: null });
  });
});
