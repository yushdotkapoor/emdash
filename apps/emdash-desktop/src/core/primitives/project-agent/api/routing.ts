import {
  workKindSchema,
  type ModelTier,
  type ProjectAgentSettings,
  type RouteEntry,
  type WorkerRole,
  type WorkKind,
} from './types';

export const WORK_KINDS: readonly WorkKind[] = workKindSchema.options;

/**
 * The ranking a project starts with: Codex for research and reviews, Claude for implementation
 * and plans, where each did best; Pi last. Implementation is most of the tokens, so it goes to
 * the harness with the larger allowance.
 */
export const DEFAULT_ROUTES: Record<WorkKind, RouteEntry[]> = {
  research: [{ provider: 'codex' }, { provider: 'claude' }, { provider: 'pi' }],
  implementation: [{ provider: 'claude' }, { provider: 'codex' }, { provider: 'pi' }],
  review: [{ provider: 'codex' }, { provider: 'claude' }, { provider: 'pi' }],
  plan: [{ provider: 'claude' }, { provider: 'codex' }, { provider: 'pi' }],
  other: [{ provider: 'claude' }, { provider: 'codex' }, { provider: 'pi' }],
};

const KIND_OF_ROLE: Record<WorkerRole, WorkKind> = {
  investigator: 'research',
  implementer: 'implementation',
  reviewer: 'review',
  custom: 'other',
};

/** The kind of work a worker does: the one its Project Agent named, else its role's. */
export function kindOf(role: WorkerRole, kind?: WorkKind): WorkKind {
  return kind ?? KIND_OF_ROLE[role];
}

/** The harnesses to try, in order, for a kind of work at a tier. */
export function routeFor(
  settings: ProjectAgentSettings,
  kind: WorkKind,
  tier: ModelTier
): RouteEntry[] {
  const route = settings.workerRouting?.kinds[kind];
  return route?.[tier] ?? route?.all ?? DEFAULT_ROUTES[kind];
}

/** Whether a review leaves the harness of the work it checks for last. Older rows kept theirs. */
export function reviewSkipsWorkHarness(settings: ProjectAgentSettings): boolean {
  return settings.workerRouting?.reviewSkipsWorkHarness ?? settings.crossProviderReviews !== false;
}

/** The entries on `provider` moved behind the others; the order is kept otherwise. */
export function withWorkHarnessLast(entries: RouteEntry[], provider: string): RouteEntry[] {
  return [
    ...entries.filter((entry) => entry.provider !== provider),
    ...entries.filter((entry) => entry.provider === provider),
  ];
}
