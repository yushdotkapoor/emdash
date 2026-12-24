// Law: for any interleaving of user edits, user deletes, agent proposals, accepts and rejects
// on one project's rule set (real SQLite), the stored rules always equal a simple model in
// which an edit or an accept applies only when it was made against the rule's current
// revision. So no accepted change is lost, no stale change is applied, a resolved proposal is
// never applied twice, and every rule's revision only increases.
import { noopLogger } from '@emdash/shared/logger';
import fc from 'fast-check';
import { describe, it } from 'vitest';
import type { Rule, RuleProposal } from '@core/primitives/project-agent/api/types';
import { getProposal } from '../../node/repo/rules-repo';
import { openTempProjectAgentStore } from '../../node/store/test-support';
import { ProjectAgentService } from './project-agent-service';

const PROJECT = 'p1';

type ModelRule = {
  id: string;
  body: string;
  revision: number;
  origin: 'user' | 'agent';
};
type ModelProposal = {
  id: string;
  kind: 'add' | 'edit' | 'remove';
  ruleId: string | null;
  baseRevision: number | null;
  body: string;
  status: 'pending' | 'accepted' | 'rejected';
};
type Model = {
  rules: ModelRule[];
  proposals: ModelProposal[];
  /** Highest revision ever seen per rule id, including rules deleted since. */
  highestRevision: Map<string, number>;
  /** What the user's editor last loaded: the revision the next user edit is sent with. */
  loadedRevision: Map<string, number>;
};
type Real = { service: ProjectAgentService };

function fail(message: string): never {
  throw new Error(message);
}

function assertMatches(model: Model, real: Real): void {
  const stored = real.service.listRules(PROJECT);
  const actual = stored.map((rule) => ({
    id: rule.id,
    body: rule.body,
    revision: rule.revision,
    origin: rule.origin,
  }));
  const expected = model.rules.map((rule) => ({ ...rule }));
  const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);
  if (JSON.stringify(actual.sort(byId)) !== JSON.stringify(expected.sort(byId))) {
    fail(`rules diverged\nstored: ${JSON.stringify(actual)}\nmodel:  ${JSON.stringify(expected)}`);
  }
  for (const rule of stored) {
    const highest = model.highestRevision.get(rule.id) ?? 0;
    if (rule.revision < highest) fail(`revision of ${rule.id} went down to ${rule.revision}`);
    model.highestRevision.set(rule.id, rule.revision);
  }
  for (const proposal of model.proposals) {
    const status = getProposal(real.service.db, proposal.id)?.status;
    if (status !== proposal.status) {
      fail(`proposal ${proposal.id} is ${status}, model says ${proposal.status}`);
    }
  }
  const pending = real.service.teamView(PROJECT).pendingProposals.map((p) => p.id);
  const expectedPending = model.proposals.filter((p) => p.status === 'pending').map((p) => p.id);
  if (JSON.stringify(pending.sort()) !== JSON.stringify(expectedPending.sort())) {
    fail(`pending proposals diverged: ${JSON.stringify(pending)}`);
  }
}

function pick<T>(items: T[], index: number): T | undefined {
  return items.length === 0 ? undefined : items[index % items.length];
}

class UserCreate implements fc.Command<Model, Real> {
  constructor(readonly body: string) {}
  check = () => true;
  run(model: Model, real: Real): void {
    const result = real.service.createRule({
      projectId: PROJECT,
      title: 'Rule',
      body: this.body,
      category: 'general',
      appliesToRoles: [],
      appliesWhen: null,
    });
    if (!result.success) fail(`createRule failed: ${result.error.type}`);
    const rule: Rule = result.data;
    model.rules.push({
      id: rule.id,
      body: this.body,
      revision: 1,
      origin: 'user',
    });
    model.loadedRevision.set(rule.id, 1);
    assertMatches(model, real);
  }
  toString = () => `UserCreate(${JSON.stringify(this.body)})`;
}

