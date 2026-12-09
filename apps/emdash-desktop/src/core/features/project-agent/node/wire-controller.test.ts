import { err, ok } from '@emdash/shared';
import { pokeChannel } from '@emdash/wire/state';
import { createTestWire } from '@emdash/wire/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectAgentError } from '@core/primitives/project-agent/api/errors';
import { DEFAULT_SETTINGS } from '@core/primitives/project-agent/api/tiers';
import type { RuleProposal } from '@core/primitives/project-agent/api/types';
import { projectAgentContract, type TeamView } from '../api/contract';
import type { ProjectAgentService, TeamPoke } from '../api/node/project-agent-service';
import {
  agentFixture,
  findingFixture,
  messageFixture,
  ruleFixture,
  workerFixture,
} from './store/test-support';
import { createProjectAgentWireController } from './wire-controller';

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

function failure(type: ProjectAgentError['type']) {
  return err<ProjectAgentError>({ type, message: `${type} message` });
}

function emptyView(patch: Partial<TeamView> = {}): TeamView {
  return {
    hostSupport: 'unknown',
    agents: [],
    pendingProposals: [],
    warnings: [],
    ...patch,
  };
}

function createFakeService() {
  const teamPokes = pokeChannel<TeamPoke>('test:project-agent-team');
  const views = new Map<string, TeamView>();
  const fake = {
    teamPokes,
    listRules: vi.fn((_projectId: string) => [ruleFixture()]),
    createRule: vi.fn(() => ok(ruleFixture({ id: 'created' }))),
    updateRule: vi.fn(() => ok(ruleFixture({ revision: 2 }))),
    deleteRule: vi.fn(() => ok<void>()),
    reorderRules: vi.fn(() => ok<void>()),
    resolveProposal: vi.fn(() => ok<void>()),
    getSettings: vi.fn((_projectId: string) => DEFAULT_SETTINGS),
    updateSettings: vi.fn(() => ok(DEFAULT_SETTINGS)),
    createProjectAgent: vi.fn(async () => ok(agentFixture())),
    stopWorker: vi.fn(async () => ok<void>()),
    listFindings: vi.fn((_workerId: string) => [findingFixture()]),
    listMessages: vi.fn((_projectAgentId: string, _limit: number) => [messageFixture()]),
    teamView: vi.fn((projectId: string) => views.get(projectId) ?? emptyView()),
  };
  return { fake, views, teamPokes };
}

function setup() {
  const { fake, views, teamPokes } = createFakeService();
  const owner = createProjectAgentWireController({
    service: fake as unknown as ProjectAgentService,
  });
  const wire = createTestWire(projectAgentContract, owner.impl);
  cleanups.push(async () => {
    await wire.dispose();
    await owner.dispose();
  });
  return { fake, views, teamPokes, client: wire.client };
}

async function waitFor(check: () => Promise<boolean> | boolean): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('condition not reached');
}

