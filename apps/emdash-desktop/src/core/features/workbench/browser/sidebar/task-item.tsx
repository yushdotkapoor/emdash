import { toast } from '@emdash/ui/react/primitives';
import { Archive, Copy, Pencil, Pin, PinOff, RotateCcw, Trash2 } from 'lucide-react';
import { observer } from 'mobx-react-lite';
import { StackedAgentLogos } from '@core/features/agents/contributions/browser/stacked-agent-logos';
import { taskConversationStats } from '@core/features/conversations/api/browser/conversation-selectors';
import { openWorkerChat } from '@core/features/project-agent/api/browser/open-worker-chat';
import { projectViewDef } from '@core/features/projects/contributions/views';
import { useAppSettingsKey } from '@core/features/settings/api/browser/use-app-settings-key';
import {
  getTaskGitCheckoutStore,
  getTaskPrAssociationStore,
} from '@core/features/source-control/api/browser/stores/task-source-control-selectors';
import { type TaskStore } from '@core/features/tasks/api/browser/stores/task-store';
import {
  getTaskManagerStore,
  getTaskStore,
} from '@core/features/tasks/api/browser/task-state/task-selectors';
import { TaskContextMenu } from '@core/features/tasks/contributions/browser/task-context-menu';
import { TaskGitDiffStats } from '@core/features/tasks/contributions/browser/task-git-diff-stats';
import { taskViewDef } from '@core/features/tasks/contributions/views';
import { getTaskWorkspace } from '@core/features/workbench/api/browser/task-composition-selectors';
import { TaskSidebarTrailingSlot } from '@core/features/workbench/browser/sidebar/task-sidebar-agent-status';
import { useOpenModal } from '@core/manifests/browser/modal-api';
import {
  useNavigate,
  useViewParams,
  useWorkspaceSlots,
} from '@core/primitives/navigation/browser/navigation-hooks';
import { cn } from '@core/primitives/styling/browser/cn';
import { selectCurrentPr } from '@root/src/core/services/pull-requests/api';
import { PrBadge } from '@root/src/core/services/pull-requests/browser/components/pr-badge';
import { useRestartProjectAgentItem } from './agent-row-menu';
import {
  ProjectAgentChevron,
  ProjectAgentTrailing,
  projectAgentRemovalWarning,
  type SidebarProjectAgent,
} from './project-agent-row';
import { RowMenu, type RowMenuItem } from './row-menu';
import { SidebarMenuAction, SidebarMenuRow } from './sidebar-primitives';

interface SidebarTaskItemProps {
  taskId: string;
  projectId: string;
  /** Pinned strip uses tighter padding than tasks nested under a project. */
  rowVariant?: 'underProject' | 'pinned';
  /** Set when the task is a Project Agent: adds the collapse chevron and rolled-up status. */
  projectAgent?: SidebarProjectAgent;
}

