import { kindSchema } from '@emdash/core/runtimes/agent-channel/api';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ROUTES,
  kindOf,
  reviewSkipsWorkHarness,
  routeFor,
  withWorkHarnessLast,
} from './routing';
import { DEFAULT_SETTINGS } from './tiers';
import { projectAgentSettingsSchema, workKindSchema, type ProjectAgentSettings } from './types';

describe('routing', () => {
  it('kindOf follows the role unless a kind is given', () => {
    expect(kindOf('investigator')).toBe('research');
    expect(kindOf('implementer')).toBe('implementation');
    expect(kindOf('reviewer')).toBe('review');
    expect(kindOf('custom')).toBe('other');
    expect(kindOf('custom', 'review')).toBe('review');
  });

  it('routeFor falls back to the defaults', () => {
    expect(routeFor(DEFAULT_SETTINGS, 'review', 'standard')).toEqual([
      { provider: 'codex' },
      { provider: 'claude' },
      { provider: 'pi' },
    ]);
    expect(routeFor(DEFAULT_SETTINGS, 'implementation', 'max')).toEqual([
      { provider: 'claude' },
      { provider: 'codex' },
      { provider: 'pi' },
    ]);
  });

  it('routeFor prefers the tier list', () => {
    const settings: ProjectAgentSettings = {
      ...DEFAULT_SETTINGS,
      workerRouting: {
        reviewSkipsWorkHarness: true,
        kinds: { research: { all: [{ provider: 'claude' }], light: [{ provider: 'pi' }] } },
      },
    };
    expect(routeFor(settings, 'research', 'light')).toEqual([{ provider: 'pi' }]);
    expect(routeFor(settings, 'research', 'max')).toEqual([{ provider: 'claude' }]);
    expect(routeFor(settings, 'plan', 'max')).toEqual(DEFAULT_ROUTES.plan);
  });

  it('reviewSkipsWorkHarness reads old rows', () => {
    expect(reviewSkipsWorkHarness({ ...DEFAULT_SETTINGS, crossProviderReviews: false })).toBe(false);
    expect(reviewSkipsWorkHarness({ ...DEFAULT_SETTINGS, crossProviderReviews: undefined })).toBe(
      true
    );
    expect(
      reviewSkipsWorkHarness({
        ...DEFAULT_SETTINGS,
        workerRouting: { kinds: {}, reviewSkipsWorkHarness: false },
      })
    ).toBe(false);
  });

  it('withWorkHarnessLast keeps the order otherwise', () => {
    expect(
      withWorkHarnessLast(
        [
          { provider: 'claude', model: 'fable' },
          { provider: 'codex' },
          { provider: 'claude', model: 'opus' },
          { provider: 'pi' },
        ],
        'claude'
      )
    ).toEqual([
      { provider: 'codex' },
      { provider: 'pi' },
      { provider: 'claude', model: 'fable' },
      { provider: 'claude', model: 'opus' },
    ]);
  });

  it("the kinds match the tool's", () => {
    expect(workKindSchema.options).toEqual(kindSchema.options);
  });

  it('a ranked list holds 1 to 20 entries', () => {
    const withList = (count: number) =>
      projectAgentSettingsSchema.safeParse({
        ...DEFAULT_SETTINGS,
        workerRouting: {
          reviewSkipsWorkHarness: true,
          kinds: { research: { all: Array.from({ length: count }, () => ({ provider: 'pi' })) } },
        },
      }).success;
    expect(withList(0)).toBe(false);
    expect(withList(1)).toBe(true);
    expect(withList(20)).toBe(true);
    expect(withList(21)).toBe(false);
  });
});
