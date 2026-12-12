import { AgentStatus } from '@emdash/ui/react/components';
import { Tooltip } from '@emdash/ui/react/primitives';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { observer } from 'mobx-react-lite';
import { StackedAgentLogos } from '@core/features/agents/contributions/browser/stacked-agent-logos';
import {
  isChatUnread,
  openWorkerChat,
} from '@core/features/project-agent/api/browser/open-worker-chat';
import { workerArchiveStore } from '@core/features/project-agent/api/browser/worker-archive-store';
import {
  WORKER_STATUS_LABELS,
  workerIndicatorStatus,
} from '@core/features/project-agent/api/browser/worker-display';
import { projectViewDef } from '@core/features/projects/contributions/views';
import { taskViewDef } from '@core/features/tasks/contributions/views';
import {
  useNavigate,
  useViewParams,
  useWorkspaceSlots,
} from '@core/primitives/navigation/browser/navigation-hooks';
import type { Worker } from '@core/primitives/project-agent/api/types';
import { cn } from '@core/primitives/styling/browser/cn';
import { useWorkerMenuItems } from './agent-row-menu';
import { RowMenu } from './row-menu';
import { SidebarMenuAction, SidebarMenuRow } from './sidebar-primitives';

/**
 * A worker nested under its Project Agent. It is not a task row: it cannot be dragged,
 * pinned, renamed or deleted from here. Clicking opens the worker's task and its chat tab;
 * the three-dot menu restarts or deletes it.
 */
export const SidebarWorkerItem = observer(function SidebarWorkerItem({
  worker,
  archived = false,
}: {
  worker: Worker;
  /** Listed under its agent's "finished" row: drawn quieter, and offered to be brought back. */
  archived?: boolean;
}) {
  const { navigate } = useNavigate();
  const { currentView } = useWorkspaceSlots();
  const params = useViewParams(taskViewDef);
  // Only a worker with its own task maps one-to-one onto the open task view.
  const isActive =
    worker.ownsTask &&
    currentView === 'task' &&
    params?.taskId === worker.taskId &&
    params.projectId === worker.projectId;
  // A report that has been read is no longer news: it shows as a quiet tick, not as unread.
  const isReadReport =
    worker.status === 'reported' && !isChatUnread(worker.taskId, worker.conversationId);
  const indicator = isReadReport ? null : workerIndicatorStatus(worker.status);

  const open = () => {
    const target = {
      projectId: worker.projectId,
      taskId: worker.taskId,
      conversationId: worker.conversationId,
    };
    navigate(taskViewDef({ projectId: target.projectId, taskId: target.taskId }));
    openWorkerChat(target);
  };

  // Deleting the worker whose task is open leaves nothing to show there.
  const menuItems = useWorkerMenuItems(worker, archived, () => {
    if (isActive) navigate(projectViewDef({ projectId: worker.projectId }));
  });

  return (
    <SidebarMenuRow
      data-sidebar-row="worker"
      data-archived={archived || undefined}
      className={cn(
        'group/row flex h-8 items-center justify-between gap-1 px-1 py-1.5 pl-12',
        archived && 'opacity-60'
      )}
      isActive={isActive}
      onMouseDown={(event) => event.preventDefault()}
      onClick={open}
    >
      <SidebarMenuAction
        aria-label={`Open worker ${worker.title}`}
        className="gap-1 overflow-hidden"
      >
        <StackedAgentLogos stats={{ [worker.provider]: 1 }} />
        <span className="min-w-0 truncate text-left">{worker.title}</span>
      </SidebarMenuAction>
      <div className="ml-2 flex shrink-0 items-center justify-end gap-1.5">
        <span className="flex w-[3ch] shrink-0 items-center justify-end">
          {indicator ? (
            <AgentStatus
              status={indicator}
              tooltip
              aria-label={WORKER_STATUS_LABELS[worker.status]}
            />
          ) : (
            <Tooltip.Root>
              <Tooltip.Trigger>
                <span
                  className="text-xs text-foreground-passive"
                  aria-label={isReadReport ? 'Reported' : 'Stopped'}
                >
                  {isReadReport ? '✓' : '–'}
                </span>
              </Tooltip.Trigger>
              <Tooltip.Content>
                {isReadReport ? 'Reported' : (worker.statusReason ?? 'Stopped')}
              </Tooltip.Content>
            </Tooltip.Root>
          )}
        </span>
        <RowMenu name={worker.title} items={menuItems} />
      </div>
    </SidebarMenuRow>
  );
});

/**
 * Stands for the finished workers of a Project Agent that were put away. Clicking it lists
 * them beneath, and again hides them.
 */
export function SidebarArchivedWorkersRow({
  agentId,
  count,
  shown,
}: {
  agentId: string;
  count: number;
  shown: boolean;
}) {
  return (
    <button
      type="button"
      data-sidebar-row="archived-workers"
      aria-expanded={shown}
      className="flex h-8 w-full items-center gap-1 rounded-md px-1 pl-12 text-left text-xs text-foreground-passive hover:text-foreground"
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => workerArchiveStore.toggleShown(agentId)}
    >
      {shown ? (
        <ChevronDown aria-hidden className="size-3 shrink-0" />
      ) : (
        <ChevronRight aria-hidden className="size-3 shrink-0" />
      )}
      <span className="truncate">{count} finished</span>
    </button>
  );
}
