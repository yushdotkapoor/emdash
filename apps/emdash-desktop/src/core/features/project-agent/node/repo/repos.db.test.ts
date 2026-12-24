import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SEED_RULES } from '@core/primitives/project-agent/api/rules';
import { DEFAULT_SETTINGS } from '@core/primitives/project-agent/api/tiers';
import type {
  ProjectAgentSettings,
  RuleProposal,
  ToolCallRecord,
} from '@core/primitives/project-agent/api/types';
import type { ProjectAgentDb } from '../store/open-store';
import {
  agentFixture,
  findingFixture,
  messageFixture,
  openTempProjectAgentStore,
  ruleFixture,
  workerFixture,
  type TempProjectAgentStore,
} from '../store/test-support';
import { deleteAgent, getAgent, getAgentByTask, insertAgent, listAgents } from './agents-repo';
import { insertFinding, listFindings } from './findings-repo';
import {
  countSince,
  insertMessage,
  listFor,
  listForTeam,
  listUndelivered,
  markDelivered,
} from './messages-repo';
import { getProcessedCall, isCallProcessed, markCallProcessed } from './processed-calls-repo';
import { deleteAgentData, deleteProjectData, sweepMissingProjects } from './project-data';
import {
  deleteRule,
  getProposal,
  getRule,
  insertProposal,
  insertRule,
  listPendingProposals,
  listRules,
  reorder,
  seedIfEmpty,
  setProposalStatus,
  updateRule,
} from './rules-repo';
import { getSettings, putSettings } from './settings-repo';
import { listToolCalls, pruneToolCalls, putToolCall } from './tool-calls-repo';
import {
  getWorker,
  getWorkerByConversation,
  insertWorker,
  listByTask,
  listNonTerminal,
  listWorkers,
  moveWorkerConversation,
  updateWorker,
} from './workers-repo';

let store: TempProjectAgentStore;
let db: ProjectAgentDb;

beforeEach(() => {
  store = openTempProjectAgentStore();
  db = store.db;
});

afterEach(() => {
  store.cleanup();
  vi.restoreAllMocks();
});

function counter(prefix: string): () => string {
  let n = 0;
  return () => `${prefix}${++n}`;
}

function proposalFixture(patch: Partial<RuleProposal> = {}): RuleProposal {
  return {
    id: 'prop1',
    projectId: 'p1',
    projectAgentId: 'pa1',
    kind: 'add',
    ruleId: null,
    baseRevision: null,
    payload: { title: 'New rule', body: 'Do the thing.' },
    rationale: 'Workers keep forgetting.',
    status: 'pending',
    createdAt: 5_000,
    resolvedAt: null,
    ...patch,
  };
}

describe('agentsRepo', () => {
  it('round-trips an agent and finds it by task', () => {
    insertAgent(db, agentFixture());
    expect(getAgent(db, 'pa1')).toEqual(agentFixture());
    expect(getAgentByTask(db, 'task-pa1')).toEqual(agentFixture());
    expect(getAgent(db, 'nope')).toBeNull();
    expect(getAgentByTask(db, 'nope')).toBeNull();
  });

  it('lists agents by project in creation order and deletes one', () => {
    insertAgent(db, agentFixture({ id: 'b', taskId: 'tb', createdAt: 2 }));
    insertAgent(db, agentFixture({ id: 'a', taskId: 'ta', createdAt: 1 }));
    insertAgent(db, agentFixture({ id: 'c', taskId: 'tc', projectId: 'p2', createdAt: 3 }));
    expect(listAgents(db, 'p1').map((a) => a.id)).toEqual(['a', 'b']);
    expect(listAgents(db).map((a) => a.id)).toEqual(['a', 'b', 'c']);
    deleteAgent(db, 'a');
    expect(listAgents(db, 'p1').map((a) => a.id)).toEqual(['b']);
  });
});

