import { toast } from '@emdash/ui/react/primitives';
import { Archive, ArchiveRestore, ArrowRightLeft, RotateCw, Trash2 } from 'lucide-react';
import {
  switchChatProvider,
  switchTarget,
} from '@core/features/conversations/api/browser/provider-switch';
import { getProjectAgentClient } from '@core/features/project-agent/api/browser/client';
import { openAgentChat } from '@core/features/project-agent/api/browser/open-worker-chat';
import { workerArchiveStore } from '@core/features/project-agent/api/browser/worker-archive-store';
import { getTaskManagerStore } from '@core/features/tasks/api/browser/task-state/task-selectors';
import { useOpenModal } from '@core/manifests/browser/modal-api';
import type { Worker } from '@core/primitives/project-agent/api/types';
import type { RowMenuItem } from './row-menu';

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * "Restart Project Agent", for the menu of a Project Agent's task row: after a confirmation
 * its own session is ended and started again from its saved conversation.
 */
export function useRestartProjectAgentItem(
  agent: { id: string; name: string } | undefined
): RowMenuItem | null {
  const openConfirm = useOpenModal('confirmActionModal');
  if (!agent) return null;
  return {
    key: 'restart-project-agent',
    label: 'Restart Project Agent',
    icon: RotateCw,
    onSelect: () => {
      void (async () => {
        const outcome = await openConfirm({
          title: 'Restart Project Agent?',
          description: `"${agent.name}" will be interrupted and its session started again. Its conversation is kept and its workers are left as they are.`,
          confirmLabel: 'Restart',
        });
        if (!outcome.success) return;
        try {
          const client = await getProjectAgentClient();
          const result = await client.restartProjectAgent({ projectAgentId: agent.id });
          if (result.success) toast.success(`Restarted "${agent.name}"`);
          else toast.error('Could not restart', { description: result.error.message });
        } catch (error) {
          toast.error('Could not restart', { description: describe(error) });
        }
      })();
    },
  };
}

/**
 * "Continue on Codex" (or Claude), for the menu of a Project Agent's task row: after a
 * confirmation the Project Agent and its workers still at work move to the other provider,
 * each with its history as a file, and the Project Agent's new chat opens.
 */
export function useSwitchProjectAgentItem(
  agent:
    | {
        id: string;
        name: string;
        projectId: string;
        taskId: string;
        provider: string;
        workers: readonly { provider: string; status: Worker['status'] }[];
      }
    | undefined
): RowMenuItem | null {
  const openConfirm = useOpenModal('confirmActionModal');
  const target = switchTarget(agent?.provider);
  if (!agent || !target) return null;
  const atWork = agent.workers.filter(
    (worker) =>
      (worker.status === 'running' || worker.status === 'awaiting-input') &&
      worker.provider !== target.provider
  ).length;
  return {
    key: 'switch-provider',
    label: `Continue on ${target.name}`,
    icon: ArrowRightLeft,
    onSelect: () => {
      void (async () => {
        const outcome = await openConfirm({
          title: `Continue on ${target.name}?`,
          description: `"${agent.name}"${atWork > 0 ? ` and its ${atWork} worker${atWork === 1 ? '' : 's'} at work` : ''} will continue on ${target.name}. Each chat's history goes along as a file; the old chats stay, with their sessions ended.`,
          confirmLabel: `Continue on ${target.name}`,
        });
        if (!outcome.success) return;
        try {
          const client = await getProjectAgentClient();
          const result = await client.switchTeamProvider({
            projectAgentId: agent.id,
            provider: target.provider,
          });
          if (!result.success) {
            toast.error('Could not move the team', { description: result.error.message });
            return;
          }
          if (result.data.failures.length > 0) {
            toast.warning('Some chats did not move', {
              description: result.data.failures.join('\n'),
            });
          }
          if (result.data.conversationId !== null) {
            openAgentChat({
              projectId: agent.projectId,
              taskId: agent.taskId,
              conversationId: result.data.conversationId,
            });
          }
        } catch (error) {
          toast.error('Could not move the team', { description: describe(error) });
        }
      })();
    },
  };
}

/**
 * The menu of a worker row: restart it, put it away or bring it back, or delete it. Deleting takes the worker off its team
 * and then deletes its task the way any task is deleted, with the same choices.
 */
export function useWorkerMenuItems(
  worker: Worker,
  archived: boolean,
  onDeleted: () => void
): RowMenuItem[] {
  const openConfirm = useOpenModal('confirmActionModal');
  const openDeleteTask = useOpenModal('deleteTaskModal');

  const restart = async () => {
    const outcome = await openConfirm({
      title: 'Restart worker?',
      description: `"${worker.title}" will be interrupted and its session started again. Its conversation and files are kept, and it is told to carry on.`,
      confirmLabel: 'Restart',
    });
    if (!outcome.success) return;
    try {
      const client = await getProjectAgentClient();
      const result = await client.restartWorker({ workerId: worker.id });
      if (result.success) toast.success(`Restarted "${worker.title}"`);
      else toast.error('Could not restart', { description: result.error.message });
    } catch (error) {
      toast.error('Could not restart', { description: describe(error) });
    }
  };

  const remove = async () => {
    const outcome = await openDeleteTask({
      projectId: worker.projectId,
      tasks: [{ taskId: worker.taskId, taskName: worker.title }],
      note: 'The worker is stopped and leaves its Project Agent, together with the reports kept for it. What it already told the Project Agent stays in that chat.',
    });
    if (!outcome.success) return;
    try {
      const client = await getProjectAgentClient();
      const result = await client.removeWorker({ workerId: worker.id });
      if (!result.success) {
        toast.error('Could not delete the worker', { description: result.error.message });
        return;
      }
      // A worker of an earlier build shares its Project Agent's task, which must stay.
      if (worker.ownsTask) {
        const { deleteWorktree, deleteBranch, deleteConversations } = outcome.data;
        await getTaskManagerStore(worker.projectId)?.deleteTasks([worker.taskId], {
          deleteWorktree,
          deleteBranch,
          deleteConversations,
        });
      }
      onDeleted();
    } catch (error) {
      toast.error('Could not delete the worker', { description: describe(error) });
    }
  };

  const switchTo = switchTarget(worker.provider);
  const switchProvider = async () => {
    if (!switchTo) return;
    const next = await switchChatProvider(
      { taskId: worker.taskId, conversationId: worker.conversationId },
      switchTo.provider
    );
    if (next) toast.success(`"${worker.title}" continues on ${switchTo.name}`);
  };

  // Only a worker that has finished can be put away; a working one stays in view.
  const finished =
    worker.status === 'reported' || worker.status === 'stopped' || worker.status === 'failed';

  return [
    { key: 'restart', label: 'Restart worker', icon: RotateCw, onSelect: () => void restart() },
    ...(switchTo
      ? [
          {
            key: 'switch-provider',
            label: `Continue on ${switchTo.name}`,
            icon: ArrowRightLeft,
            onSelect: () => void switchProvider(),
          },
        ]
      : []),
    ...(archived
      ? [
          {
            key: 'bring-back',
            label: 'Bring back',
            icon: ArchiveRestore,
            onSelect: () => workerArchiveStore.bringBack(worker.id),
          },
        ]
      : finished
        ? [
            {
              key: 'archive',
              label: 'Archive',
              icon: Archive,
              onSelect: () => workerArchiveStore.archive(worker.id),
            },
          ]
        : []),
    {
      key: 'delete',
      label: 'Delete',
      icon: Trash2,
      destructive: true,
      separated: true,
      onSelect: () => void remove(),
    },
  ];
}
