import { eq, lt } from 'drizzle-orm';
import type { ProjectAgentDb } from '../store/open-store';
import { processedCalls } from '../store/schema';

export type ProcessedCall = {
  callId: string;
  processedAt: number;
  /** What was answered the first time, to answer a redelivered call the same way. */
  outcome: unknown;
};

export function isCallProcessed(db: ProjectAgentDb, callId: string): boolean {
  return getProcessedCall(db, callId) !== null;
}

export function getProcessedCall(db: ProjectAgentDb, callId: string): ProcessedCall | null {
  const row = db.select().from(processedCalls).where(eq(processedCalls.callId, callId)).get();
  if (!row) return null;
  return { callId: row.callId, processedAt: row.processedAt, outcome: parseOutcome(row.outcome) };
}

/**
 * Records a channel call as applied. The first record wins: marking the same call again
 * changes nothing. Call it in the same transaction as the handler's own writes.
 */
export function markCallProcessed(
  db: ProjectAgentDb,
  callId: string,
  processedAt: number,
  outcome?: unknown
): void {
  db.insert(processedCalls)
    .values({
      callId,
      processedAt,
      outcome: outcome === undefined ? null : JSON.stringify(outcome),
    })
    .onConflictDoNothing({ target: processedCalls.callId })
    .run();
}

/** Forgets calls processed before `olderThanMs`; returns how many were removed. */
export function pruneProcessedCalls(db: ProjectAgentDb, olderThanMs: number): number {
  return db.delete(processedCalls).where(lt(processedCalls.processedAt, olderThanMs)).run().changes;
}

function parseOutcome(raw: string | null): unknown {
  if (raw === null) return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}
