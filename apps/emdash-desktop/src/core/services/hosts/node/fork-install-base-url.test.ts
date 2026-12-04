import { isNewerRelease, protocolMajor } from '@emdash/core/workspace-server';
import { describe, expect, it } from 'vitest';
import { FORK_BASE_URL } from './fork-install-base-url';
import { validateWorkspaceServerVersion, workspaceServerLayout } from './workspace-server/layout';
import {
  buildWorkspaceServerChannelPointerCommand,
  buildWorkspaceServerInstallCommand,
} from './workspace-server/provision/installer';

const forkVersion = '0.1.19-fork.1';
const release = 'https://github.com/yushdotkapoor/emdash/releases/download';

// The unchanged installer must turn the fork base URL into GitHub release-asset URLs:
// https://github.com/<owner>/<repo>/releases/download/<tag>/<file>, with the release tags
// `<version>` and `channels/stable`.
describe('installing from the fork base URL', () => {
  it('requests the pointer as an asset of the channels/stable release', () => {
    const read = buildWorkspaceServerChannelPointerCommand(FORK_BASE_URL, 'stable', 13);

    expect(read.args).toEqual([`${release}/channels/stable/protocol-13.json`, '']);
  });

  it('falls back from the canary pointer to the stable one, which is the only one published', () => {
    const read = buildWorkspaceServerChannelPointerCommand(
      FORK_BASE_URL,
      'canary',
      protocolMajor()
    );

    expect(read.args).toEqual([
      `${release}/channels/canary/protocol-${protocolMajor()}.json`,
      `${release}/channels/stable/protocol-${protocolMajor()}.json`,
    ]);
  });

  it('requests install.sh as an asset of the version release and passes the base URL on', () => {
    const command = buildWorkspaceServerInstallCommand(FORK_BASE_URL, forkVersion);

    // sh -c <script> sh <script url> <base url> <version>
    expect(command.args.slice(3)).toEqual([
      `${release}/${forkVersion}/install.sh`,
      release,
      forkVersion,
    ]);
  });

  it('accepts a fork version wherever the desktop validates one', () => {
    expect(validateWorkspaceServerVersion(forkVersion)).toBe(forkVersion);
    expect(workspaceServerLayout('/home/dev').versionDirectory(forkVersion)).toBe(
      `/home/dev/.emdash/workspace-server/versions/${forkVersion}`
    );
  });

  it.each([
    // [candidate from the pointer, installed on the host, offered as an update]
    ['0.1.19-fork.1', '0.1.18', true],
    ['0.1.19-fork.2', '0.1.19-fork.1', true],
    ['0.1.19-fork.10', '0.1.19-fork.9', true],
    ['0.1.20-fork.1', '0.1.19-fork.7', true],
    ['0.1.20-fork.1', '0.1.19', true],
    ['0.1.19-fork.1', '0.1.19-fork.1', false],
    // An upstream release of the same patch sorts above the fork build made before it.
    ['0.1.19-fork.3', '0.1.19', false],
    // A dev build of the upstream version is a prerelease of it, so a fork build is newer.
    ['0.1.19-fork.1', '0.1.18-dev.abc123.1700000000', true],
  ])('offers %s over installed %s: %s', (candidate, installed, offered) => {
    expect(isNewerRelease(candidate, installed)).toBe(offered);
  });
});
