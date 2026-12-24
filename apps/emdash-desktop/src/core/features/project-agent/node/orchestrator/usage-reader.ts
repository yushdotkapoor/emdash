import type { ProviderUsage } from '@emdash/core/primitives/provider-usage/api';
import { providerUsageContract } from '@emdash/core/runtimes/provider-usage/api';
import { createScope } from '@emdash/shared/concurrency';
import { observe, remote } from '@emdash/wire/state';
import type { HostClient } from './ports';

/** How long a spawn waits for a host to answer about usage before it goes on without. */
export const USAGE_READ_WAIT_MS = 8_000;

/**
 * The host's reading of a provider's usage, or null when it has none: a provider the host does
 * not probe, a host without usage readings, or no answer within `waitMs`, when the last reading
 * seen is returned instead. Watching the reading for a moment makes the host refresh one that
 * is older than its cache allows; `force` asks for a refresh first, as after a failed turn.
 */
export async function readUsage(
  client: Pick<HostClient, 'providerUsage'>,
  providerId: string,
  { force = false, waitMs = USAGE_READ_WAIT_MS }: { force?: boolean; waitMs?: number } = {}
): Promise<ProviderUsage | null> {
  const scope = createScope({ label: 'project-agent:usage' });
  try {
    if (force) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, waitMs);
        void client.providerUsage
          .refresh()
          .catch(() => undefined)
          .finally(() => {
            clearTimeout(timer);
            resolve();
          });
      });
    }
    return await new Promise<ProviderUsage | null>((resolve) => {
      let last: ProviderUsage | null = null;
      const timer = setTimeout(() => resolve(last), waitMs);
      scope.add(() => clearTimeout(timer));
      const model = remote(providerUsageContract.snapshot, client.providerUsage.snapshot, {
        scope,
        lingerMs: 15_000,
      });
      observe(
        model(undefined).states.current,
        (snapshot) => {
          if (snapshot.status === 'error') return resolve(null);
          if (!snapshot.value) return;
          const entry = snapshot.value.providers.find((item) => item.providerId === providerId);
          if (!entry) return resolve(null);
          last = entry;
          if (entry.status !== 'loading' && !entry.refreshing) resolve(entry);
        },
        { scope }
      );
    });
  } catch {
    return null;
  } finally {
    await scope.dispose();
  }
}
