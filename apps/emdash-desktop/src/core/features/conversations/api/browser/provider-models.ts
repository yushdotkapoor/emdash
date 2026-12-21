import { formatHostRef, type HostRef } from '@emdash/core/primitives/host/api';
import { providerChoices, type ProviderConfigOption } from '@emdash/core/runtimes/acp/api/client';
import { useMemo } from 'react';
import { useAgents } from '@core/features/agents/api/browser/use-agents';
import type { AgentModelOption } from '@core/primitives/agents/api/agent-payload';
import { useProviderSettings } from './provider-preferences';

/**
 * The one place the renderer reads a provider's model list. A plugin's built-in list
 * (`capabilities.models`) is written when the app is built and goes stale as soon as the
 * provider ships a model, so a chat offers what the provider itself last reported on the host,
 * and only falls back to the built-in list until it has reported. The lint rule
 * `emdash/no-static-model-catalog` keeps other renderer code from reading the built-in list.
 */
export type ProviderModel = { value: string; name: string; description?: string };

/** The models in the provider's newest report (catalogs come newest first); empty until then. */
export function reportedModels(catalogs: readonly ProviderConfigOption[][]): ProviderModel[] {
  for (const options of catalogs) {
    const option = options.find((item) => item.category === 'model');
    if (!option) continue;
    return providerChoices(option).map(({ value, name, description }) => ({
      value,
      name,
      ...(description ? { description } : {}),
    }));
  }
  return [];
}

/** The models a chat can run on: the provider's report, else the built-in list. */
export function chatModels(
  catalogs: readonly ProviderConfigOption[][],
  builtIn: Record<string, AgentModelOption> | null
): ProviderModel[] {
  const reported = reportedModels(catalogs);
  if (reported.length > 0) return reported;
  return Object.entries(builtIn ?? {}).map(([value, model]) => ({
    value,
    name: model.name,
    ...(model.description ? { description: model.description } : {}),
  }));
}

function useBuiltInModels(
  providerId: string | null,
  host: HostRef
): Record<string, AgentModelOption> | null {
  const { data: agents } = useAgents(host);
  const models = agents?.find((agent) => agent.id === providerId)?.capabilities.models;
  return models?.kind === 'selectable' ? models.modelOptions : null;
}

/** The models a chat of `providerId` on `host` can run on; see {@link chatModels}. */
export function useChatModels(providerId: string | null, host: HostRef): ProviderModel[] {
  const builtIn = useBuiltInModels(providerId, host);
  const { settings } = useProviderSettings(
    providerId ? { host: formatHostRef(host), providerId } : null
  );
  return useMemo(() => chatModels(settings.catalogs, builtIn), [settings.catalogs, builtIn]);
}

/**
 * Models for a terminal session, keyed by the value of the CLI's own model flag. Only the
 * built-in list knows those (a chat's ids are the provider's ACP values, which can differ), so
 * this list can lag behind the CLI; the CLI's own model command still reaches newer models.
 */
export function useTerminalModels(
  providerId: string | null,
  host: HostRef
): Record<string, AgentModelOption> | null {
  return useBuiltInModels(providerId, host);
}
