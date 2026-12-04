import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { isNewerRelease, releaseVersionSchema } from '@emdash/core/workspace-server';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { forkVersionsFromTags, nextForkVersion } from './fork-version';
import { validatePackageVersion } from './package-helpers';
import { validateReleaseVersion } from './upload-helpers';

// install.sh validates the version with `grep -Eq '<pattern>'`. The pattern is plain ERE without
// POSIX classes, so the same text is a valid JavaScript regular expression.
function installScriptVersionPattern(): RegExp {
  const script = readFileSync(resolve(__dirname, '../install.sh'), 'utf8');
  const match = /grep -Eq '(\^\[0-9\]\+[^']+)'/.exec(script);
  if (match?.[1] === undefined) throw new Error('install.sh version pattern was not found');
  return new RegExp(match[1]);
}

const upstreamVersion = fc
  .tuple(fc.nat({ max: 20 }), fc.nat({ max: 50 }), fc.nat({ max: 500 }))
  .map(([major, minor, patch]) => `${major}.${minor}.${patch}`);

describe('nextForkVersion', () => {
  it('starts at the next upstream patch', () => {
    expect(nextForkVersion('0.1.18', [])).toBe('0.1.19-fork.1');
  });

  it('counts up from the newest build of the same patch', () => {
    expect(nextForkVersion('0.1.18', ['0.1.19-fork.1', '0.1.19-fork.2'])).toBe('0.1.19-fork.3');
  });

  it('moves to the next patch once upstream reaches the one the fork used', () => {
    expect(nextForkVersion('0.1.19', ['0.1.19-fork.3'])).toBe('0.1.20-fork.1');
  });

  it('orders build numbers as numbers, not text', () => {
    expect(nextForkVersion('0.1.18', ['0.1.19-fork.9', '0.1.19-fork.10'])).toBe('0.1.19-fork.11');
  });

  it('never goes below a fork build published from a newer upstream version', () => {
    expect(nextForkVersion('0.1.18', ['0.1.25-fork.2'])).toBe('0.1.25-fork.3');
  });

  it('ignores tags that are not fork builds', () => {
    expect(nextForkVersion('0.1.18', forkVersionsFromTags(['channels/stable', 'v1.2.10']))).toBe(
      '0.1.19-fork.1'
    );
  });

  it('rejects an upstream version that is not a plain release', () => {
    expect(() => nextForkVersion('0.1.18-canary.4', [])).toThrow(/plain major\.minor\.patch/);
    expect(() => nextForkVersion('v0.1.18', [])).toThrow(/plain major\.minor\.patch/);
  });

  it('rejects a published version that is not a fork build', () => {
    expect(() => nextForkVersion('0.1.18', ['0.1.19'])).toThrow(/not a fork build/);
  });

  it('is accepted by every version check on the install path and sorts above what exists', () => {
    const installPattern = installScriptVersionPattern();
    fc.assert(
      fc.property(
        upstreamVersion,
        fc.array(fc.tuple(upstreamVersion, fc.integer({ min: 1, max: 400 }))),
        (upstream, builds) => {
          const published = builds.map(([base, build]) => `${base}-fork.${build}`);
          const next = nextForkVersion(upstream, published);

          expect(releaseVersionSchema.safeParse(next).success).toBe(true);
          expect(() => validateReleaseVersion(next)).not.toThrow();
          expect(validatePackageVersion(next)).toBe(next);
          expect(installPattern.test(next)).toBe(true);
          // The update flow offers a version only when isNewerRelease says so.
          expect(isNewerRelease(next, upstream)).toBe(true);
          for (const version of published) expect(isNewerRelease(next, version)).toBe(true);
        }
      )
    );
  });
});

describe('forkVersionsFromTags', () => {
  it('keeps only fork build tags', () => {
    expect(
      forkVersionsFromTags([
        '0.1.19-fork.2',
        'channels/stable',
        'v1.2.10',
        '0.1.19',
        '0.1.19-fork.x',
        '0.1.19-fork.01',
        '0.1.19-fork.1',
      ])
    ).toEqual(['0.1.19-fork.2', '0.1.19-fork.1']);
  });
});
