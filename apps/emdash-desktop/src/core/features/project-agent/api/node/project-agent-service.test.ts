import { err, ok } from '@emdash/shared';
import { noopLogger } from '@emdash/shared/logger';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SEED_RULES } from '@core/primitives/project-agent/api/rules';
import { DEFAULT_SETTINGS } from '@core/primitives/project-agent/api/tiers';
import type { ProjectAgentSettings, Worker } from '@core/primitives/project-agent/api/types';
import { getAgent, insertAgent } from '../../node/repo/agents-repo';
import { insertFinding } from '../../node/repo/findings-repo';
import { insertMessage } from '../../node/repo/messages-repo';
import { setPlan, updatePlanItem } from '../../node/repo/plan-repo';
import { getProposal } from '../../node/repo/rules-repo';
import { getWorker, insertWorker } from '../../node/repo/workers-repo';
import {
  agentFixture,
  findingFixture,
  messageFixture,
  openTempProjectAgentStore,
  workerFixture,
  type TempProjectAgentStore,
} from '../../node/store/test-support';
import { teamViewSchema } from '../contract';
import { ProjectAgentService } from './project-agent-service';

let store: TempProjectAgentStore;
let service: ProjectAgentService;
let clock: number;

beforeEach(() => {
  store = openTempProjectAgentStore();
  let nextId = 0;
  clock = 10_000;
  service = new ProjectAgentService({
    db: store.db,
    newId: () => `id-${++nextId}`,
    now: () => clock,
    logger: noopLogger,
  });
});

afterEach(() => {
  store.cleanup();
});

function draft(title = 'A rule') {
  return {
    projectId: 'p1',
    title,
    body: `${title} body`,
    category: 'general' as const,
    appliesToRoles: ['implementer' as const],
    appliesWhen: null,
  };
}

function unwrap<T>(result: { success: true; data: T } | { success: false; error: unknown }): T {
  if (!result.success) throw new Error(`expected success, got ${JSON.stringify(result.error)}`);
  return result.data;
}

function errorType(result: { success: boolean; error?: { type: string } }): string | undefined {
  return result.success ? undefined : result.error?.type;
}

/** Pokes of the team live model, by project. */
function recordPokes(projectId: string): { count: number } {
  const seen = { count: 0 };
  service.teamPokes
    .subscription((poke) => poke.projectId === projectId)
    .subscribe(() => {
      seen.count += 1;
    });
  return seen;
}

