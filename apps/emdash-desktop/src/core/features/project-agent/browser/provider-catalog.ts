import { providerChoices, type ProviderConfigOption } from '@emdash/core/runtimes/acp/api/client';

export type ProviderChoice = { value: string; label: string };

/**
 * Permission modes offered before the provider has reported its own list (it reports them
 * only once a chat session has run on this host). Values are the providers' documented modes.
 */
const FALLBACK_PERMISSION_MODES: Record<string, ProviderChoice[]> = {
  claude: [
    { value: 'default', label: 'Default (asks before acting)' },
    { value: 'acceptEdits', label: 'Accept edits' },
    { value: 'auto', label: 'Auto' },
    { value: 'bypassPermissions', label: 'Bypass permissions' },
  ],
  codex: [
    { value: 'read-only', label: 'Read-only' },
    { value: 'workspace-write', label: 'Workspace write' },
    { value: 'agent', label: 'Agent' },
    { value: 'agent-full-access', label: 'Agent (full access)' },
  ],
  pi: [
    { value: 'full', label: 'Act without asking' },
    { value: 'ask', label: 'Ask before acting' },
  ],
};

/**
 * Every permission mode the provider has reported, first report first. Model lists come from
 * `conversations/api/browser/provider-models` instead: they change between reports.
 */
function reportedModes(catalogs: readonly ProviderConfigOption[][]): ProviderChoice[] {
  const seen = new Set<string>();
  const choices: ProviderChoice[] = [];
  for (const options of catalogs) {
    for (const option of options) {
      if (option.category !== 'mode') continue;
      for (const choice of providerChoices(option)) {
        if (seen.has(choice.value)) continue;
        seen.add(choice.value);
        choices.push({ value: choice.value, label: choice.name });
      }
    }
  }
  return choices;
}

/** The provider's reported permission modes, or the documented ones until it has reported. */
export function permissionModeChoices(
  provider: string,
  catalogs: readonly ProviderConfigOption[][]
): ProviderChoice[] {
  const reported = reportedModes(catalogs);
  return reported.length > 0 ? reported : (FALLBACK_PERMISSION_MODES[provider] ?? []);
}
