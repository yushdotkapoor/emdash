import {
  USAGE_CACHE_MS,
  type ProviderUsage,
  type UsageWindow,
} from '@emdash/core/primitives/provider-usage/api';

/** A reading older than two of the host's refreshes says nothing about now. */
export const USAGE_STALE_MS = 2 * USAGE_CACHE_MS;

/** The windows that hold back every model of a harness. Claude's OAuth-apps window is not ours. */
const HARNESS_WINDOWS: Record<string, (id: string) => boolean> = {
  claude: (id) => id === 'five_hour' || id === 'seven_day',
  codex: (id) => id.startsWith('codex:'),
};

const CLAUDE_FAMILIES = ['opus', 'sonnet', 'haiku', 'fable'];

function claudeFamily(text: string): string | undefined {
  const lower = text.toLowerCase();
  return CLAUDE_FAMILIES.find((family) => lower.includes(family));
}

function counts(provider: string, model: string | null, id: string): boolean {
  if (HARNESS_WINDOWS[provider]?.(id)) return true;
  if (model === null) return false;
  if (provider === 'claude' && id.startsWith('model:')) {
    const family = claudeFamily(id.slice('model:'.length));
    return family !== undefined && claudeFamily(model) === family;
  }
  if (provider === 'codex') {
    // Codex windows are `<bucket>:<slot>`; a bucket other than `codex` is one model's limit.
    const bucket = id.slice(0, id.lastIndexOf(':')).toLowerCase();
    return bucket !== '' && bucket !== 'codex' && model.toLowerCase().includes(bucket);
  }
  return false;
}

/**
 * The full window that keeps `model` on `provider` from running now, or null. Only a fresh,
 * ready reading counts: no data never blocks a worker.
 */
export function exhaustedWindow(
  provider: string,
  model: string | null,
  usage: ProviderUsage | null | undefined,
  now: number
): UsageWindow | null {
  if (!usage || usage.status !== 'ready') return null;
  if (usage.checkedAt === null || now - usage.checkedAt > USAGE_STALE_MS) return null;
  return (
    usage.windows.find(
      (window) =>
        window.usedPercent !== null &&
        window.usedPercent >= 100 &&
        (window.resetsAt === null || window.resetsAt > now) &&
        counts(provider, model, window.id)
    ) ?? null
  );
}

/**
 * Why `provider` cannot run a worker on the host at all, from a fresh reading: its CLI is not
 * there, or it has no sign-in. Null when it may run. An API-key login reads as unsupported, not
 * signed out, so it is never held back here.
 */
export function unusableReason(
  provider: string,
  usage: ProviderUsage | null | undefined,
  now: number
): string | null {
  if (!usage || usage.checkedAt === null || now - usage.checkedAt > USAGE_STALE_MS) return null;
  if (usage.status === 'missing-cli') return `${provider} is not installed on this host`;
  if (usage.status === 'signed-out') return `${provider} is signed out on this host`;
  return null;
}

/** "codex is out of usage (Weekly, resets Tue, 4:45 PM)", for notes, notices and reasons. */
export function limitNotice(provider: string, window: UsageWindow): string {
  const reset =
    window.resetsAt === null
      ? ''
      : `, resets ${new Date(window.resetsAt).toLocaleString('en-US', {
          weekday: 'short',
          hour: 'numeric',
          minute: '2-digit',
        })}`;
  return `${provider} is out of usage (${window.label}${reset})`;
}
