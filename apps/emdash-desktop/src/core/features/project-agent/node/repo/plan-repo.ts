import { asc, eq } from 'drizzle-orm';
import {
  PLAN_MAX_ITEMS,
  planItemStatusSchema,
  type PlanItem,
  type PlanItemStatus,
  type Worker,
} from '@core/primitives/project-agent/api/types';
import type { ProjectAgentDb } from '../store/open-store';
import { planItems } from '../store/schema';

type PlanRow = typeof planItems.$inferSelect;
/** The database, or the transaction a write runs in. */
type PlanStore = Pick<ProjectAgentDb, 'select' | 'insert' | 'update' | 'delete'>;

/** One item of the list `setPlan` replaces the plan with. */
export type PlanSetItem = { id?: string; title: string; detail?: string };

export type SetPlanResult =
  | {
      ok: true;
      /** The whole plan after the change, in order. */
      items: PlanItem[];
      /** Items left out of the input that were kept, at the end, because work is under way. */
      keptItemIds: string[];
    }
  /** Nothing was changed: the plan would have had `size` items, more than the limit. */
  | { ok: false; reason: 'too-large'; size: number };

/** The fields `updatePlanItem` may change; an absent field is left as it is. */
export type PlanItemPatch = {
  status?: PlanItemStatus;
  title?: string;
  detail?: string;
  note?: string | null;
  /** The 0-based place to move the item to; clamped to the plan's length. */
  position?: number;
};

/** A removed-from-the-list item in one of these statuses is kept: someone is working on it. */
const UNDER_WAY: ReadonlySet<PlanItemStatus> = new Set(['in-progress', 'in-review']);

