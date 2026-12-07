import { Alert } from '@emdash/ui/react/primitives';
import { useProjectAgentTeam } from '../api/browser/use-project-agent-team';
import { useProjectAgentsEnabled } from '../api/browser/use-project-agents-enabled';
import { countNoun } from '../api/browser/worker-display';
import { MessageLog } from './message-log';
import { PlanSection } from './plan-section';
import { WorkerCard } from './worker-card';

/**
 * The Tasks tab of a Project Agent's task (the `team` sidebar tab): the tasks it broke the
 * work into, its workers and what they found, and the messages between them (spec 5.14).
 */
export function TeamPanel({ projectId, taskId }: { projectId: string; taskId: string }) {
  const enabled = useProjectAgentsEnabled();
  const team = useProjectAgentTeam(projectId, { enabled });
  const agent = team?.agents.find((candidate) => candidate.taskId === taskId);

  if (!team || !agent) {
    return (
      <div className="p-3 text-xs text-foreground-muted">
        {team ? 'This task has no Project Agent' : 'Loading…'}
      </div>
    );
  }

  const workers = [...agent.workers].sort(
    (a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)
  );

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 overflow-y-auto p-2">
      <header className="flex min-w-0 items-baseline justify-between gap-2">
        <h2 className="min-w-0 truncate text-sm font-medium">{agent.name}</h2>
        <span className="shrink-0 text-xs text-foreground-muted">
          {countNoun(workers.length, 'worker')}
        </span>
      </header>
      {team.hostSupport === 'needs-update' ? (
        <Alert.Root status="warning">
          <Alert.Description>
            Update the workspace server on this host to use Project Agents
          </Alert.Description>
        </Alert.Root>
      ) : null}
      {team.hostSupport === 'offline' ? (
        <Alert.Root status="warning">
          <Alert.Description>This project’s host is not connected</Alert.Description>
        </Alert.Root>
      ) : null}
      {team.warnings.map((warning, index) => (
        <Alert.Root key={index} status="warning">
          <Alert.Description>{warning}</Alert.Description>
        </Alert.Root>
      ))}
      <PlanSection agent={agent} />
      <section aria-label="Workers" className="flex min-w-0 flex-col gap-1.5">
        <h3 className="text-xs font-medium text-foreground-muted">Workers</h3>
        {workers.length === 0 ? (
          <span className="text-xs text-foreground-muted">No workers yet</span>
        ) : (
          <div className="flex flex-col gap-2">
            {workers.map((worker) => (
              <WorkerCard key={worker.id} worker={worker} />
            ))}
          </div>
        )}
      </section>
      <MessageLog agent={agent} />
    </div>
  );
}
