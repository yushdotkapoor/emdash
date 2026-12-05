import { useQuery } from '@tanstack/react-query';
import {
  APP_SETTINGS_STALE_TIME_MS,
  appSettingsMetaQueryKey,
  requestAppSettingsMeta,
  type AppSettingsMeta,
} from '@core/features/settings/api/browser/app-settings-client';
import { queryClient } from '@core/primitives/query/browser/query-client';

/**
 * Whether the "Project Agents" app setting is on (spec 5.15). Reads the same query the
 * settings slice's `useAppSettingsKey('projectAgents')` reads, so a change made in the
 * settings UI shows here at once. It names the shared query client explicitly because the
 * surfaces it gates (sidebar rows, the project header, the task sidebar) are also mounted
 * in isolation by tests that have no query provider. Unknown (still loading) counts as off,
 * so nothing appears and then disappears.
 */
export function useProjectAgentsEnabled(): boolean {
  const { data } = useQuery(
    {
      queryKey: appSettingsMetaQueryKey('projectAgents'),
      queryFn: () => requestAppSettingsMeta('projectAgents'),
      staleTime: APP_SETTINGS_STALE_TIME_MS,
    },
    queryClient
  );
  return data?.value.enabled === true;
}

/**
 * The same answer outside React, from what the query above has loaded. Off until then, which
 * is at startup: the sidebar reads the setting as soon as it mounts.
 */
export function areProjectAgentsEnabled(): boolean {
  const meta = queryClient.getQueryData<AppSettingsMeta<'projectAgents'>>(
    appSettingsMetaQueryKey('projectAgents')
  );
  return meta?.value.enabled === true;
}
