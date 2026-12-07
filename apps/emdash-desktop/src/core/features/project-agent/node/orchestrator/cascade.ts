import type {
  InterceptedTask,
  TaskLifecycleInterceptor,
} from '@core/features/tasks/api/node/task-lifecycle-interceptor';
import type { ProjectAgent, Worker } from '@core/primitives/project-agent/api/types';
import { isTerminalWorkerStatus } from '@core/primitives/project-agent/api/worker-state';
import type { DeleteTaskOptions } from '@core/primitives/tasks/api';
import { getAgent, getAgentByTask } from '../repo/agents-repo';
import { deleteAgentData } from '../repo/project-data';
import { listByTask, listWorkers } from '../repo/workers-repo';
import { errorMessage, type TeamRuntime } from './ports';
import type { SessionObserver } from './session-observer';
import type { WorkerControl } from './worker-control';
import { applyWorkerEvent } from './worker-updates';

export const TASK_REMOVED_REASON = 'task removed';

export type Cascade = TaskLifecycleInterceptor & {
  /** A task was deleted or archived: the workers whose session lived on it are stopped. */
  onWorkerTaskRemoved(taskId: string): Promise<void>;
};

/**
 * What archive and delete mean for a team (spec 5.13). A Project Agent's task takes its
 * workers and their tasks with it, as one blocking operation; a worker's task that goes on
 * its own stops the workers on it and tells their Project Agent.
 */
