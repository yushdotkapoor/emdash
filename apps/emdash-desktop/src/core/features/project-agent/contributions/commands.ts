import { defineCommand } from '@core/primitives/commands/api';

export const createProjectAgentCommand = defineCommand({
  id: 'project-agent.create',
  title: 'New Project Agent',
  description: 'Create a Project Agent that manages workers for the current project',
  category: 'Project Agents',
  icon: 'bot',
});

export const PROJECT_AGENT_COMMAND_DEFS = [createProjectAgentCommand] as const;