describe('createProjectAgentWireController', () => {
  it('delegates every rule, proposal and settings procedure with its input', async () => {
    const { fake, client } = setup();
    const draft = {
      projectId: 'p1',
      title: 'T',
      body: 'B',
      category: 'general' as const,
      appliesToRoles: ['reviewer' as const],
      appliesWhen: null,
    };

    await expect(client.listRules({ projectId: 'p1' })).resolves.toEqual([ruleFixture()]);
    expect(fake.listRules).toHaveBeenCalledWith('p1');

    await expect(client.createRule(draft)).resolves.toEqual(ok(ruleFixture({ id: 'created' })));
    expect(fake.createRule).toHaveBeenCalledWith(draft);

    const update = { id: 'r1', revision: 1, patch: { enabled: false } };
    await expect(client.updateRule(update)).resolves.toEqual(ok(ruleFixture({ revision: 2 })));
    expect(fake.updateRule).toHaveBeenCalledWith(update);

    await expect(client.deleteRule({ id: 'r1', revision: 2 })).resolves.toMatchObject({
      success: true,
    });
    expect(fake.deleteRule).toHaveBeenCalledWith({ id: 'r1', revision: 2 });

    const order = { projectId: 'p1', orderedIds: ['b', 'a'] };
    await expect(client.reorderRules(order)).resolves.toMatchObject({
      success: true,
    });
    expect(fake.reorderRules).toHaveBeenCalledWith(order);

    const decision = { proposalId: 'prop1', decision: 'accept' as const };
    await expect(client.resolveProposal(decision)).resolves.toMatchObject({
      success: true,
    });
    expect(fake.resolveProposal).toHaveBeenCalledWith(decision);

    await expect(client.getSettings({ projectId: 'p1' })).resolves.toEqual(DEFAULT_SETTINGS);
    expect(fake.getSettings).toHaveBeenCalledWith('p1');

    const settings = { projectId: 'p1', settings: DEFAULT_SETTINGS };
    await expect(client.updateSettings(settings)).resolves.toEqual(ok(DEFAULT_SETTINGS));
    expect(fake.updateSettings).toHaveBeenCalledWith(settings);
  });

  it('delegates the agent, worker, findings and message procedures', async () => {
    const { fake, client } = setup();
    const create = {
      projectId: 'p1',
      name: 'Release manager',
      provider: 'claude',
      mode: 'auto',
    };

    await expect(client.createProjectAgent(create)).resolves.toEqual(ok(agentFixture()));
    expect(fake.createProjectAgent).toHaveBeenCalledWith(create);

    await expect(client.stopWorker({ workerId: 'w1' })).resolves.toMatchObject({
      success: true,
    });
    expect(fake.stopWorker).toHaveBeenCalledWith({ workerId: 'w1' });

    await expect(client.listFindings({ workerId: 'w1' })).resolves.toEqual([findingFixture()]);
    expect(fake.listFindings).toHaveBeenCalledWith('w1');

    await expect(client.listMessages({ projectAgentId: 'pa1', limit: 50 })).resolves.toEqual([
      messageFixture(),
    ]);
    expect(fake.listMessages).toHaveBeenCalledWith('pa1', 50);
  });

  it('passes every typed error through unchanged', async () => {
    const { fake, client } = setup();
    fake.createRule.mockReturnValueOnce(failure('invalid') as never);
    fake.updateRule.mockReturnValueOnce(failure('stale-revision') as never);
    fake.deleteRule.mockReturnValueOnce(failure('not-found') as never);
    fake.reorderRules.mockReturnValueOnce(failure('invalid') as never);
    fake.resolveProposal.mockReturnValueOnce(failure('already-resolved') as never);
    fake.updateSettings.mockReturnValueOnce(failure('invalid') as never);
    fake.createProjectAgent.mockResolvedValueOnce(failure('host-unsupported') as never);
    fake.stopWorker.mockResolvedValueOnce(failure('host-offline') as never);

    const draft = {
      projectId: 'p1',
      title: 'T',
      body: 'B',
      category: 'general' as const,
      appliesToRoles: [],
      appliesWhen: null,
    };
    await expect(client.createRule(draft)).resolves.toEqual(failure('invalid'));
    await expect(client.updateRule({ id: 'r1', revision: 1, patch: {} })).resolves.toEqual(
      failure('stale-revision')
    );
    await expect(client.deleteRule({ id: 'r1', revision: 1 })).resolves.toEqual(
      failure('not-found')
    );
    await expect(client.reorderRules({ projectId: 'p1', orderedIds: [] })).resolves.toEqual(
      failure('invalid')
    );
    await expect(client.resolveProposal({ proposalId: 'x', decision: 'reject' })).resolves.toEqual(
      failure('already-resolved')
    );
    await expect(
      client.updateSettings({ projectId: 'p1', settings: DEFAULT_SETTINGS })
    ).resolves.toEqual(failure('invalid'));
    await expect(
      client.createProjectAgent({
        projectId: 'p1',
        name: 'n',
        provider: 'claude',
        mode: 'auto',
      })
    ).resolves.toEqual(failure('host-unsupported'));
    await expect(client.stopWorker({ workerId: 'w1' })).resolves.toEqual(failure('host-offline'));
  });

  it('answers disabled when the service has no orchestrator yet', async () => {
    const { fake, client } = setup();
    fake.createProjectAgent.mockResolvedValueOnce(failure('disabled') as never);
    const result = await client.createProjectAgent({
      projectId: 'p1',
      name: 'n',
      provider: 'claude',
      mode: 'auto',
    });
    expect(result).toEqual(failure('disabled'));
  });

  it('rejects input the contract does not allow before it reaches the service', async () => {
    const { fake, client } = setup();
    await expect(
      client.updateSettings({
        projectId: 'p1',
        settings: { ...DEFAULT_SETTINGS, maxConcurrentWorkers: 99 },
      })
    ).rejects.toThrow();
    await expect(
      client.resolveProposal({ proposalId: 'x', decision: 'maybe' as never })
    ).rejects.toThrow();
    await expect(
      client.createProjectAgent({
        projectId: 'p1',
        name: '  ',
        provider: 'claude',
        mode: 'auto',
      })
    ).rejects.toThrow();
    expect(fake.updateSettings).not.toHaveBeenCalled();
    expect(fake.resolveProposal).not.toHaveBeenCalled();
    expect(fake.createProjectAgent).not.toHaveBeenCalled();
  });

  it('serves the team view per project and refreshes it when that project is poked', async () => {
    const { views, teamPokes, client } = setup();
    const proposal: RuleProposal = {
      id: 'prop1',
      projectId: 'p1',
      projectAgentId: 'pa1',
      kind: 'add',
      ruleId: null,
      baseRevision: null,
      payload: { title: 'T', body: 'B' },
      rationale: 'r',
      status: 'pending',
      createdAt: 1,
      resolvedAt: null,
    };
    views.set(
      'p1',
      emptyView({
        hostSupport: 'supported',
        agents: [
          {
            ...agentFixture(),
            rollup: 'working',
            plan: [],
            toolCalls: [],
            inbox: [],
            reports: [],
            workers: [workerFixture()],
          },
        ],
      })
    );
    const state = client.team.state({ projectId: 'p1' }, 'value');
    const other = client.team.state({ projectId: 'p2' }, 'value');

    await expect(state.snapshot()).resolves.toMatchObject({
      data: {
        hostSupport: 'supported',
        agents: [{ id: 'pa1', rollup: 'working', workers: [{ id: 'w1' }] }],
        pendingProposals: [],
      },
    });
    await expect(other.snapshot()).resolves.toMatchObject({
      data: emptyView(),
    });

    views.set('p1', emptyView({ hostSupport: 'supported', pendingProposals: [proposal] }));
    teamPokes.poke({ projectId: 'p1' });

    await waitFor(async () => (await state.snapshot()).data.pendingProposals.length === 1);
    await expect(state.snapshot()).resolves.toMatchObject({
      data: { agents: [], pendingProposals: [{ id: 'prop1' }] },
    });
  });
});
