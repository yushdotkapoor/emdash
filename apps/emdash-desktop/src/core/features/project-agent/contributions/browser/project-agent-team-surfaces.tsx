import { ToggleGroup, Tooltip } from '@emdash/ui/react/primitives';
import { Users } from 'lucide-react';
import { observer } from 'mobx-react-lite';
import type { ReactNode } from 'react';
import { useProjectAgentsEnabled } from '@core/features/project-agent/api/browser/use-project-agents-enabled';
import { getTaskStore } from '@core/features/tasks/api/browser/task-state/task-selectors';
import { TeamPanel } from '../../browser/team-panel';

/**
 * The Team surfaces the task view mounts. Each shows only on a Project Agent's task and
 * while the "Project Agents" app setting is on (spec 5.15).
 */

function useIsProjectAgentTask(projectId: string, taskId: string): boolean {
  const enabled = useProjectAgentsEnabled();
  return enabled && getTaskStore(projectId, taskId)?.data.type === 'project-agent';
}

/** The "Team" item of the task titlebar's sidebar toggle group. */
export const ProjectAgentTeamToggle = observer(function ProjectAgentTeamToggle({
  projectId,
  taskId,
}: {
  projectId: string;
  taskId: string;
}) {
  if (!useIsProjectAgentTask(projectId, taskId)) return null;
  return (
    <Tooltip.Root>
      <Tooltip.Trigger
        render={
          <ToggleGroup.Item size="sm" icon value="team" aria-label="Team">
            <Users className="size-3.5" />
          </ToggleGroup.Item>
        }
      />
      <Tooltip.Content>Team</Tooltip.Content>
    </Tooltip.Root>
  );
});

/**
 * The body of the task sidebar's "Team" tab. `fallback` shows when the task is not a Project
 * Agent's or the setting was turned off while the tab was selected.
 */
export const ProjectAgentTeamTab = observer(function ProjectAgentTeamTab({
  projectId,
  taskId,
  fallback,
}: {
  projectId: string;
  taskId: string;
  fallback: ReactNode;
}) {
  if (!useIsProjectAgentTask(projectId, taskId)) return <>{fallback}</>;
  return <TeamPanel projectId={projectId} taskId={taskId} />;
});
