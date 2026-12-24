import { asc, eq, inArray } from 'drizzle-orm';
import {
  modelTierSchema,
  workerRoleSchema,
  workerStatusSchema,
  workKindSchema,
  type Worker,
} from '@core/primitives/project-agent/api/types';
import { NON_TERMINAL_WORKER_STATUSES } from '@core/primitives/project-agent/api/worker-state';
import type { ProjectAgentDb } from '../store/open-store';
import { projectAgentFindings, projectAgentWorkers } from '../store/schema';

type WorkerRow = typeof projectAgentWorkers.$inferSelect;

export type WorkerPatch = Partial<
  Pick<
    Worker,
    | 'status'
    | 'statusReason'
    | 'effectiveModel'
    | 'requestedModel'
    | 'tier'
    | 'endedAt'
    | 'planItemId'
    | 'effort'
    | 'contextTokens'
    | 'lastActiveAt'
  >
>;

function toWorker(row: WorkerRow): Worker {
  return {
    id: row.id,
    projectAgentId: row.projectAgentId,
    projectId: row.projectId,
    taskId: row.taskId,
    conversationId: row.conversationId,
    ownsTask: row.ownsTask,
    role: workerRoleSchema.catch('custom').parse(row.role),
    title: row.title,
    brief: row.brief,
    tier: modelTierSchema.catch('standard').parse(row.tier),
    tierReason: row.tierReason,
    provider: row.provider,
    requestedModel: row.requestedModel,
    effectiveModel: row.effectiveModel,
    // An unreadable snapshot reads as no rules; the column helper logs the warning.
    rules: row.rulesSnapshot?.rules ?? [],
    targetWorkerId: row.targetWorkerId,
    status: workerStatusSchema.catch('failed').parse(row.status),
    statusReason: row.statusReason,
    createdAt: row.createdAt,
    endedAt: row.endedAt,
    // Absent, not null, without one: a worker reads as it did before plans existed.
    ...(row.planItemId === null ? {} : { planItemId: row.planItemId }),
    ...(row.effort === null ? {} : { effort: row.effort }),
    ...(row.contextTokens === null ? {} : { contextTokens: row.contextTokens }),
    ...(row.lastActiveAt === null ? {} : { lastActiveAt: row.lastActiveAt }),
    ...(row.kind === null ? {} : { kind: workKindSchema.catch('other').parse(row.kind) }),
  };
}

export function insertWorker(db: ProjectAgentDb, worker: Worker): void {
  const { rules, ...columns } = worker;
  db.insert(projectAgentWorkers)
    .values({ ...columns, rulesSnapshot: { version: '1', rules } })
    .run();
}

export function getWorker(db: ProjectAgentDb, id: string): Worker | null {
  const row = db.select().from(projectAgentWorkers).where(eq(projectAgentWorkers.id, id)).get();
  return row ? toWorker(row) : null;
}

export function getWorkerByConversation(db: ProjectAgentDb, conversationId: string): Worker | null {
  const row = db
    .select()
    .from(projectAgentWorkers)
    .where(eq(projectAgentWorkers.conversationId, conversationId))
    .get();
  return row ? toWorker(row) : null;
}

/** The workers of one Project Agent, in creation order. */
export function listWorkers(db: ProjectAgentDb, projectAgentId: string): Worker[] {
  return db
    .select()
    .from(projectAgentWorkers)
    .where(eq(projectAgentWorkers.projectAgentId, projectAgentId))
    .orderBy(asc(projectAgentWorkers.createdAt), asc(projectAgentWorkers.id))
    .all()
    .map(toWorker);
}

/** Every worker, of any project, that is not failed or stopped. */
export function listNonTerminal(db: ProjectAgentDb): Worker[] {
  return db
    .select()
    .from(projectAgentWorkers)
    .where(inArray(projectAgentWorkers.status, [...NON_TERMINAL_WORKER_STATUSES]))
    .orderBy(asc(projectAgentWorkers.createdAt), asc(projectAgentWorkers.id))
    .all()
    .map(toWorker);
}

/**
 * The workers whose session lives on a task: the one worker the task was created for, or, for
 * a task of an earlier build, every worker that shared it.
 */
export function listByTask(db: ProjectAgentDb, taskId: string): Worker[] {
  return db
    .select()
    .from(projectAgentWorkers)
    .where(eq(projectAgentWorkers.taskId, taskId))
    .orderBy(asc(projectAgentWorkers.createdAt), asc(projectAgentWorkers.id))
    .all()
    .map(toWorker);
}

/** Records that the worker now has the task `taskId` to itself. */
export function rehomeWorker(db: ProjectAgentDb, id: string, taskId: string): void {
  db.update(projectAgentWorkers)
    .set({ taskId, ownsTask: true })
    .where(eq(projectAgentWorkers.id, id))
    .run();
}

/** Applies the given fields. The rule snapshot is never part of a patch: it is fixed at spawn. */
export function updateWorker(db: ProjectAgentDb, id: string, patch: WorkerPatch): void {
  const set: WorkerPatch = {};
  if (patch.status !== undefined) set.status = patch.status;
  if (patch.statusReason !== undefined) set.statusReason = patch.statusReason;
  if (patch.effectiveModel !== undefined) set.effectiveModel = patch.effectiveModel;
  if (patch.requestedModel !== undefined) set.requestedModel = patch.requestedModel;
  if (patch.tier !== undefined) set.tier = patch.tier;
  if (patch.endedAt !== undefined) set.endedAt = patch.endedAt;
  if (patch.planItemId !== undefined) set.planItemId = patch.planItemId;
  if (patch.effort !== undefined) set.effort = patch.effort;
  if (patch.contextTokens !== undefined) set.contextTokens = patch.contextTokens;
  if (patch.lastActiveAt !== undefined) set.lastActiveAt = patch.lastActiveAt;
  if (Object.keys(set).length === 0) return;
  db.update(projectAgentWorkers).set(set).where(eq(projectAgentWorkers.id, id)).run();
}

/** Points the worker at the chat that took over from its old one, on another provider. */
export function moveWorkerConversation(
  db: ProjectAgentDb,
  id: string,
  to: { conversationId: string; provider: string; requestedModel: string | null }
): void {
  db.update(projectAgentWorkers)
    .set({ ...to, effectiveModel: null, effort: null, contextTokens: null, lastActiveAt: null })
    .where(eq(projectAgentWorkers.id, id))
    .run();
}

/** Removes a worker and what it reported. Its task and conversation are not touched. */
export function deleteWorker(db: ProjectAgentDb, id: string): void {
  db.transaction((tx) => {
    tx.delete(projectAgentFindings).where(eq(projectAgentFindings.workerId, id)).run();
    tx.delete(projectAgentWorkers).where(eq(projectAgentWorkers.id, id)).run();
  });
}
