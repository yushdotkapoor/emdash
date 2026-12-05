import {
  localSlashCommands,
  type LocalSlashCommand,
} from '@core/features/conversations/api/browser/local-slash-commands';
import { settingsViewDef } from '@core/features/settings/contributions/views';
import { getNavigation } from '@core/primitives/navigation/browser/navigation-selectors';

/**
 * `/usage` in a structured chat. Provider CLIs offer it only in their terminal UI, so emdash
 * answers it by opening Settings → Usage. That page lists every account of every provider and
 * has no per-provider view to open, so the conversation's provider is not used.
 */
export const usageSlashCommand: LocalSlashCommand = {
  name: 'usage',
  description: 'Show usage for this provider',
  available: () => true,
  run: () => {
    getNavigation().navigate(settingsViewDef({ tab: 'usage' }));
  },
};

// Registered on load: `settings-page.ts` imports this module, and that file is loaded with
// the settings page manifest before any chat renders.
localSlashCommands.register(usageSlashCommand);
