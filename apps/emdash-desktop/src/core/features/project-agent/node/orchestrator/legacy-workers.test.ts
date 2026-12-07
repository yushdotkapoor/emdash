import { LOCAL_HOST_REF } from '@emdash/core/primitives/host/api';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectAgent, Worker } from '@core/primitives/project-agent/api/types';
import { getWorker, insertWorker } from '../repo/workers-repo';
import { rehomeLegacyWorkers } from './legacy-workers';
import { ProjectAgentOrchestrator } from './orchestrator';
import { createFakeHost, type FakeHost } from './test-support';

describe('workers that still chat inside their Project Agent task', () => {
  let host: FakeHost;
  let orchestrator: ProjectAgentOrchestrator;
  let agent: ProjectAgent;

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
  });

  afterEach(async () => {
    await orchestrator.dispose();
    await host.dispose();
  });

  function legacyWorker(id: string): Worker {
    const worker: Worker = {
      id,
      projectAgentId: agent.id,
      projectId: agent.projectId,
      taskId: agent.taskId,
      conversationId: `conversation-${id}`,
      ownsTask: false,
      role: 'investigator',
      title: `Look into ${id}`,
      brief: 'Read only.',
      tier: 'light',
      tierReason: 'Simple.',
      provider: 'claude',
      requestedModel: null,
      effectiveModel: null,
      rules: [],
      targetWorkerId: null,
      status: 'reported',
      statusReason: null,
      createdAt: 1,
      endedAt: 2,
    };
    insertWorker(host.store.db, worker);
    host.conversations.set(worker.conversationId, {
      id: worker.conversationId,
      projectId: agent.projectId,
      taskId: agent.taskId,
      provider: 'claude',
      title: worker.title,
      options: {},
      initialQueue: [],
    });
    return worker;
  }

  it('gives each one its own task on the same workspace and moves its chat there', async () => {
    const a = legacyWorker('a');
    const b = legacyWorker('b');

    expect(await rehomeLegacyWorkers(host.deps)).toEqual({ moved: 2, failed: 0 });

    const movedA = getWorker(host.store.db, a.id) as Worker;
    const movedB = getWorker(host.store.db, b.id) as Worker;
    expect(movedA.ownsTask).toBe(true);
    expect(movedA.taskId).not.toBe(agent.taskId);
    expect(movedB.taskId).not.toBe(movedA.taskId);
    const task = host.tasks.get(movedA.taskId);
    expect(task?.type).toBe('agent-worker');
    expect(task?.params.taskConfig.name).toBe('Look into a');
    expect(task?.workspaceId).toBe(host.tasks.get(agent.taskId)?.workspaceId);
    expect(host.conversations.get(a.conversationId)?.taskId).toBe(movedA.taskId);
    // The agent's own chat stays where it is, and status and history are untouched.
    expect(host.conversations.get(agent.conversationId)?.taskId).toBe(agent.taskId);
    expect(movedA.status).toBe('reported');
  });

  it('does nothing the second time, and leaves a worker whose task is gone', async () => {
    legacyWorker('a');
    await rehomeLegacyWorkers(host.deps);
    const tasksAfterFirst = host.tasks.size;

    const orphan = legacyWorker('orphan');
    insertWorker(host.store.db, {
      ...orphan,
      id: 'gone',
      conversationId: 'c-gone',
      taskId: 'no-such-task',
    });

    expect(await rehomeLegacyWorkers(host.deps)).toEqual({ moved: 1, failed: 0 });
    expect(host.tasks.size).toBe(tasksAfterFirst + 1);
    expect((getWorker(host.store.db, 'gone') as Worker).ownsTask).toBe(false);
  });
});
