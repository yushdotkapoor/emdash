import { describe, expect, it } from 'vitest';
import { DEFAULT_ROUTES } from '@core/primitives/project-agent/api/routing';
import { DEFAULT_SETTINGS } from '@core/primitives/project-agent/api/tiers';
import { withPerTier, withReviewSkip, withRoute } from './work-routing-updates';

const CLAUDE_ONLY = [{ provider: 'claude' }];

describe('work routing updates', () => {
  it('withRoute writes one list and keeps old review settings', () => {
    const next = withRoute(
      { ...DEFAULT_SETTINGS, crossProviderReviews: false },
      'research',
      'all',
      CLAUDE_ONLY
    );
    expect(next.workerRouting).toEqual({
      reviewSkipsWorkHarness: false,
      kinds: { research: { all: CLAUDE_ONLY } },
    });
    const tier = withRoute(next, 'review', 'light', CLAUDE_ONLY);
    expect(tier.workerRouting?.kinds.review).toEqual({
      all: DEFAULT_ROUTES.review,
      light: CLAUDE_ONLY,
    });
    expect(tier.workerRouting?.kinds.research).toEqual({ all: CLAUDE_ONLY });
  });

  it('withPerTier copies and removes tier lists', () => {
    const on = withPerTier(withRoute(DEFAULT_SETTINGS, 'plan', 'all', CLAUDE_ONLY), 'plan', true);
    expect(on.workerRouting?.kinds.plan).toEqual({
      all: CLAUDE_ONLY,
      light: CLAUDE_ONLY,
      standard: CLAUDE_ONLY,
      max: CLAUDE_ONLY,
    });
    expect(withPerTier(on, 'plan', false).workerRouting?.kinds.plan).toEqual({
      all: CLAUDE_ONLY,
    });
    expect(withPerTier(DEFAULT_SETTINGS, 'other', true).workerRouting?.kinds.other?.max).toEqual(
      DEFAULT_ROUTES.other
    );
  });

  it('withReviewSkip sets the switch', () => {
    expect(withReviewSkip(DEFAULT_SETTINGS, false).workerRouting).toEqual({
      reviewSkipsWorkHarness: false,
      kinds: {},
    });
    expect(
      withReviewSkip({ ...DEFAULT_SETTINGS, crossProviderReviews: false }, true).workerRouting
        ?.reviewSkipsWorkHarness
    ).toBe(true);
  });
});
