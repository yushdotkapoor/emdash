import { LOCAL_HOST_REF } from '@emdash/core/primitives/host/api';
import { waitFor } from '@emdash/shared/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectAgent, Worker } from '@core/primitives/project-agent/api/types';
import { getAgent } from '../repo/agents-repo';
import { listFindings } from '../repo/findings-repo';
import { listForTeam } from '../repo/messages-repo';
import { getWorker, insertWorker, listWorkers } from '../repo/workers-repo';
import { ProjectAgentOrchestrator } from './orchestrator';
import { callTool, callToolOk, createFakeHost, type FakeHost } from './test-support';

const settle = () => new Promise((resolve) => setTimeout(resolve, 40));

describe('task lifecycle cascades', () => {
  let host: FakeHost;
  let orchestrator: ProjectAgentOrchestrator;
  let agent: ProjectAgent;
  let implementer: Worker;
  let reviewer: Worker;
  let investigator: Worker;

  beforeEach(async () => {
    host = createFakeHost();
    orchestrator = new ProjectAgentOrchestrator(host.deps);
    orchestrator.start();
    await orchestrator.attachHost(LOCAL_HOST_REF);
    const created = await orchestrator.createProjectAgent({
      projectId: 'p1',
      name: 'Release manager',
      provider: 'claude',
      mode: 'auto',
    });
    if (!created.success) throw new Error(created.error.message);
    agent = created.data;
    implementer = await spawn({ role: 'implementer', title: 'Fix retry' });
    reviewer = await spawn({
      role: 'reviewer',
      title: 'Review the fix',
      targetWorkerId: implementer.id,
    });
    investigator = await spawn({ role: 'investigator', title: 'Find the cause' });
    host.acp.log.length = 0;
    host.acp.prompts.length = 0;
  });

  afterEach(async () => {
    await orchestrator.dispose();
    await host.dispose();
  });

  async function spawn(input: Record<string, unknown>): Promise<Worker> {
    const result = await callToolOk<{ workerId: string }>(
      host,
      agent.conversationId,
      'spawn_worker',
      { brief: 'Do it.', tier: 'standard', tierReason: 'Needs care.', ruleIds: [], ...input }
    );
    return fresh(result.workerId);
  }
  const fresh = (id: string) => getWorker(host.store.db, id) as Worker;
  const agentTask = () => ({ id: agent.taskId, projectId: 'p1', type: 'project-agent' });
  /** Worker tasks go in the workers' creation order; the fake clock gives them one instant. */
  const workerTaskIds = () => [implementer, reviewer, investigator].map((w) => w.taskId).sort();
  const sorted = (ids: string[]) => [...ids].sort();
  const promptsTo = (conversationId: string) =>
    host.acp.prompts.filter((prompt) => prompt.conversationId === conversationId);

  it('claims Project Agent tasks only', () => {
    const { taskLifecycle } = orchestrator;
    expect(taskLifecycle.claims(agentTask())).toBe(true);
    expect(
      taskLifecycle.claims({ id: implementer.taskId, projectId: 'p1', type: 'agent-worker' })
    ).toBe(false);
    expect(taskLifecycle.claims({ id: 'some-task', projectId: 'p1', type: 'task' })).toBe(false);
    // A task of the type whose agent is gone is deleted the ordinary way.
    expect(taskLifecycle.claims({ id: 'stray', projectId: 'p1', type: 'project-agent' })).toBe(
      false
    );
  });

  it('deletes a Project Agent: stops every worker, then worker tasks, then its own task', async () => {
    await callTool(host, investigator.conversationId, 'report_findings', {
      summary: 'Found it.',
      outcome: 'done',
      evidence: [],
    });
    await callTool(host, investigator.conversationId, 'send_message', {
      to: 'project-agent',
      body: 'Hello.',
    });
    await orchestrator.settled();
    await settle();
    host.acp.log.length = 0;
    host.acp.prompts.length = 0;

    const worktree = host.tasks.get(implementer.taskId)?.workspaceId;
    const result = await orchestrator.taskLifecycle.delete(agentTask(), { deleteBranch: true });
    expect(result).toEqual({ leftovers: [] });

    const deletes = host.acp.log.filter((entry) => entry.startsWith('deleteTask:'));
    // Every worker has a task of its own, and each goes before the agent's task.
    expect(deletes.at(-1)).toBe(`deleteTask:${agent.taskId}`);
    expect(sorted(deletes.slice(0, -1))).toEqual(
      workerTaskIds().map((taskId) => `deleteTask:${taskId}`)
    );
    // The one worktree made for the team is removed once, with the last task on it. The
    // project's root, where the agent and the investigator worked, is not a worktree to remove.
    expect(host.state.removedWorktrees).toEqual([worktree]);
    expect(worktree).not.toBe('ws-root');
    // Every session was ended before the first task was deleted.
    const firstDelete = host.acp.log.indexOf(deletes[0] ?? '');
    for (const worker of [implementer, reviewer, investigator]) {
      const ended = host.acp.log.indexOf(`terminate:${worker.conversationId}`);
      expect(ended).toBeGreaterThanOrEqual(0);
      expect(ended).toBeLessThan(firstDelete);
    }
    expect(host.tasks.size).toBe(0);
    // The team is gone from the store and from the view.
    expect(getAgent(host.store.db, agent.id)).toBeNull();
    expect(listWorkers(host.store.db, agent.id)).toEqual([]);
    expect(listFindings(host.store.db, investigator.id)).toEqual([]);
    expect(listForTeam(host.store.db, agent.id, 10)).toEqual([]);
    expect(host.service.teamView('p1').agents).toEqual([]);
    expect(host.channel.registered.has(agent.conversationId)).toBe(false);
    // Nobody is told about workers stopped by their own agent going away.
    await settle();
    expect(host.acp.prompts).toEqual([]);
  });

  it('reports a worktree that stayed without aborting', async () => {
    host.state.deleteLeftovers.set(implementer.taskId, 'worktree is in use');

    const result = await orchestrator.taskLifecycle.delete(agentTask());

    expect(result.leftovers).toEqual([expect.stringContaining('worktree is in use')]);
    expect(host.state.deleted.at(-1)).toBe(agent.taskId);
    expect(sorted(host.state.deleted.slice(0, -1))).toEqual(workerTaskIds());
    expect(getAgent(host.store.db, agent.id)).toBeNull();
  });

  it('keeps the Project Agent while a worker task would not go, and finishes on a retry', async () => {
    const second = await spawn({ role: 'implementer', title: 'Second change' });
    host.state.deleteThrows.set(second.taskId, 'database is locked');

    await expect(orchestrator.taskLifecycle.delete(agentTask())).rejects.toThrow(
      'database is locked'
    );
    // The surviving worker task is still listed under its agent, not left out of sight.
    expect(sorted(host.state.deleted)).toEqual(workerTaskIds());
    expect(host.tasks.has(agent.taskId)).toBe(true);
    expect(getAgent(host.store.db, agent.id)).not.toBeNull();
    expect(listWorkers(host.store.db, agent.id).map((worker) => worker.id)).toContain(second.id);

    host.state.deleteThrows.delete(second.taskId);
    await orchestrator.taskLifecycle.delete(agentTask());
    expect(host.state.deleted.slice(-2)).toEqual([second.taskId, agent.taskId]);
    expect(host.tasks.size).toBe(0);
    expect(getAgent(host.store.db, agent.id)).toBeNull();
  });

  it('still deletes when a session cannot be stopped', async () => {
    host.state.online = false;
    orchestrator.detachHost(LOCAL_HOST_REF);
    const result = await orchestrator.taskLifecycle.delete(agentTask());
    expect(result.leftovers).toEqual([]);
    expect(host.state.deleted.at(-1)).toBe(agent.taskId);
    expect(sorted(host.state.deleted.slice(0, -1))).toEqual(workerTaskIds());
  });

  it('keeps the Project Agent when its own task cannot be deleted', async () => {
    host.state.deleteThrows.set(agent.taskId, 'database is locked');
    await expect(orchestrator.taskLifecycle.delete(agentTask())).rejects.toThrow(
      'database is locked'
    );
    expect(getAgent(host.store.db, agent.id)).not.toBeNull();
    expect(fresh(implementer.id).status).toBe('stopped');
  });

  it('archives a Project Agent: stops its workers and archives their tasks first', async () => {
    await orchestrator.taskLifecycle.archive(agentTask());
    expect(host.state.archivedTasks.at(-1)).toBe(agent.taskId);
    expect(sorted(host.state.archivedTasks.slice(0, -1))).toEqual(workerTaskIds());
    expect(host.state.removedWorktrees).toEqual([]);
    for (const worker of [implementer, reviewer, investigator]) {
      expect(fresh(worker.id)).toMatchObject({ status: 'stopped' });
    }
    // An archived agent can be restored: its rows stay.
    expect(getAgent(host.store.db, agent.id)).not.toBeNull();
  });

  it('covers the worker tasks of a selected Project Agent in a bulk delete', () => {
    expect(
      orchestrator.taskLifecycle.covers(agentTask(), [
        agent.taskId,
        implementer.taskId,
        investigator.taskId,
        'unrelated-task',
      ])
    ).toEqual([implementer.taskId, investigator.taskId]);
  });

  it('removes a worker without a worktree with its agent and leaves the project root', async () => {
    // A team of read-only workers only: nothing of it is a worktree.
    await host.deps.tasks.delete('p1', implementer.taskId);
    await host.deps.tasks.delete('p1', reviewer.taskId);
    await orchestrator.onWorkerTaskRemoved(implementer.taskId);
    await orchestrator.onWorkerTaskRemoved(reviewer.taskId);
    host.state.deleted.length = 0;
    host.state.removedWorktrees.length = 0;
    expect(host.tasks.get(investigator.taskId)?.workspaceId).toBe('ws-root');

    const result = await orchestrator.taskLifecycle.delete(agentTask(), { deleteBranch: true });

    expect(result).toEqual({ leftovers: [] });
    expect(host.state.deleted).toEqual([investigator.taskId, agent.taskId]);
    expect(host.tasks.size).toBe(0);
    expect(host.state.removedWorktrees).toEqual([]);
  });

  it('never deletes the task of a worker of an earlier build that shared its agent task', async () => {
    const legacy: Worker = {
      ...investigator,
      id: 'legacy-worker',
      conversationId: 'legacy-conversation',
      taskId: agent.taskId,
      ownsTask: false,
      title: 'Earlier investigation',
    };
    insertWorker(host.store.db, legacy);

    expect(orchestrator.taskLifecycle.covers(agentTask(), [agent.taskId])).toEqual([]);
    await orchestrator.taskLifecycle.delete(agentTask());

    // The agent's task is deleted exactly once, as the agent's own.
    expect(host.state.deleted.filter((taskId) => taskId === agent.taskId)).toEqual([agent.taskId]);
    expect(host.state.deleted.at(-1)).toBe(agent.taskId);
    expect(getWorker(host.store.db, legacy.id)).toBeNull();
  });

  it('stops only the investigator when its own task is removed by hand', async () => {
    orchestrator.taskLifecycle.beforeRemove(investigator.taskId);
    host.acp.close(investigator.conversationId);
    await host.deps.tasks.delete('p1', investigator.taskId);
    await orchestrator.onWorkerTaskRemoved(investigator.taskId);

    expect(fresh(investigator.id)).toMatchObject({
      status: 'stopped',
      statusReason: 'task removed',
    });
    expect(fresh(implementer.id).status).toBe('running');
    expect(fresh(reviewer.id).status).toBe('running');
    // The agent's task and the project root are untouched.
    expect(host.tasks.has(agent.taskId)).toBe(true);
    expect(host.state.removedWorktrees).toEqual([]);
    await waitFor(() => promptsTo(agent.conversationId).length === 1);
    expect(promptsTo(agent.conversationId)[0]?.text).toContain('Find the cause');
  });

  it('stops the implementer when its task is removed, with one notice; its reviewer keeps the worktree', async () => {
    const worktree = host.tasks.get(implementer.taskId)?.workspaceId;
    // The task operation ends the sessions itself; that is not a failure of the workers.
    orchestrator.taskLifecycle.beforeRemove(implementer.taskId);
    host.acp.close(implementer.conversationId);
    await host.deps.tasks.delete('p1', implementer.taskId);
    await settle();
    await expect(orchestrator.onWorkerTaskRemoved(implementer.taskId)).resolves.toBeUndefined();

    expect(fresh(implementer.id)).toMatchObject({
      status: 'stopped',
      statusReason: 'task removed',
    });
    // The reviewer is on a task of its own, attached to the same worktree, which stays.
    expect(fresh(reviewer.id).status).toBe('running');
    expect(host.tasks.get(reviewer.taskId)?.workspaceId).toBe(worktree);
    expect(host.state.removedWorktrees).toEqual([]);
    expect(fresh(investigator.id).status).toBe('running');
    await waitFor(() => promptsTo(agent.conversationId).length === 1);
    await settle();
    expect(promptsTo(agent.conversationId)).toHaveLength(1);
    const notice = promptsTo(agent.conversationId)[0]?.text ?? '';
    expect(notice).toContain('Fix retry');
    expect(notice).not.toContain('Review the fix');

    // Told once: the hook firing again changes nothing.
    await orchestrator.onWorkerTaskRemoved(implementer.taskId);
    await settle();
    expect(promptsTo(agent.conversationId)).toHaveLength(1);
  });

  it('ignores the removal of a task no worker is on', async () => {
    await expect(orchestrator.onWorkerTaskRemoved('unrelated-task')).resolves.toBeUndefined();
    expect(host.acp.prompts).toEqual([]);
  });
});
