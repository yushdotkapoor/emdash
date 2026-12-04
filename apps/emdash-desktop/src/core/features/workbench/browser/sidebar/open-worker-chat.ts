import { when } from 'mobx';
import { conversationRegistry } from '@core/features/conversations/api/browser/stores/conversation-registry';
import { getTaskComposition } from '@core/features/workbench/api/browser/task-composition-selectors';

const OPEN_TIMEOUT_MS = 10_000;

/**
 * Opens a worker's chat tab in its task. The caller navigates to the task first; this waits
 * for that task's view and conversation record (they load after navigation) and then focuses
 * the `acp-chat` tab, as a notification click does. A worker is always a chat conversation.
 */
export function openWorkerChat(target: {
  projectId: string;
  taskId: string;
  conversationId: string;
}): void {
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
