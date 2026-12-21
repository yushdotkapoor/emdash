import { Alert } from '@emdash/ui/react/primitives';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { observer } from 'mobx-react-lite';
import { useEffect, useState } from 'react';
import { useProjectAgentTeam } from '../api/browser/use-project-agent-team';
import { useProjectAgentsEnabled } from '../api/browser/use-project-agents-enabled';
import { isWorkerArchived } from '../api/browser/worker-archive';
import { workerArchiveStore } from '../api/browser/worker-archive-store';
import { countNoun } from '../api/browser/worker-display';
import type { ReportFile, TeamView } from '../api/contract';
import { MessageLog } from './message-log';
import { PlanSection } from './plan-section';
import { WorkerCard } from './worker-card';

type TeamAgent = TeamView['agents'][number];

/** The report files a worker's reports are in: its own, or those of its task items. */
function reportsOfWorker(agent: TeamAgent, workerId: string): ReportFile[] {
  const items = new Set(
    agent.plan.filter((item) => item.workerIds.includes(workerId)).map((item) => item.id)
  );
  return agent.reports.filter(
    (report) =>
      report.reportCount > 0 &&
      (report.workerId === workerId || (report.planItemId !== null && items.has(report.planItemId)))
  );
}

/**
 * The Tasks tab of a Project Agent's task (the `team` sidebar tab): the tasks it broke the
 * work into, its workers and what they found, and the messages between them (spec 5.14).
 */
export const TeamPanel = observer(function TeamPanel({
  projectId,
  taskId,
}: {
  projectId: string;
  taskId: string;
}) {
  const enabled = useProjectAgentsEnabled();
  // Finished workers are put away under one line; this opens it.
  const [showFinished, setShowFinished] = useState(false);
  // Starts the clock that puts idle workers away, when the sidebar has not.
  useEffect(() => workerArchiveStore.attach(), []);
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
  const overrides = workerArchiveStore.overrides;
  const isPutAway = (worker: (typeof workers)[number]) =>
    isWorkerArchived(worker, agent.plan ?? [], overrides, workerArchiveStore.now);
  const current = workers.filter((worker) => !isPutAway(worker));
  const finished = workers.filter(isPutAway);

  return (
    <div className="flex h-full min-h-0 flex-col gap-5 overflow-y-auto p-3">
      <h2 className="sr-only">{agent.name}</h2>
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
      <section aria-label="Workers" className="flex min-w-0 flex-col">
        <div className="flex items-baseline justify-between gap-2 border-b border-border pb-1.5">
          <h3 className="text-xs font-medium tracking-wide text-foreground-muted uppercase">
            Workers
          </h3>
          {workers.length > 0 ? (
            <span className="text-xs text-foreground-muted">
              {countNoun(workers.length, 'worker')}
            </span>
          ) : null}
        </div>
        {workers.length === 0 ? (
          <span className="pt-2 text-xs text-foreground-muted">No workers yet</span>
        ) : (
          <div className="flex flex-col">
            {current.map((worker) => (
              <WorkerCard
                key={worker.id}
                worker={worker}
                reports={reportsOfWorker(agent, worker.id)}
              />
            ))}
            {finished.length > 0 ? (
              <button
                type="button"
                aria-expanded={showFinished}
                className="flex items-center gap-1 py-2 text-left text-xs text-foreground-muted hover:text-foreground"
                onClick={() => setShowFinished((shown) => !shown)}
              >
                {showFinished ? (
                  <ChevronDown aria-hidden className="size-3" />
                ) : (
                  <ChevronRight aria-hidden className="size-3" />
                )}
                {finished.length} finished
              </button>
            ) : null}
            {showFinished
              ? finished.map((worker) => (
                  <WorkerCard
                    key={worker.id}
                    worker={worker}
                    reports={reportsOfWorker(agent, worker.id)}
                  />
                ))
              : null}
          </div>
        )}
      </section>
      <MessageLog agent={agent} />
    </div>
  );
});