describe('workersRepo', () => {
  it("stores a worker's kind and reads old rows without one", () => {
    insertWorker(db, workerFixture({ id: 'w1', kind: 'review' }));
    insertWorker(db, workerFixture({ id: 'w2', conversationId: 'conv-w2' }));
    expect(getWorker(db, 'w1')?.kind).toBe('review');
    expect(getWorker(db, 'w2')).not.toHaveProperty('kind');
  });

  it('round-trips a worker with its rule snapshot', () => {
    const worker = workerFixture({
      rules: [{ id: 'r1', title: 'T', body: 'Body\nwith lines', category: 'general' }],
      targetWorkerId: 'w0',
    });
    insertWorker(db, worker);
    expect(getWorker(db, 'w1')).toEqual(worker);
    expect(getWorkerByConversation(db, 'conv-w1')).toEqual(worker);
    expect(getWorker(db, 'nope')).toBeNull();
    expect(getWorkerByConversation(db, 'nope')).toBeNull();
  });

  it('lists by agent in creation order, by task, and the non-terminal ones', () => {
    insertWorker(db, workerFixture({ id: 'w2', createdAt: 20, status: 'running' }));
    insertWorker(db, workerFixture({ id: 'w1', createdAt: 10, status: 'stopped' }));
    insertWorker(
      db,
      workerFixture({ id: 'w3', createdAt: 30, status: 'reported', taskId: 'task-w2' })
    );
    insertWorker(db, workerFixture({ id: 'w4', projectAgentId: 'pa2', status: 'failed' }));
    expect(listWorkers(db, 'pa1').map((w) => w.id)).toEqual(['w1', 'w2', 'w3']);
    expect(
      listByTask(db, 'task-w2')
        .map((w) => w.id)
        .sort()
    ).toEqual(['w2', 'w3']);
    expect(
      listNonTerminal(db)
        .map((w) => w.id)
        .sort()
    ).toEqual(['w2', 'w3']);
  });

  it('patches only the given fields', () => {
    insertWorker(db, workerFixture());
    updateWorker(db, 'w1', { status: 'failed', statusReason: 'boom', endedAt: 9 });
    expect(getWorker(db, 'w1')).toEqual(
      workerFixture({ status: 'failed', statusReason: 'boom', endedAt: 9 })
    );
    updateWorker(db, 'w1', { effectiveModel: 'default', tier: 'max', requestedModel: 'fable' });
    expect(getWorker(db, 'w1')).toMatchObject({
      status: 'failed',
      effectiveModel: 'default',
      tier: 'max',
      requestedModel: 'fable',
    });
    updateWorker(db, 'w1', {});
    expect(getWorker(db, 'w1')?.status).toBe('failed');
    const measured = { effort: 'high', contextTokens: 240_000, lastActiveAt: 5_000 };
    updateWorker(db, 'w1', measured);
    expect(getWorker(db, 'w1')).toMatchObject(measured);
    // Another chat on another provider has none of it.
    moveWorkerConversation(db, 'w1', {
      conversationId: 'conv-new',
      provider: 'codex',
      requestedModel: null,
    });
    for (const key of Object.keys(measured)) expect(getWorker(db, 'w1')).not.toHaveProperty(key);
  });

  it('reads an unreadable rules snapshot as empty and logs a warning', () => {
    insertWorker(db, workerFixture());
    db.run(sql`UPDATE project_agent_workers SET rules_snapshot = 'not json' WHERE id = 'w1'`);
    expect(getWorker(db, 'w1')?.rules).toEqual([]);
  });
});

