import { providerChoices, type ProviderConfigOption } from '@emdash/core/runtimes/acp/api/client';

/** A model a provider reported: its option value and display name. */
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

/**
 * The model families in a list, each once in first-seen order: the trailing word of ids such as
 * `gpt-6.2-sol`. A `latest:<family>` setting stands for the newest of one.
 */
export function modelFamilies(models: readonly ProviderModel[]): string[] {
  const families = new Set<string>();
  for (const { value } of models) {
    const family = /-([a-z]+)$/.exec(value)?.[1];
    if (family) families.add(family);
  }
  return [...families];
}