describe('rules', () => {
  it('seeds a project on the first listRules call and only then', () => {
    expect(service.listRules('p1').map((r) => r.title)).toEqual(SEED_RULES.map((r) => r.title));
    expect(service.listRules('p1')).toHaveLength(3);
    for (const rule of service.listRules('p1')) {
      unwrap(service.deleteRule({ id: rule.id, revision: rule.revision }));
    }
    expect(service.listRules('p1')).toEqual([]);
  });

  it('keeps each project its own rule set', () => {
    const [first] = service.listRules('p1');
    unwrap(service.updateRule({ id: first.id, revision: first.revision, patch: { title: 'X' } }));
    expect(service.listRules('p2').map((r) => r.title)).toEqual(SEED_RULES.map((r) => r.title));
  });

  it('creates a user rule at the end of the list', () => {
    service.listRules('p1');
    const rule = unwrap(service.createRule(draft('Mine')));
    expect(rule).toMatchObject({
      projectId: 'p1',
      title: 'Mine',
      body: 'Mine body',
      enabled: true,
      origin: 'user',
      revision: 1,
      position: 3,
    });
    expect(service.listRules('p1').at(-1)).toEqual(rule);
  });

  it('rejects a rule without a title or body as invalid', () => {
    expect(errorType(service.createRule({ ...draft(), title: '   ' }))).toBe('invalid');
    expect(errorType(service.createRule({ ...draft(), body: '' }))).toBe('invalid');
    expect(errorType(service.createRule({ ...draft(), projectId: '' }))).toBe('invalid');
  });

  it('updates a rule at the current revision and reports a stale or missing one', () => {
    const rule = unwrap(service.createRule(draft()));
    const updated = unwrap(
      service.updateRule({ id: rule.id, revision: 1, patch: { enabled: false, title: 'New' } })
    );
    expect(updated).toMatchObject({ enabled: false, title: 'New', revision: 2, origin: 'user' });

    const stale = service.updateRule({ id: rule.id, revision: 1, patch: { title: 'Lost' } });
    expect(errorType(stale)).toBe('stale-revision');
    expect(service.listRules('p1').find((r) => r.id === rule.id)?.title).toBe('New');

    expect(errorType(service.updateRule({ id: 'nope', revision: 1, patch: {} }))).toBe('not-found');
    expect(errorType(service.updateRule({ id: rule.id, revision: 2, patch: { title: ' ' } }))).toBe(
      'invalid'
    );
  });

  it('deletes a rule at the current revision only', () => {
    const rule = unwrap(service.createRule(draft()));
    expect(errorType(service.deleteRule({ id: rule.id, revision: 9 }))).toBe('stale-revision');
    expect(service.deleteRule({ id: rule.id, revision: 1 }).success).toBe(true);
    expect(errorType(service.deleteRule({ id: rule.id, revision: 1 }))).toBe('not-found');
  });

  it('reorders only with exactly the ids of the project', () => {
    const ids = service.listRules('p1').map((r) => r.id);
    const reversed = [...ids].reverse();
    expect(service.reorderRules({ projectId: 'p1', orderedIds: reversed }).success).toBe(true);
    expect(service.listRules('p1').map((r) => r.id)).toEqual(reversed);
    expect(errorType(service.reorderRules({ projectId: 'p1', orderedIds: ids.slice(1) }))).toBe(
      'invalid'
    );
    expect(
      errorType(service.reorderRules({ projectId: 'p1', orderedIds: [...ids, 'other'] }))
    ).toBe('invalid');
    expect(
      errorType(service.reorderRules({ projectId: 'p1', orderedIds: [ids[0], ids[0], ids[1]] }))
    ).toBe('invalid');
    expect(service.listRules('p1').map((r) => r.id)).toEqual(reversed);
  });

  // Review Focus 4: a worker keeps the exact text it was handed.
  it('updateRule and deleteRule leave an existing worker snapshot unchanged', () => {
    const rule = unwrap(service.createRule(draft('Original')));
    const second = unwrap(service.createRule(draft('Second')));
    const handedOver: Worker['rules'] = [
      { id: rule.id, title: rule.title, body: rule.body, category: rule.category },
      { id: second.id, title: second.title, body: second.body, category: second.category },
    ];
    insertAgent(store.db, agentFixture());
    insertWorker(store.db, workerFixture({ rules: handedOver }));

    unwrap(
      service.updateRule({
        id: rule.id,
        revision: 1,
        patch: { title: 'Edited', body: 'Edited body' },
      })
    );
    unwrap(service.deleteRule({ id: second.id, revision: 1 }));

    expect(getWorker(store.db, 'w1')?.rules).toEqual(handedOver);
    expect(service.teamView('p1').agents[0].workers[0].rules).toEqual(handedOver);
  });
});