export function createCascade(
  runtime: TeamRuntime,
  observer: SessionObserver,
  control: WorkerControl
): Cascade {
  const { deps } = runtime;
  const { db } = deps.service;
  /** Project Agents whose own cascade is running: their workers' tasks go without a notice. */
  const cascading = new Set<string>();

  /**
   * The tasks created for workers of the agent, in creation order, each once. A worker of an
   * earlier build that shared the agent's task owns none, so nothing is listed for it.
   */
  function workerTasks(
    agent: ProjectAgent,
    workers: Worker[]
  ): { taskId: string; title: string }[] {
    const seen = new Set<string>([agent.taskId]);
    const owned: { taskId: string; title: string }[] = [];
    for (const worker of workers) {
      if (!worker.ownsTask || seen.has(worker.taskId)) continue;
      seen.add(worker.taskId);
      owned.push({ taskId: worker.taskId, title: worker.title });
    }
    return owned;
  }

  /** Ends every session of the team before any task is touched. */
  async function stopTeam(workers: Worker[], reason: string): Promise<void> {
    for (const worker of workers) {
      try {
        await control.stop(worker, reason, { force: true });
      } catch (error) {
        deps.logger.warn('Project Agent: could not stop a worker before its task went', {
          workerId: worker.id,
          error: errorMessage(error),
        });
      }
    }
  }

  async function unregisterTeam(agent: ProjectAgent, workers: Worker[]): Promise<void> {
    const access = await runtime.access(agent.projectId);
    if (!access.success) return;
    for (const conversationId of [
      ...workers.map((worker) => worker.conversationId),
      agent.conversationId,
    ]) {
      try {
        await access.data.link.unregister(conversationId);
      } catch (error) {
        deps.logger.warn('Project Agent: could not unregister a channel session', {
          conversationId,
          error: errorMessage(error),
        });
      }
    }
  }

  async function withCascade<T>(agent: ProjectAgent, work: () => Promise<T>): Promise<T> {
    cascading.add(agent.id);
    try {
      return await work();
    } finally {
      cascading.delete(agent.id);
    }
  }

  const agentOf = (task: InterceptedTask): ProjectAgent | null =>
    task.type === 'project-agent' ? getAgentByTask(db, task.id) : null;

  return {
    claims: (task) => agentOf(task) !== null,

    covers(task, taskIds) {
      const agent = agentOf(task);
      if (!agent) return [];
      const owned = new Set(
        workerTasks(agent, listWorkers(db, agent.id)).map((entry) => entry.taskId)
      );
      return taskIds.filter((taskId) => owned.has(taskId));
    },

    beforeRemove(taskId) {
      // The task operation ends the sessions on the task itself: that is not a failure.
      for (const worker of listByTask(db, taskId)) observer.unwatch(worker.id);
    },

    async archive(task) {
      const agent = agentOf(task);
      if (!agent) throw new Error('This task is not a Project Agent.');
      await withCascade(agent, async () => {
        const workers = listWorkers(db, agent.id);
        await stopTeam(workers, 'Project Agent archived');
        for (const { taskId } of workerTasks(agent, workers)) {
          try {
            if (await deps.tasks.exists(taskId)) await deps.tasks.archive(agent.projectId, taskId);
          } catch (error) {
            deps.logger.warn("Project Agent: could not archive a worker's task", {
              taskId,
              error: errorMessage(error),
            });
          }
        }
        await deps.tasks.archive(agent.projectId, agent.taskId);
      });
      // The rows stay: an archived Project Agent can be restored with its history.
      deps.service.pokeTeam(agent.projectId);
    },

    async delete(task, options?: DeleteTaskOptions) {
      const agent = agentOf(task);
      if (!agent) throw new Error('This task is not a Project Agent.');
      const leftovers: string[] = [];
      const survivors: string[] = [];
      const workers = listWorkers(db, agent.id);
      await withCascade(agent, async () => {
        await stopTeam(workers, 'Project Agent deleted');
        for (const { taskId, title } of workerTasks(agent, workers)) {
          try {
            // Gone already when an earlier, partly failed delete is tried again.
            if (!(await deps.tasks.exists(taskId))) continue;
            const leftover = await deps.tasks.delete(agent.projectId, taskId, options);
            if (leftover !== null) leftovers.push(leftover);
          } catch (error) {
            survivors.push(`The task of worker "${title}" was not deleted: ${errorMessage(error)}`);
          }
        }
        // Worker tasks are shown only under their Project Agent. While one is still there the
        // agent stays, so the delete can be tried again and nothing is left out of sight.
        if (survivors.length > 0) {
          deps.service.pokeTeam(agent.projectId);
          throw new Error([...survivors, ...leftovers].join(' '));
        }
        // Throws when the agent's own task stays; the agent then stays too, to retry.
        const leftover = await deps.tasks.delete(agent.projectId, agent.taskId, options);
        if (leftover !== null) leftovers.push(leftover);
      });
      await unregisterTeam(agent, workers);
      observer.unwatchAgent(agent.id);
      deleteAgentData(db, agent.id);
      deps.service.pokeTeam(agent.projectId);
      return { leftovers };
    },

    async onWorkerTaskRemoved(taskId) {
      try {
        const stopped = new Map<string, Worker[]>();
        for (const worker of listByTask(db, taskId)) {
          if (isTerminalWorkerStatus(worker.status) || cascading.has(worker.projectAgentId)) {
            continue;
          }
          observer.unwatch(worker.id);
          if (!applyWorkerEvent(deps, worker.id, 'stopped', TASK_REMOVED_REASON)) continue;
          const list = stopped.get(worker.projectAgentId) ?? [];
          list.push(worker);
          stopped.set(worker.projectAgentId, list);
        }
        for (const [projectAgentId, workers] of stopped) {
          const agent = getAgent(db, projectAgentId);
          if (!agent) continue;
          const access = await runtime.access(agent.projectId);
          if (access.success) {
            for (const worker of workers) {
              await access.data.link.unregister(worker.conversationId).catch(() => undefined);
            }
          }
          // The agent's own task going takes its workers along; there is nobody left to tell.
          if (agent.taskId === taskId) continue;
          const names = workers
            .map((worker) => `"${worker.title}" (id ${worker.id}, ${worker.role})`)
            .join(', ');
          const [only] = workers;
          await observer.notifyProjectAgent(
            agent,
            // The label names a worker only when the notice is about exactly one.
            {
              kind: 'worker-stopped',
              ...(workers.length === 1 && only ? { workerId: only.id } : {}),
            },
            `emdash notice: the task these workers ran on was removed, so they were stopped: ${names}. Their findings so far are kept. Decide whether to replace them or tell the user.`
          );
        }
      } catch (error) {
        // Called from task hooks: a failure here must never fail the task operation.
        deps.logger.warn('Project Agent: could not handle a removed worker task', {
          taskId,
          error: errorMessage(error),
        });
      }
    },
  };
}
