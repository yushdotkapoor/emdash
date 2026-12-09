// Law: for any team and any top-level row order, every worker appears at most once, and
// exactly once when its Project Agent's row is present and expanded, in creation order
// directly under that row. A task that a worker owns never stays at the top level, and rows
// that are neither a Project Agent nor a worker task keep their relative order.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { Worker } from '@core/primitives/project-agent/api/types';
import type { TeamView } from '../contract';
import { nestAgentRows, type AgentSidebarRow } from './sidebar-rows';

type BaseRow =
  | { kind: 'project'; projectId: string }
  | { kind: 'task'; projectId: string; taskId: string };

const PROJECT_ID = 'p1';

function worker(id: string, agentId: string, taskId: string, ownsTask: boolean, createdAt: number) {
  return {
    id,
    projectAgentId: agentId,
    projectId: PROJECT_ID,
    taskId,
    conversationId: `c-${id}`,
    ownsTask,
    role: ownsTask ? 'implementer' : 'investigator',
    title: id,
    brief: '',
    tier: 'standard',
    tierReason: 'r',
    provider: 'claude',
    requestedModel: null,
    effectiveModel: null,
    rules: [],
    targetWorkerId: null,
    status: 'running',
    statusReason: null,
    createdAt,
    endedAt: null,
  } satisfies Worker;
}

const scenario = fc
  .record({
    agentCount: fc.integer({ min: 0, max: 4 }),
    workerSpecs: fc.array(
      fc.record({
        agent: fc.nat(3),
        ownsTask: fc.boolean(),
        createdAt: fc.integer({ min: 0, max: 5 }),
      }),
      { maxLength: 12 }
    ),
    plainTasks: fc.integer({ min: 0, max: 5 }),
    hiddenAgents: fc.array(fc.nat(3), { maxLength: 2 }),
    collapsedAgents: fc.array(fc.nat(3), { maxLength: 3 }),
    includeWorkerTasks: fc.boolean(),
    order: fc.array(fc.nat(1000), { minLength: 40, maxLength: 40 }),
  })
  .map((input) => {
    const agents: TeamView['agents'] = [];
    for (let a = 0; a < input.agentCount; a++) {
      agents.push({
        id: `agent-${a}`,
        projectId: PROJECT_ID,
        plan: [],
        toolCalls: [],
        inbox: [],
        reports: [],
        taskId: `agent-task-${a}`,
        conversationId: `agent-conversation-${a}`,
        name: `Agent ${a}`,
        provider: 'claude',
        createdAt: a,
        rollup: null,
        workers: [],
      });
    }
    input.workerSpecs.forEach((spec, index) => {
      const agent = agents[spec.agent];
      if (!agent) return;
      const taskId = spec.ownsTask ? `worker-task-${index}` : agent.taskId;
      agent.workers.push(
        worker(`worker-${index}`, agent.id, taskId, spec.ownsTask, spec.createdAt)
      );
    });
    const taskRows: BaseRow[] = [];
    agents.forEach((agent, a) => {
      if (!input.hiddenAgents.includes(a)) {
        taskRows.push({ kind: 'task', projectId: PROJECT_ID, taskId: agent.taskId });
      }
      if (!input.includeWorkerTasks) return;
      for (const w of agent.workers) {
        if (w.ownsTask) taskRows.push({ kind: 'task', projectId: PROJECT_ID, taskId: w.taskId });
      }
    });
    for (let t = 0; t < input.plainTasks; t++) {
      taskRows.push({ kind: 'task', projectId: PROJECT_ID, taskId: `plain-${t}` });
    }
    const shuffled = taskRows
      .map((row, index) => ({ row, key: input.order[index % input.order.length]! + index / 1000 }))
      .sort((x, y) => x.key - y.key)
      .map(({ row }) => row);
    const rows: BaseRow[] = [{ kind: 'project', projectId: PROJECT_ID }, ...shuffled];
    const collapsed = new Set(input.collapsedAgents.map((a) => `agent-${a}`));
    const team: TeamView = { hostSupport: 'supported', agents, pendingProposals: [], warnings: [] };
    return { rows, team, collapsed };
  });

function isWorkerRow(
  row: BaseRow | AgentSidebarRow
): row is Extract<AgentSidebarRow, { kind: 'worker' }> {
  return row.kind === 'worker';
}

