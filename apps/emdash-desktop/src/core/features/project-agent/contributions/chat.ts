import {
  chatEventActions,
  chatItemMappers,
} from '@core/features/conversations/api/browser/chat-item-mappers';
import { openAgentChat, openTeamPanel } from '../api/browser/open-worker-chat';
import { teamDirectory } from '../api/browser/team-directory';
import { createCardActionHandler } from '../browser/chat/card-actions';
import { createProjectAgentChatItemMapper } from '../browser/chat/chat-item-mapper';

/**
 * Puts this slice's event cards into the chat transcript: the mapper that draws them, the
 * handler of their buttons, and the signal that maps a project's open chats again when its
 * team or a worker's findings change. Returns the undo.
 */
export function registerProjectAgentChat(): () => void {
  const undo = [
    chatItemMappers.register(createProjectAgentChatItemMapper(teamDirectory)),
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
