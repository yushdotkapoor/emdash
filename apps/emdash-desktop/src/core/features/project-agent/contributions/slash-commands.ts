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
 * `/team` in the chat of a Project Agent or of one of its workers: opens the Team tab of the
 * Project Agent's task.
 */
export const teamSlashCommand: LocalSlashCommand = {
  name: 'team',
  description: 'Open the team of this Project Agent',
  available: (ctx) => teamAgentOf(ctx) !== undefined,
  run: (ctx) => {
    const agent = teamAgentOf(ctx);
    if (agent) openTeamPanel(agent);
  },
};

/** `/plan`: the same tab, scrolled to the plan. */
export const planSlashCommand: LocalSlashCommand = {
  name: 'plan',
  description: 'Open the plan of this Project Agent',
  available: (ctx) => teamAgentOf(ctx) !== undefined,
  run: (ctx) => {
    const agent = teamAgentOf(ctx);
    if (agent) openTeamPanel(agent, 'plan');
  },
};

/** Registers `/team` and `/plan`. Returns the undo. */
export function registerProjectAgentSlashCommands(): () => void {
  const undo = [
    localSlashCommands.register(teamSlashCommand),
    localSlashCommands.register(planSlashCommand),
  ];
  return () => {
    for (const off of undo) off();
  };
}
