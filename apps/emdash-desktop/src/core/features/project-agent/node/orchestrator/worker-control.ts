import { err, ok, type Result } from '@emdash/shared';
import type { Worker } from '@core/primitives/project-agent/api/types';
import { isTerminalWorkerStatus } from '@core/primitives/project-agent/api/worker-state';
import { errorMessage, type Failure, type TeamRuntime } from './ports';
import type { SessionObserver } from './session-observer';
import { applyWorkerEvent } from './worker-updates';

/** Stops workers: the one operation behind `stop_worker`, the UI's stop and the cascades. */
export function createWorkerControl(runtime: TeamRuntime, observer: SessionObserver) {
  const { deps } = runtime;

  /**
   * Cancels a worker's turn, ends its session and marks it stopped (spec 5.13); its worktree
   * and transcript stay. Fails when the host cannot be reached, unless `force` is set: then
   * the worker is marked stopped whatever could be done to its session.
   */
  async function stop(
    worker: Worker,
    reason: string,
    options: { force?: boolean } = {}
  ): Promise<Result<void, Failure>> {
    if (isTerminalWorkerStatus(worker.status)) {
      observer.unwatch(worker.id);
      return ok<void>(undefined);
    }
    const access = await runtime.access(worker.projectId);
    if (!access.success && options.force !== true) return err({ message: access.error.message });
    // Unwatched first: the session closing because of the stop is not a failure.
    observer.unwatch(worker.id);
    if (access.success) {
      const { client, link } = access.data;
      try {
        await client.acp.cancelTurn({ conversationId: worker.conversationId });
        const terminated = await client.acp.terminate({ conversationId: worker.conversationId });
        if (!terminated.success) throw new Error(errorMessage(terminated.error));
        await link.unregister(worker.conversationId);
      } catch (error) {
        deps.logger.warn("Project Agent: could not end a worker's session cleanly", {
          workerId: worker.id,
          error: errorMessage(error),
        });
        if (options.force !== true) {
          return err({ message: `The session could not be ended: ${errorMessage(error)}` });
        }
      }
    }
    applyWorkerEvent(deps, worker.id, 'stopped', reason);
    return ok<void>(undefined);
  }

  return { stop };
}

export type WorkerControl = ReturnType<typeof createWorkerControl>;
