import { action, observable, when } from 'mobx';
import { conversationRegistry } from '@core/features/conversations/api/browser/stores/conversation-registry';
import { taskViewDef } from '@core/features/tasks/contributions/views';
import { getTaskComposition } from '@core/features/workbench/api/browser/task-composition-selectors';
import { getNavigation } from '@core/primitives/navigation/browser/navigation-selectors';

const OPEN_TIMEOUT_MS = 10_000;

type ChatTarget = { projectId: string; taskId: string; conversationId: string };

/**
 * Opens a worker's chat tab in its task. The caller navigates to the task first; this waits
 * for that task's view and conversation record (they load after navigation) and then focuses
 * the `acp-chat` tab, as a notification click does. A worker is always a chat conversation.
 */
export function openWorkerChat(target: ChatTarget): void {
  const { projectId, taskId, conversationId } = target;
  when(
    () =>
      !!getTaskComposition(projectId, taskId) &&
      !!conversationRegistry.get(taskId)?.conversations.has(conversationId),
    () => {
      getTaskComposition(projectId, taskId)?.paneLayout.open(
        'acp-chat',
        { conversationId },
        { preview: false }
      );
    },
    // The worker's task or conversation is gone; the task view shows what is left.
    { timeout: OPEN_TIMEOUT_MS, onError: () => {} }
  );
}

/**
 * Goes to the task of a worker or a Project Agent and opens its chat there. The one way the
 * sidebar, the Team panel and the chat cards open an agent's chat.
 */
export function openAgentChat(target: ChatTarget): void {
  getNavigation().navigate(taskViewDef({ projectId: target.projectId, taskId: target.taskId }));
  openWorkerChat(target);
}

/**
 * Whether a chat has finished or failed work the user has not looked at. A chat this window
 * has no record of counts as read, so a stale marker never sticks.
 */
export function isChatUnread(taskId: string, conversationId: string): boolean {
  return conversationRegistry.get(taskId)?.conversations.get(conversationId)?.seen === false;
}

export type TeamPanelSection = 'plan';

/** The section a Team panel was asked to bring into view; cleared by the panel once shown. */
const requestedSection = observable.box<{ taskId: string; section: TeamPanelSection } | null>(
  null,
  { deep: false }
);

export const teamPanelFocus = {
  /** The section asked for in the Team panel of the task, if any. Observable. */
  requested(taskId: string): TeamPanelSection | undefined {
    const request = requestedSection.get();
    return request?.taskId === taskId ? request.section : undefined;
  },
  request: action((taskId: string, section: TeamPanelSection) => {
    requestedSection.set({ taskId, section });
  }),
  clear: action((taskId: string) => {
    if (requestedSection.get()?.taskId === taskId) requestedSection.set(null);
  }),
};

/**
 * Goes to a Project Agent's task and opens the Team tab of its sidebar. With `section`, the
 * panel scrolls that section into view once it is showing.
 */
export function openTeamPanel(
  agent: { projectId: string; taskId: string },
  section?: TeamPanelSection
): void {
  const { projectId, taskId } = agent;
  if (section) teamPanelFocus.request(taskId, section);
  getNavigation().navigate(taskViewDef({ projectId, taskId }));
  when(
    () => !!getTaskComposition(projectId, taskId),
    () => {
      getTaskComposition(projectId, taskId)?.chrome.commands.openSidebarTab('team');
    },
    // The agent's task is gone; there is no Team tab to open.
    { timeout: OPEN_TIMEOUT_MS, onError: () => teamPanelFocus.clear(taskId) }
  );
}
