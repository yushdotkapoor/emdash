import { asc, eq } from 'drizzle-orm';
import type { ProjectAgent } from '@core/primitives/project-agent/api/types';
import type { ProjectAgentDb } from '../store/open-store';
import { projectAgents } from '../store/schema';

type AgentRow = typeof projectAgents.$inferSelect;

function toAgent(row: AgentRow): ProjectAgent {
  return {
    id: row.id,
    projectId: row.projectId,
    taskId: row.taskId,
    conversationId: row.conversationId,
    name: row.name,
    provider: row.provider,
    createdAt: row.createdAt,
  };
}

export function insertAgent(db: ProjectAgentDb, agent: ProjectAgent): void {
  db.insert(projectAgents).values(agent).run();
}

export function getAgent(db: ProjectAgentDb, id: string): ProjectAgent | null {
  const row = db.select().from(projectAgents).where(eq(projectAgents.id, id)).get();
  return row ? toAgent(row) : null;
}

export function getAgentByTask(db: ProjectAgentDb, taskId: string): ProjectAgent | null {
  const row = db.select().from(projectAgents).where(eq(projectAgents.taskId, taskId)).get();
  return row ? toAgent(row) : null;
}

export function getAgentByConversation(
  db: ProjectAgentDb,
  conversationId: string
): ProjectAgent | null {
  const row = db
    .select()
    .from(projectAgents)
    .where(eq(projectAgents.conversationId, conversationId))
    .get();
  return row ? toAgent(row) : null;
}

/** Project Agents in creation order; of one project, or of every project. */
export function listAgents(db: ProjectAgentDb, projectId?: string): ProjectAgent[] {
  const query = db.select().from(projectAgents);
  const rows =
    projectId === undefined
      ? query.orderBy(asc(projectAgents.createdAt), asc(projectAgents.id)).all()
      : query
          .where(eq(projectAgents.projectId, projectId))
          .orderBy(asc(projectAgents.createdAt), asc(projectAgents.id))
          .all();
  return rows.map(toAgent);
}

/** Points the Project Agent at the chat that took over from its old one, on another provider. */
export function moveAgentConversation(
  db: ProjectAgentDb,
  id: string,
  to: { conversationId: string; provider: string }
): void {
  db.update(projectAgents).set(to).where(eq(projectAgents.id, id)).run();
}

/** Removes the Project Agent row only; its workers and their rows are the caller's to remove. */
export function deleteAgent(db: ProjectAgentDb, id: string): void {
  db.delete(projectAgents).where(eq(projectAgents.id, id)).run();
}
