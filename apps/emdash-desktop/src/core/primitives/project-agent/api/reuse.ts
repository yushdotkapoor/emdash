import { resolveModel } from './tiers';
import type { ModelTier, ProjectAgentSettings, Worker } from './types';

/** US dollars per million tokens, from Anthropic's price list of 2026-12-21. */
type Price = {
  /** Reading history that is in the cache, and reading it anew into the one-hour cache. */
  cached: number;
  uncached: number;
  output: number;
};

const OPUS: Price = { cached: 0.2, uncached: 8, output: 20 };
const SONNET: Price = { cached: 0.1, uncached: 4, output: 10 };
const FABLE: Price = { cached: 0.2, uncached: 16, output: 40 };
const HAIKU: Price = { cached: 0.01, uncached: 0.2, output: 0.5 };
const HAIKU_LONG: Price = { cached: 0.05, uncached: 1, output: 2.5 };
const HAIKU_LONG_FROM = 100_000;

/** shortcut: a model that is not listed is never switched to save money; add new ones here. */
function priceOf(model: string, contextTokens: number): Price | null {
  switch (model.replace(/\[1m\]$/, '')) {
    case 'opus':
    case 'claude-opus-5-5':
    case 'claude-opus-5-6':
      return OPUS;
    case 'sonnet':
    case 'claude-sonnet-5-5':
    case 'claude-sonnet-5-6':
      return SONNET;
    case 'fable':
    case 'claude-fable-5-2':
      return FABLE;
    case 'haiku':
    case 'claude-haiku-5-5':
      return contextTokens > HAIKU_LONG_FROM ? HAIKU_LONG : HAIKU;
    default:
      return null;
  }
}

/** Claude Code keeps a session's history cached for an hour after its last request. */
const CACHE_MS = 60 * 60_000;
/** The average follow-up job over 975 of them, and the history a worker had by then. */
const JOB = { requests: 17, outputTokens: 14_000 };
const TYPICAL_CONTEXT_TOKENS = 240_000;

export type ReusedSession = {
  /** The size of its history; absent for a worker that has not been measured. */
  contextTokens?: number;
  idleMs: number;
};

/**
 * Whether the worker's next job costs less on model `to` than on the `from` it runs on. A cache
 * belongs to one model, so a switch reads the whole history anew; so does staying once the
 * cache is gone.
 */
export function cheaperToSwitch(from: string, to: string, session: ReusedSession): boolean {
  const history = session.contextTokens ?? TYPICAL_CONTEXT_TOKENS;
  const stay = priceOf(from, history);
  const move = priceOf(to, history);
  if (!stay || !move) return false;
  const cost = (price: Price, firstRead: number) =>
    history * firstRead +
    (JOB.requests - 1) * history * price.cached +
    JOB.outputTokens * price.output;
  const isCached = session.idleMs < CACHE_MS;
  return cost(move, move.uncached) < cost(stay, isCached ? stay.cached : stay.uncached);
}

const RANK: Record<ModelTier, number> = { light: 0, standard: 1, max: 2 };

/**
 * How a worker does its next job, which needs at least `tier`: the tier it then runs at, and the
 * model to switch it to, if any. It is never put below the tier the job needs; it stays above it
 * when that is cheaper.
 */
export function planReuse(
  settings: ProjectAgentSettings,
  worker: Pick<Worker, 'provider' | 'tier' | 'requestedModel' | 'effectiveModel'>,
  tier: ModelTier,
  /** `savedModel` is the model saved with the chat, which its session starts with. */
  session: ReusedSession & { savedModel?: string },
  /** The model the tier calls for, when the caller picked it from the ranking; null = keep. */
  wanted: string | null = resolveModel(settings, worker.provider, tier)
): { tier: ModelTier; model: string | null } {
  const { savedModel } = session;
  const pickedInChat =
    savedModel !== undefined &&
    savedModel === worker.effectiveModel &&
    worker.requestedModel !== null &&
    savedModel !== worker.requestedModel;
  if (pickedInChat) return { tier: worker.tier, model: null };
  const current = savedModel ?? worker.requestedModel;
  if (wanted === null || wanted === current) return { tier, model: null };
  const needsLess = RANK[tier] < RANK[worker.tier];
  if (needsLess && (current === null || !cheaperToSwitch(current, wanted, session))) {
    return { tier: worker.tier, model: null };
  }
  return { tier, model: wanted };
}
