import { LOCAL_HOST_REF } from '@emdash/core/primitives/host/api';
import type { UsageWindow } from '@emdash/core/primitives/provider-usage/api';
import { kindSchema } from '@emdash/core/runtimes/agent-channel/api';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  workKindSchema,
  type ProjectAgent,
  type RouteEntry,
  type WorkKind,
} from '@core/primitives/project-agent/api/types';
import { getWorker, listWorkers } from '../repo/workers-repo';
import { readyUsage } from './fake-usage';
import { ProjectAgentOrchestrator } from './orchestrator';
import { callTool, callToolOk, createFakeHost, type FakeHost } from './test-support';

type Spawned = {
  workerId: string;
  requestedModel: string | null;
  note?: string;
};

const BASE = {
  title: 'Fix retry logic',
  brief: 'Make the retry loop stop after three attempts.',
  tier: 'standard',
  tierReason: 'Ordinary work.',
  ruleIds: [] as string[],
};

const HOUR = 3_600_000;

describe('spawn_worker routing', () => {
  it("the kinds match the tool's", () => {
    expect(workKindSchema.options).toEqual(kindSchema.options);
  });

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
    callToolOk<Spawned>(host, agent.conversationId, 'spawn_worker', { ...BASE, ...input });
  const attempt = (input: Record<string, unknown>) =>
    callTool(host, agent.conversationId, 'spawn_worker', { ...BASE, ...input });
  const worker = (id: string) => getWorker(host.store.db, id);
  const providerOf = (id: string) => worker(id)?.provider;
  const startedFor = (id: string) =>
    host.acp.started.find((entry) => entry.conversationId === worker(id)?.conversationId);
  const full = (id: string, label: string): UsageWindow => ({
    id,
    label,
    usedPercent: 100,
    resetsAt: host.now() + HOUR,
  });
  const failStartsOn = (provider: string, message = `${provider} is not installed`) => {
    host.acp.onStart = (conversationId) => {
      if (host.conversations.get(conversationId)?.provider === provider) throw new Error(message);
    };
  };
  const rank = (kind: WorkKind, all: RouteEntry[], reviewSkipsWorkHarness = true) => {
    const settings = host.service.getSettings('p1');
    host.service.updateSettings({
      projectId: 'p1',
      settings: {
        ...settings,
        workerRouting: {
          reviewSkipsWorkHarness,
          kinds: { ...settings.workerRouting?.kinds, [kind]: { all } },
        },
      },
    });
  };

  it('a research worker starts on codex by default', async () => {
    const spawned = await spawn({ role: 'investigator' });
    expect(providerOf(spawned.workerId)).toBe('codex');
    expect(worker(spawned.workerId)?.kind).toBe('research');
    expect(spawned.note).toBeUndefined();
  });

  it('an implementation worker starts on claude by default', async () => {
    const spawned = await spawn({ role: 'implementer' });
    expect(providerOf(spawned.workerId)).toBe('claude');
    expect(worker(spawned.workerId)?.kind).toBe('implementation');
  });

  it('the kind wins over the role', async () => {
    const spawned = await spawn({ role: 'custom', kind: 'review' });
    expect(providerOf(spawned.workerId)).toBe('codex');
    expect(worker(spawned.workerId)?.kind).toBe('review');
  });

  it('a named provider skips the ranking', async () => {
    failStartsOn('pi');
    expect(await attempt({ role: 'investigator', provider: 'pi' })).toMatchObject({
      ok: false,
      code: 'spawn-failed',
    });
    expect(host.acp.started.map((entry) => entry.providerId)).not.toContain('codex');
  });

  it('an exhausted harness is skipped and the note says why', async () => {
    const resetsAt = host.now() + HOUR;
    host.usage.set([readyUsage('claude', host.now(), [full('five_hour', '5-hour')])]);
    const spawned = await spawn({ role: 'implementer' });
    expect(providerOf(spawned.workerId)).toBe('codex');
    expect(spawned.note).toContain('claude');
    expect(spawned.note).toContain('5-hour');
    expect(host.notifications).toHaveLength(1);
    expect(host.notifications[0]).toMatchObject({ kind: 'project-agent-usage' });
    expect(host.notifications[0]?.dedupeKey).toMatch(new RegExp(`:claude:five_hour:${resetsAt}$`));
  });

  it('an entry that fails to start falls through', async () => {
    failStartsOn('codex');
    const spawned = await spawn({ role: 'investigator' });
    expect(providerOf(spawned.workerId)).toBe('claude');
    expect(spawned.note).toContain('codex is not installed');
    expect(listWorkers(host.store.db, agent.id)).toHaveLength(1);
  });

  it('a host that cannot run a harness falls through', async () => {
    host.channel.providers = ['claude', 'codex'];
    rank('research', [{ provider: 'pi' }, { provider: 'claude' }]);
    const spawned = await spawn({ role: 'investigator' });
    expect(providerOf(spawned.workerId)).toBe('claude');
    expect(spawned.note).toContain('pi');
  });

  it('errors that are not about the harness stop at once', async () => {
    const settings = host.service.getSettings('p1');
    host.service.updateSettings({
      projectId: 'p1',
      settings: { ...settings, maxConcurrentWorkers: 1 },
    });
    await spawn({ role: 'investigator' });
    const started = host.acp.started.length;
    expect(await attempt({ role: 'investigator' })).toMatchObject({
      ok: false,
      code: 'concurrency-limit',
    });
    expect(host.acp.started).toHaveLength(started);
  });

  it('a review skips the harness the work was done on', async () => {
    const implementer = await spawn({ role: 'implementer', provider: 'codex' });
    const review = await spawn({ role: 'reviewer', targetWorkerId: implementer.workerId });
    expect(providerOf(review.workerId)).toBe('claude');
  });

  it('a review runs on the work harness only when nothing else is usable', async () => {
    const implementer = await spawn({ role: 'implementer', provider: 'codex' });
    rank('review', [{ provider: 'codex' }, { provider: 'claude' }]);
    host.usage.set([readyUsage('claude', host.now(), [full('seven_day', 'Weekly')])]);
    const review = await spawn({ role: 'reviewer', targetWorkerId: implementer.workerId });
    expect(providerOf(review.workerId)).toBe('codex');
    expect(review.note).toContain('the harness the work was done on');
  });

  it('turning the skip off keeps the ranking order', async () => {
    const implementer = await spawn({ role: 'implementer', provider: 'codex' });
    rank('review', [{ provider: 'codex' }, { provider: 'claude' }], false);
    const review = await spawn({ role: 'reviewer', targetWorkerId: implementer.workerId });
    expect(providerOf(review.workerId)).toBe('codex');
  });

  it('a review without a target says so', async () => {
    const review = await spawn({ role: 'custom', kind: 'review' });
    expect(review.note).toContain('was not skipped');
  });

  it('an entry model replaces the tier model', async () => {
    rank('implementation', [{ provider: 'claude', model: 'fable' }]);
    const spawned = await spawn({ role: 'implementer' });
    expect(spawned.requestedModel).toBe('fable');
    expect(startedFor(spawned.workerId)?.options).toMatchObject({ model: 'fable' });
  });

  it("latest:sol picks the host's newest Sol", async () => {
    host.models.set('codex', ['gpt-6.3-astra', 'gpt-6.2-sol']);
    const sol = await spawn({ role: 'investigator', tier: 'light' });
    expect(sol.requestedModel).toBe('gpt-6.2-sol');

    host.models.set('codex', []);
    const fallback = await spawn({ role: 'investigator', tier: 'light', title: 'Another' });
    expect(fallback.requestedModel).toBeNull();
    expect(startedFor(fallback.workerId)?.options).not.toHaveProperty('model');
  });

  it('nothing usable fails with no-usable-harness and tells the user', async () => {
    rank('research', [{ provider: 'codex' }, { provider: 'claude' }]);
    host.usage.set([
      readyUsage('codex', host.now(), [full('codex:secondary', 'Weekly')]),
      readyUsage('claude', host.now(), [full('five_hour', '5-hour')]),
    ]);
    const outcome = await attempt({ role: 'investigator' });
    expect(outcome).toMatchObject({ ok: false, code: 'no-usable-harness' });
    expect(JSON.stringify(outcome)).toContain('codex');
    expect(JSON.stringify(outcome)).toContain('claude');
    expect(host.notifications.map((n) => n.title)).toContain('No harness could start a worker');
    expect(listWorkers(host.store.db, agent.id)).toEqual([]);
  });

  it.each([
    ['missing-cli', 'codex is not installed on this host'],
    ['signed-out', 'codex is signed out on this host'],
  ] as const)('a %s harness is skipped without a start', async (status, reason) => {
    host.usage.set([readyUsage('codex', host.now(), [], { status })]);
    const tasksBefore = host.tasks.size;
    const spawned = await spawn({ role: 'investigator' });
    expect(providerOf(spawned.workerId)).toBe('claude');
    expect(spawned.note).toContain(reason);
    // Only the claude worker's task was made: codex was never tried.
    expect(host.tasks.size).toBe(tasksBefore + 1);
    expect(host.acp.started.map((entry) => entry.providerId)).not.toContain('codex');
  });

  it('a review with every entry on the exhausted work harness fails, one notice per limit', async () => {
    const work = await spawn({ role: 'implementer' });
    expect(providerOf(work.workerId)).toBe('claude');
    rank('review', [{ provider: 'claude' }, { provider: 'claude', model: 'sonnet' }]);
    host.usage.set([readyUsage('claude', host.now(), [full('five_hour', '5-hour')])]);
    const outcome = await attempt({ role: 'reviewer', targetWorkerId: work.workerId });
    expect(outcome).toMatchObject({ ok: false, code: 'no-usable-harness' });
    expect(JSON.stringify(outcome)).toContain('claude is out of usage (5-hour');
    const notices = host.notifications.filter((n) => n.dedupeKey !== undefined);
    expect(new Set(notices.map((n) => n.dedupeKey)).size).toBe(1);
    expect(host.notifications.map((n) => n.title)).toContain('No harness could start a worker');
  });
});
