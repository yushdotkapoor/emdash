import { hostRef, LOCAL_HOST_REF, type HostRef } from '@emdash/core/primitives/host/api';
import { waitFor } from '@emdash/shared/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { sessionMcpServerProviders } from '@core/features/conversations/api/node/session-mcp-servers';
import type { ProjectAgent, Worker } from '@core/primitives/project-agent/api/types';
import { listFindings } from '../repo/findings-repo';
import { getWorker, insertWorker } from '../repo/workers-repo';
import { workerFixture } from '../store/test-support';
import { ProjectAgentOrchestrator } from './orchestrator';
import { callToolOk, createFakeHost, type FakeHost } from './test-support';

const REMOTE: HostRef = hostRef('remote', 'build-box');
const settle = () => new Promise((resolve) => setTimeout(resolve, 40));

describe('reconcile on host attach', () => {
  let host: FakeHost;
  const orchestrators: ProjectAgentOrchestrator[] = [];

  afterEach(async () => {
    for (const orchestrator of orchestrators.splice(0)) await orchestrator.dispose();
    await host.dispose();
  });

  /** A desktop process: a fresh orchestrator on the same store and the same host. */
  async function boot(where: HostRef): Promise<ProjectAgentOrchestrator> {
    const orchestrator = new ProjectAgentOrchestrator(host.deps);
    orchestrators.push(orchestrator);
    orchestrator.start();
    await orchestrator.attachHost(where);
    await orchestrator.settled();
    return orchestrator;
  }
  async function quit(orchestrator: ProjectAgentOrchestrator): Promise<void> {
    await orchestrator.dispose();
    orchestrators.splice(orchestrators.indexOf(orchestrator), 1);
  }
  async function team(orchestrator: ProjectAgentOrchestrator): Promise<ProjectAgent> {
    const created = await orchestrator.createProjectAgent({
      projectId: 'p1',
      name: 'Release manager',
      provider: 'claude',
      mode: 'auto',
    });
    if (!created.success) throw new Error(created.error.message);
    return created.data;
  }
  async function spawn(agent: ProjectAgent, title: string): Promise<Worker> {
    const result = await callToolOk<{ workerId: string }>(
      host,
      agent.conversationId,
      'spawn_worker',
      {
        role: 'investigator',
        title,
        brief: 'Look into it.',
        tier: 'standard',
        tierReason: 'Needs care.',
        ruleIds: [],
      }
    );
    return fresh(result.workerId);
  }
  const fresh = (id: string) => getWorker(host.store.db, id) as Worker;
  const promptsTo = (conversationId: string) =>
    host.acp.prompts.filter((prompt) => prompt.conversationId === conversationId);
  const openChat = (agent: ProjectAgent, where: HostRef) =>
    sessionMcpServerProviders.resolve({
      conversationId: agent.conversationId,
      projectId: agent.projectId,
      taskId: agent.taskId,
      host: where,
    });

  describe('local host, after the app restarts', () => {
    it('fails a worker caught between its task and its session, and stops the others', async () => {
      host = createFakeHost();
      const first = await boot(LOCAL_HOST_REF);
      const agent = await team(first);
      const running = await spawn(agent, 'Was running');
      // The app quit after the row and the task were created, before the session started.
      const orphan = workerFixture({
        id: 'orphan',
        projectAgentId: agent.id,
        title: 'Never started',
        status: 'spawning',
      });
      insertWorker(host.store.db, orphan);
      await quit(first);
      host.acp.prompts.length = 0;

      await boot(LOCAL_HOST_REF);

      expect(fresh('orphan')).toMatchObject({
        status: 'failed',
        statusReason: 'interrupted before the session started',
        endedAt: expect.any(Number),
      });
      expect(fresh(running.id)).toMatchObject({ status: 'stopped', statusReason: 'app-restart' });
      // Visible under its Project Agent, not an invisible orphan.
      const view = host.service.teamView('p1').agents[0];
      expect(view?.workers.map((worker) => worker.id)).toEqual(
        expect.arrayContaining(['orphan', running.id])
      );
      expect(view?.rollup).toBe('error');

      // Nothing resumes on boot: the Project Agent is told when the user reopens it.
      await settle();
      expect(promptsTo(agent.conversationId)).toEqual([]);
      await openChat(agent, LOCAL_HOST_REF);
      await waitFor(() => promptsTo(agent.conversationId).length === 1);
      await settle();
      expect(promptsTo(agent.conversationId)).toHaveLength(1);
      const notice = promptsTo(agent.conversationId)[0]?.text ?? '';
      expect(notice).toContain('Never started');
      expect(notice).toContain('Was running');
      expect(notice).toContain('interrupted before the session started');
    });

    it('does not stop live workers when the local host attaches again in the same run', async () => {
      host = createFakeHost();
      const orchestrator = await boot(LOCAL_HOST_REF);
      const agent = await team(orchestrator);
      const worker = await spawn(agent, 'Still running');
      await orchestrator.attachHost(LOCAL_HOST_REF);
      await orchestrator.settled();
      expect(fresh(worker.id).status).toBe('running');
      // It is watched again: a report still reaches the Project Agent.
      host.acp.beginTurn(worker.conversationId, 'initial');
      host.acp.endTurn(worker.conversationId);
      await waitFor(() => promptsTo(worker.conversationId).length === 1);
    });

    it('leaves a spawn that is still in flight alone', async () => {
      host = createFakeHost();
      const orchestrator = await boot(LOCAL_HOST_REF);
      const agent = await team(orchestrator);
      let reattached: Promise<void> | undefined;
      host.acp.onStart = (conversationId) => {
        if (conversationId !== agent.conversationId && !reattached) {
          reattached = orchestrator.attachHost(LOCAL_HOST_REF);
        }
      };
      const worker = await spawn(agent, 'Mid spawn');
      await reattached;
      await orchestrator.settled();
      expect(fresh(worker.id).status).toBe('running');
    });
  });

  describe('remote host, after a reconnect', () => {
    it('leaves running workers running and applies queued reports once, in order', async () => {
      host = createFakeHost({ project: { host: REMOTE } });
      const first = await boot(REMOTE);
      const agent = await team(first);
      const worker = await spawn(agent, 'Remote worker');
      await quit(first);
      host.acp.prompts.length = 0;

      // The worker kept working while the desktop was away.
      for (const summary of ['one', 'two', 'three']) {
        host.channel.pushCall(
          worker.conversationId,
          'report_findings',
          { summary, outcome: 'done', evidence: [] },
          'acknowledge'
        );
      }
      const second = await boot(REMOTE);
      await Promise.all([second.attachHost(REMOTE), second.attachHost(REMOTE)]);
      await second.settled();
      // Reports that wait together reach the agent in one prompt, so count them in the text.
      const told = () =>
        promptsTo(agent.conversationId)
          .map((prompt) => prompt.text)
          .join('\n');
      const reports = () => told().match(/kind=worker-report /g)?.length ?? 0;
      await waitFor(() => reports() === 3);
      await settle();

      expect(listFindings(host.store.db, worker.id).map((finding) => finding.summary)).toEqual([
        'one',
        'two',
        'three',
      ]);
      expect(reports()).toBe(3);
      expect(fresh(worker.id).status).toBe('reported');
      expect(host.channel.registered.get(worker.conversationId)).toBeDefined();
    });

    it('reminds a worker that finished without a report while the desktop was away', async () => {
      host = createFakeHost({ project: { host: REMOTE } });
      const first = await boot(REMOTE);
      const agent = await team(first);
      const worker = await spawn(agent, 'Remote worker');
      await quit(first);
      host.acp.prompts.length = 0;
      host.acp.beginTurn(worker.conversationId, 'initial');
      host.acp.endTurn(worker.conversationId);

      await boot(REMOTE);
      await waitFor(() => promptsTo(worker.conversationId).length === 1);
      expect(fresh(worker.id).status).toBe('running');
      expect(promptsTo(agent.conversationId)).toEqual([]);
    });

    it('fails a spawning worker and tells the Project Agent at once', async () => {
      host = createFakeHost({ project: { host: REMOTE } });
      const first = await boot(REMOTE);
      const agent = await team(first);
      insertWorker(
        host.store.db,
        workerFixture({ id: 'orphan', projectAgentId: agent.id, status: 'spawning' })
      );
      await quit(first);
      await boot(REMOTE);
      expect(fresh('orphan').status).toBe('failed');
      await waitFor(() => promptsTo(agent.conversationId).length === 1);
    });

    it('fails a worker whose session lost the channel, and re-registers a Project Agent', async () => {
      host = createFakeHost({ project: { host: REMOTE } });
      const first = await boot(REMOTE);
      const agent = await team(first);
      const worker = await spawn(agent, 'Lost worker');
      await quit(first);
      host.channel.sessions.set([
        { conversationId: worker.conversationId, state: 'channel-lost' },
        { conversationId: agent.conversationId, state: 'channel-lost' },
      ]);
      host.channel.unregistered.length = 0;

      await boot(REMOTE);

      expect(fresh(worker.id)).toMatchObject({ status: 'failed' });
      expect(fresh(worker.id).statusReason).toContain('lost');
      expect(host.channel.unregistered).toEqual(
        expect.arrayContaining([worker.conversationId, agent.conversationId])
      );
      expect(host.channel.registered.has(agent.conversationId)).toBe(true);
      expect(host.channel.registered.has(worker.conversationId)).toBe(false);
      expect(host.service.teamView('p1').warnings.join(' ')).toContain('Release manager');
    });
  });
});