describe('rulesRepo', () => {
  it('round-trips rules in position order', () => {
    insertRule(db, ruleFixture({ id: 'b', position: 1 }));
    insertRule(db, ruleFixture({ id: 'a', position: 0, appliesWhen: 'when committing' }));
    insertRule(db, ruleFixture({ id: 'x', projectId: 'p2' }));
    expect(listRules(db, 'p1')).toEqual([
      ruleFixture({ id: 'a', position: 0, appliesWhen: 'when committing' }),
      ruleFixture({ id: 'b', position: 1 }),
    ]);
    expect(getRule(db, 'a')?.id).toBe('a');
    expect(getRule(db, 'nope')).toBeNull();
  });

  it('updateRule with a stale revision returns false and changes nothing', () => {
    insertRule(db, ruleFixture());
    expect(updateRule(db, 'r1', 7, { title: 'Changed' })).toBe(false);
    expect(getRule(db, 'r1')).toEqual(ruleFixture());
  });

  it('updateRule with the current revision applies the patch and bumps the revision', () => {
    insertRule(db, ruleFixture());
    expect(
      updateRule(db, 'r1', 1, {
        title: 'Changed',
        enabled: false,
        appliesToRoles: ['reviewer'],
        appliesWhen: 'x',
        origin: 'agent',
      })
    ).toBe(true);
    expect(getRule(db, 'r1')).toEqual(
      ruleFixture({
        title: 'Changed',
        enabled: false,
        appliesToRoles: ['reviewer'],
        appliesWhen: 'x',
        origin: 'agent',
        revision: 2,
      })
    );
    expect(updateRule(db, 'r1', 1, { title: 'Again' })).toBe(false);
    expect(updateRule(db, 'nope', 1, { title: 'Again' })).toBe(false);
  });

  it('deleteRule checks the revision', () => {
    insertRule(db, ruleFixture());
    expect(deleteRule(db, 'r1', 2)).toBe(false);
    expect(getRule(db, 'r1')).not.toBeNull();
    expect(deleteRule(db, 'r1', 1)).toBe(true);
    expect(getRule(db, 'r1')).toBeNull();
    expect(deleteRule(db, 'r1', 1)).toBe(false);
  });

  it('reorder sets positions from the given order without touching revisions or other projects', () => {
    insertRule(db, ruleFixture({ id: 'a', position: 0 }));
    insertRule(db, ruleFixture({ id: 'b', position: 1 }));
    insertRule(db, ruleFixture({ id: 'c', position: 2 }));
    insertRule(db, ruleFixture({ id: 'x', projectId: 'p2', position: 5 }));
    reorder(db, 'p1', ['c', 'a', 'b', 'x']);
    expect(listRules(db, 'p1').map((r) => [r.id, r.position, r.revision])).toEqual([
      ['c', 0, 1],
      ['a', 1, 1],
      ['b', 2, 1],
    ]);
    expect(getRule(db, 'x')?.position).toBe(5);
  });

  it('seedIfEmpty inserts exactly 3 rules once', () => {
    const newId = counter('seed');
    seedIfEmpty(db, 'p1', newId);
    seedIfEmpty(db, 'p1', newId);
    const rules = listRules(db, 'p1');
    expect(rules).toHaveLength(3);
    expect(rules.map((r) => r.title)).toEqual(SEED_RULES.map((r) => r.title));
    expect(rules.map((r) => r.body)).toEqual(SEED_RULES.map((r) => r.body));
    expect(rules.every((r) => r.enabled && r.origin === 'user' && r.revision === 1)).toBe(true);
    expect(rules.map((r) => r.position)).toEqual([0, 1, 2]);
  });

  it('seedIfEmpty does not bring the seed rules back after the user deleted them all', () => {
    const newId = counter('seed');
    seedIfEmpty(db, 'p1', newId);
    for (const rule of listRules(db, 'p1')) deleteRule(db, rule.id, rule.revision);
    seedIfEmpty(db, 'p1', newId);
    expect(listRules(db, 'p1')).toEqual([]);
  });

  it('seedIfEmpty leaves a project that already has rules alone and seeds each project separately', () => {
    insertRule(db, ruleFixture());
    seedIfEmpty(db, 'p1', counter('a'));
    expect(listRules(db, 'p1')).toHaveLength(1);
    seedIfEmpty(db, 'p2', counter('b'));
    expect(listRules(db, 'p2')).toHaveLength(3);
  });

  it('setProposalStatus twice returns true then false', () => {
    insertProposal(db, proposalFixture());
    expect(getProposal(db, 'prop1')).toEqual(proposalFixture());
    expect(listPendingProposals(db, 'p1').map((p) => p.id)).toEqual(['prop1']);
    expect(setProposalStatus(db, 'prop1', 'accepted', 6_000)).toBe(true);
    expect(setProposalStatus(db, 'prop1', 'rejected', 7_000)).toBe(false);
    expect(getProposal(db, 'prop1')).toEqual(
      proposalFixture({ status: 'accepted', resolvedAt: 6_000 })
    );
    expect(listPendingProposals(db, 'p1')).toEqual([]);
    expect(setProposalStatus(db, 'nope', 'accepted', 1)).toBe(false);
  });

  it('round-trips an edit proposal with its target and base revision', () => {
    const proposal = proposalFixture({
      id: 'prop2',
      kind: 'edit',
      ruleId: 'r1',
      baseRevision: 3,
      payload: { body: 'New body', appliesToRoles: ['reviewer'], appliesWhen: null },
    });
    insertProposal(db, proposal);
    expect(getProposal(db, 'prop2')).toEqual(proposal);
  });
});

