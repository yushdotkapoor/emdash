import { DEFAULT_ROUTES, reviewSkipsWorkHarness } from '@core/primitives/project-agent/api/routing';
import type {
  KindRoute,
  ModelTier,
  ProjectAgentSettings,
  RouteEntry,
  WorkerRouting,
  WorkKind,
} from '@core/primitives/project-agent/api/types';

/** The saved routing, made explicit: the old review switch carried over, no kinds yet. */
function routingOf(settings: ProjectAgentSettings): WorkerRouting {
  return (
    settings.workerRouting ?? {
      kinds: {},
      reviewSkipsWorkHarness: reviewSkipsWorkHarness(settings),
    }
  );
}

/** A kind's saved ranking, or the default one as a starting point. */
function routeOf(routing: WorkerRouting, kind: WorkKind): KindRoute {
  return routing.kinds[kind] ?? { all: DEFAULT_ROUTES[kind] };
}

function withKind(
  settings: ProjectAgentSettings,
  kind: WorkKind,
  change: (route: KindRoute) => KindRoute
): ProjectAgentSettings {
  const routing = routingOf(settings);
  const route = change(routeOf(routing, kind));
  return { ...settings, workerRouting: { ...routing, kinds: { ...routing.kinds, [kind]: route } } };
}

/** Replaces one of a kind's lists: `all`, or the list of one tier. */
export function withRoute(
  settings: ProjectAgentSettings,
  kind: WorkKind,
  list: ModelTier | 'all',
  entries: RouteEntry[]
): ProjectAgentSettings {
  return withKind(settings, kind, (route) => ({ ...route, [list]: entries }));
}

/** Gives a kind a list per tier, each a copy of `all`, or takes them away again. */
export function withPerTier(
  settings: ProjectAgentSettings,
  kind: WorkKind,
  on: boolean
): ProjectAgentSettings {
  return withKind(settings, kind, ({ all }) =>
    on ? { all, light: [...all], standard: [...all], max: [...all] } : { all }
  );
}

export function withReviewSkip(settings: ProjectAgentSettings, on: boolean): ProjectAgentSettings {
  return { ...settings, workerRouting: { ...routingOf(settings), reviewSkipsWorkHarness: on } };
}