describe('proposals', () => {
  function propose(input: Partial<Parameters<ProjectAgentService['proposeRuleChange']>[0]> = {}) {
    return service.proposeRuleChange({
      projectId: 'p1',
      projectAgentId: 'pa1',
      kind: 'add',
      payload: { title: 'Proposed', body: 'Proposed body' },
      rationale: 'Workers keep forgetting.',
      ...input,
    });
  }

  it('stores a pending proposal, shows it in the team view and pokes the team', () => {
    const pokes = recordPokes('p1');
    const proposal = unwrap(propose());
    expect(proposal).toMatchObject({
      kind: 'add',
      status: 'pending',
      ruleId: null,
      baseRevision: null,
      createdAt: 10_000,
      resolvedAt: null,
    });
    expect(service.teamView('p1').pendingProposals).toEqual([proposal]);
    expect(pokes.count).toBe(1);
  });

  it('validates what each kind needs', () => {
    expect(errorType(propose({ payload: { title: 'No body' } }))).toBe('invalid');
    expect(errorType(propose({ rationale: '  ' }))).toBe('invalid');
    expect(errorType(propose({ kind: 'edit', payload: { body: 'x' } }))).toBe('invalid');
    expect(errorType(propose({ kind: 'edit', ruleId: 'nope', payload: { body: 'x' } }))).toBe(
      'not-found'
    );
    expect(errorType(propose({ kind: 'remove', ruleId: 'nope', payload: {} }))).toBe('not-found');
    const rule = unwrap(service.createRule(draft()));
    expect(errorType(propose({ kind: 'edit', ruleId: rule.id, payload: {} }))).toBe('invalid');
    const other = unwrap(service.createRule({ ...draft(), projectId: 'p2' }));
    expect(errorType(propose({ kind: 'edit', ruleId: other.id, payload: { body: 'x' } }))).toBe(
      'not-found'
    );
  });

  it('accepting an add proposal inserts a rule with origin agent', () => {
    service.listRules('p1');
    const proposal = unwrap(
      propose({ payload: { title: 'Proposed', body: 'Proposed body', category: 'pre-commit' } })
    );
    clock = 20_000;
    const pokes = recordPokes('p1');
    expect(service.resolveProposal({ proposalId: proposal.id, decision: 'accept' }).success).toBe(
      true
    );
    const added = service.listRules('p1').at(-1);
    expect(added).toMatchObject({
      title: 'Proposed',
      body: 'Proposed body',
      category: 'pre-commit',
      appliesToRoles: [],
      appliesWhen: null,
      enabled: true,
      origin: 'agent',
      revision: 1,
      position: 3,
    });
    expect(getProposal(store.db, proposal.id)).toMatchObject({
      status: 'accepted',
      resolvedAt: 20_000,
    });
    expect(service.teamView('p1').pendingProposals).toEqual([]);
    expect(pokes.count).toBe(1);
  });

  it('accepting an edit applies it with origin agent and bumps the revision', () => {
    const rule = unwrap(service.createRule(draft()));
    const proposal = unwrap(
      propose({ kind: 'edit', ruleId: rule.id, payload: { body: 'Better body' } })
    );
    expect(proposal.baseRevision).toBe(1);
    unwrap(service.resolveProposal({ proposalId: proposal.id, decision: 'accept' }));
    expect(service.listRules('p1').find((r) => r.id === rule.id)).toMatchObject({
      title: rule.title,
      body: 'Better body',
      origin: 'agent',
      revision: 2,
    });
  });

  it('accepting an edit whose target revision moved returns stale-revision and leaves the proposal pending', () => {
    const rule = unwrap(service.createRule(draft()));
    const proposal = unwrap(
      propose({ kind: 'edit', ruleId: rule.id, payload: { body: 'Agent body' } })
    );
    unwrap(service.updateRule({ id: rule.id, revision: 1, patch: { body: 'User body' } }));

    const result = service.resolveProposal({ proposalId: proposal.id, decision: 'accept' });

    expect(errorType(result)).toBe('stale-revision');
    expect(getProposal(store.db, proposal.id)?.status).toBe('pending');
    expect(service.teamView('p1').pendingProposals.map((p) => p.id)).toEqual([proposal.id]);
    expect(service.listRules('p1').find((r) => r.id === rule.id)).toMatchObject({
      body: 'User body',
      origin: 'user',
      revision: 2,
    });
  });

  it('accepting a remove deletes the rule, unless it changed or is already gone', () => {
    const kept = unwrap(service.createRule(draft('Kept')));
    const gone = unwrap(service.createRule(draft('Gone')));
    const moved = unwrap(service.createRule(draft('Moved')));
    const removeKept = unwrap(propose({ kind: 'remove', ruleId: kept.id, payload: {} }));
    const removeGone = unwrap(propose({ kind: 'remove', ruleId: gone.id, payload: {} }));
    const removeMoved = unwrap(propose({ kind: 'remove', ruleId: moved.id, payload: {} }));
    unwrap(service.deleteRule({ id: gone.id, revision: 1 }));
    unwrap(service.updateRule({ id: moved.id, revision: 1, patch: { enabled: false } }));

    unwrap(service.resolveProposal({ proposalId: removeKept.id, decision: 'accept' }));
    expect(service.listRules('p1').map((r) => r.id)).toEqual([moved.id]);
    expect(
      errorType(service.resolveProposal({ proposalId: removeGone.id, decision: 'accept' }))
    ).toBe('not-found');
    expect(
      errorType(service.resolveProposal({ proposalId: removeMoved.id, decision: 'accept' }))
    ).toBe('stale-revision');
    expect(getProposal(store.db, removeGone.id)?.status).toBe('pending');
    expect(getProposal(store.db, removeMoved.id)?.status).toBe('pending');
    unwrap(service.resolveProposal({ proposalId: removeGone.id, decision: 'reject' }));
  });

  it('rejecting changes no rule and is already-resolved on the second call', () => {
    const rule = unwrap(service.createRule(draft()));
    const proposal = unwrap(propose({ kind: 'edit', ruleId: rule.id, payload: { body: 'x' } }));
    unwrap(service.resolveProposal({ proposalId: proposal.id, decision: 'reject' }));
    expect(service.listRules('p1').find((r) => r.id === rule.id)).toEqual(rule);
    expect(
      errorType(service.resolveProposal({ proposalId: proposal.id, decision: 'reject' }))
    ).toBe('already-resolved');
    expect(
      errorType(service.resolveProposal({ proposalId: proposal.id, decision: 'accept' }))
    ).toBe('already-resolved');
    expect(service.listRules('p1').find((r) => r.id === rule.id)).toEqual(rule);
  });

  it('accepting twice applies the change once', () => {
    const proposal = unwrap(propose());
    unwrap(service.resolveProposal({ proposalId: proposal.id, decision: 'accept' }));
    expect(
      errorType(service.resolveProposal({ proposalId: proposal.id, decision: 'accept' }))
    ).toBe('already-resolved');
    expect(service.listRules('p1').filter((r) => r.title === 'Proposed')).toHaveLength(1);
  });

  it('reports an unknown proposal as not-found', () => {
    expect(errorType(service.resolveProposal({ proposalId: 'nope', decision: 'accept' }))).toBe(
      'not-found'
    );
  });
});

