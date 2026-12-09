import { eq, inArray } from 'drizzle-orm';
import type { ProjectAgentDb } from '../store/open-store';
import {
  planItems,
  projectAgentFindings,
  projectAgentInbox,
  projectAgentMessages,
  projectAgentRuleProposals,
  projectAgentRules,
  projectAgents,
  projectAgentSettings,
  projectAgentWorkers,
  toolCallRecords,
} from '../store/schema';

/**
 * Removes every row of a project. The store has no foreign keys into the app database, so
 * this is what the project-deleted hook and the startup sweep call.
 */
export function deleteProjectData(db: ProjectAgentDb, projectId: string): void {
  db.transaction((tx) => {
    const workerIds = tx
      .select({ id: projectAgentWorkers.id })
      .from(projectAgentWorkers)
      .where(eq(projectAgentWorkers.projectId, projectId));
    tx.delete(projectAgentFindings).where(inArray(projectAgentFindings.workerId, workerIds)).run();
    tx.delete(projectAgentMessages).where(eq(projectAgentMessages.projectId, projectId)).run();
    tx.delete(projectAgentInbox).where(eq(projectAgentInbox.projectId, projectId)).run();
    tx.delete(projectAgentWorkers).where(eq(projectAgentWorkers.projectId, projectId)).run();
    // Plan rows carry no project id: they go by their agent, while its row is still there.
    const agentIds = tx
      .select({ id: projectAgents.id })
      .from(projectAgents)
      .where(eq(projectAgents.projectId, projectId));
    tx.delete(planItems).where(inArray(planItems.projectAgentId, agentIds)).run();
    tx.delete(toolCallRecords).where(inArray(toolCallRecords.projectAgentId, agentIds)).run();
    tx.delete(projectAgents).where(eq(projectAgents.projectId, projectId)).run();
    tx.delete(projectAgentRuleProposals)
      .where(eq(projectAgentRuleProposals.projectId, projectId))
      .run();
    tx.delete(projectAgentRules).where(eq(projectAgentRules.projectId, projectId)).run();
    tx.delete(projectAgentSettings).where(eq(projectAgentSettings.projectId, projectId)).run();
  });
}

/**
 * Removes a Project Agent with its workers, their findings, its plan, its tool call records
 * and the team's messages.
 */
export function deleteAgentData(db: ProjectAgentDb, projectAgentId: string): void {
  db.transaction((tx) => {
    const workerIds = tx
      .select({ id: projectAgentWorkers.id })
      .from(projectAgentWorkers)
      .where(eq(projectAgentWorkers.projectAgentId, projectAgentId));
    tx.delete(projectAgentFindings).where(inArray(projectAgentFindings.workerId, workerIds)).run();
    tx.delete(projectAgentMessages)
      .where(eq(projectAgentMessages.projectAgentId, projectAgentId))
      .run();
    tx.delete(projectAgentWorkers)
      .where(eq(projectAgentWorkers.projectAgentId, projectAgentId))
      .run();
    tx.delete(planItems).where(eq(planItems.projectAgentId, projectAgentId)).run();
    tx.delete(projectAgentInbox).where(eq(projectAgentInbox.projectAgentId, projectAgentId)).run();
    tx.delete(toolCallRecords).where(eq(toolCallRecords.projectAgentId, projectAgentId)).run();
    tx.delete(projectAgents).where(eq(projectAgents.id, projectAgentId)).run();
  });
}

/** Every project id that has at least one row in the store. */
export function listStoredProjectIds(db: ProjectAgentDb): string[] {
  const ids = new Set<string>();
  const tables = [
    projectAgents,
    projectAgentWorkers,
    projectAgentRules,
    projectAgentRuleProposals,
    projectAgentSettings,
    projectAgentMessages,
  ] as const;
  for (const table of tables) {
    for (const row of db.selectDistinct({ projectId: table.projectId }).from(table).all()) {
      ids.add(row.projectId);
    }
  }
  return [...ids];
}

/**
 * Removes the rows of every project that is not in `liveProjectIds` and returns how many
 * projects were removed. Pass every project the app database still has a row for.
 */
export function sweepMissingProjects(db: ProjectAgentDb, liveProjectIds: string[]): number {
  const live = new Set(liveProjectIds);
  const missing = listStoredProjectIds(db).filter((projectId) => !live.has(projectId));
  for (const projectId of missing) deleteProjectData(db, projectId);
  return missing.length;
}
