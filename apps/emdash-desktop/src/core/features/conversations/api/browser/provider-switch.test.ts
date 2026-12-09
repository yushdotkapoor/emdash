import { describe, expect, it } from 'vitest';
import { switchTarget, usageLimitNotice } from './provider-switch';

describe('usageLimitNotice', () => {
  it("reads Claude's limit messages with their reset time", () => {
    expect(
      usageLimitNotice(
        "You've hit your weekly limit · resets Dec 9 at 12pm (America/Los_Angeles) · out of usage credits"
      )
    ).toEqual({ reset: 'Dec 9 at 12pm (America/Los_Angeles)' });
    expect(
      usageLimitNotice("You've hit your Fable limit · resets 12pm (America/Los_Angeles)")
    ).toEqual({ reset: '12pm (America/Los_Angeles)' });
  });

  it('reads a limit message that says when to try again', () => {
    expect(
      usageLimitNotice("You've hit your usage limit. Upgrade to Pro or try again in 3 hours.")
    ).toEqual({ reset: 'in 3 hours' });
  });

  it('ignores ordinary text', () => {
    expect(usageLimitNotice('The rate limit on the API is 10 requests a second.')).toBeNull();
    expect(usageLimitNotice(null)).toBeNull();
  });
});

describe('switchTarget', () => {
  it('pairs Claude with Codex and offers nothing for other providers', () => {
    expect(switchTarget('claude')).toEqual({ provider: 'codex', name: 'Codex' });
    expect(switchTarget('codex')).toEqual({ provider: 'claude', name: 'Claude' });
    expect(switchTarget('pi')).toBeNull();
    expect(switchTarget(null)).toBeNull();
  });
});