export const SidebarTaskItem = observer(function SidebarTaskItem({
  taskId,
  projectId,
  rowVariant = 'underProject',
  projectAgent,
}: SidebarTaskItemProps) {
  const { navigate } = useNavigate();
  const openRename = useOpenModal('renameTaskModal');
  const openDeleteTask = useOpenModal('deleteTaskModal');
  const openConfirm = useOpenModal('confirmActionModal');

  const { currentView } = useWorkspaceSlots();
  const params = useViewParams(taskViewDef);
  const { value: interfaceSettings } = useAppSettingsKey('interface');
  const isActive =
    currentView === 'task' && params?.taskId === taskId && params.projectId === projectId;

  const task = getTaskStore(projectId, taskId)!;
  const taskManager = getTaskManagerStore(projectId);

  const taskName = task.data.name;

  const openTask = () => {
    navigate(taskViewDef({ projectId, taskId }));
    // A worker without its own worktree chats in the agent's task, so the task alone does not
    // say which chat to show: the agent's row always brings up the agent's own.
    if (projectAgent) {
      openWorkerChat({ projectId, taskId, conversationId: projectAgent.conversationId });
    }
  };

  const archive = () => {
    if (isActive) navigate(projectViewDef({ projectId }));
    void taskManager?.archiveTask(taskId);
  };
  const handleArchive = () => {
    if (!projectAgent) return archive();
    void openConfirm({
      title: 'Archive Project Agent?',
      description: `"${taskName}" will be archived. ${projectAgentRemovalWarning(projectAgent)}`,
      confirmLabel: 'Archive',
    }).then((outcome) => {
      if (outcome.success) archive();
    });
  };

  const handleRename = () => {
    void openRename({ projectId, taskId, currentName: taskName });
  };

  const handleDelete = () => {
    void openDeleteTask({
      projectId,
      tasks: [{ taskId, taskName }],
      ...(projectAgent ? { note: projectAgentRemovalWarning(projectAgent) } : {}),
    }).then((outcome) => {
      if (!outcome.success) return;
      const { deleteWorktree, deleteBranch, deleteConversations } = outcome.data;
      void taskManager?.deleteTasks([taskId], {
        deleteWorktree,
        deleteBranch,
        deleteConversations,
      });
      if (isActive) navigate(projectViewDef({ projectId }));
    });
  };

  // A pinned row leaves the project tree, which would hide a Project Agent's workers.
  const canPin = task.state !== 'unregistered' && !projectAgent;

  const workspaceStore = getTaskWorkspace(projectId, taskId);
  const git = getTaskGitCheckoutStore(projectId, taskId);
  const showLineChanges = interfaceSettings?.showLeftSidebarLineChanges ?? true;
  const showPrStatus = interfaceSettings?.showLeftSidebarPrStatus ?? true;
  const showTimestamps = interfaceSettings?.showLeftSidebarTimestamps ?? true;
  const branchName = git?.branchName ?? undefined;
  const handleReconnect =
    workspaceStore?.connectionState != null ? () => workspaceStore.reconnect() : undefined;

  // The three-dot menu lists what the right-click menu lists, in the same order.
  const restartItem = useRestartProjectAgentItem(projectAgent);
  const copyBranchName = () => {
    if (!branchName) return;
    navigator.clipboard.writeText(branchName).then(
      () => toast('Branch name copied'),
      () =>
        toast.error('Copy failed', {
          description: 'The branch name could not be copied to the clipboard.',
        })
    );
  };
  const menuItems: RowMenuItem[] = [
    ...(canPin
      ? [
          task.data.isPinned
            ? {
                key: 'unpin',
                label: 'Unpin task',
                icon: PinOff,
                onSelect: () => void task.setPinned(false),
              }
            : {
                key: 'pin',
                label: 'Pin task',
                icon: Pin,
                onSelect: () => void task.setPinned(true),
              },
        ]
      : []),
    { key: 'rename', label: 'Rename', icon: Pencil, onSelect: handleRename },
    ...(handleReconnect
      ? [{ key: 'reconnect', label: 'Reconnect', icon: RotateCcw, onSelect: handleReconnect }]
      : []),
    ...(restartItem ? [restartItem] : []),
    { key: 'archive', label: 'Archive', icon: Archive, onSelect: handleArchive },
    ...(branchName
      ? [{ key: 'copy-branch', label: 'Copy branch name', icon: Copy, onSelect: copyBranchName }]
      : []),
    {
      key: 'delete',
      label: 'Delete',
      icon: Trash2,
      destructive: true,
      separated: true,
      onSelect: handleDelete,
    },
  ];

  return (
    <TaskContextMenu
      isPinned={task.data.isPinned}
      canPin={canPin}
      isArchived={false}
      branchName={branchName}
      onPin={() => void task.setPinned(true)}
      onUnpin={() => void task.setPinned(false)}
      onRename={handleRename}
      onArchive={handleArchive}
      onReconnect={handleReconnect}
      onConvertAutomation={undefined}
      onDelete={handleDelete}
    >
      <SidebarMenuRow
        className={cn(
          'group/row flex items-center justify-between px-1 py-1.5 h-8 gap-1',
          rowVariant === 'pinned' ? 'pl-2' : 'pl-8'
        )}
        isActive={isActive}
        onMouseDown={(e) => e.preventDefault()}
        onClick={openTask}
      >
        {projectAgent ? <ProjectAgentChevron agent={projectAgent} /> : null}
        <SidebarMenuAction
          aria-label={`Open task ${taskName || 'task'}`}
          className="gap-1 overflow-hidden"
        >
          <StackedAgentLogos stats={taskConversationStats(task)} />
          <span
            className={cn(
              'min-w-0 truncate text-left transition-colors',
              task.isBootstrapping && 'text-foreground/40'
            )}
          >
            {taskName}
          </span>
        </SidebarMenuAction>
        <div className="ml-2 flex shrink-0 items-center justify-end gap-1.5">
          {showLineChanges && <TaskGitDiffStats task={task} />}
          {showPrStatus && <RenderPrBadge task={task} />}
          {projectAgent ? (
            <ProjectAgentTrailing
              agent={projectAgent}
              fallback={<TaskSidebarTrailingSlot task={task} showTimestamp={showTimestamps} />}
            />
          ) : (
            <TaskSidebarTrailingSlot task={task} showTimestamp={showTimestamps} />
          )}
          <RowMenu name={taskName || 'task'} items={menuItems} />
        </div>
      </SidebarMenuRow>
    </TaskContextMenu>
  );
});

const RenderPrBadge = observer(function RenderPrBadge({ task }: { task: TaskStore }) {
  const pr = selectCurrentPr(getTaskPrAssociationStore(task).pullRequests);
  return pr ? (
    <span onMouseDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
      <PrBadge variant="compact" pr={pr} hoverDelay={100} />
    </span>
  ) : null;
});
