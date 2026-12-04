import { and, asc, eq, sql } from 'drizzle-orm';
import { SEED_RULES } from '@core/primitives/project-agent/api/rules';
import {
  ruleCategorySchema,
  ruleOriginSchema,
  ruleProposalKindSchema,
  ruleProposalStatusSchema,
  type Rule,
  type RuleOrigin,
  type RulePatch,
  type RuleProposal,
} from '@core/primitives/project-agent/api/types';
import type { ProjectAgentDb } from '../store/open-store';
import {
  projectAgentRuleProposals,
  projectAgentRules,
  projectAgentSettings,
} from '../store/schema';

type RuleRow = typeof projectAgentRules.$inferSelect;
type ProposalRow = typeof projectAgentRuleProposals.$inferSelect;

/** The fields an update may change. `origin` becomes `agent` when a proposal is accepted. */
export type RuleUpdate = RulePatch & { origin?: RuleOrigin };

function toRule(row: RuleRow): Rule {
  return {
    id: row.id,
    projectId: row.projectId,
    title: row.title,
    body: row.body,
    category: ruleCategorySchema.catch('general').parse(row.category),
    // An unreadable role list reads as "no roles": the rule then applies only when chosen.
    appliesToRoles: row.appliesToRoles?.roles ?? [],
    appliesWhen: row.appliesWhen,
    enabled: row.enabled,
    position: row.position,
    origin: ruleOriginSchema.catch('user').parse(row.origin),
    revision: row.revision,
  };
}

function toProposal(row: ProposalRow): RuleProposal {
  return {
    id: row.id,
    projectId: row.projectId,
    projectAgentId: row.projectAgentId,
    kind: ruleProposalKindSchema.catch('edit').parse(row.kind),
    ruleId: row.ruleId,
    baseRevision: row.baseRevision,
    payload: row.payload?.fields ?? {},
    rationale: row.rationale,
    status: ruleProposalStatusSchema.catch('rejected').parse(row.status),
    createdAt: row.createdAt,
    resolvedAt: row.resolvedAt,
  };
}

/** A project's rules in list order. */
export function listRules(db: ProjectAgentDb, projectId: string): Rule[] {
  return db
    .select()
    .from(projectAgentRules)
    .where(eq(projectAgentRules.projectId, projectId))
    .orderBy(asc(projectAgentRules.position), asc(projectAgentRules.id))
    .all()
    .map(toRule);
}

export function getRule(db: ProjectAgentDb, id: string): Rule | null {
  const row = db.select().from(projectAgentRules).where(eq(projectAgentRules.id, id)).get();
  return row ? toRule(row) : null;
}

export function insertRule(db: ProjectAgentDb, rule: Rule): void {
  const { appliesToRoles, ...columns } = rule;
  db.insert(projectAgentRules)
    .values({ ...columns, appliesToRoles: { version: '1', roles: appliesToRoles } })
    .run();
}

/**
 * Applies a patch if the rule is still at `expectedRevision`, and bumps the revision.
 * Returns false, changing nothing, when the revision moved or the rule is gone.
 */
export function updateRule(
  db: ProjectAgentDb,
  id: string,
  expectedRevision: number,
  patch: RuleUpdate
): boolean {
  const result = db
    .update(projectAgentRules)
    .set({
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.body !== undefined ? { body: patch.body } : {}),
      ...(patch.category !== undefined ? { category: patch.category } : {}),
      ...(patch.appliesToRoles !== undefined
        ? { appliesToRoles: { version: '1' as const, roles: patch.appliesToRoles } }
        : {}),
      ...(patch.appliesWhen !== undefined ? { appliesWhen: patch.appliesWhen } : {}),
      ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
      ...(patch.origin !== undefined ? { origin: patch.origin } : {}),
      revision: sql`${projectAgentRules.revision} + 1`,
    })
    .where(and(eq(projectAgentRules.id, id), eq(projectAgentRules.revision, expectedRevision)))
    .run();
  return result.changes === 1;
}

