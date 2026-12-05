import { and, desc, eq, lte } from 'drizzle-orm';
import {
  planItemStatusSchema,
  TOOL_CALL_RECORDS_PER_AGENT,
  type ToolCallRecord,
} from '@core/primitives/project-agent/api/types';
import type { ProjectAgentDb } from '../store/open-store';
import { toolCallRecords } from '../store/schema';

type Row = typeof toolCallRecords.$inferSelect;

function toRecord(row: Row): ToolCallRecord {
  const planStatus = planItemStatusSchema.safeParse(row.planStatus);
  return {
    toolUseId: row.toolUseId,
    conversationId: row.conversationId,
    projectAgentId: row.projectAgentId,
    tool: row.tool,
    ok: row.ok,
    workerId: row.workerId,
    planItemId: row.planItemId,
    label: row.label,
    planStatus: planStatus.success ? planStatus.data : null,
    itemCount: row.itemCount,
    errorCode: row.errorCode,
    errorMessage: row.errorMessage,
    createdAt: row.createdAt,
  };
}

/**
 * Stores the record of one tool use. A conversation has one record per tool-use id: a call
 * answered again replaces what was stored, so the record says what the agent was told last.
 */
export function putToolCall(db: ProjectAgentDb, record: ToolCallRecord): void {
  const { toolUseId: _toolUseId, conversationId: _conversationId, ...rest } = record;
  db.insert(toolCallRecords)
    .values(record)
    .onConflictDoUpdate({
      target: [toolCallRecords.conversationId, toolCallRecords.toolUseId],
      set: rest,
    })
    .run();
}

/** The newest `limit` records of a Project Agent's team, oldest first. */
export function listToolCalls(
  db: ProjectAgentDb,
  projectAgentId: string,
  limit: number = TOOL_CALL_RECORDS_PER_AGENT
): ToolCallRecord[] {
  return db
    .select()
    .from(toolCallRecords)
    .where(eq(toolCallRecords.projectAgentId, projectAgentId))
    .orderBy(desc(toolCallRecords.seq))
    .limit(limit)
    .all()
    .reverse()
    .map(toRecord);
}

/** Forgets all but the newest `keep` records of a Project Agent; returns how many went. */
export function pruneToolCalls(db: ProjectAgentDb, projectAgentId: string, keep: number): number {
  const firstDropped = db
    .select({ seq: toolCallRecords.seq })
    .from(toolCallRecords)
    .where(eq(toolCallRecords.projectAgentId, projectAgentId))
    .orderBy(desc(toolCallRecords.seq))
    .limit(1)
    .offset(keep)
    .get();
  if (!firstDropped) return 0;
  return db
    .delete(toolCallRecords)
    .where(
      and(
        eq(toolCallRecords.projectAgentId, projectAgentId),
        lte(toolCallRecords.seq, firstDropped.seq)
      )
    )
    .run().changes;
}
