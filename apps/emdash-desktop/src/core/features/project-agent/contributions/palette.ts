import { defineCommandPaletteItem } from '@core/primitives/palette/api';
import { createProjectAgentCommand } from './commands';

export const PROJECT_AGENT_COMMAND_PALETTE_ITEMS = [
  defineCommandPaletteItem({
    command: createProjectAgentCommand,
    aliases: ['manager', 'workers', 'orchestrate', 'team'],
  }),
] as const;
