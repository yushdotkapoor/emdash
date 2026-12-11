/** Whisper keeps only the last ~224 tokens of a prompt, so the most important words go last. */
export const MAX_PROMPT_CHARS = 600;

const MAX_ENTRY_CHARS = 40;

/** The words a recording is hinted with, from the user's own list and what is on screen. */
export type PromptSources = {
  userWords: string[];
  projectName?: string;
  taskName?: string;
  planItems: string[];
  workers: string[];
  /** File basenames, newest first. */
  files: string[];
};

/**
 * The hint prompt for one recording: entries cleaned and deduped, the least important whole
 * entries dropped to fit, and written least important first so the user's own words end it.
 */
export function buildDictationPrompt(sources: PromptSources): string {
  const ordered = [
    ...sources.userWords,
    sources.projectName ?? '',
    sources.taskName ?? '',
    ...sources.planItems,
    ...sources.workers,
    ...sources.files,
  ];
  const seen = new Set<string>();
  const kept: string[] = [];
  let length = 0;
  for (const raw of ordered) {
    const entry = raw.trim();
    const key = entry.toLowerCase();
    if (!entry || entry.length > MAX_ENTRY_CHARS || seen.has(key)) continue;
    const next = length + (kept.length > 0 ? 2 : 0) + entry.length;
    if (next > MAX_PROMPT_CHARS) break;
    seen.add(key);
    kept.push(entry);
    length = next;
  }
  return kept.reverse().join(', ');
}