describe('settings', () => {
  it('returns the defaults, stores an update and rejects invalid settings', () => {
    expect(service.getSettings('p1')).toEqual(DEFAULT_SETTINGS);
    const next: ProjectAgentSettings = {
      ...DEFAULT_SETTINGS,
      autonomy: 'autonomous',
      maxConcurrentWorkers: 6,
      tierMap: { ...DEFAULT_SETTINGS.tierMap, codex: { standard: 'gpt-x' } },
    };
    expect(unwrap(service.updateSettings({ projectId: 'p1', settings: next }))).toEqual(next);
    expect(service.getSettings('p1')).toEqual(next);
    expect(
      errorType(
        service.updateSettings({ projectId: 'p1', settings: { ...next, maxConcurrentWorkers: 0 } })
      )
    ).toBe('invalid');
    expect(
      errorType(
        service.updateSettings({ projectId: 'p1', settings: { ...next, defaultProvider: '' } })
      )
    ).toBe('invalid');
    expect(service.getSettings('p1')).toEqual(next);
  });
});

describe('orchestrator seam', () => {
  const input = { projectId: 'p1', name: 'Release manager', provider: 'claude', mode: 'auto' };

  it('answers disabled until an orchestrator is plugged in', async () => {
    expect(errorType(await service.createProjectAgent(input))).toBe('disabled');
    expect(errorType(await service.stopWorker({ workerId: 'w1' }))).toBe('disabled');
  });

  it('delegates to the orchestrator once set, and each operation on its own', async () => {
    const createProjectAgent = vi.fn(async () => ok(agentFixture()));
    service.setOrchestrator({ createProjectAgent });
    expect(await service.createProjectAgent(input)).toEqual(ok(agentFixture()));
    expect(createProjectAgent).toHaveBeenCalledWith(input);
    expect(errorType(await service.stopWorker({ workerId: 'w1' }))).toBe('disabled');

    const stopWorker = vi.fn(async () =>
      err({ type: 'not-found' as const, message: 'No such worker' })
    );
    service.setOrchestrator({ createProjectAgent, stopWorker });
    expect(errorType(await service.stopWorker({ workerId: 'w1' }))).toBe('not-found');
    expect(stopWorker).toHaveBeenCalledWith({ workerId: 'w1' });

    service.setOrchestrator(null);
    expect(errorType(await service.createProjectAgent(input))).toBe('disabled');
  });
});

