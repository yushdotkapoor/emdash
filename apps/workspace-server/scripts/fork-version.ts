import { isNewerRelease } from '@emdash/core/workspace-server';
import { validatePackageVersion } from './package-helpers';

const upstreamVersionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const forkVersionPattern = /^((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))-fork\.([1-9]\d*)$/;

export function isForkVersion(version: string): boolean {
  return forkVersionPattern.test(version);
}

/** Picks the fork build versions out of a repository's release tags. */
export function forkVersionsFromTags(tags: readonly string[]): string[] {
  return tags.filter(isForkVersion);
}

/**
 * The version of the next fork build of the workspace server.
 *
 * A fork build is a prerelease of the patch after the upstream version it was built from:
 * upstream `0.1.18` gives `0.1.19-fork.1`, then `0.1.19-fork.2`. SemVer sorts a prerelease below
 * its release, so this is above the upstream version it contains and below the upstream release
 * that follows; once upstream reaches `0.1.19` the fork moves to `0.1.20-fork.1`. The desktop
 * offers an update only for a strictly newer version, so the result is always above `upstream`
 * and above every version in `published`.
 */
export function nextForkVersion(upstream: string, published: readonly string[]): string {
  const parts = upstreamVersionPattern.exec(upstream);
  if (parts === null) {
    throw new Error(
      `Upstream workspace-server version '${upstream}' is not a plain major.minor.patch version`
    );
  }
  const first = `${parts[1]}.${parts[2]}.${Number(parts[3]) + 1}-fork.1`;

  let newest: string | undefined;
  for (const version of published) {
    if (!isForkVersion(version)) {
      throw new Error(`Published version '${version}' is not a fork build`);
    }
    if (newest === undefined || isNewerRelease(version, newest)) newest = version;
  }
  if (newest === undefined || isNewerRelease(first, newest)) return validatePackageVersion(first);

  const match = forkVersionPattern.exec(newest);
  if (match === null) throw new Error(`Published version '${newest}' is not a fork build`);
  return validatePackageVersion(`${match[1]}-fork.${Number(match[2]) + 1}`);
}
