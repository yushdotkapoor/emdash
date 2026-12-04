import { openFixture, type FixtureDb } from '@tooling/utils/db';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appSettingsContributions } from '@core/manifests/node/settings-contributions';
import {
  FORK_BASE_URL,
  UPSTREAM_INSTALL_BASE_URL,
} from '@core/services/hosts/node/fork-install-base-url';
import { upgradeStoredInstallBaseUrl } from '@core/services/hosts/node/install-base-url-upgrade';
import {
  createAppSettingsService,
  type AppSettingsService,
} from '@core/services/settings/node/app-settings-service';

const FLAG_KEY = 'workspace-server-fork:installBaseUrlUpgrade';
const MINIO_URL = 'http://minio:9000/emdash-releases/workspace-server';

describe('stored remoteMachine.installBaseUrl', () => {
  let fixture: FixtureDb;

  beforeEach(async () => {
    vi.stubEnv('EMDASH_WORKSPACE_SERVER_ARTIFACTS_URL', undefined);
    fixture = await openFixture('empty');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    fixture?.close();
  });

  // A new service per call: the settings store caches each key for its lifetime, and the step
  // runs at startup, before anything else has read the key.
  function settings(): AppSettingsService {
    return createAppSettingsService({ db: fixture.db, contributions: appSettingsContributions });
  }

  function store(installBaseUrl: string): void {
    fixture.sqlite
      .prepare(
        `INSERT INTO app_settings (key, value) VALUES ('remoteMachine', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`
      )
      .run(JSON.stringify({ installBaseUrl }));
  }

  function storedRow(): string | undefined {
    const row = fixture.sqlite
      .prepare(`SELECT value FROM app_settings WHERE key = 'remoteMachine'`)
      .get() as { value: string } | undefined;
    return row?.value;
  }

  function flag(): string | undefined {
    const row = fixture.sqlite.prepare(`SELECT value FROM kv WHERE key = ?`).get(FLAG_KEY) as
      | { value: string }
      | undefined;
    return row?.value;
  }

  async function effective(): Promise<string> {
    return (await settings().get('remoteMachine')).installBaseUrl;
  }

  it('uses the fork when nothing is stored', async () => {
    expect(await effective()).toBe(FORK_BASE_URL);
  });

  it('lets a stored value override the default, so a stored upstream URL would pin upstream', async () => {
    store(UPSTREAM_INSTALL_BASE_URL);

    expect(await effective()).toBe(UPSTREAM_INSTALL_BASE_URL);
  });

  it('drops a stored upstream URL once, so the fork default applies', async () => {
    store(UPSTREAM_INSTALL_BASE_URL);

    expect(await upgradeStoredInstallBaseUrl({ db: fixture.db, settings: settings() })).toBe(
      'rewritten'
    );

    expect(await effective()).toBe(FORK_BASE_URL);
    expect(storedRow()).toBeUndefined();
    expect(flag()).toBeDefined();
  });

  it('recognizes the upstream URL with a trailing slash', async () => {
    store(`${UPSTREAM_INSTALL_BASE_URL}/`);

    expect(await upgradeStoredInstallBaseUrl({ db: fixture.db, settings: settings() })).toBe(
      'rewritten'
    );
    expect(await effective()).toBe(FORK_BASE_URL);
  });

  it('leaves any other stored URL alone', async () => {
    store(MINIO_URL);

    expect(await upgradeStoredInstallBaseUrl({ db: fixture.db, settings: settings() })).toBe(
      'unchanged'
    );

    expect(await effective()).toBe(MINIO_URL);
    expect(flag()).toBeDefined();
  });

  it('does nothing and records completion when nothing is stored', async () => {
    expect(await upgradeStoredInstallBaseUrl({ db: fixture.db, settings: settings() })).toBe(
      'unchanged'
    );

    expect(storedRow()).toBeUndefined();
    expect(flag()).toBeDefined();
  });

  it('runs once: an upstream URL stored afterwards is a choice and is kept', async () => {
    await upgradeStoredInstallBaseUrl({ db: fixture.db, settings: settings() });
    store(UPSTREAM_INSTALL_BASE_URL);

    expect(await upgradeStoredInstallBaseUrl({ db: fixture.db, settings: settings() })).toBe(
      'already-run'
    );
    expect(await effective()).toBe(UPSTREAM_INSTALL_BASE_URL);
  });

  it('retries on the next start when the rewrite fails', async () => {
    store(UPSTREAM_INSTALL_BASE_URL);
    const real = settings();
    const failing = {
      getWithMeta: real.getWithMeta.bind(real),
      resetField: vi.fn(async () => {
        throw new Error('database is locked');
      }),
    };

    await expect(
      upgradeStoredInstallBaseUrl({ db: fixture.db, settings: failing })
    ).rejects.toThrow('database is locked');
    expect(flag()).toBeUndefined();

    expect(await upgradeStoredInstallBaseUrl({ db: fixture.db, settings: settings() })).toBe(
      'rewritten'
    );
    expect(await effective()).toBe(FORK_BASE_URL);
  });

  it('keeps the other host settings of the stored row', async () => {
    // The row is a delta against the defaults; a future second field must survive the rewrite.
    fixture.sqlite
      .prepare(`INSERT INTO app_settings (key, value) VALUES ('remoteMachine', ?)`)
      .run(JSON.stringify({ installBaseUrl: UPSTREAM_INSTALL_BASE_URL, futureField: 'kept' }));

    await upgradeStoredInstallBaseUrl({ db: fixture.db, settings: settings() });

    expect(await effective()).toBe(FORK_BASE_URL);
  });

  it('drops the stored upstream URL when the environment variable sets the default', async () => {
    store(UPSTREAM_INSTALL_BASE_URL);
    vi.stubEnv('EMDASH_WORKSPACE_SERVER_ARTIFACTS_URL', MINIO_URL);

    expect(await upgradeStoredInstallBaseUrl({ db: fixture.db, settings: settings() })).toBe(
      'rewritten'
    );
    expect(await effective()).toBe(MINIO_URL);
    vi.stubEnv('EMDASH_WORKSPACE_SERVER_ARTIFACTS_URL', undefined);
    expect(await effective()).toBe(FORK_BASE_URL);
  });
});
