/** What a submitted composer message is, as far as slash commands go. */
export type SlashClassification =
  /** An ordinary message: send it. */
  | { kind: 'plain' }
  /** Exactly `/<name>` for a command emdash defines: run it, send nothing. */
  | { kind: 'local'; name: string }
  /** Starts with a command or prompt the provider reported: send it. */
  | { kind: 'provider'; name: string }
  /** Exactly `/<word>` for a word nobody defines: hold it back once, as a likely typo. */
  | { kind: 'unknown'; word: string };

export type KnownSlashNames = {
  /** Names of the emdash commands available in this chat. */
  local: readonly string[];
  /** Names the provider reported, or null while it has not reported any yet. */
  provider: readonly string[] | null;
};

// The first token must be `/word` and nothing else, so a path (`/tmp/x`, `/Users/me/a.ts`)
// or any other token that merely starts with a slash is an ordinary message.
const SLASH_WORD = /^\s*\/([A-Za-z0-9_:-]+)(?=\s|$)/;

export function classifySubmittedText(text: string, known: KnownSlashNames): SlashClassification {
  const match = SLASH_WORD.exec(text);
  const word = match?.[1];
  if (!match || !word) return { kind: 'plain' };
  const hasArguments = text.slice(match[0].length).trim().length > 0;
  const isLocal = known.local.includes(word);
  // A local name wins over a provider command of the same name.
  if (isLocal && !hasArguments) return { kind: 'local', name: word };
  // The provider has not said what it offers: send as before this check existed.
  if (known.provider === null) return { kind: 'plain' };
  const lower = word.toLowerCase();
  if (known.provider.some((name) => name.toLowerCase() === lower)) {
    return { kind: 'provider', name: word };
  }
  // Anything after the word makes it a sentence, such as "/login page crashes on submit" or a
  // local command given arguments it does not take: sent as written.
  if (hasArguments) return { kind: 'plain' };
  return { kind: 'unknown', word };
}
