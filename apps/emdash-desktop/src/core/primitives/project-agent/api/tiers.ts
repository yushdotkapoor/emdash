import type { Autonomy, EffortSlot, ModelTier, ProjectAgentSettings, Worker } from './types';

/** The providers a Project Agent and its workers may run on. */
export const PROJECT_AGENT_PROVIDER_IDS = ['claude', 'codex', 'pi'] as const;

export function isProjectAgentProvider(provider: string): boolean {
  return (PROJECT_AGENT_PROVIDER_IDS as readonly string[]).includes(provider);
}

/**
 * Settings a project starts with. Claude's names are aliases Claude Code moves to each family's
 * newest model. Codex has none: its light tier takes the newest Sol, the others Codex's default.
 */
export const DEFAULT_SETTINGS: ProjectAgentSettings = {
  version: '1',
  tierMap: {
    claude: { light: 'sonnet', standard: 'opus', max: 'fable' },
    codex: { light: 'latest:sol' },
  },
  autonomy: 'balanced',
  maxConcurrentWorkers: 4,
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
    // Codex gains more from high than Opus does; xhigh only where the work needs the most.
    codex: {
      light: 'medium',
      standard: 'high',
      max: 'xhigh',
      reviewer: 'high',
      projectAgent: 'high',
    },
    // Pi's thinking levels stand in for the model tiers; it offers off, low, high and xhigh.
    pi: { light: 'low', standard: 'high', max: 'xhigh', reviewer: 'high', projectAgent: 'high' },
  },
};

export const LATEST_MODEL_PREFIX = 'latest:';

/**
 * A model option value as a session takes it. `latest:<family>` stands for the newest model of
 * that family the host reported: the first id ending in `-<family>`, as lists come most capable
 * first. `null` (the provider's default) when nothing matches or there is no list.
 */
export function concreteModel(model: string | null, models?: readonly string[]): string | null {
  const value = model?.trim();
  if (!value) return null;
  if (!value.startsWith(LATEST_MODEL_PREFIX)) return value;
  const suffix = `-${value.slice(LATEST_MODEL_PREFIX.length)}`;
  return models?.find((id) => id.endsWith(suffix)) ?? null;
}

/**
 * The provider's model option value for a tier; `null` means the provider's own default.
 * `models` is what the host reported, to resolve a `latest:` value.
 */
export function resolveModel(
  settings: ProjectAgentSettings,
  provider: string,
  tier: ModelTier,
  models?: readonly string[]
): string | null {
  return concreteModel(settings.tierMap[provider]?.[tier] ?? null, models);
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
  member: Member,
  /** The model picked for this session, when it was not the tier's (`null` = provider default). */
  model: string | null = resolveModel(
    settings,
    provider,
    member === 'project-agent' ? 'standard' : member.tier
  )
): Record<string, string> {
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
  if (provider === 'codex') return 'claude';
  return null;
}
