import { AgentStatus } from '@emdash/ui/react/components';
import { Tooltip } from '@emdash/ui/react/primitives';
import { observer } from 'mobx-react-lite';
import {
  isChatUnread,
  openWorkerChat,
} from '@core/features/project-agent/api/browser/open-worker-chat';
import {
  TIER_LABELS,
  WORKER_STATUS_LABELS,
  workerIndicatorStatus,
} from '@core/features/project-agent/api/browser/worker-display';
import { taskViewDef } from '@core/features/tasks/contributions/views';
import {
  useNavigate,
  useViewParams,
  useWorkspaceSlots,
} from '@core/primitives/navigation/browser/navigation-hooks';
import type { Worker } from '@core/primitives/project-agent/api/types';
import { AgentRowMenu } from './agent-row-menu';
import { SidebarMenuAction, SidebarMenuRow } from './sidebar-primitives';

/**
 * A worker nested under its Project Agent. It is not a task row: it cannot be dragged,
 * pinned, renamed or deleted from here. Clicking opens the worker's task and its chat tab;
 * the three-dot menu restarts it.
 */
export const SidebarWorkerItem = observer(function SidebarWorkerItem({
  worker,
}: {
  worker: Worker;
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

  return (
    <SidebarMenuRow
      data-sidebar-row="worker"
      className="group/row flex h-8 items-center justify-between gap-1 px-1 py-1.5 pl-12"
      isActive={isActive}
      onMouseDown={(event) => event.preventDefault()}
      onClick={open}
    >
      <SidebarMenuAction
        aria-label={`Open worker ${worker.title}`}
        className="gap-1 overflow-hidden"
      >
        <span className="min-w-0 truncate text-left">{worker.title}</span>
      </SidebarMenuAction>
      <div className="ml-2 flex shrink-0 items-center justify-end gap-1.5">
        <span className="text-xs text-foreground-passive">{TIER_LABELS[worker.tier]}</span>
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
        <AgentRowMenu target={{ kind: 'worker', id: worker.id, name: worker.title }} />
      </div>
    </SidebarMenuRow>
  );
});
