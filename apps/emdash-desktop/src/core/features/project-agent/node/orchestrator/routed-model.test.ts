import { ok } from '@emdash/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RouteEntry, Worker, WorkKind } from '@core/primitives/project-agent/api/types';
import type { ChannelLink } from './channel-link';
import { readyUsage } from './fake-usage';
import type { TeamRuntime } from './ports';
import { routedModel } from './routed-model';
import { createFakeHost, TEST_PROJECT, type FakeHost } from './test-support';

const WORKER = {
  id: 'w1',
  projectId: 'p1',
  title: 'Fix the retry',
  role: 'implementer',
  provider: 'claude',
  tier: 'standard',
  requestedModel: 'opus',
  effectiveModel: null,
  kind: 'implementation',
} as unknown as Worker;

describe('routedModel', () => {
  let host: FakeHost;
  let runtime: TeamRuntime;

  beforeEach(() => {
    host = createFakeHost();
    runtime = {
      deps: host.deps,
      access: async () =>
        ok({ project: TEST_PROJECT, client: host.client(), link: {} as ChannelLink }),
    };
  });

  afterEach(() => host.dispose());

  const rank = (kind: WorkKind, all: RouteEntry[]) => {
    const settings = host.service.getSettings('p1');
    host.service.updateSettings({
      projectId: 'p1',
      settings: {
        ...settings,
        workerRouting: { reviewSkipsWorkHarness: true, kinds: { [kind]: { all } } },
      },
    });
  };
  const fableWeekly = () =>
    host.usage.set([
      readyUsage('claude', host.now(), [
        { id: 'model:fable', label: 'Weekly · Fable', usedPercent: 100, resetsAt: host.now() + 1 },
      ]),
    ]);

  it("uses the first ranked entry on the worker's harness", async () => {
    rank('implementation', [
      { provider: 'codex' },
      { provider: 'claude', model: 'fable' },
      { provider: 'claude', model: 'opus' },
    ]);
    expect(await routedModel(runtime, WORKER, 'max')).toEqual({ model: 'fable' });
  });

  it('skips an exhausted model for the next on the same harness', async () => {
    rank('implementation', [
      { provider: 'claude', model: 'fable' },
      { provider: 'claude', model: 'opus' },
    ]);
    fableWeekly();
    expect(await routedModel(runtime, WORKER, 'max')).toEqual({ model: 'opus' });
  });

  it('keeps the current model when every ranked model is out', async () => {
    rank('implementation', [{ provider: 'claude', model: 'fable' }]);
    fableWeekly();
    const routed = await routedModel(runtime, WORKER, 'max');
    expect(routed.model).toBe('opus');
    expect(routed.warning).toContain('Fix the retry');
    expect(routed.warning).toContain('out of usage');
  });

  it('falls back to the tier table when the ranking has no entry for the harness', async () => {
    rank('implementation', [{ provider: 'codex' }]);
    expect(await routedModel(runtime, WORKER, 'max')).toEqual({ model: 'fable' });
  });

  it('derives the kind from the role for old workers', async () => {
    rank('review', [{ provider: 'claude', model: 'sonnet' }]);
    const old = { ...WORKER, role: 'reviewer', kind: undefined } as unknown as Worker;
    expect(await routedModel(runtime, old, 'standard')).toEqual({ model: 'sonnet' });
  });
});
