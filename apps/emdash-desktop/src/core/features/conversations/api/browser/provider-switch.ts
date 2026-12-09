import { toast } from '@emdash/ui/react/primitives';
import { when } from 'mobx';
import { getConversationsClient } from './client';
import { conversationRegistry } from './stores/conversation-registry';

const NAMES: Record<string, string> = { claude: 'Claude', codex: 'Codex' };
const OTHER: Record<string, string> = { claude: 'codex', codex: 'claude' };

/** The provider a chat of `providerId` can move to, with its display name; null for none. */
export function switchTarget(
  providerId: string | null | undefined
): { provider: string; name: string } | null {
  const provider = providerId ? OTHER[providerId] : undefined;
  return provider ? { provider, name: NAMES[provider] ?? provider } : null;
}

export function providerDisplayName(providerId: string | null | undefined): string {
  return (providerId && NAMES[providerId]) || providerId || 'The agent';
}

/**
 * Continues a chat on another provider. Resolves with the new chat's id once the app lists
 * it, or null when the move failed; the failure is shown as a toast.
 */
export async function switchChatProvider(
  target: { taskId: string; conversationId: string },
  provider: string
): Promise<string | null> {
  const client = await getConversationsClient();
  const result = await client.acp.switchProvider({
    conversationId: target.conversationId,
    provider,
  });
  if (!result.success) {
    toast.error('The chat could not be moved', { description: result.error.message });
    return null;
  }
  await waitForConversation(target.taskId, result.data.conversationId);
  return result.data.conversationId;
}

/** Resolves once the task lists the conversation, or after a few seconds regardless. */
export async function waitForConversation(taskId: string, conversationId: string): Promise<void> {
  try {
    await when(
      () => conversationRegistry.get(taskId)?.conversations.get(conversationId) !== undefined,
      { timeout: 5000 }
    );
  } catch {
    // The tab still opens; it shows the chat as soon as the app lists it.
  }
}

/** An extra way out a slice offers on the usage-limit banner of its own chats. */
export type UsageLimitAction = {
  label: string;
  /** Moves what it moves; resolves with the chat to open, or null to stay. */
  run(): Promise<string | null>;
};
export type UsageLimitActionProvider = (target: {
  projectId: string;
  taskId: string;
  conversationId: string;
  toProvider: string;
}) => UsageLimitAction | null;

const actionProviders = new Set<UsageLimitActionProvider>();

/** Registers an extra action for the usage-limit banner. Returns the undo. */
export function registerUsageLimitAction(provider: UsageLimitActionProvider): () => void {
  actionProviders.add(provider);
  return () => {
    actionProviders.delete(provider);
  };
}

export function usageLimitActions(
  target: Parameters<UsageLimitActionProvider>[0]
): UsageLimitAction[] {
  return [...actionProviders]
    .map((provider) => provider(target))
    .filter((action): action is UsageLimitAction => action !== null);
}

const LIMIT_PATTERN = /you(?:'|’)ve hit your\b[^.·\n]*\blimit\b/i;

/**
 * Reads a provider's usage-limit message, such as Claude's "You've hit your weekly limit ·
 * resets Dec 9 at 12pm (America/Los_Angeles)". Null when the text is not one.
 */
export function usageLimitNotice(text: string | null): { reset: string | null } | null {
  if (!text || !LIMIT_PATTERN.test(text)) return null;
  const reset =
    /\bresets\s+([^·\n]+)/i.exec(text)?.[1] ??
    /\btry again\s+((?:in|at)\s[^.\n]+)/i.exec(text)?.[1];
  return { reset: reset?.trim() || null };
}
