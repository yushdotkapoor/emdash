import type { CommandItem } from '@emdash/ui/react/components';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  localSlashCommands,
  type LocalSlashCommand,
  type LocalSlashCommandContext,
} from '@core/features/conversations/api/browser/local-slash-commands';
import { conversationRegistry } from '@core/features/conversations/api/browser/stores/conversation-registry';
import { log } from '@core/primitives/logging/browser/logger';
import type { AcpChatStore } from './acp-chat-store';
import { classifySubmittedText } from './slash-command-classify';

const SLASH_EMDASH_SECTION = 'Emdash';
const LOCAL_ITEM_PREFIX = 'emdash:';

type UnknownCommandHint = { word: string; text: string };

/** Provider command names are reported with or without the leading slash. */
function bareName(name: string): string {
  return name.replace(/^\/+/, '');
}

function matchesQuery(command: LocalSlashCommand, query: string): boolean {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return true;
  return [command.name, command.description].some((value) =>
    value.toLowerCase().includes(normalized)
  );
}

function runCommand(command: LocalSlashCommand, ctx: LocalSlashCommandContext): void {
  const report = (error: unknown) =>
    log.warn('Local slash command failed', { name: command.name, error });
  try {
    void Promise.resolve(command.run(ctx)).catch(report);
  } catch (error) {
    report(error);
  }
}

/**
 * The emdash side of the chat composer's slash commands: the "Emdash" menu section, running a
 * local command instead of sending it, and holding back a command nobody defines.
 */
export function useLocalSlashCommands(
  store: AcpChatStore,
  prompts: ReadonlyArray<{ title: string }>
) {
  const [hint, setHint] = useState<UnknownCommandHint | null>(null);
  const providerId =
    conversationRegistry.get(store.taskId)?.conversations.get(store.conversationId)?.data
      .providerId ?? '';
  const ctx = useMemo<LocalSlashCommandContext>(
    () => ({
      conversationId: store.conversationId,
      taskId: store.taskId,
      projectId: store.projectId,
      providerId,
    }),
    [store.conversationId, store.taskId, store.projectId, providerId]
  );

  // The hint describes the text that was held back; any edit to that text clears it.
  useEffect(() => {
    if (!hint) return;
    return store.composerModel.subscribe(() => {
      if (store.composerModel.getText() !== hint.text) setHint(null);
    });
  }, [store, hint]);

  /** Puts the local commands matching `query` ahead of the provider's menu entries. */
  const withLocalItems = useCallback(
    (providerItems: CommandItem[], query: string): CommandItem[] => {
      const available = localSlashCommands.list(ctx);
      const localNames = new Set(available.map((command) => command.name));
      const local = available
        .filter((command) => matchesQuery(command, query))
        .map<CommandItem>((command) => ({
          id: `${LOCAL_ITEM_PREFIX}${command.name}`,
          name: command.name,
          description: command.description,
          behavior: 'execute',
          section: SLASH_EMDASH_SECTION,
        }));
      // A local command wins over a provider command of the same name.
      const rest = providerItems.filter(
        (item) => item.behavior !== 'insert' || !localNames.has(bareName(item.name))
      );
      return [...local, ...rest];
    },
    [ctx]
  );

  /** A local command picked from the menu. The editor has already removed the typed trigger. */
  const onCommand = useCallback(
    (item: CommandItem) => {
      if (!item.id.startsWith(LOCAL_ITEM_PREFIX)) return;
      const command = localSlashCommands.list(ctx).find((entry) => entry.name === item.name);
      if (command) runCommand(command, ctx);
    },
    [ctx]
  );

  /**
   * Decides whether a submitted message is handled here. True means it must not be sent: a
   * local command ran, or the text is an unknown command and stays in the composer.
   */
  const interceptSubmit = useCallback(
    (text: string): boolean => {
      const available = localSlashCommands.list(ctx);
      const providerCommands = store.commands;
      const result = classifySubmittedText(text, {
        local: available.map((command) => command.name),
        // An empty list is what a session holds before the provider reports its commands.
        provider:
          providerCommands.length > 0
            ? [
                ...providerCommands.map((command) => bareName(command.name)),
                ...prompts.map((prompt) => prompt.title),
              ]
            : null,
      });
      if (result.kind === 'local') {
        const command = available.find((entry) => entry.name === result.name);
        if (!command) return false;
        store.composerModel.clear();
        runCommand(command, ctx);
        return true;
      }
      if (result.kind === 'unknown') {
        const held = store.composerModel.getText();
        // Advisory only: submitting the same text again sends it as an ordinary message.
        if (hint && hint.text === held) {
          setHint(null);
          return false;
        }
        setHint({ word: result.word, text: held });
        return true;
      }
      return false;
    },
    [ctx, store, prompts, hint]
  );

  return { withLocalItems, onCommand, interceptSubmit, unknownCommand: hint?.word ?? null };
}

/** The inline note above the composer for a held-back command. The word is literal text. */
export function UnknownSlashCommandHint({ word }: { word: string | null }) {
  if (!word) return null;
  return (
    <div role="status" className="mx-3 mb-1 truncate px-2 text-xs text-foreground-muted">
      {`Unknown command /${word}. Press Enter again to send it as a message.`}
    </div>
  );
}
