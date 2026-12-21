import type { TeamView } from '../contract';
import { isWorkerArchived, type WorkerArchiveOverrides } from './worker-archive';

/** The sidebar rows this slice adds: a Project Agent and, under it, its workers. */
export type AgentSidebarRow =
  | { kind: 'project-agent'; projectId: string; taskId: string; agentId: string }
  | {
      kind: 'worker';
      projectId: string;
      taskId: string;
      conversationId: string;
      workerId: string;
      /** True for a finished worker listed under its agent's "finished" row. */
      archived?: true;
    }
  | {
      /** Stands for an agent's put-away workers; opening it lists them beneath. */
      kind: 'archived-workers';
      projectId: string;
      taskId: string;
      agentId: string;
      count: number;
      shown: boolean;
    };

/** How finished workers are put away in the list; without it every worker is listed. */
export type SidebarWorkerArchive = {
  overrides: WorkerArchiveOverrides;
  /** Project Agents whose put-away workers are listed. */
  shownAgentIds: ReadonlySet<string>;
  /** The time idle workers are judged at; the current time when absent. */
  now?: number;
};

type TeamAgent = TeamView['agents'][number];

function taskIdOf(row: { kind: string }): string | undefined {
  if (row.kind !== 'task') return undefined;
  const taskId = (row as { taskId?: unknown }).taskId;
  return typeof taskId === 'string' ? taskId : undefined;
}

/**
 * Nests workers under their Project Agent in a flat sidebar row list.
 *
 * A task row that is a Project Agent's task becomes a `project-agent` row followed, unless
 * that agent is collapsed, by one `worker` row per worker in creation order. With `archive`,
 * finished workers that are unlikely to be used again are left out and stood for by one
 * `archived-workers` row after the others; when that row is open they follow it. A task row for
 * a task a worker owns is dropped: the worker is shown under its Project Agent or, when the
 * agent's row is absent or collapsed, not at all. Every other row passes through in order.
 * `team` may hold the agents of several projects.
 */
export function nestAgentRows<R extends { kind: string }>(
  rows: R[],
  team: Pick<TeamView, 'agents'> | undefined,
  collapsed: ReadonlySet<string>,
  archive?: SidebarWorkerArchive
): Array<R | AgentSidebarRow> {
  if (!team || team.agents.length === 0) return rows;

  const agentByTaskId = new Map<string, TeamAgent>();
  const workerOwnedTaskIds = new Set<string>();
  for (const agent of team.agents) {
    agentByTaskId.set(agent.taskId, agent);
    for (const worker of agent.workers) {
      if (worker.ownsTask) workerOwnedTaskIds.add(worker.taskId);
    }
  }

  const nested: Array<R | AgentSidebarRow> = [];
  const placed = new Set<string>();
  for (const row of rows) {
    const taskId = taskIdOf(row);
    if (taskId === undefined) {
      nested.push(row);
      continue;
    }
    const agent = agentByTaskId.get(taskId);
    if (!agent) {
      if (!workerOwnedTaskIds.has(taskId)) nested.push(row);
      continue;
    }
    if (placed.has(agent.id)) continue;
    placed.add(agent.id);
    nested.push({ kind: 'project-agent', projectId: agent.projectId, taskId, agentId: agent.id });
    if (collapsed.has(agent.id)) continue;
    const workers = [...agent.workers].sort(
      (a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)
    );
    const putAway = archive
      ? workers.filter((worker) =>
          isWorkerArchived(worker, agent.plan ?? [], archive.overrides, archive.now)
        )
      : [];
    const hidden = new Set(putAway.map((worker) => worker.id));
    const rowOf = (worker: (typeof workers)[number]): AgentSidebarRow => ({
      kind: 'worker',
      projectId: worker.projectId,
      taskId: worker.taskId,
      conversationId: worker.conversationId,
      workerId: worker.id,
      ...(hidden.has(worker.id) ? { archived: true as const } : {}),
    });
    for (const worker of workers) {
      if (!hidden.has(worker.id)) nested.push(rowOf(worker));
    }
    if (putAway.length > 0) {
      const shown = archive?.shownAgentIds.has(agent.id) ?? false;
      nested.push({
        kind: 'archived-workers',
        projectId: agent.projectId,
        taskId,
        agentId: agent.id,
        count: putAway.length,
        shown,
      });
      if (shown) for (const worker of putAway) nested.push(rowOf(worker));
    }
  }
  return nested;
}