/** Deletes the rule if it is still at `expectedRevision`. False = revision moved or rule gone. */
export function deleteRule(db: ProjectAgentDb, id: string, expectedRevision: number): boolean {
  const result = db
    .delete(projectAgentRules)
    .where(and(eq(projectAgentRules.id, id), eq(projectAgentRules.revision, expectedRevision)))
    .run();
  return result.changes === 1;
}

/**
 * Sets each listed rule's position to its index. Ids of other projects are ignored. Order is
 * not content, so revisions do not move: a reorder never makes an open edit stale.
 */
export function reorder(db: ProjectAgentDb, projectId: string, orderedIds: string[]): void {
  db.transaction((tx) => {
    orderedIds.forEach((id, position) => {
      tx.update(projectAgentRules)
        .set({ position })
        .where(and(eq(projectAgentRules.id, id), eq(projectAgentRules.projectId, projectId)))
        .run();
    });
  });
}

/**
 * Inserts the seed rules the first time a project's rules are asked for. The marker on the
 * settings row makes it once per project: a user who deletes every rule keeps an empty list.
 */
export function seedIfEmpty(db: ProjectAgentDb, projectId: string, newId: () => string): void {
  db.transaction((tx) => {
    const marker = tx
      .select({ rulesSeededAt: projectAgentSettings.rulesSeededAt })
      .from(projectAgentSettings)
      .where(eq(projectAgentSettings.projectId, projectId))
      .get();
    if (marker?.rulesSeededAt != null) return;
    const existing = tx
      .select({ id: projectAgentRules.id })
      .from(projectAgentRules)
      .where(eq(projectAgentRules.projectId, projectId))
      .limit(1)
      .get();
    if (!existing) {
      SEED_RULES.forEach((seed, position) => {
        tx.insert(projectAgentRules)
          .values({
            id: newId(),
            projectId,
            title: seed.title,
            body: seed.body,
            category: seed.category,
            appliesToRoles: { version: '1', roles: seed.appliesToRoles },
            appliesWhen: seed.appliesWhen,
            enabled: true,
            position,
            origin: 'user',
            revision: 1,
          })
          .run();
      });
    }
    const seededAt = Date.now();
    tx.insert(projectAgentSettings)
      .values({ projectId, config: null, rulesSeededAt: seededAt })
      .onConflictDoUpdate({
        target: projectAgentSettings.projectId,
        set: { rulesSeededAt: seededAt },
      })
      .run();
  });
}

export function insertProposal(db: ProjectAgentDb, proposal: RuleProposal): void {
  const { payload, ...columns } = proposal;
  db.insert(projectAgentRuleProposals)
    .values({ ...columns, payload: { version: '1', fields: payload } })
    .run();
}

export function getProposal(db: ProjectAgentDb, id: string): RuleProposal | null {
  const row = db
    .select()
    .from(projectAgentRuleProposals)
    .where(eq(projectAgentRuleProposals.id, id))
    .get();
  return row ? toProposal(row) : null;
}

/** A project's proposals still waiting for the user, oldest first. */
export function listPendingProposals(db: ProjectAgentDb, projectId: string): RuleProposal[] {
  return db
    .select()
    .from(projectAgentRuleProposals)
    .where(
      and(
        eq(projectAgentRuleProposals.projectId, projectId),
        eq(projectAgentRuleProposals.status, 'pending')
      )
    )
    .orderBy(asc(projectAgentRuleProposals.createdAt), asc(projectAgentRuleProposals.id))
    .all()
    .map(toProposal);
}

/** Resolves a pending proposal. False = it was already resolved (or does not exist). */
export function setProposalStatus(
  db: ProjectAgentDb,
  id: string,
  status: 'accepted' | 'rejected',
  resolvedAt: number = Date.now()
): boolean {
  const result = db
    .update(projectAgentRuleProposals)
    .set({ status, resolvedAt })
    .where(
      and(eq(projectAgentRuleProposals.id, id), eq(projectAgentRuleProposals.status, 'pending'))
    )
    .run();
  return result.changes === 1;
}
