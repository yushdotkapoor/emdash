import type { HostUsage, ProviderUsage } from '@emdash/core/primitives/provider-usage/api';
import { providerUsageContract } from '@emdash/core/runtimes/provider-usage/api';
import { createScope } from '@emdash/shared/concurrency';
import { createController } from '@emdash/wire/rpc';
import { cell, expose } from '@emdash/wire/state';
import { createTestWire } from '@emdash/wire/testing';
import type { HostClient } from './ports';

/** A host's provider-usage runtime for tests: set its readings, count its refreshes. */
export function createFakeUsage() {
  const scope = createScope({ label: 'fake-usage' });
  const source = cell<HostUsage>({ sampledAt: 0, providers: [] });
  const refreshes = { count: 0, fail: false };
  const wire = createTestWire(
    providerUsageContract,
    createController(providerUsageContract, {
      snapshot: expose(providerUsageContract.snapshot, { current: source }, { scope, lingerMs: 0 }),
      refresh: async () => {
        refreshes.count += 1;
        if (refreshes.fail) throw new Error('refresh failed');
      },
    })
  );
  return {
    client: wire.client as HostClient['providerUsage'],
    refreshes,
    set(providers: ProviderUsage[]): void {
      source.set({ sampledAt: 0, providers });
    },
    async dispose(): Promise<void> {
      await scope.dispose();
      await wire.dispose();
    },
  };
}

/** A ready reading of a provider, checked at `now`. */
export function readyUsage(
  providerId: string,
  now: number,
  windows: ProviderUsage['windows'] = [],
  overrides: Partial<ProviderUsage> = {}
): ProviderUsage {
  return {
    providerId,
    status: 'ready',
    refreshing: false,
    checkedAt: now,
    observedAt: now,
    windows,
    ...overrides,
  };
}