describe('messagesRepo', () => {
  const pa = { kind: 'project-agent', id: 'pa1' } as const;
  const w1 = { kind: 'worker', id: 'w1' } as const;
  const w2 = { kind: 'worker', id: 'w2' } as const;

  it('lists the messages to or from a ref in send order, optionally after one of them', () => {
    insertMessage(db, messageFixture({ id: 'm1', from: pa, to: w1 }));
    insertMessage(db, messageFixture({ id: 'm2', from: w1, to: pa, inReplyTo: 'm1' }));
    insertMessage(db, messageFixture({ id: 'm3', from: pa, to: w2 }));
    insertMessage(db, messageFixture({ id: 'm4', from: w2, to: w1 }));
    expect(listFor(db, w1).map((m) => m.id)).toEqual(['m1', 'm2', 'm4']);
    expect(listFor(db, w1, 'm1').map((m) => m.id)).toEqual(['m2', 'm4']);
    expect(listFor(db, w1, 'unknown-id').map((m) => m.id)).toEqual(['m1', 'm2', 'm4']);
    expect(listFor(db, pa).map((m) => m.id)).toEqual(['m1', 'm2', 'm3']);
    expect(listFor(db, w1)[1]).toEqual(
      messageFixture({ id: 'm2', from: w1, to: pa, inReplyTo: 'm1' })
    );
  });

  it('marks a message delivered and lists the undelivered ones in order', () => {
    insertMessage(db, messageFixture({ id: 'm1' }));
    insertMessage(db, messageFixture({ id: 'm2' }));
    markDelivered(db, 'm1', 4_500);
    expect(listFor(db, w1)[0].deliveredAt).toBe(4_500);
    expect(listUndelivered(db).map((m) => m.id)).toEqual(['m2']);
  });

  it('lists the newest messages of a team, newest last', () => {
    for (let i = 1; i <= 5; i++) insertMessage(db, messageFixture({ id: `m${i}`, createdAt: i }));
    insertMessage(db, messageFixture({ id: 'other', projectAgentId: 'pa2' }));
    expect(listForTeam(db, 'pa1', 3).map((m) => m.id)).toEqual(['m3', 'm4', 'm5']);
  });

  it("counts a team's messages since a time, optionally for one sender and recipient", () => {
    insertMessage(db, messageFixture({ id: 'm1', from: pa, to: w1, createdAt: 100 }));
    insertMessage(db, messageFixture({ id: 'm2', from: pa, to: w1, createdAt: 200 }));
    insertMessage(db, messageFixture({ id: 'm3', from: w1, to: pa, createdAt: 300 }));
    insertMessage(db, messageFixture({ id: 'm4', from: pa, to: w2, createdAt: 300 }));
    insertMessage(db, messageFixture({ id: 'm5', projectAgentId: 'pa2', createdAt: 300 }));
    expect(countSince(db, { projectAgentId: 'pa1' }, 0)).toBe(4);
    expect(countSince(db, { projectAgentId: 'pa1' }, 200)).toBe(3);
    expect(countSince(db, { projectAgentId: 'pa1', from: pa, to: w1 }, 0)).toBe(2);
    expect(countSince(db, { projectAgentId: 'pa1', from: pa }, 250)).toBe(1);
    expect(countSince(db, { projectAgentId: 'pa1', to: pa }, 0)).toBe(1);
  });
});

