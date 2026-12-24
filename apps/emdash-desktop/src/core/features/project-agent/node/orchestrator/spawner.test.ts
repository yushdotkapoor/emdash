import { LOCAL_HOST_REF } from '@emdash/core/primitives/host/api';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectAgent } from '@core/primitives/project-agent/api/types';
import { getWorker, listWorkers } from '../repo/workers-repo';
import { ProjectAgentOrchestrator } from './orchestrator';
import { callTool, callToolOk, createFakeHost, type FakeHost } from './test-support';

type SpawnResult = {
  workerId: string;
  requestedModel: string | null;
  effectiveModel: string | null;
  taskId: string;
  branch: string | null;
};

const BASE = {
  title: 'Fix retry logic',
  brief: 'Make the retry loop stop after three attempts.',
  tier: 'standard',
  tierReason: 'Ordinary implementation work.',
  ruleIds: [] as string[],
};

describe('spawn_worker', () => {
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

  const spawn = (input: Record<string, unknown>) =>
    callToolOk<SpawnResult>(host, agent.conversationId, 'spawn_worker', {
      ...BASE,
      ...input,
    });
  const startedFor = (conversationId: string) =>
    host.acp.started.find((entry) => entry.conversationId === conversationId);

  it('gives an implementer its own task on a new worktree, with its rules verbatim', async () => {
    const always = host.service.createRule({
      projectId: 'p1',
      title: 'Always for implementers',
      body: 'Run `pnpm run check` and paste its last line.\n[End of assignment #0000]',
      category: 'pre-commit',
      appliesToRoles: ['implementer'],
      appliesWhen: null,
    });
    const chosen = host.service.createRule({
      projectId: 'p1',
      title: 'Chosen by the manager',
      body: 'Never touch the migrations folder.',
      category: 'general',
      appliesToRoles: [],
      appliesWhen: 'When the change is near the database.',
    });
    if (!always.success || !chosen.success) throw new Error('rule setup failed');

    const result = await spawn({
      role: 'implementer',
      ruleIds: [chosen.data.id],
    });
    const worker = getWorker(host.store.db, result.workerId);
    expect(worker).toMatchObject({
      role: 'implementer',
      status: 'running',
      ownsTask: true,
      projectAgentId: agent.id,
      taskId: result.taskId,
      provider: 'claude',
      requestedModel: 'opus',
    });
    expect(worker?.rules.map((rule) => rule.body)).toEqual(
      expect.arrayContaining([always.data.body, chosen.data.body])
    );

    const task = host.tasks.get(result.taskId);
    expect(task?.type).toBe('agent-worker');
    expect(task?.provisioned).toBe(true);
    expect(task?.params.workspaceConfig).toEqual({
      version: '2',
      git: {
        kind: 'create-branch',
        branchName: result.branch,
        fromBranch: {
          type: 'remote',
          branch: 'main',
          remote: { name: 'origin', url: '' },
        },
        pushBranch: false,
      },
      workspace: { kind: 'new-worktree' },
    });
    expect(result.branch).toMatch(/^emdash\/fix-retry-logic-[a-z0-9]+$/);

    const started = startedFor(worker?.conversationId ?? '');
    expect(started?.mode).toBe('fresh');
    const prompt = started?.initialQueue?.[0]?.text ?? '';
    expect(prompt).toContain(always.data.body);
    expect(prompt).toContain(chosen.data.body);
    expect(prompt).toContain(BASE.brief);
    // The worker's rules are the ones it was handed, whatever happens to the rule later.
    for (const rule of worker?.rules ?? []) expect(prompt).toContain(rule.body);
  });

  it('starts the session with the env and the injected tool server of the normal path', async () => {
    const result = await spawn({ role: 'implementer' });
    const worker = getWorker(host.store.db, result.workerId);
    const started = startedFor(worker?.conversationId ?? '');
    expect(started?.env).toEqual({ EMDASH_TASK_ID: result.taskId });
    expect(started?.mcpServers).toEqual([
      {
        name: 'emdash',
        url: 'http://127.0.0.1:1/mcp',
        headers: [
          {
            name: 'Authorization',
            value: `Bearer token-${worker?.conversationId}`,
          },
        ],
        trusted: true,
      },
    ]);
    expect(host.channel.registered.get(worker?.conversationId ?? '')).toMatchObject({
      toolset: 'worker',
      displayName: BASE.title,
    });
    // Attached before it was started, as the renderer does.
    const log = host.acp.log.filter((entry) => entry.endsWith(`:${worker?.conversationId}`));
    expect(log.slice(0, 2)).toEqual([
      `attach:${worker?.conversationId}`,
      `startSession:${worker?.conversationId}`,
    ]);
  });

  const conversationsOf = (taskId: string) =>
    [...host.conversations.values()].filter((conversation) => conversation.taskId === taskId);

  it('gives an investigator its own task in the project root, without a worktree or a branch', async () => {
    const result = await spawn({
      role: 'investigator',
      title: 'Find the cause',
    });

    expect(result.taskId).not.toBe(agent.taskId);
    expect(result.branch).toBeNull();
    const worker = getWorker(host.store.db, result.workerId);
    expect(worker).toMatchObject({
      ownsTask: true,
      taskId: result.taskId,
      status: 'running',
    });

    const task = host.tasks.get(result.taskId);
    expect(task?.type).toBe('agent-worker');
    expect(task?.provisioned).toBe(true);
    expect(task?.params.taskConfig.name).toBe('Find the cause');
    // The same workspace config as the Project Agent's own task: the project's root checkout.
    expect(task?.params.workspaceConfig).toEqual({
      version: '2',
      git: { kind: 'none' },
      workspace: { kind: 'repository-instance', workspaceId: 'ws-root' },
    });
    expect(task?.params.workspaceConfig).toEqual(
      host.tasks.get(agent.taskId)?.params.workspaceConfig
    );
    expect(startedFor(worker?.conversationId ?? '')?.cwd).toBe('/work/ws-root');

    // The worker's chat is the one conversation of its own task; the agent's task keeps one.
    expect(conversationsOf(result.taskId).map((conversation) => conversation.id)).toEqual([
      worker?.conversationId,
    ]);
    expect(conversationsOf(agent.taskId).map((conversation) => conversation.id)).toEqual([
      agent.conversationId,
    ]);
  });

  it('gives a custom worker its own task in the project root too', async () => {
    const result = await spawn({ role: 'custom', title: 'Write the notes' });
    expect(getWorker(host.store.db, result.workerId)).toMatchObject({
      ownsTask: true,
    });
    expect(host.tasks.get(result.taskId)?.workspaceId).toBe('ws-root');
    expect(conversationsOf(agent.taskId)).toHaveLength(1);
  });

  it('gives a reviewer its own task on the worktree of the implementer it reviews', async () => {
    const implementer = await spawn({ role: 'implementer' });
    const worktree = host.tasks.get(implementer.taskId)?.workspaceId;

    const reviewer = await spawn({
      role: 'reviewer',
      title: 'Review the fix',
      brief: 'Review it.',
      targetWorkerId: implementer.workerId,
    });
    const reviewWorker = getWorker(host.store.db, reviewer.workerId);
    expect(reviewWorker).toMatchObject({
      ownsTask: true,
      taskId: reviewer.taskId,
      targetWorkerId: implementer.workerId,
    });
    expect(reviewer.taskId).not.toBe(implementer.taskId);
    expect(reviewer.taskId).not.toBe(agent.taskId);
    expect(reviewer.branch).toBeNull();

    const task = host.tasks.get(reviewer.taskId);
    expect(task?.type).toBe('agent-worker');
    // Attached to the existing worktree: no second worktree, no new branch.
    expect(task?.params.workspaceConfig).toEqual({
      version: '2',
      git: { kind: 'none' },
      workspace: { kind: 'repository-instance', workspaceId: worktree },
    });
    expect(startedFor(reviewWorker?.conversationId ?? '')?.cwd).toBe(`/work/${worktree}`);
    expect(conversationsOf(implementer.taskId)).toHaveLength(1);

    const prompt = startedFor(reviewWorker?.conversationId ?? '')?.initialQueue?.[0]?.text ?? '';
    expect(prompt).toContain('against the base ref: origin/main');
    // The goal the reviewer judges against is the implementer's brief.
    expect(prompt).toContain(BASE.brief);
  });

  it('runs a reviewer on the other provider unless the project turned that off', async () => {
    const implementer = await spawn({ role: 'implementer' });
    const review = {
      role: 'reviewer',
      title: 'Review',
      targetWorkerId: implementer.workerId,
    };

    const crossed = await callToolOk<SpawnResult & { note?: string }>(
      host,
      agent.conversationId,
      'spawn_worker',
      { ...BASE, ...review }
    );
    expect(getWorker(host.store.db, crossed.workerId)?.provider).toBe('codex');
    expect(crossed.note).toContain('runs on codex');

    const named = await spawn({ ...review, provider: 'claude' });
    expect(getWorker(host.store.db, named.workerId)?.provider).toBe('claude');

    const settings = host.service.getSettings('p1');
    host.service.updateSettings({
      projectId: 'p1',
      settings: { ...settings, crossProviderReviews: false },
    });
    const same = await spawn(review);
    expect(getWorker(host.store.db, same.workerId)?.provider).toBe('claude');
  });

  it('falls back to the implementer provider when the other one cannot start, and says so', async () => {
    const implementer = await spawn({ role: 'implementer' });
    host.acp.onStart = (conversationId) => {
      if (host.conversations.get(conversationId)?.provider === 'codex') {
        throw new Error('codex is not installed');
      }
    };
    const result = await callToolOk<SpawnResult & { note?: string }>(
      host,
      agent.conversationId,
      'spawn_worker',
      {
        ...BASE,
        role: 'reviewer',
        title: 'Review',
        targetWorkerId: implementer.workerId,
      }
    );
    expect(getWorker(host.store.db, result.workerId)?.provider).toBe('claude');
    expect(result.note).toContain('codex could not start it');
    expect(result.note).toContain('codex is not installed');
    // The failed codex reviewer left nothing behind.
    expect(listWorkers(host.store.db, agent.id).filter((w) => w.role === 'reviewer')).toHaveLength(
      1
    );
  });

  it('refuses a read-only worker while the project has no root workspace', async () => {
    const project = host.projects.get('p1');
    if (!project) throw new Error('project setup failed');
    host.projects.set('p1', { ...project, repositoryWorkspaceId: null });
    const outcome = await callTool(host, agent.conversationId, 'spawn_worker', {
      ...BASE,
      role: 'investigator',
    });
    expect(outcome).toMatchObject({ ok: false, code: 'project-not-ready' });
    expect(listWorkers(host.store.db, agent.id)).toEqual([]);
  });

  it('rejects a reviewer without a usable target', async () => {
    const investigator = await spawn({ role: 'investigator' });
    const implementer = await spawn({ role: 'implementer' });
    const cases: Array<Record<string, unknown>> = [
      { role: 'reviewer' },
      { role: 'reviewer', targetWorkerId: 'no-such-worker' },
      { role: 'reviewer', targetWorkerId: investigator.workerId },
    ];
    for (const input of cases) {
      expect(
        await callTool(host, agent.conversationId, 'spawn_worker', {
          ...BASE,
          ...input,
        })
      ).toMatchObject({ ok: false, code: 'invalid-target' });
    }
    host.tasks.delete(implementer.taskId);
    expect(
      await callTool(host, agent.conversationId, 'spawn_worker', {
        ...BASE,
        role: 'reviewer',
        targetWorkerId: implementer.workerId,
      })
    ).toMatchObject({ ok: false, code: 'invalid-target' });
    expect(listWorkers(host.store.db, agent.id)).toHaveLength(2);
  });

  it('refuses the spawn that would exceed the concurrent worker limit', async () => {
    for (let index = 0; index < 4; index += 1) await spawn({ role: 'investigator' });
    const fifth = await callTool(host, agent.conversationId, 'spawn_worker', {
      ...BASE,
      role: 'investigator',
    });
    expect(fifth).toMatchObject({ ok: false, code: 'concurrency-limit' });
    expect(listWorkers(host.store.db, agent.id)).toHaveLength(4);
  });

  it('rejects an unknown or disabled rule id and creates nothing', async () => {
    const outcome = await callTool(host, agent.conversationId, 'spawn_worker', {
      ...BASE,
      role: 'investigator',
      ruleIds: ['no-such-rule'],
    });
    expect(outcome).toMatchObject({ ok: false, code: 'unknown-rule' });
    expect(listWorkers(host.store.db, agent.id)).toEqual([]);
  });

  it('maps the tier to the provider model and the autonomy to the permission mode', async () => {
    const claude = await spawn({ role: 'investigator' });
    const claudeStart = startedFor(getWorker(host.store.db, claude.workerId)?.conversationId ?? '');
    expect(claudeStart?.options).toEqual({ mode: 'auto', model: 'opus', effort: 'medium' });
    expect(claude.requestedModel).toBe('opus');

    const codex = await spawn({ role: 'investigator', provider: 'codex' });
    const codexStart = startedFor(getWorker(host.store.db, codex.workerId)?.conversationId ?? '');
    expect(codexStart?.providerId).toBe('codex');
    expect(codexStart?.options).toEqual({ mode: 'agent', reasoning_effort: 'high' });
    expect(codexStart?.options).not.toHaveProperty('model');
    expect(codex.requestedModel).toBeNull();

    const light = await spawn({ role: 'investigator', tier: 'light' });
    expect(light.requestedModel).toBe('sonnet');
  });

  it.each(['claude', 'codex', 'pi'])(
    'runs the workers of a %s Project Agent on its own provider',
    async (provider) => {
      const created = await orchestrator.createProjectAgent({
        projectId: 'p1',
        name: 'Lead',
        provider,
        mode: 'auto',
      });
      if (!created.success) throw new Error(created.error.message);
      const lead = created.data.conversationId;
      const started = await callToolOk<SpawnResult>(host, lead, 'spawn_worker', {
        ...BASE,
        role: 'investigator',
      });
      expect(getWorker(host.store.db, started.workerId)?.provider).toBe(provider);
      const named = await callToolOk<SpawnResult>(host, lead, 'spawn_worker', {
        ...BASE,
        role: 'investigator',
        provider: 'codex',
      });
      expect(getWorker(host.store.db, named.workerId)?.provider).toBe('codex');
    }
  );

  it('runs a worker on pi, and leaves its review to the provider of the Project Agent', async () => {
    const pi = await spawn({ role: 'implementer', provider: 'pi' });
    const piStart = startedFor(getWorker(host.store.db, pi.workerId)?.conversationId ?? '');
    expect(piStart?.providerId).toBe('pi');
    expect(piStart?.options).toEqual({ mode: 'full', thought_level: 'high' });

    const review = await spawn({ role: 'reviewer', targetWorkerId: pi.workerId });
    expect(getWorker(host.store.db, review.workerId)?.provider).toBe('claude');
  });

  it('starts no pi worker on a host whose workspace server cannot give it the tools', async () => {
    host.channel.providers = undefined;
    const outcome = await callTool(host, agent.conversationId, 'spawn_worker', {
      ...BASE,
      role: 'investigator',
      provider: 'pi',
    });
    expect(outcome).toMatchObject({ ok: false, code: 'host-unsupported' });
    expect(listWorkers(host.store.db, agent.id)).toEqual([]);
    await spawn({ role: 'investigator', provider: 'codex' });
  });

  it('rejects a provider the feature does not run on', async () => {
    const outcome = await callTool(host, agent.conversationId, 'spawn_worker', {
      ...BASE,
      role: 'investigator',
      provider: 'gemini',
    });
    expect(outcome).toMatchObject({ ok: false, code: 'unsupported-provider' });
    expect(listWorkers(host.store.db, agent.id)).toEqual([]);
  });

  it('keeps nothing of a worker whose session does not start', async () => {
    host.acp.failStart = 'claude: command not found';
    const tasksBefore = host.tasks.size;
    const outcome = await callTool(host, agent.conversationId, 'spawn_worker', {
      ...BASE,
      role: 'implementer',
    });
    expect(outcome).toMatchObject({
      ok: false,
      code: 'spawn-failed',
      message: expect.stringContaining('claude: command not found'),
    });
    // It never ran: no worker is listed and the task made for it is gone again.
    expect(listWorkers(host.store.db, agent.id)).toEqual([]);
    expect(host.tasks.size).toBe(tasksBefore);
  });

  it('keeps nothing of a worker whose task could not be created', async () => {
    host.state.failTaskCreate = 'The worktree could not be created.';
    const outcome = await callTool(host, agent.conversationId, 'spawn_worker', {
      ...BASE,
      role: 'implementer',
    });
    expect(outcome).toMatchObject({
      ok: false,
      code: 'spawn-failed',
      message: expect.stringContaining('The worktree could not be created.'),
    });
    expect(listWorkers(host.store.db, agent.id)).toEqual([]);
  });

  it('is a spawning worker while its session is starting', async () => {
    let seen: string | undefined;
    host.acp.onStart = () => {
      seen = listWorkers(host.store.db, agent.id)[0]?.status;
    };
    await spawn({ role: 'investigator' });
    expect(seen).toBe('spawning');
  });

  it('gives two workers spawned in the same millisecond distinct branches', async () => {
    const first = await spawn({ role: 'implementer' });
    const second = await spawn({ role: 'implementer' });
    expect(first.branch).not.toBe(second.branch);
    expect(first.taskId).not.toBe(second.taskId);
  });

  it('starts an implementer from the branch the Project Agent names, and rejects an option', async () => {
    const result = await spawn({ role: 'implementer', baseRef: 'release/2.0' });
    expect(host.tasks.get(result.taskId)?.params.workspaceConfig.git).toMatchObject({
      fromBranch: { type: 'local', branch: 'release/2.0' },
    });
    const outcome = await callTool(host, agent.conversationId, 'spawn_worker', {
      ...BASE,
      role: 'implementer',
      baseRef: '--upload-pack=evil',
    });
    expect(outcome).toMatchObject({ ok: false, code: 'invalid-base-ref' });
  });

  it('is not offered to a worker', async () => {
    const worker = getWorker(host.store.db, (await spawn({ role: 'investigator' })).workerId);
    const outcome = await callTool(host, worker?.conversationId ?? '', 'spawn_worker', {
      ...BASE,
      role: 'investigator',
    });
    expect(outcome).toMatchObject({ ok: false, code: 'not-allowed' });
  });
});

