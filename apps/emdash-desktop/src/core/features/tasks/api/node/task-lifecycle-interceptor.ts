import { and, eq, isNull } from 'drizzle-orm';
import type { DeleteTaskOptions } from '@core/primitives/tasks/api';
import type { AppDb } from '@core/services/app-db/node/db';
import { tasks } from '@core/services/app-db/node/schema';

export type InterceptedTask = { id: string; projectId: string; type: string };

/**
 * Lets one other slice own the archive and delete of the tasks it claims, as a blocking
 * operation, without the tasks slice importing it. `TaskService` asks it first; the
 * interceptor runs the ordinary operations itself, in the order it needs, through the same
 * service (a task is never intercepted again while its own interception runs).
 */
export type TaskLifecycleInterceptor = {
  /** True when the interceptor wants to run this task's archive and delete. */
  claims(task: InterceptedTask): boolean;
  /** Archives a claimed task and whatever belongs to it. Rejects when the task stays. */
  archive(task: InterceptedTask): Promise<void>;
  /**
   * Deletes a claimed task and whatever belongs to it. Resolves with what could not be
   * removed along the way; rejects when the claimed task itself stays.
   */
  delete(task: InterceptedTask, options?: DeleteTaskOptions): Promise<{ leftovers: string[] }>;
  /** The tasks among `taskIds` that deleting the claimed task already deletes. */
  covers(task: InterceptedTask, taskIds: string[]): string[];
  /** Called before any task is archived or deleted, claimed or not. Must not throw. */
  beforeRemove(taskId: string): void;
};

/** The live task an interceptor is asked about; null when it is deleted or unknown. */
export async function loadInterceptedTask(
  db: AppDb,
  taskId: string
): Promise<InterceptedTask | null> {
  const [row] = await db
    .select({ id: tasks.id, projectId: tasks.projectId, type: tasks.type })
    .from(tasks)
    .where(and(eq(tasks.id, taskId), isNull(tasks.deletedAt)))
    .limit(1);
  return row ?? null;
}

/** The registration point `TaskService` consults; with nothing registered it does nothing. */
export class TaskLifecycleInterception {
  private interceptor: TaskLifecycleInterceptor | null = null;
  /** Claimed tasks whose interception is running: their ordinary operation goes through. */
  private readonly running = new Set<string>();

  constructor(private readonly loadTask: (taskId: string) => Promise<InterceptedTask | null>) {}

  set(interceptor: TaskLifecycleInterceptor | null): void {
    this.interceptor = interceptor;
  }

  private async claimed(
    taskId: string
  ): Promise<{ interceptor: TaskLifecycleInterceptor; task: InterceptedTask } | null> {
    const { interceptor } = this;
    if (!interceptor) return null;
    try {
      interceptor.beforeRemove(taskId);
    } catch {
      // Advisory only: the task operation goes on.
    }
    if (this.running.has(taskId)) return null;
    const task = await this.loadTask(taskId);
    return task && interceptor.claims(task) ? { interceptor, task } : null;
  }

  private async run<T>(taskId: string, operation: () => Promise<T>): Promise<T> {
    this.running.add(taskId);
    try {
      return await operation();
    } finally {
      this.running.delete(taskId);
    }
  }

  /** Archives the task through its interceptor. False when nobody claims it. */
  async archive(taskId: string): Promise<boolean> {
    const hit = await this.claimed(taskId);
    if (!hit) return false;
    await this.run(taskId, () => hit.interceptor.archive(hit.task));
    return true;
  }

  /** Deletes the task through its interceptor. Null when nobody claims it. */
  async delete(
    taskId: string,
    options?: DeleteTaskOptions
  ): Promise<{ leftovers: string[] } | null> {
    const hit = await this.claimed(taskId);
    if (!hit) return null;
    return this.run(taskId, () => hit.interceptor.delete(hit.task, options));
  }

  /** A bulk selection without the tasks a claimed task in it already deletes. */
  async uncovered(taskIds: string[]): Promise<string[]> {
    const { interceptor } = this;
    if (!interceptor || taskIds.length < 2) return taskIds;
    const covered = new Set<string>();
    for (const taskId of taskIds) {
      if (this.running.has(taskId)) continue;
      const task = await this.loadTask(taskId);
      if (!task || !interceptor.claims(task)) continue;
      for (const id of interceptor.covers(task, taskIds)) covered.add(id);
    }
    return covered.size === 0 ? taskIds : taskIds.filter((id) => !covered.has(id));
  }
}
