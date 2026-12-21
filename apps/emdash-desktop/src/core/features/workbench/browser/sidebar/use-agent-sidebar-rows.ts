import { useEffect, useMemo } from 'react';
import { projectAgentCollapseStore } from '@core/features/project-agent/api/browser/collapse-store';
import {
  nestAgentRows,
  type AgentSidebarRow,
} from '@core/features/project-agent/api/browser/sidebar-rows';
import { useProjectAgentTeams } from '@core/features/project-agent/api/browser/use-project-agent-team';
import { useProjectAgentsEnabled } from '@core/features/project-agent/api/browser/use-project-agents-enabled';
import { workerArchiveStore } from '@core/features/project-agent/api/browser/worker-archive-store';
import type { TeamView } from '@core/features/project-agent/api/contract';
import { getTaskStore } from '@core/features/tasks/api/browser/task-state/task-selectors';
import type { Worker } from '@core/primitives/project-agent/api/types';
import type { SidebarRow } from './sidebar-store';

export type SidebarDisplayRow = SidebarRow | AgentSidebarRow;
export type SidebarTeamAgent = TeamView['agents'][number];

export type AgentSidebarRows = {
  /** The store's rows with workers nested under their Project Agent. */
  rows: SidebarDisplayRow[];
  agents: ReadonlyMap<string, SidebarTeamAgent>;
  workers: ReadonlyMap<string, Worker>;
};

const NO_AGENTS: ReadonlyMap<string, SidebarTeamAgent> = new Map();
const NO_WORKERS: ReadonlyMap<string, Worker> = new Map();

/**
 * Turns the sidebar store's flat rows into the rows the list renders: Project Agent tasks
 * become collapsible rows with their workers nested beneath (spec 5.14). With the "Project
 * Agents" setting off, Project Agent tasks are left out altogether. Must be called from an
 * observer component: it reads task types and the collapse state from MobX stores.
 */
export function useAgentSidebarRows(rows: SidebarRow[]): AgentSidebarRows {
  const enabled = useProjectAgentsEnabled();
  useEffect(() => projectAgentCollapseStore.attach(), []);
  useEffect(() => workerArchiveStore.attach(), []);

  const agentTaskKeys: string[] = [];
  const agentProjectIds: string[] = [];
  for (const row of rows) {
    if (row.kind !== 'task') continue;
    if (getTaskStore(row.projectId, row.taskId)?.data.type !== 'project-agent') continue;
    agentTaskKeys.push(`${row.projectId}:${row.taskId}`);
    if (!agentProjectIds.includes(row.projectId)) agentProjectIds.push(row.projectId);
  }
  const agentTaskKey = agentTaskKeys.join('\n');
  const teams = useProjectAgentTeams(agentProjectIds, { enabled });
  const collapsedKey = [...projectAgentCollapseStore.collapsedIds].sort().join('\n');
  const archiveKey = workerArchiveStore.key;
  const now = workerArchiveStore.now;

  return useMemo(() => {
    const agentTasks = new Set(agentTaskKey ? agentTaskKey.split('\n') : []);
    if (agentTasks.size === 0) return { rows, agents: NO_AGENTS, workers: NO_WORKERS };
    if (!enabled) {
      return {
        rows: rows.filter(
          (row) => row.kind !== 'task' || !agentTasks.has(`${row.projectId}:${row.taskId}`)
        ),
        agents: NO_AGENTS,
        workers: NO_WORKERS,
      };
    }
    const agents = new Map<string, SidebarTeamAgent>();
    const workers = new Map<string, Worker>();
    for (const team of teams.values()) {
      for (const agent of team.agents) {
        agents.set(agent.id, agent);
        for (const worker of agent.workers) workers.set(worker.id, worker);
      }
    }
    const collapsed = new Set(collapsedKey ? collapsedKey.split('\n') : []);
    return {
      rows: nestAgentRows<SidebarRow>(rows, { agents: [...agents.values()] }, collapsed, {
        overrides: workerArchiveStore.overrides,
        shownAgentIds: workerArchiveStore.shownAgentIds,
        now,
      }),
      agents,
      workers,
    };
    // `archiveKey` stands for the archive store's state, read inside.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, teams, enabled, agentTaskKey, collapsedKey, archiveKey, now]);
}