describe('nestAgentRows', () => {
  it('places every worker once under its expanded Project Agent and nowhere else', () => {
    fc.assert(
      fc.property(scenario, ({ rows, team, collapsed }) => {
        const nested = nestAgentRows(rows, team, collapsed);
        const ownedTaskIds = new Set(
          team.agents.flatMap((agent) =>
            agent.workers.filter((w) => w.ownsTask).map((w) => w.taskId)
          )
        );
        const agentByTask = new Map(team.agents.map((agent) => [agent.taskId, agent]));

        // No worker-owned task survives at the top level, and no Project Agent stays a plain task.
        for (const row of nested) {
          if (row.kind !== 'task') continue;
          expect(ownedTaskIds.has(row.taskId)).toBe(false);
          expect(agentByTask.has(row.taskId)).toBe(false);
        }

        // Each worker row appears at most once.
        const workerIds = nested.filter(isWorkerRow).map((row) => row.workerId);
        expect(new Set(workerIds).size).toBe(workerIds.length);

        // Under each present agent row: nothing when collapsed, else its workers by creation.
        const shown = new Set<string>();
        nested.forEach((row, index) => {
          if (row.kind !== 'project-agent') return;
          const agent = team.agents.find((candidate) => candidate.id === row.agentId)!;
          expect(row.taskId).toBe(agent.taskId);
          const following: string[] = [];
          for (let i = index + 1; i < nested.length; i++) {
            const next = nested[i]!;
            if (!isWorkerRow(next)) break;
            following.push(next.workerId);
          }
          const expected = collapsed.has(agent.id)
            ? []
            : [...agent.workers]
                .sort((x, y) => x.createdAt - y.createdAt || x.id.localeCompare(y.id))
                .map((w) => w.id);
          expect(following).toEqual(expected);
          for (const id of following) shown.add(id);
        });
        expect(new Set(workerIds)).toEqual(shown);

        // A present agent row is always converted, whatever its position.
        const presentAgentTasks = rows.flatMap((row) =>
          row.kind === 'task' && agentByTask.has(row.taskId) ? [row.taskId] : []
        );
        expect(nested.flatMap((row) => (row.kind === 'project-agent' ? [row.taskId] : []))).toEqual(
          presentAgentTasks
        );

        // Everything else keeps its relative order.
        const untouched = (list: Array<BaseRow | AgentSidebarRow>) =>
          list.filter(
            (row) =>
              row.kind === 'project' ||
              (row.kind === 'task' && !ownedTaskIds.has(row.taskId) && !agentByTask.has(row.taskId))
          );
        expect(untouched(nested)).toEqual(untouched(rows));
      })
    );
  });

  it('leaves the rows alone when there is no team', () => {
    const rows: BaseRow[] = [
      { kind: 'project', projectId: PROJECT_ID },
      { kind: 'task', projectId: PROJECT_ID, taskId: 't1' },
    ];
    expect(nestAgentRows(rows, undefined, new Set())).toEqual(rows);
  });

  it('carries the worker conversation so a click can open its chat', () => {
    const team: TeamView = {
      hostSupport: 'supported',
      pendingProposals: [],
      warnings: [],
      agents: [
        {
          id: 'agent-0',
          projectId: PROJECT_ID,
          plan: [],
          toolCalls: [],
          inbox: [],
          reports: [],
          taskId: 'agent-task',
          conversationId: 'agent-conversation',
          name: 'Lead',
          provider: 'claude',
          createdAt: 0,
          rollup: null,
          workers: [
            worker('w1', 'agent-0', 'impl-task', true, 2),
            worker('w0', 'agent-0', 'agent-task', false, 1),
          ],
        },
      ],
    };
    const rows: BaseRow[] = [{ kind: 'task', projectId: PROJECT_ID, taskId: 'agent-task' }];
    expect(nestAgentRows(rows, team, new Set())).toEqual([
      { kind: 'project-agent', projectId: PROJECT_ID, taskId: 'agent-task', agentId: 'agent-0' },
      {
        kind: 'worker',
        projectId: PROJECT_ID,
        taskId: 'agent-task',
        conversationId: 'c-w0',
        workerId: 'w0',
      },
      {
        kind: 'worker',
        projectId: PROJECT_ID,
        taskId: 'impl-task',
        conversationId: 'c-w1',
        workerId: 'w1',
      },
    ]);
  });
});
