import { LOCAL_HOST_REF } from '@emdash/core/primitives/host/api';
import { waitFor } from '@emdash/shared/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectAgent, Worker } from '@core/primitives/project-agent/api/types';
import { getAgent } from '../repo/agents-repo';
import { listFindings } from '../repo/findings-repo';
import { listForTeam } from '../repo/messages-repo';
import { getWorker, listWorkers } from '../repo/workers-repo';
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

    const result = await orchestrator.taskLifecycle.delete(agentTask(), { deleteBranch: true });
    expect(result).toEqual({ leftovers: [] });

    const deletes = host.acp.log.filter((entry) => entry.startsWith('deleteTask:'));
    expect(deletes).toEqual([`deleteTask:${implementer.taskId}`, `deleteTask:${agent.taskId}`]);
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
    expect(host.state.deleted).toEqual([implementer.taskId, agent.taskId]);
    expect(getAgent(host.store.db, agent.id)).toBeNull();
  });

  it('keeps the Project Agent while a worker task would not go, and finishes on a retry', async () => {
    const second = await spawn({ role: 'implementer', title: 'Second change' });
    host.state.deleteThrows.set(second.taskId, 'database is locked');

    await expect(orchestrator.taskLifecycle.delete(agentTask())).rejects.toThrow(
      'database is locked'
    );
    // The surviving worker task is still listed under its agent, not left out of sight.
    expect(host.state.deleted).toEqual([implementer.taskId]);
    expect(getAgent(host.store.db, agent.id)).not.toBeNull();
    expect(listWorkers(host.store.db, agent.id).map((worker) => worker.id)).toContain(second.id);

    host.state.deleteThrows.delete(second.taskId);
    await orchestrator.taskLifecycle.delete(agentTask());
    expect(host.state.deleted).toEqual([implementer.taskId, second.taskId, agent.taskId]);
    expect(getAgent(host.store.db, agent.id)).toBeNull();
  });

  it('still deletes when a session cannot be stopped', async () => {
    host.state.online = false;
    orchestrator.detachHost(LOCAL_HOST_REF);
    const result = await orchestrator.taskLifecycle.delete(agentTask());
    expect(result.leftovers).toEqual([]);
    expect(host.state.deleted).toEqual([implementer.taskId, agent.taskId]);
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
    expect(host.state.archivedTasks).toEqual([implementer.taskId, agent.taskId]);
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
        'unrelated-task',
      ])
    ).toEqual([implementer.taskId]);
  });

  it('stops the implementer and its reviewer when their task is removed, with one notice', async () => {
    // The task operation ends the sessions itself; that is not a failure of the workers.
    orchestrator.taskLifecycle.beforeRemove(implementer.taskId);
    host.acp.close(implementer.conversationId);
    host.acp.close(reviewer.conversationId);
    host.tasks.delete(implementer.taskId);
    await settle();
    await expect(orchestrator.onWorkerTaskRemoved(implementer.taskId)).resolves.toBeUndefined();

    expect(fresh(implementer.id)).toMatchObject({
      status: 'stopped',
      statusReason: 'task removed',
    });
    expect(fresh(reviewer.id)).toMatchObject({ status: 'stopped', statusReason: 'task removed' });
    expect(fresh(investigator.id).status).toBe('running');
    await waitFor(() => promptsTo(agent.conversationId).length === 1);
    await settle();
    expect(promptsTo(agent.conversationId)).toHaveLength(1);
    const notice = promptsTo(agent.conversationId)[0]?.text ?? '';
    expect(notice).toContain('Fix retry');
    expect(notice).toContain('Review the fix');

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
