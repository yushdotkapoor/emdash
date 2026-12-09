import { describe, expect, it } from 'vitest';
import type { Worker, WorkerRole } from '@core/primitives/project-agent/api/types';
import type { TeamView } from '../contract';
import { nestAgentRows } from './sidebar-rows';
import { projectAgentRemovalNote } from './worker-display';

const PROJECT_ID = 'p1';
const AGENT_TASK = 'task-agent';

function worker(id: string, role: WorkerRole, taskId: string, createdAt: number): Worker {
  return {
    id,
    projectAgentId: 'agent-1',
    projectId: PROJECT_ID,
    taskId,
    conversationId: `conversation-${id}`,
    // A worker of an earlier build shared its agent's task and did not own one.
    ownsTask: taskId !== AGENT_TASK,
    role,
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
  };
}

function team(workers: Worker[]): Pick<TeamView, 'agents'> {
  return {
    agents: [
      {
        id: 'agent-1',
        projectId: PROJECT_ID,
        taskId: AGENT_TASK,
        conversationId: 'conversation-agent',
        name: 'Release manager',
        provider: 'claude',
        createdAt: 0,
        rollup: null,
        plan: [],
        toolCalls: [],
        inbox: [],
        reports: [],
        workers,
      },
    ],
  };
}

const taskRow = (taskId: string) => ({ kind: 'task' as const, projectId: PROJECT_ID, taskId });

describe('nestAgentRows with a task per worker', () => {
  const investigator = worker('investigate', 'investigator', 'task-investigate', 1);
  const implementer = worker('fix', 'implementer', 'task-fix', 2);
  const reviewer = worker('review', 'reviewer', 'task-review', 3);
  const custom = worker('notes', 'custom', 'task-notes', 4);
  const workers = [investigator, implementer, reviewer, custom];

  it('nests a worker of any role under its Project Agent, each on its own task', () => {
    const rows = nestAgentRows(
      [
        taskRow('task-investigate'),
        taskRow(AGENT_TASK),
        taskRow('task-review'),
        taskRow('task-plain'),
        taskRow('task-fix'),
        taskRow('task-notes'),
      ],
      team(workers),
      new Set()
    );

    expect(rows).toEqual([
      { kind: 'project-agent', projectId: PROJECT_ID, taskId: AGENT_TASK, agentId: 'agent-1' },
      ...workers.map((w) => ({
        kind: 'worker',
        projectId: PROJECT_ID,
        taskId: w.taskId,
        conversationId: w.conversationId,
        workerId: w.id,
      })),
      taskRow('task-plain'),
    ]);
    // No worker row points into the agent's task: that task holds the agent's chat only.
    expect(rows.filter((row) => row.kind === 'worker' && row.taskId === AGENT_TASK)).toEqual([]);
  });

  it('still lists a worker of an earlier build that shares its agent task', () => {
    const legacy = worker('earlier', 'investigator', AGENT_TASK, 0);
    const rows = nestAgentRows(
      [taskRow(AGENT_TASK), taskRow('task-investigate')],
      team([legacy, investigator]),
      new Set()
    );

    expect(rows).toEqual([
      { kind: 'project-agent', projectId: PROJECT_ID, taskId: AGENT_TASK, agentId: 'agent-1' },
      {
        kind: 'worker',
        projectId: PROJECT_ID,
        taskId: AGENT_TASK,
        conversationId: legacy.conversationId,
        workerId: legacy.id,
      },
      {
        kind: 'worker',
        projectId: PROJECT_ID,
        taskId: 'task-investigate',
        conversationId: investigator.conversationId,
        workerId: investigator.id,
      },
    ]);
  });

  it('counts a worktree only for an implementer with its own task', () => {
    expect(projectAgentRemovalNote(workers)).toBe('This also removes 4 workers and 1 worktree.');
    expect(projectAgentRemovalNote([investigator, custom])).toBe(
      'This also removes 2 workers and 0 worktrees.'
    );
  });
});
