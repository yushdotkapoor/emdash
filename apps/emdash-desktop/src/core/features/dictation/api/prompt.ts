/** Whisper reads about 224 tokens of prompt; 600 characters of English stays within that. */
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
 * The hint prompt for one recording: entries in priority order, cleaned and deduped, cut
 * from the end (whole entries only) to fit Whisper's prompt.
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
  let prompt = '';
  for (const raw of ordered) {
    const entry = raw.trim();
    const key = entry.toLowerCase();
    if (!entry || entry.length > MAX_ENTRY_CHARS || seen.has(key)) continue;
    const next = prompt ? `${prompt}, ${entry}` : entry;
    if (next.length > MAX_PROMPT_CHARS) break;
    seen.add(key);
    prompt = next;
  }
  return prompt;
}