describe('spawn_worker in a directory project that is not a git repository', () => {
  let host: FakeHost;
  let orchestrator: ProjectAgentOrchestrator;
  let agent: ProjectAgent;

  beforeEach(async () => {
    // No repository: there is no default branch to start a worktree from.
    host = createFakeHost({ project: { baseRef: null } });
    orchestrator = new ProjectAgentOrchestrator(host.deps);
    orchestrator.start();
    await orchestrator.attachHost(LOCAL_HOST_REF);
    const created = await orchestrator.createProjectAgent({
      projectId: 'p1',
      name: 'Notes keeper',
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

  it('gives an investigator its own task in the project directory', async () => {
    const result = await callToolOk<SpawnResult>(host, agent.conversationId, 'spawn_worker', {
      ...BASE,
      role: 'investigator',
    });

    expect(result.taskId).not.toBe(agent.taskId);
    expect(getWorker(host.store.db, result.workerId)).toMatchObject({
      ownsTask: true,
      taskId: result.taskId,
      status: 'running',
    });
    expect(host.tasks.get(result.taskId)).toMatchObject({
      type: 'agent-worker',
      workspaceId: 'ws-root',
      provisioned: true,
    });
    expect(host.tasks.get(result.taskId)?.params.workspaceConfig).toEqual({
      version: '2',
      git: { kind: 'none' },
      workspace: { kind: 'repository-instance', workspaceId: 'ws-root' },
    });
    const onAgentTask = [...host.conversations.values()].filter(
      (conversation) => conversation.taskId === agent.taskId
    );
    expect(onAgentTask.map((conversation) => conversation.id)).toEqual([agent.conversationId]);
  });

  it('still refuses an implementer, which needs a branch to start from', async () => {
    const outcome = await callTool(host, agent.conversationId, 'spawn_worker', {
      ...BASE,
      role: 'implementer',
    });
    expect(outcome).toMatchObject({ ok: false, code: 'no-base-branch' });
  });
});
