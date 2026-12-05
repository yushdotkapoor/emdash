import {
  planSetInputSchema,
  planUpdateInputSchema,
  type PlanSetInput,
  type PlanUpdateInput,
} from '@emdash/core/runtimes/agent-channel/api';
import { err, ok } from '@emdash/shared';
import {
  PLAN_MAX_ITEMS,
  type PlanItem,
  type ProjectAgent,
  type Worker,
} from '@core/primitives/project-agent/api/types';
import {
  assignPlanWorker,
  getPlanItem,
  listPlan,
  setPlan,
  updatePlanItem,
  type PlanItemPatch,
} from '../repo/plan-repo';
import { updateWorker } from '../repo/workers-repo';
import {
  tool,
  toolFailure,
  type TeamRuntime,
  type ToolFailure,
  type ToolHandlers,
  type ToolResult,
} from './ports';

type Issue = { path: PropertyKey[]; message: string };

function invalidInput(issues: readonly Issue[]): ToolFailure {
  const detail = issues
    .slice(0, 5)
    .map((issue) => `${issue.path.map(String).join('.') || 'input'}: ${issue.message}`)
    .join('; ');
  return toolFailure('invalid-input', `The input is not valid. ${detail}`);
}

function unknownItem(itemId: string): ToolFailure {
  return toolFailure(
    'unknown-plan-item',
    `There is no plan item ${itemId}. Call get_plan for the ids.`
  );
}

function tooLarge(size: number): ToolFailure {
  return toolFailure(
    'plan-too-large',
    `A plan holds at most ${PLAN_MAX_ITEMS} items and this would make ${size}. Merge small steps into one item per unit of work a worker could own, or finish or drop the items still in progress.`
  );
}

/**
 * A Project Agent's plan (follow-up spec, section 5): the plan tools, and the assignment of
 * workers to plan items. Whose plan a call concerns is always the calling conversation's
 * Project Agent; no input names an agent, and an item of another agent is never touched.
 */
export function createPlanTools(runtime: TeamRuntime) {
  const { deps } = runtime;
  const { db } = deps.service;

  /** One of the calling Project Agent's own plan items, or the typed refusal. */
  function ownItem(agent: ProjectAgent, itemId: string): PlanItem | ToolFailure {
    const item = getPlanItem(db, itemId);
    if (!item) return unknownItem(itemId);
    if (item.projectAgentId !== agent.id) {
      return toolFailure('not-allowed', "That plan item belongs to another Project Agent's plan.");
    }
    return item;
  }

  /**
   * Assigns a worker to one of its own Project Agent's plan items and remembers the item on
   * the worker, so its next report names it. With `start`, a `planned` item becomes
   * `in-progress`. Synchronous; the caller pokes the team view.
   */
  function assign(worker: Worker, itemId: string, options: { start: boolean }): PlanItem | null {
    const item = getPlanItem(db, itemId);
    if (!item || item.projectAgentId !== worker.projectAgentId) return null;
    const assigned = assignPlanWorker(db, itemId, worker.id, {
      now: deps.now(),
      start: options.start,
    });
    if (assigned) updateWorker(db, worker.id, { planItemId: itemId });
    return assigned;
  }

  const handlers: ToolHandlers = {
    plan_set: tool<PlanSetInput>(async (ctx, raw): Promise<ToolResult> => {
      // The limits hold here whatever the channel let through (an older daemon, say).
      const size: unknown = (raw as { items?: unknown } | null)?.items;
      if (Array.isArray(size) && size.length > PLAN_MAX_ITEMS) return err(tooLarge(size.length));
      const input = planSetInputSchema.safeParse(raw);
      if (!input.success) return err(invalidInput(input.error.issues));

      const result = setPlan(db, ctx.projectAgent.id, input.data.items, {
        newId: deps.newId,
        now: deps.now,
      });
      if (!result.ok) return err(tooLarge(result.size));
      deps.service.pokeTeam(ctx.projectAgent.projectId);
      return ok({
        items: result.items,
        keptItemIds: result.keptItemIds,
        ...(result.keptItemIds.length > 0
          ? {
              note: 'The items in keptItemIds were not in your list but are in-progress or in-review, so they were kept at the end. Set them to done or dropped with plan_update if they should go.',
            }
          : {}),
      });
    }),

    plan_update: tool<PlanUpdateInput>(async (ctx, raw): Promise<ToolResult> => {
      const input = planUpdateInputSchema.safeParse(raw);
      if (!input.success) return err(invalidInput(input.error.issues));
      const { itemId, status, title, detail, note, position } = input.data;
      const patch: PlanItemPatch = {
        ...(status !== undefined ? { status } : {}),
        ...(title !== undefined ? { title } : {}),
        ...(detail !== undefined ? { detail } : {}),
        // An empty note clears it.
        ...(note !== undefined ? { note: note.trim() === '' ? null : note } : {}),
        ...(position !== undefined ? { position } : {}),
      };
      if (Object.keys(patch).length === 0) {
        return err(
          toolFailure(
            'invalid-input',
            'Give at least one of status, title, detail, note or position to change.'
          )
        );
      }
      const item = ownItem(ctx.projectAgent, itemId);
      if ('code' in item) return err(item);
      const updated = updatePlanItem(db, item.id, patch, deps.now());
      if (!updated) return err(unknownItem(itemId));
      deps.service.pokeTeam(ctx.projectAgent.projectId);
      return ok({ item: updated });
    }),

    get_plan: tool<Record<string, never>>(async (ctx) =>
      ok({ items: listPlan(db, ctx.projectAgent.id) })
    ),
  };

  return { handlers, ownItem, assign };
}

export type PlanTools = ReturnType<typeof createPlanTools>;