function toItem(row: PlanRow): PlanItem {
  return {
    id: row.id,
    projectAgentId: row.projectAgentId,
    title: row.title,
    detail: row.detail,
    status: planItemStatusSchema.catch('planned').parse(row.status),
    position: row.position,
    // An unreadable list reads as no workers; the column helper logs the warning.
    workerIds: row.workerIds?.ids ?? [],
    note: row.note,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function listIn(store: PlanStore, projectAgentId: string): PlanItem[] {
  return store
    .select()
    .from(planItems)
    .where(eq(planItems.projectAgentId, projectAgentId))
    .orderBy(asc(planItems.position), asc(planItems.createdAt), asc(planItems.id))
    .all()
    .map(toItem);
}

function getIn(store: PlanStore, id: string): PlanItem | null {
  const row = store.select().from(planItems).where(eq(planItems.id, id)).get();
  return row ? toItem(row) : null;
}

function writeItem(store: PlanStore, item: PlanItem): void {
  store
    .update(planItems)
    .set({
      title: item.title,
      detail: item.detail,
      status: item.status,
      position: item.position,
      workerIds: { version: '1', ids: item.workerIds },
      note: item.note,
      updatedAt: item.updatedAt,
    })
    .where(eq(planItems.id, item.id))
    .run();
}

/** A Project Agent's plan, ordered by position. */
export function listPlan(db: ProjectAgentDb, projectAgentId: string): PlanItem[] {
  return listIn(db, projectAgentId);
}

export function getPlanItem(db: ProjectAgentDb, id: string): PlanItem | null {
  return getIn(db, id);
}

/**
 * The plan item a worker is assigned to, while that item is still in its own Project Agent's
 * plan; null for a worker without one, or whose item was removed.
 */
export function getWorkerPlanItem(
  db: ProjectAgentDb,
  worker: Pick<Worker, 'projectAgentId' | 'planItemId'>
): PlanItem | null {
  if (worker.planItemId === undefined) return null;
  const item = getIn(db, worker.planItemId);
  return item && item.projectAgentId === worker.projectAgentId ? item : null;
}

/**
 * Replaces a Project Agent's plan with `input`, in one transaction.
 *
 * - An input item whose `id` is one of the agent's items keeps that row with its status,
 *   workers and note, and takes the new title, the new detail when one is given, and the new
 *   position. An id is honoured once; a repeat is a new item.
 * - An input item without an id, or with an id that is not one of the agent's items (another
 *   agent's included), becomes a new `planned` item with a fresh id.
 * - An existing item that is not in the input is removed, unless it is `in-progress` or
 *   `in-review`: those are kept after the input items, in their old order, and named in
 *   `keptItemIds`.
 *
 * Positions are 0..n-1 afterwards. Nothing changes when the result would exceed `maxItems`.
 */
export function setPlan(
  db: ProjectAgentDb,
  projectAgentId: string,
  input: readonly PlanSetItem[],
  options: { newId: () => string; now: () => number; maxItems?: number }
): SetPlanResult {
  const maxItems = options.maxItems ?? PLAN_MAX_ITEMS;
  return db.transaction((tx): SetPlanResult => {
    const now = options.now();
    const existing = listIn(tx, projectAgentId);
    const byId = new Map(existing.map((item) => [item.id, item]));
    const reused = new Set<string>();
    // Items another input entry names by id are not up for matching by title.
    const named = new Set(
      input.flatMap((entry) => (entry.id && byId.has(entry.id) ? [entry.id] : []))
    );
    // An agent often rewrites its plan with the same titles and no ids. Such an entry is the
    // existing item of that title, so its status, note and workers are not thrown away.
    const sameTitle = (title: string): PlanItem | undefined =>
      existing.find((item) => item.title === title && !reused.has(item.id) && !named.has(item.id));

    const listed = input.map((entry): { item: PlanItem; isNew: boolean } => {
      const byGivenId = entry.id === undefined ? undefined : byId.get(entry.id);
      const known = byGivenId && !reused.has(byGivenId.id) ? byGivenId : sameTitle(entry.title);
      if (known && !reused.has(known.id)) {
        reused.add(known.id);
        return {
          item: { ...known, title: entry.title, detail: entry.detail ?? known.detail },
          isNew: false,
        };
      }
      return {
        item: {
          id: options.newId(),
          projectAgentId,
          title: entry.title,
          detail: entry.detail ?? '',
          status: 'planned',
          position: 0,
          workerIds: [],
          note: null,
          createdAt: now,
          updatedAt: now,
        },
        isNew: true,
      };
    });
    const unlisted = existing.filter((item) => !reused.has(item.id));
    const kept = unlisted.filter((item) => UNDER_WAY.has(item.status));

    const next = [...listed, ...kept.map((item) => ({ item, isNew: false }))];
    if (next.length > maxItems) return { ok: false, reason: 'too-large', size: next.length };

    for (const item of unlisted) {
      if (!UNDER_WAY.has(item.status)) tx.delete(planItems).where(eq(planItems.id, item.id)).run();
    }
    const items = next.map(({ item, isNew }, position): PlanItem => {
      if (isNew) {
        const created = { ...item, position };
        const { workerIds, ...columns } = created;
        tx.insert(planItems)
          .values({ ...columns, workerIds: { version: '1', ids: workerIds } })
          .run();
        return created;
      }
      const before = byId.get(item.id);
      const changed =
        before === undefined ||
        before.title !== item.title ||
        before.detail !== item.detail ||
        before.position !== position;
      if (!changed) return item;
      const updated = { ...item, position, updatedAt: now };
      writeItem(tx, updated);
      return updated;
    });
    return { ok: true, items, keptItemIds: kept.map((item) => item.id) };
  });
}

/**
 * Applies `patch` to one plan item, in one transaction, and returns the item; null when it
 * does not exist. A `position` moves the item there and renumbers its plan 0..n-1.
 */
export function updatePlanItem(
  db: ProjectAgentDb,
  id: string,
  patch: PlanItemPatch,
  now: number
): PlanItem | null {
  return db.transaction((tx) => {
    const current = getIn(tx, id);
    if (!current) return null;
    const next: PlanItem = { ...current };
    if (patch.status !== undefined) next.status = patch.status;
    if (patch.title !== undefined) next.title = patch.title;
    if (patch.detail !== undefined) next.detail = patch.detail;
    if (patch.note !== undefined) next.note = patch.note;

    if (patch.position !== undefined) {
      const others = listIn(tx, current.projectAgentId).filter((item) => item.id !== id);
      const target = Math.min(Math.max(Math.trunc(patch.position) || 0, 0), others.length);
      const order = [...others.slice(0, target), next, ...others.slice(target)];
      order.forEach((item, position) => {
        if (item.id === id) next.position = position;
        else if (item.position !== position) writeItem(tx, { ...item, position });
      });
    }

    const changed =
      next.status !== current.status ||
      next.title !== current.title ||
      next.detail !== current.detail ||
      next.note !== current.note ||
      next.position !== current.position;
    if (!changed) return current;
    next.updatedAt = now;
    writeItem(tx, next);
    return next;
  });
}

/**
 * Assigns a worker to a plan item, in one transaction: the worker joins `workerIds` (once),
 * and with `start` a `planned` item becomes `in-progress`. Returns the item, or null when it
 * does not exist.
 */
export function assignPlanWorker(
  db: ProjectAgentDb,
  id: string,
  workerId: string,
  options: { now: number; start: boolean }
): PlanItem | null {
  return db.transaction((tx) => {
    const current = getIn(tx, id);
    if (!current) return null;
    const assigned = current.workerIds.includes(workerId);
    const starts = options.start && current.status === 'planned';
    if (assigned && !starts) return current;
    const next: PlanItem = {
      ...current,
      workerIds: assigned ? current.workerIds : [...current.workerIds, workerId],
      status: starts ? 'in-progress' : current.status,
      updatedAt: options.now,
    };
    writeItem(tx, next);
    return next;
  });
}
