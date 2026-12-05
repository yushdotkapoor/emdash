import type { PlanItem, PlanItemStatus } from '@core/primitives/project-agent/api/types';

/** Display vocabulary for a Project Agent's plan, shared by the Team panel, sidebar and chat. */

export const PLAN_STATUS_LABELS: Record<PlanItemStatus, string> = {
  planned: 'Planned',
  'in-progress': 'In progress',
  'in-review': 'In review',
  done: 'Done',
  blocked: 'Blocked',
  dropped: 'Dropped',
};

export type PlanProgress = { done: number; total: number };

/** How far a plan is. Dropped items will not be done, so they count on neither side. */
export function planProgress(plan: readonly Pick<PlanItem, 'status'>[]): PlanProgress {
  let done = 0;
  let total = 0;
  for (const item of plan) {
    if (item.status === 'dropped') continue;
    total += 1;
    if (item.status === 'done') done += 1;
  }
  return { done, total };
}

/** "3 of 7 done"; a plan whose every item was dropped has nothing to count. */
export function planProgressLabel(progress: PlanProgress): string {
  if (progress.total === 0) return 'Nothing left to do';
  return `${progress.done} of ${progress.total} done`;
}

/** The plan in the order it is listed: by position, with dropped items moved to the end. */
export function planInDisplayOrder<T extends Pick<PlanItem, 'status' | 'position' | 'id'>>(
  plan: readonly T[]
): T[] {
  const byPosition = (a: T, b: T) => a.position - b.position || a.id.localeCompare(b.id);
  return [
    ...plan.filter((item) => item.status !== 'dropped').sort(byPosition),
    ...plan.filter((item) => item.status === 'dropped').sort(byPosition),
  ];
}