describe('findingsRepo', () => {
  it('insertFinding with a repeated dedupeKey returns false and stores nothing', () => {
    expect(insertFinding(db, findingFixture({ id: 'f1' }), 'call-1')).toBe(true);
    expect(insertFinding(db, findingFixture({ id: 'f2', summary: 'again' }), 'call-1')).toBe(false);
    expect(listFindings(db, 'w1')).toEqual([findingFixture({ id: 'f1' })]);
  });

  it('stores any number of findings without a dedupe key, in insertion order', () => {
    expect(insertFinding(db, findingFixture({ id: 'f1', createdAt: 9 }), null)).toBe(true);
    expect(insertFinding(db, findingFixture({ id: 'f2', createdAt: 1 }), null)).toBe(true);
    expect(insertFinding(db, findingFixture({ id: 'f3', workerId: 'w2' }), null)).toBe(true);
    expect(listFindings(db, 'w1').map((f) => f.id)).toEqual(['f1', 'f2']);
  });

  it('round-trips empty evidence, questions and artifacts', () => {
    const finding = findingFixture({ evidence: [], openQuestions: [], artifacts: {} });
    insertFinding(db, finding, null);
    expect(listFindings(db, 'w1')).toEqual([finding]);
  });

  it('reads unreadable JSON columns as their empty values', () => {
    insertFinding(db, findingFixture(), null);
    db.run(
      sql`UPDATE project_agent_findings SET evidence = '{', open_questions = '[]', artifacts = '{"version":"99"}'`
    );
    expect(listFindings(db, 'w1')[0]).toMatchObject({
      summary: 'Found the cause.',
      evidence: [],
      openQuestions: [],
      artifacts: {},
    });
  });
});

describe('settingsRepo', () => {
  it('returns the defaults until settings are stored, then the stored ones', () => {
    expect(getSettings(db, 'p1')).toEqual(DEFAULT_SETTINGS);
    const settings: ProjectAgentSettings = {
      ...DEFAULT_SETTINGS,
      tierMap: { claude: { light: 'sonnet' }, codex: { max: 'gpt-x' } },
      autonomy: 'supervised',
      maxConcurrentWorkers: 2,
    };
    putSettings(db, 'p1', settings);
    expect(getSettings(db, 'p1')).toEqual(settings);
    expect(getSettings(db, 'p2')).toEqual(DEFAULT_SETTINGS);
    putSettings(db, 'p1', DEFAULT_SETTINGS);
    expect(getSettings(db, 'p1')).toEqual(DEFAULT_SETTINGS);
  });

  it('never hands out the shared defaults object', () => {
    const first = getSettings(db, 'p1');
    first.tierMap.claude.light = 'changed';
    expect(getSettings(db, 'p1')).toEqual(DEFAULT_SETTINGS);
  });

  it('storing settings keeps the seeded marker, and seeding keeps stored settings', () => {
    seedIfEmpty(db, 'p1', counter('s'));
    putSettings(db, 'p1', { ...DEFAULT_SETTINGS, maxConcurrentWorkers: 9 });
    for (const rule of listRules(db, 'p1')) deleteRule(db, rule.id, rule.revision);
    seedIfEmpty(db, 'p1', counter('t'));
    expect(listRules(db, 'p1')).toEqual([]);
    expect(getSettings(db, 'p1').maxConcurrentWorkers).toBe(9);

    putSettings(db, 'p2', { ...DEFAULT_SETTINGS, maxConcurrentWorkers: 7 });
    seedIfEmpty(db, 'p2', counter('u'));
    expect(getSettings(db, 'p2').maxConcurrentWorkers).toBe(7);
    expect(listRules(db, 'p2')).toHaveLength(3);
  });

  it('reads unreadable settings as the defaults', () => {
    putSettings(db, 'p1', { ...DEFAULT_SETTINGS, maxConcurrentWorkers: 9 });
    db.run(sql`UPDATE project_agent_settings SET config = 'nope'`);
    expect(getSettings(db, 'p1')).toEqual(DEFAULT_SETTINGS);
  });
});

