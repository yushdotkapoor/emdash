import type { TaskLifecycleInterceptor } from '@core/features/tasks/api/node/task-lifecycle-interceptor';

/** The part of the tasks service the Project Agent lifecycle plugs into. */
export type TaskLifecyclePort = {
  setTaskLifecycleInterceptor(interceptor: TaskLifecycleInterceptor | null): void;
  on(
    name: 'task:deleted' | 'task:archived',
    handler: (taskId: string, projectId: string) => void | Promise<void>
  ): () => void;
};

/** The part of the orchestrator that owns what archive and delete mean for a team. */
export type TeamTaskLifecycle = {
  readonly taskLifecycle: TaskLifecycleInterceptor;
  onWorkerTaskRemoved(taskId: string): Promise<void>;
};

/**
 * Connects the tasks slice to the Project Agent lifecycle (spec 5.13): the archive and delete
 * of a Project Agent's task run as its cascade, and any other task that goes stops the
 * workers whose session lived on it. Returns the disconnect.
 */
export function connectProjectAgentTaskLifecycle(
  tasks: TaskLifecyclePort,
  team: TeamTaskLifecycle
): () => void {
  tasks.setTaskLifecycleInterceptor(team.taskLifecycle);
  const offDeleted = tasks.on('task:deleted', (taskId) => team.onWorkerTaskRemoved(taskId));
  const offArchived = tasks.on('task:archived', (taskId) => team.onWorkerTaskRemoved(taskId));
  return () => {
    offDeleted();
    offArchived();
    tasks.setTaskLifecycleInterceptor(null);
  };
}
