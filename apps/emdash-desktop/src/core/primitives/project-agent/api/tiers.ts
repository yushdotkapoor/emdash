import type { Autonomy, EffortSlot, ModelTier, ProjectAgentSettings, Worker } from './types';

/** The providers a Project Agent may run on. */
export const PROJECT_AGENT_PROVIDER_IDS = ['claude', 'codex'] as const;
/** The providers a worker may run on. */
export const WORKER_PROVIDER_IDS = [...PROJECT_AGENT_PROVIDER_IDS, 'pi'] as const;

export function isProjectAgentProvider(provider: string): boolean {
  return (PROJECT_AGENT_PROVIDER_IDS as readonly string[]).includes(provider);
}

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
  // Opus at medium solves nearly as much as at its top levels for a fraction of the cost, and
  // work that fails is redone at high (spec 5.22). Plans and reviews decide what gets redone.
  effortMap: {
    claude: {
      light: 'medium',
      standard: 'medium',
      max: 'high',
      reviewer: 'high',
      projectAgent: 'high',
    },
    codex: {},
  },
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

/** The session option each provider calls its effort. */
const EFFORT_OPTION_IDS: Record<string, string> = {
  claude: 'effort',
  codex: 'reasoning_effort',
  pi: 'thought_level',
};

export function effortOptionId(provider: string): string | null {
  return EFFORT_OPTION_IDS[provider] ?? null;
}

export function effortMapOf(
  settings: ProjectAgentSettings
): NonNullable<ProjectAgentSettings['effortMap']> {
  return settings.effortMap ?? DEFAULT_SETTINGS.effortMap ?? {};
}

type Member = Pick<Worker, 'role' | 'tier'> | 'project-agent';

/** The effort a team member runs at; `null` leaves the provider's own setting. */
export function resolveEffort(
  settings: ProjectAgentSettings,
  provider: string,
  member: Member
): string | null {
  let slot: EffortSlot;
  if (member === 'project-agent') slot = 'projectAgent';
  else slot = member.role === 'reviewer' ? 'reviewer' : member.tier;
  return effortMapOf(settings)[provider]?.[slot] ?? null;
}

/**
 * The options a team member's session starts with. The Project Agent plans and delegates; it
 * runs on the standard tier's model, not the provider default, which can be the most expensive.
 */
export function teamOptions(
  settings: ProjectAgentSettings,
  provider: string,
  mode: string | null,
  member: Member
): Record<string, string> {
  const model = resolveModel(
    settings,
    provider,
    member === 'project-agent' ? 'standard' : member.tier
  );
  const effort = resolveEffort(settings, provider, member);
  const effortId = effortOptionId(provider);
  return {
    ...(mode !== null ? { mode } : {}),
    ...(model !== null ? { model } : {}),
    ...(effort !== null && effortId !== null ? { [effortId]: effort } : {}),
  };
}

const PERMISSION_MODES: Record<string, Record<Autonomy, string>> = {
  claude: { supervised: 'default', balanced: 'auto', autonomous: 'bypassPermissions' },
  codex: {
    supervised: 'read-only',
    // codex-acp offers only read-only, agent and agent-full-access; it rejects workspace-write.
    balanced: 'agent',
    autonomous: 'agent-full-access',
  },
  // Pi has no sandbox and does not judge actions itself, so there is nothing between the two.
  pi: { supervised: 'ask', balanced: 'full', autonomous: 'full' },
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
  if (provider === 'codex' || provider === 'pi') return 'claude';
  return null;
}
