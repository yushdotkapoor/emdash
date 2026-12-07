import type { AgentStatus } from '@core/primitives/agents/api/agent-events';
import type {
  FindingOutcome,
  ModelTier,
  Worker,
  WorkerRole,
  WorkerStatus,
} from '@core/primitives/project-agent/api/types';

/** Display vocabulary for workers, shared by the sidebar, the Team panel and the banner. */

export const TIER_LABELS: Record<ModelTier, string> = {
  light: 'Light',
  standard: 'Standard',
  max: 'Max',
};

export const ROLE_LABELS: Record<WorkerRole, string> = {
  investigator: 'Investigator',
  implementer: 'Implementer',
  reviewer: 'Reviewer',
  custom: 'Custom',
};

export const WORKER_STATUS_LABELS: Record<WorkerStatus, string> = {
  spawning: 'Starting',
  running: 'Working',
  'awaiting-input': 'Awaiting input',
  reported: 'Reported',
  failed: 'Failed',
  stopped: 'Stopped',
};

export const OUTCOME_LABELS: Record<FindingOutcome, string> = {
  done: 'Done',
  blocked: 'Blocked',
  failed: 'Failed',
  'needs-decision': 'Needs decision',
};

/** The shared agent status indicator's state for a worker; `null` shows no indicator. */
export function workerIndicatorStatus(status: WorkerStatus): AgentStatus | null {
  switch (status) {
    case 'spawning':
    case 'running':
      return 'working';
    case 'awaiting-input':
      return 'awaiting-input';
    case 'reported':
      return 'completed';
    case 'failed':
      return 'error';
    case 'stopped':
      return null;
  }
}

export function isWorkerActive(status: WorkerStatus): boolean {
  return status === 'spawning' || status === 'running' || status === 'awaiting-input';
}

/** The model a worker runs on, as shown to the user. */
export function workerModelLabel(
  worker: Pick<Worker, 'requestedModel' | 'effectiveModel'>
): string {
  return worker.effectiveModel ?? worker.requestedModel ?? 'provider default';
}

/** True when the provider is running a different model than the one requested (spec 5.9). */
export function hasModelMismatch(
  worker: Pick<Worker, 'requestedModel' | 'effectiveModel'>
): boolean {
  return (
    worker.requestedModel !== null &&
    worker.effectiveModel !== null &&
    worker.effectiveModel !== worker.requestedModel
  );
}

/** "3 workers", "1 worktree". */
export function countNoun(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

/** What goes with a Project Agent when it is archived or deleted (spec 5.13). */
export function projectAgentRemovalNote(
  workers: readonly Pick<Worker, 'ownsTask' | 'role'>[]
): string {
  // Only an implementer's task has a worktree of its own; other workers' tasks are attached
  // to the project root or to an implementer's worktree.
  const worktrees = workers.filter(
    (worker) => worker.ownsTask && worker.role === 'implementer'
  ).length;
  return `This also removes ${countNoun(workers.length, 'worker')} and ${countNoun(worktrees, 'worktree')}.`;
}