describe('team view', () => {
  it('lists agents with their workers in creation order and a rolled-up status', () => {
    insertAgent(store.db, agentFixture());
    insertAgent(store.db, agentFixture({ id: 'pa2', taskId: 'task-pa2', createdAt: 2_000 }));
    insertAgent(store.db, agentFixture({ id: 'other', taskId: 't-other', projectId: 'p2' }));
    insertWorker(store.db, workerFixture({ id: 'w2', createdAt: 20, status: 'running' }));
    insertWorker(store.db, workerFixture({ id: 'w1', createdAt: 10, status: 'awaiting-input' }));

    const view = service.teamView('p1');

    expect(view.hostSupport).toBe('unknown');
    expect(view.warnings).toEqual([]);
    expect(view.agents.map((a) => a.id)).toEqual(['pa1', 'pa2']);
    expect(view.agents[0].workers.map((w) => w.id)).toEqual(['w1', 'w2']);
    expect(view.agents[0].rollup).toBe('awaiting-input');
    expect(view.agents[1]).toMatchObject({ workers: [], rollup: null });
  });

  it('gives each agent its own plan, ordered by position', () => {
    insertAgent(store.db, agentFixture());
    insertAgent(store.db, agentFixture({ id: 'pa2', taskId: 'task-pa2', createdAt: 2_000 }));
    let next = 0;
    const options = { newId: () => `item-${(next += 1)}`, now: () => 5_000 };
    setPlan(store.db, 'pa1', [{ title: 'First' }, { title: 'Second', detail: 'More.' }], options);
    updatePlanItem(store.db, 'item-2', { position: 0, status: 'blocked', note: 'Waiting.' }, 6_000);

    const view = service.teamView('p1');

    expect(view.agents[0].plan).toEqual([
      {
        id: 'item-2',
        projectAgentId: 'pa1',
        title: 'Second',
        detail: 'More.',
        status: 'blocked',
        position: 0,
        workerIds: [],
        note: 'Waiting.',
        createdAt: 5_000,
        updatedAt: 6_000,
      },
      expect.objectContaining({ id: 'item-1', title: 'First', position: 1 }),
    ]);
    expect(view.agents[1].plan).toEqual([]);
    // The view is what the contract sends: it parses unchanged.
    expect(teamViewSchema.parse(view)).toEqual(view);
  });

  it("rolls the Project Agent's own status in", () => {
    insertAgent(store.db, agentFixture());
    insertWorker(store.db, workerFixture({ status: 'reported' }));
    expect(service.teamView('p1').agents[0].rollup).toBe('completed');
    const pokes = recordPokes('p1');
    service.setOwnStatus('pa1', 'working');
    expect(service.teamView('p1').agents[0].rollup).toBe('working');
    service.setOwnStatus('pa1', 'working');
    expect(pokes.count).toBe(1);
  });

  it('carries host support and warnings, poking the team only on a change', () => {
    const pokes = recordPokes('p1');
    const others = recordPokes('p2');
    service.setHostSupport('p1', 'needs-update');
    service.setHostSupport('p1', 'needs-update');
    service.addWarning('p1', 'Message budget reached');
    service.addWarning('p1', 'Message budget reached');
    service.addWarning('p1', 'Model mismatch');
    expect(service.teamView('p1')).toMatchObject({
      hostSupport: 'needs-update',
      warnings: ['Message budget reached', 'Model mismatch'],
    });
    expect(pokes.count).toBe(3);
    service.clearWarnings('p1');
    expect(service.teamView('p1').warnings).toEqual([]);
    expect(pokes.count).toBe(4);
    service.pokeTeam('p1');
    expect(pokes.count).toBe(5);
    expect(others.count).toBe(0);
    expect(service.teamView('p2').hostSupport).toBe('unknown');
  });

  it('keeps only the latest warnings', () => {
    for (let i = 0; i < 30; i++) service.addWarning('p1', `warning ${i}`);
    const { warnings } = service.teamView('p1');
    expect(warnings).toHaveLength(20);
    expect(warnings.at(-1)).toBe('warning 29');
  });
});

describe('reads and project deletion', () => {
  it('lists findings of a worker and the latest messages of a team', () => {
    insertFinding(store.db, findingFixture(), null);
    for (let i = 1; i <= 3; i++) insertMessage(store.db, messageFixture({ id: `m${i}` }));
    expect(service.listFindings('w1')).toEqual([findingFixture()]);
    expect(service.listMessages('pa1', 2).map((m) => m.id)).toEqual(['m2', 'm3']);
    expect(service.listMessages('pa1', 0)).toHaveLength(1);
    expect(service.listMessages('pa1', 10_000)).toHaveLength(3);
  });

  it('onProjectDeleted removes the project from the store and the view', () => {
    insertAgent(store.db, agentFixture());
    insertWorker(store.db, workerFixture());
    service.listRules('p1');
    service.setHostSupport('p1', 'supported');
    service.addWarning('p1', 'w');
    service.listRules('p2');
    const pokes = recordPokes('p1');

    service.onProjectDeleted('p1');

    expect(getAgent(store.db, 'pa1')).toBeNull();
    expect(getWorker(store.db, 'w1')).toBeNull();
    expect(service.teamView('p1')).toEqual({
      hostSupport: 'unknown',
      agents: [],
      pendingProposals: [],
      warnings: [],
    });
    expect(service.listRules('p2')).toHaveLength(3);
    expect(pokes.count).toBe(1);
  });
});
