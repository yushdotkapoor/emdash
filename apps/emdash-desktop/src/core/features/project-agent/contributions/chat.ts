import {
  chatEventActions,
  chatItemMappers,
} from '@core/features/conversations/api/browser/chat-item-mappers';
import { appSettingsMetaQueryKey } from '@core/features/settings/api/browser/app-settings-client';
import { getTaskStore } from '@core/features/tasks/api/browser/task-state/task-selectors';
import { queryClient } from '@core/primitives/query/browser/query-client';
import { openAgentChat, openTeamPanel } from '../api/browser/open-worker-chat';
import { teamDirectory } from '../api/browser/team-directory';
import { areProjectAgentsEnabled } from '../api/browser/use-project-agents-enabled';
import { createCardActionHandler } from '../browser/chat/card-actions';
import {
  createProjectAgentChatItemMapper,
  createProjectAgentChatTail,
  createProjectAgentDigestExpander,
} from '../browser/chat/chat-item-mapper';

function isTeamTask(chat: { projectId: string; taskId: string }): boolean {
  const type = getTaskStore(chat.projectId, chat.taskId)?.data.type;
  return type === 'project-agent' || type === 'agent-worker';
}

/** Maps every open chat again when the "Project Agents" setting loads or is changed. */
function onSettingChange(listener: () => void): () => void {
  const key = JSON.stringify(appSettingsMetaQueryKey('projectAgents'));
  let last = areProjectAgentsEnabled();
  return queryClient.getQueryCache().subscribe((event) => {
    if (JSON.stringify(event.query.queryKey) !== key) return;
    const next = areProjectAgentsEnabled();
    if (next === last) return;
    last = next;
    listener();
  });
}

/**
 * Puts this slice's event cards into the chat transcript: the mapper that draws them, the
 * handler of their buttons, and the signal that maps a project's open chats again when its
 * team or a worker's findings change. While the "Project Agents" setting is off, no chat is
 * mapped and no team is watched. Returns the undo.
 */
export function registerProjectAgentChat(): () => void {
  const undo = [
    chatItemMappers.register(
      createProjectAgentChatItemMapper(teamDirectory, {
        enabled: areProjectAgentsEnabled,
        isTeamTask,
      })
    ),
    chatItemMappers.registerExpander(
      createProjectAgentDigestExpander(teamDirectory, { enabled: areProjectAgentsEnabled })
    ),
    chatItemMappers.registerTail(
      createProjectAgentChatTail(teamDirectory, { enabled: areProjectAgentsEnabled })
    ),
    // A chat about to open: start watching its project's team before its first page maps.
    chatItemMappers.registerPrewarm((chat) => {
      if (areProjectAgentsEnabled()) teamDirectory.membership(chat);
    }),
    onSettingChange(() => chatItemMappers.invalidate()),
    chatEventActions.register(
      createCardActionHandler(teamDirectory, {
        openWorker: openAgentChat,
        openAgent: openAgentChat,
        openTeam: openTeamPanel,
      })
    ),
    teamDirectory.onChange((projectId) => chatItemMappers.invalidate({ projectId })),
  ];
  return () => {
    for (const off of undo) off();
  };
}
