import type { AppDb } from '@core/services/app-db/node/db';
import { AppDbKeyValueStore } from '@core/services/app-db/node/key-value-store';
import { UPSTREAM_INSTALL_BASE_URL } from './fork-install-base-url';

type UpgradeFlags = { installBaseUrlUpgrade: { completedAt: number } };

/** The two calls this step makes on the app settings service, which this module may not import. */
export type HostSettingsAccess = {
  getWithMeta(key: 'remoteMachine'): Promise<{ overrides: { installBaseUrl?: unknown } }>;
  resetField(key: 'remoteMachine', field: 'installBaseUrl'): Promise<void>;
};

/**
 * Run-once upgrade step for the move of the workspace-server download location to the fork.
 *
 * A stored `remoteMachine.installBaseUrl` overrides the default. The settings store keeps only
 * values that differ from the default, so a stored copy of the old upstream default can exist only
 * where it was written while another default applied (the `EMDASH_WORKSPACE_SERVER_ARTIFACTS_URL`
 * override) or was written to the database directly. Such a copy would keep that machine on
 * upstream's daemon, which has no agent channel. It is dropped once, so the default applies.
 * Any other stored URL is the user's and is kept.
 *
 * The completion flag is written only after the step succeeds; a failure is retried on the next
 * start. After it has run, a stored upstream URL is a deliberate choice and is left alone.
 */
export async function upgradeStoredInstallBaseUrl(deps: {
  db: AppDb;
  settings: HostSettingsAccess;
}): Promise<'rewritten' | 'unchanged' | 'already-run'> {
  const flags = new AppDbKeyValueStore<UpgradeFlags>(deps.db, 'workspace-server-fork');
  if ((await flags.getOrThrow('installBaseUrlUpgrade')) !== null) return 'already-run';

  const { overrides } = await deps.settings.getWithMeta('remoteMachine');
  const stored = overrides.installBaseUrl;
  const pinsUpstream =
    typeof stored === 'string' && stored.replace(/\/+$/, '') === UPSTREAM_INSTALL_BASE_URL;
  if (pinsUpstream) await deps.settings.resetField('remoteMachine', 'installBaseUrl');

  await flags.setOrThrow('installBaseUrlUpgrade', { completedAt: Date.now() });
  return pinsUpstream ? 'rewritten' : 'unchanged';
}
