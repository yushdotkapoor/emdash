import { buildWorkspaceConfigFromPreset } from '@core/primitives/workspaces/api/build-workspace-config-from-preset';
import { listAgents } from '../repo/agents-repo';
import { listWorkers, rehomeWorker } from '../repo/workers-repo';
import { errorMessage, type OrchestratorDeps } from './ports';

/**
 * Workers spawned before every worker had a task of its own chat inside another task: their
 * Project Agent's, or the task of the implementer they review. That shows them as one more
 * tab there. This gives each of them a task of its own on the same workspace and moves the
 * chat into it, so old workers look like new ones. Nothing on disk changes: no worktree or
 * branch is made, and the conversation keeps its id, history and session.
 *
 * Safe to run at every start: a worker that already has its task is skipped, and one whose
 * old task is gone is left alone. `failed` counts workers that could not be moved this time,
 * which happens while their project is not attached yet: the caller tries again later.
 */
export async function rehomeLegacyWorkers(
  deps: OrchestratorDeps
): Promise<{ moved: number; failed: number }> {
  const { db } = deps.service;
  let moved = 0;
  let failed = 0;
  for (const agent of listAgents(db)) {
    for (const worker of listWorkers(db, agent.id)) {
      if (worker.ownsTask) continue;
      try {
        const workspaceId = await deps.tasks.workspaceOf(worker.taskId);
        if (workspaceId === null) continue;
        const taskId = deps.newId();
        const created = await deps.tasks.create(
          {
            id: taskId,
            projectId: worker.projectId,
            taskConfig: { version: '1', name: worker.title },
            workspaceConfig: buildWorkspaceConfigFromPreset('use-existing', {
              existingWorkspaceId: workspaceId,
            }),
          },
          'agent-worker'
        );
        if (!created.success) throw new Error(created.error.message);
        await deps.conversations.moveToTask(worker.conversationId, taskId);
        rehomeWorker(db, worker.id, taskId);
        moved += 1;
      } catch (error) {
        failed += 1;
        deps.logger.debug('Project Agent: could not give an old worker its own task', {
          workerId: worker.id,
          error: errorMessage(error),
        });
      }
    }
    if (moved > 0) deps.service.pokeTeam(agent.projectId);
  }
  return { moved, failed };
}
