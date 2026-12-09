import { asc, eq, inArray } from 'drizzle-orm';
import { EMDASH_EVENT_KINDS } from '@core/primitives/project-agent/api/event-envelope';
import type { EventLabel } from '../orchestrator/event-labels';
import type { ProjectAgentDb } from '../store/open-store';
import { projectAgentInbox } from '../store/schema';

/** An event stored for a Project Agent until its session takes it. */
export type StoredInboxEvent = {
  id: string;
  projectId: string;
  projectAgentId: string;
  label: EventLabel;
  body: string;
  createdAt: number;
};

const KINDS: ReadonlySet<string> = new Set(EMDASH_EVENT_KINDS);
const REFERENCES = ['workerId', 'findingId', 'planItemId', 'fromAgentId', 'messageId'] as const;

/** A stored label, read back defensively: an unreadable one becomes a plain notice. */
function toLabel(text: string): EventLabel {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    raw = null;
  }
  const record = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const kind = typeof record.kind === 'string' && KINDS.has(record.kind) ? record.kind : 'notice';
  const label = { kind } as EventLabel;
  for (const key of REFERENCES) {
    const value = record[key];
    if (typeof value === 'string') label[key] = value;
  }
  return label;
}

export function insertInboxEvent(db: ProjectAgentDb, event: StoredInboxEvent): void {
  db.insert(projectAgentInbox)
    .values({
      id: event.id,
      projectId: event.projectId,
      projectAgentId: event.projectAgentId,
      label: JSON.stringify(event.label),
      body: event.body,
      createdAt: event.createdAt,
    })
    .run();
}

/** A Project Agent's unread events, oldest first. */
export function listInbox(db: ProjectAgentDb, projectAgentId: string): StoredInboxEvent[] {
  return db
    .select()
    .from(projectAgentInbox)
    .where(eq(projectAgentInbox.projectAgentId, projectAgentId))
    .orderBy(asc(projectAgentInbox.seq))
    .all()
    .map((row) => ({
      id: row.id,
      projectId: row.projectId,
      projectAgentId: row.projectAgentId,
      label: toLabel(row.label),
      body: row.body,
      createdAt: row.createdAt,
    }));
}

/** Removes the events that were handed to the agent's session. */
export function deleteInboxEvents(db: ProjectAgentDb, ids: readonly string[]): void {
  if (ids.length === 0) return;
  db.delete(projectAgentInbox)
    .where(inArray(projectAgentInbox.id, [...ids]))
    .run();
}

/** The Project Agents of a project that have unread events. */
export function listInboxAgentIds(db: ProjectAgentDb, projectId: string): string[] {
  return db
    .selectDistinct({ id: projectAgentInbox.projectAgentId })
    .from(projectAgentInbox)
    .where(eq(projectAgentInbox.projectId, projectId))
    .all()
    .map((row) => row.id);
}