describe('processedCallsRepo', () => {
  it('remembers a processed call and its outcome, once', () => {
    expect(isCallProcessed(db, 'c1')).toBe(false);
    expect(getProcessedCall(db, 'c1')).toBeNull();
    markCallProcessed(db, 'c1', 10, { ok: true, result: { workerId: 'w1' } });
    markCallProcessed(db, 'c1', 20, { ok: false, code: 'x', message: 'y' });
    expect(isCallProcessed(db, 'c1')).toBe(true);
    expect(getProcessedCall(db, 'c1')).toEqual({
      callId: 'c1',
      processedAt: 10,
      outcome: { ok: true, result: { workerId: 'w1' } },
    });
    markCallProcessed(db, 'c2', 30);
    expect(getProcessedCall(db, 'c2')).toEqual({ callId: 'c2', processedAt: 30, outcome: null });
  });
});

function toolCall(patch: Partial<ToolCallRecord> = {}): ToolCallRecord {
  return {
    toolUseId: 'toolu_1',
    conversationId: 'conv-pa1',
    projectAgentId: 'pa1',
    tool: 'spawn_worker',
    ok: true,
    workerId: 'w1',
    planItemId: null,
    label: 'Fix retry logic',
    planStatus: null,
    itemCount: null,
    errorCode: null,
    errorMessage: null,
    createdAt: 10,
    ...patch,
  };
}

describe('toolCallsRepo', () => {
  it("lists a Project Agent's records oldest first, and no other agent's", () => {
    putToolCall(db, toolCall({ toolUseId: 'toolu_a' }));
    putToolCall(
      db,
      toolCall({
        toolUseId: 'toolu_b',
        tool: 'plan_update',
        workerId: null,
        planItemId: 'item-1',
        label: 'Write the fix',
        planStatus: 'in-review',
      })
    );
    putToolCall(
      db,
      toolCall({ toolUseId: 'toolu_a', projectAgentId: 'pa2', conversationId: 'c2' })
    );
    expect(listToolCalls(db, 'pa1').map((record) => record.toolUseId)).toEqual([
      'toolu_a',
      'toolu_b',
    ]);
    expect(listToolCalls(db, 'pa1')[1]).toEqual(
      toolCall({
        toolUseId: 'toolu_b',
        tool: 'plan_update',
        workerId: null,
        planItemId: 'item-1',
        label: 'Write the fix',
        planStatus: 'in-review',
      })
    );
    expect(listToolCalls(db, 'pa2')).toHaveLength(1);
    expect(listToolCalls(db, 'pa3')).toEqual([]);
  });

  it('keeps one record per tool use of a conversation: the latest answer', () => {
    putToolCall(db, toolCall());
    putToolCall(
      db,
      toolCall({ ok: false, workerId: null, label: null, errorCode: 'x', errorMessage: 'y' })
    );
    expect(listToolCalls(db, 'pa1')).toEqual([
      toolCall({ ok: false, workerId: null, label: null, errorCode: 'x', errorMessage: 'y' }),
    ]);
  });

  it('prunes to the newest records of one agent and leaves the others', () => {
    for (let index = 0; index < 5; index += 1) {
      putToolCall(db, toolCall({ toolUseId: `toolu_${index}` }));
    }
    putToolCall(db, toolCall({ projectAgentId: 'pa2', conversationId: 'c2' }));
    expect(pruneToolCalls(db, 'pa1', 2)).toBe(3);
    expect(listToolCalls(db, 'pa1').map((record) => record.toolUseId)).toEqual([
      'toolu_3',
      'toolu_4',
    ]);
    expect(pruneToolCalls(db, 'pa1', 2)).toBe(0);
    expect(listToolCalls(db, 'pa2')).toHaveLength(1);
  });

  it('lists at most the given number, the newest', () => {
    for (let index = 0; index < 4; index += 1) {
      putToolCall(db, toolCall({ toolUseId: `toolu_${index}` }));
    }
    expect(listToolCalls(db, 'pa1', 2).map((record) => record.toolUseId)).toEqual([
      'toolu_2',
      'toolu_3',
    ]);
  });

  it('reads a status it does not know as none', () => {
    putToolCall(db, toolCall());
    db.run(sql`UPDATE tool_call_records SET plan_status = 'sideways'`);
    expect(listToolCalls(db, 'pa1')[0]?.planStatus).toBeNull();
  });

  it('goes with its Project Agent and with its project', () => {
    insertAgent(db, agentFixture({ id: 'pa1', projectId: 'p1', taskId: 't1' }));
    insertAgent(db, agentFixture({ id: 'pa2', projectId: 'p1', taskId: 't2' }));
    insertAgent(db, agentFixture({ id: 'pa3', projectId: 'p2', taskId: 't3' }));
    putToolCall(db, toolCall({ projectAgentId: 'pa1' }));
    putToolCall(db, toolCall({ projectAgentId: 'pa2', conversationId: 'c2' }));
    putToolCall(db, toolCall({ projectAgentId: 'pa3', conversationId: 'c3' }));
    deleteAgentData(db, 'pa1');
    expect(listToolCalls(db, 'pa1')).toEqual([]);
    expect(listToolCalls(db, 'pa2')).toHaveLength(1);
    deleteProjectData(db, 'p1');
    expect(listToolCalls(db, 'pa2')).toEqual([]);
    expect(listToolCalls(db, 'pa3')).toHaveLength(1);
  });
});

