import type { PromptEditorModel } from '@emdash/ui/react/components';
import { observer } from 'mobx-react-lite';
import { useEffect, useMemo, useRef } from 'react';
import { useProjectAgentTeam } from '@core/features/project-agent/api/browser/use-project-agent-team';
import { getProjectStore } from '@core/features/projects/api/browser/stores/project-selectors';
import { getTaskStore } from '@core/features/tasks/api/browser/task-state/task-selectors';
import { buildDictationPrompt } from '../../api/prompt';
import { DictationButton } from '../../browser/dictation-button';
import { dictationStore, type DictationTarget } from '../../browser/dictation-store';
import { dictationPromptSources } from '../../browser/prompt-sources';

type ChatLike = {
  projectId: string;
  taskId: string;
  conversationId: string;
  composerModel: PromptEditorModel;
  chatState: { transcript: { state: { displayTurns: readonly { items: readonly unknown[] }[] } } };
};

/**
 * Voice input for one chat: hints each recording with the words this chat shows and lets
 * the text arrive at the composer's cursor.
 */
export const ChatDictation = observer(function ChatDictation({ chat }: { chat: ChatLike }) {
  const team = useProjectAgentTeam(chat.projectId);
  const teamRef = useRef(team);
  useEffect(() => {
    teamRef.current = team;
  }, [team]);
  const target = useMemo<DictationTarget>(
    () => ({
      prompt: () =>
        buildDictationPrompt(
          dictationPromptSources({
            conversationId: chat.conversationId,
            userWords: dictationStore.words,
            projectName: getProjectStore(chat.projectId)?.name ?? undefined,
            taskName: getTaskStore(chat.projectId, chat.taskId)?.data.name,
            team: teamRef.current,
            turns: chat.chatState.transcript.state.displayTurns,
          })
        ),
      open: (onEnd) => {
        chat.composerModel.focus();
        return chat.composerModel.openLiveText(onEnd);
      },
    }),
    [chat]
  );
  return <DictationButton conversationId={chat.conversationId} target={target} />;
});
