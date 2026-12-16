import { and, asc, desc, eq, gt, gte, isNull, or, sql, type SQL } from 'drizzle-orm';
import {
  modelTierSchema,
  type AgentMessage,
  type AgentRef,
} from '@core/primitives/project-agent/api/types';
import type { ProjectAgentDb } from '../store/open-store';
import { projectAgentMessages } from '../store/schema';

type MessageRow = typeof projectAgentMessages.$inferSelect;

function toRef(kind: string, id: string): AgentRef {
  return kind === 'project-agent' ? { kind: 'project-agent', id } : { kind: 'worker', id };
}

function toMessage(row: MessageRow): AgentMessage {
  const tier = modelTierSchema.safeParse(row.tier);
  return {
    id: row.id,
    projectId: row.projectId,
    projectAgentId: row.projectAgentId,
    from: toRef(row.fromKind, row.fromId),
    to: toRef(row.toKind, row.toId),
    body: row.body,
    inReplyTo: row.inReplyTo,
    createdAt: row.createdAt,
    deliveredAt: row.deliveredAt,
    ...(tier.success ? { tier: tier.data } : {}),
    ...(row.effort === null ? {} : { effort: row.effort }),
  };
}

function isFrom(ref: AgentRef): SQL | undefined {
  return and(eq(projectAgentMessages.fromKind, ref.kind), eq(projectAgentMessages.fromId, ref.id));
}

function isTo(ref: AgentRef): SQL | undefined {
  return and(eq(projectAgentMessages.toKind, ref.kind), eq(projectAgentMessages.toId, ref.id));
}

export function insertMessage(db: ProjectAgentDb, message: AgentMessage): void {
  db.insert(projectAgentMessages)
    .values({
      id: message.id,
      projectId: message.projectId,
      projectAgentId: message.projectAgentId,
      fromKind: message.from.kind,
      fromId: message.from.id,
      toKind: message.to.kind,
      toId: message.to.id,
      body: message.body,
      inReplyTo: message.inReplyTo,
      createdAt: message.createdAt,
      deliveredAt: message.deliveredAt,
      tier: message.tier,
      effort: message.effort,
    })
    .run();
}

export function markDelivered(db: ProjectAgentDb, id: string, at: number): void {
  db.update(projectAgentMessages)
    .set({ deliveredAt: at })
    .where(eq(projectAgentMessages.id, id))
    .run();
}

/**
 * The messages an agent received or sent, in send order. With `sinceId`, only those stored
 * after that message; an unknown `sinceId` gives them all.
 */
export function listFor(db: ProjectAgentDb, ref: AgentRef, sinceId?: string): AgentMessage[] {
  const since =
    sinceId === undefined
      ? undefined
      : db
          .select({ seq: projectAgentMessages.seq })
          .from(projectAgentMessages)
          .where(eq(projectAgentMessages.id, sinceId))
          .get();
  const involved = or(isFrom(ref), isTo(ref));
  return db
    .select()
    .from(projectAgentMessages)
    .where(since ? and(involved, gt(projectAgentMessages.seq, since.seq)) : involved)
    .orderBy(asc(projectAgentMessages.seq))
    .all()
    .map(toMessage);
}

/**
 * The latest `limit` messages of a Project Agent's team, newest last: those logged under the
 * team, and those another Project Agent sent to this one (logged under the sender's team).
 */
export function listForTeam(
  db: ProjectAgentDb,
  projectAgentId: string,
  limit: number
): AgentMessage[] {
  return db
    .select()
    .from(projectAgentMessages)
    .where(
      or(
        eq(projectAgentMessages.projectAgentId, projectAgentId),
        and(
          eq(projectAgentMessages.toKind, 'project-agent'),
          eq(projectAgentMessages.toId, projectAgentId)
        )
      )
    )
    .orderBy(desc(projectAgentMessages.seq))
    .limit(Math.max(0, Math.floor(limit)))
    .all()
    .reverse()
    .map(toMessage);
}

/** Messages stored but not yet delivered to their recipient, in send order. */
export function listUndelivered(db: ProjectAgentDb): AgentMessage[] {
  return db
    .select()
    .from(projectAgentMessages)
    .where(isNull(projectAgentMessages.deliveredAt))
    .orderBy(asc(projectAgentMessages.seq))
    .all()
    .map(toMessage);
}

/**
 * How many messages a team logged at or after `sinceMs`, optionally from one sender and/or to
 * one recipient. The loop guard's per-pair and per-team limits both read this.
 */
export function countSince(
  db: ProjectAgentDb,
  where: { projectAgentId: string; from?: AgentRef; to?: AgentRef },
  sinceMs: number
): number {
  const row = db
    .select({ count: sql<number>`count(*)` })
    .from(projectAgentMessages)
    .where(
      and(
        eq(projectAgentMessages.projectAgentId, where.projectAgentId),
        gte(projectAgentMessages.createdAt, sinceMs),
        where.from ? isFrom(where.from) : undefined,
        where.to ? isTo(where.to) : undefined
      )
    )
    .get();
  return row?.count ?? 0;
}
