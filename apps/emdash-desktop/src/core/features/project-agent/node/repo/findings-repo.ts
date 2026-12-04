import { asc, eq } from 'drizzle-orm';
import {
  findingOutcomeSchema,
  findingSourceSchema,
  type Finding,
} from '@core/primitives/project-agent/api/types';
import type { ProjectAgentDb } from '../store/open-store';
import { projectAgentFindings } from '../store/schema';

type FindingRow = typeof projectAgentFindings.$inferSelect;

function toFinding(row: FindingRow): Finding {
  return {
    id: row.id,
    workerId: row.workerId,
    summary: row.summary,
    outcome: findingOutcomeSchema.catch('needs-decision').parse(row.outcome),
    // Unreadable JSON columns read as their empty values; the column helper logs the warning.
    evidence: row.evidence?.items ?? [],
    openQuestions: row.openQuestions?.items ?? [],
    artifacts: row.artifacts?.artifacts ?? {},
    source: findingSourceSchema.catch('captured').parse(row.source),
    createdAt: row.createdAt,
  };
}

/**
 * Stores a finding. With a `dedupeKey` (the channel call id of a reported finding) the insert
 * happens at most once per key: a repeat returns false and stores nothing, which is what makes
 * draining a host's queue twice safe.
 */
export function insertFinding(
  db: ProjectAgentDb,
  finding: Finding,
  dedupeKey: string | null
): boolean {
  const result = db
    .insert(projectAgentFindings)
    .values({
      id: finding.id,
      workerId: finding.workerId,
      summary: finding.summary,
      outcome: finding.outcome,
      evidence: { version: '1', items: finding.evidence },
      openQuestions: { version: '1', items: finding.openQuestions },
      artifacts: { version: '1', artifacts: finding.artifacts },
      source: finding.source,
      dedupeKey,
      createdAt: finding.createdAt,
    })
    .onConflictDoNothing({ target: projectAgentFindings.dedupeKey })
    .run();
  return result.changes === 1;
}

/** A worker's findings in the order they were stored. */
export function listFindings(db: ProjectAgentDb, workerId: string): Finding[] {
  return db
    .select()
    .from(projectAgentFindings)
    .where(eq(projectAgentFindings.workerId, workerId))
    .orderBy(asc(projectAgentFindings.seq))
    .all()
    .map(toFinding);
}
