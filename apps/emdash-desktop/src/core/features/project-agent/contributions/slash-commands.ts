import {
  localSlashCommands,
  type LocalSlashCommand,
  type LocalSlashCommandContext,
} from '@core/features/conversations/api/browser/local-slash-commands';
import { openTeamPanel } from '../api/browser/open-worker-chat';
import { teamDirectory } from '../api/browser/team-directory';
import { areProjectAgentsEnabled } from '../api/browser/use-project-agents-enabled';

/** The Project Agent whose team the chat belongs to, while the feature is switched on. */
function teamAgentOf(ctx: LocalSlashCommandContext) {
  if (!areProjectAgentsEnabled()) return undefined;
  return teamDirectory.membership(ctx)?.agent;
}

/**
 * `/tasks` in the chat of a Project Agent or of one of its workers: opens the Tasks tab of
 * the Project Agent's task, at its list of tasks. The one command of this slice.
 */
export const tasksSlashCommand: LocalSlashCommand = {
  name: 'tasks',
  description: "Show this Project Agent's tasks and workers",
  available: (ctx) => teamAgentOf(ctx) !== undefined,
  run: (ctx) => {
    const agent = teamAgentOf(ctx);
    if (agent) openTeamPanel(agent, 'plan');
  },
};

/** Registers `/tasks`. Returns the undo. */
export function registerProjectAgentSlashCommands(): () => void {
  return localSlashCommands.register(tasksSlashCommand);
}
