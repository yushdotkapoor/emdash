import { kindOf, routeFor } from '@core/primitives/project-agent/api/routing';
import { concreteModel, resolveModel } from '@core/primitives/project-agent/api/tiers';
import type { ModelTier, Worker } from '@core/primitives/project-agent/api/types';
import { exhaustedWindow } from '@core/primitives/project-agent/api/usage-limits';
import type { TeamRuntime } from './ports';
import { readUsage } from './usage-reader';

/**
 * The model a worker should run its next job at `tier` on. It stays on its harness: the first
 * entry of its kind's ranking on that harness whose model has usage left, else the tier table.
 * When every ranked model is out, it keeps the model it asked for and `warning` says so. Claude
 * reports 'default' as the model it runs on, so the requested model comes first.
 */
export async function routedModel(
  runtime: TeamRuntime,
  worker: Worker,
  tier: ModelTier
): Promise<{ model: string | null; warning?: string }> {
  const { deps } = runtime;
  const settings = deps.service.getSettings(worker.projectId);
  const kind = worker.kind ?? kindOf(worker.role);
  const entries = routeFor(settings, kind, tier).filter(
    (entry) => entry.provider === worker.provider
  );
  const access = await runtime.access(worker.projectId);
  const models = access.success
    ? await deps.modelsOf(access.data.project.host, worker.provider).catch(() => [])
    : [];
  if (entries.length === 0) return { model: resolveModel(settings, worker.provider, tier, models) };

  const usage = access.success ? await readUsage(access.data.client, worker.provider) : null;
  for (const entry of entries) {
    const model =
      entry.model !== undefined
        ? concreteModel(entry.model, models)
        : resolveModel(settings, worker.provider, tier, models);
    if (!exhaustedWindow(worker.provider, model, usage, deps.now())) return { model };
  }
  return {
    model: worker.requestedModel ?? worker.effectiveModel,
    warning: `${worker.title}: every ${worker.provider} model ranked for ${tier} ${kind} work is out of usage, so it keeps its model.`,
  };
}
