import type { Autonomy, ModelTier, ProjectAgentSettings } from './types';

/**
 * Settings a project starts with. Codex tiers are unmapped (the provider default) until the
 * user maps them from the provider's reported model list.
 */
export const DEFAULT_SETTINGS: ProjectAgentSettings = {
  version: '1',
  tierMap: {
    claude: { light: 'haiku', standard: 'opus', max: 'fable' },
    codex: {},
  },
  autonomy: 'balanced',
  maxConcurrentWorkers: 4,
  defaultProvider: 'claude',
  crossProviderReviews: true,
};

/** The provider's model option value for a tier; `null` means the provider's own default. */
export function resolveModel(
  settings: ProjectAgentSettings,
  provider: string,
  tier: ModelTier
): string | null {
  const model = settings.tierMap[provider]?.[tier]?.trim();
  return model ? model : null;
}

const PERMISSION_MODES: Record<string, Record<Autonomy, string>> = {
  claude: { supervised: 'default', balanced: 'auto', autonomous: 'bypassPermissions' },
  codex: {
    supervised: 'read-only',
    // codex-acp offers only read-only, agent and agent-full-access; it rejects workspace-write.
    balanced: 'agent',
    autonomous: 'agent-full-access',
  },
};

/** The provider's `mode` option for a worker autonomy level; `null` for an unknown provider. */
export function permissionModeFor(autonomy: Autonomy, provider: string): string | null {
  return PERMISSION_MODES[provider]?.[autonomy] ?? null;
}

/** The autonomy level a provider's `mode` option stands for; `null` when it is none of them. */
export function autonomyForMode(provider: string, mode: unknown): Autonomy | null {
  const modes = PERMISSION_MODES[provider];
  if (!modes || typeof mode !== 'string') return null;
  const found = Object.entries(modes).find(([, value]) => value === mode);
  return found ? (found[0] as Autonomy) : null;
}

/** The provider a reviewer runs on to check a worker of `provider`; null when there is none. */
export function otherProvider(provider: string): string | null {
  if (provider === 'claude') return 'codex';
  if (provider === 'codex') return 'claude';
  return null;
}
