import { afterEach, describe, expect, it, vi } from 'vitest';
import { FORK_BASE_URL } from './fork-install-base-url';
import { hostSettingsContribution } from './settings';

function defaultInstallBaseUrl(): string {
  const defaults = hostSettingsContribution.defaults;
  return (typeof defaults === 'function' ? defaults() : defaults).installBaseUrl;
}

describe('host settings defaults', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('downloads the workspace server from the fork by default', () => {
    vi.stubEnv('EMDASH_WORKSPACE_SERVER_ARTIFACTS_URL', undefined);

    expect(defaultInstallBaseUrl()).toBe(FORK_BASE_URL);
    expect(FORK_BASE_URL).toBe('https://github.com/yushdotkapoor/emdash/releases/download');
  });

  it('lets the environment variable replace the default', () => {
    const minio = 'http://minio:9000/emdash-releases/workspace-server';
    vi.stubEnv('EMDASH_WORKSPACE_SERVER_ARTIFACTS_URL', minio);

    expect(defaultInstallBaseUrl()).toBe(minio);
  });
});