describe('project data', () => {
  function seedProject(projectId: string, suffix: string): void {
    insertAgent(db, agentFixture({ id: `pa-${suffix}`, projectId, taskId: `t-${suffix}` }));
    insertWorker(
      db,
      workerFixture({ id: `w-${suffix}`, projectId, projectAgentId: `pa-${suffix}` })
    );
    insertRule(db, ruleFixture({ id: `r-${suffix}`, projectId }));
    insertProposal(
      db,
      proposalFixture({ id: `prop-${suffix}`, projectId, projectAgentId: `pa-${suffix}` })
    );
    putSettings(db, projectId, DEFAULT_SETTINGS);
    insertMessage(
      db,
      messageFixture({ id: `m-${suffix}`, projectId, projectAgentId: `pa-${suffix}` })
    );
    insertFinding(db, findingFixture({ id: `f-${suffix}`, workerId: `w-${suffix}` }), null);
  }

  function rowCounts(): Record<string, number> {
    const tables = [
      'project_agents',
      'project_agent_workers',
      'project_agent_rules',
      'project_agent_rule_proposals',
      'project_agent_settings',
      'project_agent_messages',
      'project_agent_findings',
    ];
    return Object.fromEntries(
      tables.map((table) => [
        table,
        db.get<{ count: number }>(sql.raw(`SELECT COUNT(*) AS count FROM ${table}`))?.count ?? -1,
      ])
    );
  }

  it('deleteProjectData removes rows from all tables for that project only', () => {
    seedProject('p1', 'one');
    seedProject('p2', 'two');
    deleteProjectData(db, 'p1');
    expect(Object.values(rowCounts())).toEqual([1, 1, 1, 1, 1, 1, 1]);
    expect(getAgent(db, 'pa-two')).not.toBeNull();
    expect(listFindings(db, 'w-two')).toHaveLength(1);
    expect(listFindings(db, 'w-one')).toEqual([]);
    expect(listRules(db, 'p1')).toEqual([]);
  });

  it('sweepMissingProjects removes projects that are not live and reports how many', () => {
    seedProject('p1', 'one');
    seedProject('p2', 'two');
    seedIfEmpty(db, 'p3', counter('s'));
    expect(sweepMissingProjects(db, ['p1', 'p3', 'unrelated'])).toBe(1);
    expect(listAgents(db).map((a) => a.projectId)).toEqual(['p1']);
    expect(listRules(db, 'p3')).toHaveLength(3);
    expect(sweepMissingProjects(db, ['p1', 'p3'])).toBe(0);
  });

  it('sweepMissingProjects(db, []) empties the store', () => {
    seedProject('p1', 'one');
    seedProject('p2', 'two');
    expect(sweepMissingProjects(db, [])).toBe(2);
    expect(Object.values(rowCounts())).toEqual([0, 0, 0, 0, 0, 0, 0]);
  });
});