/** The user reloads the rules list, so the next edit is made against current revisions. */
class UserReload implements fc.Command<Model, Real> {
  check = () => true;
  run(model: Model, real: Real): void {
    for (const rule of model.rules) model.loadedRevision.set(rule.id, rule.revision);
    assertMatches(model, real);
  }
  toString = () => 'UserReload';
}

class UserEdit implements fc.Command<Model, Real> {
  constructor(
    readonly index: number,
    readonly body: string
  ) {}
  check = (model: Readonly<Model>) => model.loadedRevision.size > 0;
  run(model: Model, real: Real): void {
    const id = pick([...model.loadedRevision.keys()], this.index)!;
    const revision = model.loadedRevision.get(id)!;
    const result = real.service.updateRule({
      id,
      revision,
      patch: { body: this.body },
    });
    const rule = model.rules.find((candidate) => candidate.id === id);
    const expected = !rule ? 'not-found' : rule.revision !== revision ? 'stale-revision' : 'ok';
    const actual = result.success ? 'ok' : result.error.type;
    if (actual !== expected) fail(`UserEdit ${id}@${revision}: ${actual}, expected ${expected}`);
    if (rule && expected === 'ok') {
      rule.body = this.body;
      rule.revision += 1;
      model.loadedRevision.set(id, rule.revision);
    }
    assertMatches(model, real);
  }
  toString = () => `UserEdit(${this.index}, ${JSON.stringify(this.body)})`;
}

class UserDelete implements fc.Command<Model, Real> {
  constructor(readonly index: number) {}
  check = (model: Readonly<Model>) => model.loadedRevision.size > 0;
  run(model: Model, real: Real): void {
    const id = pick([...model.loadedRevision.keys()], this.index)!;
    const revision = model.loadedRevision.get(id)!;
    const result = real.service.deleteRule({ id, revision });
    const rule = model.rules.find((candidate) => candidate.id === id);
    const expected = !rule ? 'not-found' : rule.revision !== revision ? 'stale-revision' : 'ok';
    const actual = result.success ? 'ok' : result.error.type;
    if (actual !== expected) fail(`UserDelete ${id}@${revision}: ${actual}, expected ${expected}`);
    if (expected === 'ok') {
      model.rules = model.rules.filter((candidate) => candidate.id !== id);
      model.loadedRevision.delete(id);
    }
    assertMatches(model, real);
  }
  toString = () => `UserDelete(${this.index})`;
}

class Propose implements fc.Command<Model, Real> {
  constructor(
    readonly kind: 'add' | 'edit' | 'remove',
    readonly index: number,
    readonly body: string
  ) {}
  check = (model: Readonly<Model>) => this.kind === 'add' || model.rules.length > 0;
  run(model: Model, real: Real): void {
    const target = this.kind === 'add' ? undefined : pick(model.rules, this.index)!;
    const result = real.service.proposeRuleChange({
      projectId: PROJECT,
      projectAgentId: 'pa1',
      kind: this.kind,
      ruleId: target?.id,
      payload:
        this.kind === 'add'
          ? { title: 'Proposed', body: this.body }
          : this.kind === 'edit'
            ? { body: this.body }
            : {},
      rationale: 'because',
    });
    if (!result.success) fail(`proposeRuleChange failed: ${result.error.type}`);
    const proposal: RuleProposal = result.data;
    model.proposals.push({
      id: proposal.id,
      kind: this.kind,
      ruleId: target?.id ?? null,
      baseRevision: target?.revision ?? null,
      body: this.body,
      status: 'pending',
    });
    assertMatches(model, real);
  }
  toString = () => `Propose(${this.kind}, ${this.index}, ${JSON.stringify(this.body)})`;
}

class Resolve implements fc.Command<Model, Real> {
  constructor(
    readonly decision: 'accept' | 'reject',
    readonly index: number
  ) {}
  check = (model: Readonly<Model>) => model.proposals.length > 0;
  run(model: Model, real: Real): void {
    const proposal = pick(model.proposals, this.index)!;
    const before = real.service.listRules(PROJECT).length;
    const result = real.service.resolveProposal({
      proposalId: proposal.id,
      decision: this.decision,
    });
    const rule = model.rules.find((candidate) => candidate.id === proposal.ruleId);
    let expected: string;
    if (proposal.status !== 'pending') expected = 'already-resolved';
    else if (this.decision === 'reject' || proposal.kind === 'add') expected = 'ok';
    else if (!rule) expected = 'not-found';
    else if (rule.revision !== proposal.baseRevision) expected = 'stale-revision';
    else expected = 'ok';
    const actual = result.success ? 'ok' : result.error.type;
    if (actual !== expected) {
      fail(
        `Resolve ${this.decision} ${proposal.kind} ${proposal.id}: ${actual}, expected ${expected}`
      );
    }
    if (expected === 'ok') {
      proposal.status = this.decision === 'accept' ? 'accepted' : 'rejected';
      if (this.decision === 'accept') {
        if (proposal.kind === 'add') {
          const added = real.service
            .listRules(PROJECT)
            .find((stored) => !model.rules.some((known) => known.id === stored.id));
          if (!added || real.service.listRules(PROJECT).length !== before + 1) {
            fail('accepted add did not insert exactly one rule');
          }
          model.rules.push({
            id: added.id,
            body: proposal.body,
            revision: 1,
            origin: 'agent',
          });
        } else if (proposal.kind === 'edit' && rule) {
          rule.body = proposal.body;
          rule.revision += 1;
          rule.origin = 'agent';
        } else if (proposal.kind === 'remove' && rule) {
          model.rules = model.rules.filter((candidate) => candidate.id !== rule.id);
        }
      }
    }
    assertMatches(model, real);
  }
  toString = () => `Resolve(${this.decision}, ${this.index})`;
}

const body = fc.string({ minLength: 1, maxLength: 12 });
const index = fc.nat({ max: 20 });

const commands = [
  body.map((text) => new UserCreate(text)),
  fc.constant(new UserReload()),
  fc.tuple(index, body).map(([i, text]) => new UserEdit(i, text)),
  index.map((i) => new UserDelete(i)),
  fc
    .tuple(fc.constantFrom('add' as const, 'edit' as const, 'remove' as const), index, body)
    .map(([kind, i, text]) => new Propose(kind, i, text)),
  fc
    .tuple(fc.constantFrom('accept' as const, 'reject' as const), index)
    .map(([decision, i]) => new Resolve(decision, i)),
];

// Every run opens its own SQLite store: 100 runs take about 1 s here and 6 to 8 s on shared CI
// runners, past vitest's 5 s default.
const timeoutMs = Math.max(30_000, 300 * (fc.readConfigureGlobal().numRuns ?? 100));

describe('ProjectAgentService rules and proposals (property, real SQLite)', () => {
  it(
    'for any interleaving of edits, proposals, accepts and rejects, no accepted change is lost and revisions only increase',
    () => {
      fc.assert(
        // `size: 'max'` asks for sequences up to maxCommands. The default size gives about five
        // commands a run, too few to reach "propose, change the rule, then accept".
        fc.property(fc.commands(commands, { maxCommands: 40, size: 'max' }), (cmds) => {
          const store = openTempProjectAgentStore();
          try {
            let nextId = 0;
            const service = new ProjectAgentService({
              db: store.db,
              newId: () => `id-${++nextId}`,
              now: () => 1,
              logger: noopLogger,
            });
            // The rule list starts empty: mark the project seeded, then clear the seed rules.
            for (const rule of service.listRules(PROJECT)) {
              service.deleteRule({ id: rule.id, revision: rule.revision });
            }
            const model: Model = {
              rules: [],
              proposals: [],
              highestRevision: new Map(),
              loadedRevision: new Map(),
            };
            fc.modelRun(() => ({ model, real: { service } }), cmds);
          } finally {
            store.cleanup();
          }
        })
      );
    },
    timeoutMs
  );
});
