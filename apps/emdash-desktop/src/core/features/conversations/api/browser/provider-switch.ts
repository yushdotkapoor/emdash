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
 * Continues a chat on another provider, on `model` when given. Resolves with the new chat's
 * id once the app lists it, or null when the move failed; the failure is shown as a toast.
 */
export async function switchChatProvider(
  target: { taskId: string; conversationId: string },
  provider: string,
  model?: string
): Promise<string | null> {
  const client = await getConversationsClient();
  const result = await client.acp.switchProvider({
    conversationId: target.conversationId,
    provider,
    ...(model ? { model } : {}),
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

/** How a slice moves the rest of a team along with one of its chats. */
export type TeamSwitch = {
  /** The other chats that would move too. */
  count: number;
  /** Moves the chat, on `model`, and the others; resolves with the chat to open, or null. */
  run(model: string | undefined): Promise<string | null>;
};
export type TeamSwitchProvider = (target: {
  projectId: string;
  taskId: string;
  conversationId: string;
  toProvider: string;
}) => TeamSwitch | null;

const teamSwitchProviders = new Set<TeamSwitchProvider>();

/** Registers a slice's team switch. Returns the undo. */
export function registerTeamSwitch(provider: TeamSwitchProvider): () => void {
  teamSwitchProviders.add(provider);
  return () => {
    teamSwitchProviders.delete(provider);
  };
}

/** The team switch of the slice that owns the chat; null when no team would move with it. */
export function teamSwitchFor(target: Parameters<TeamSwitchProvider>[0]): TeamSwitch | null {
  for (const provider of teamSwitchProviders) {
    const team = provider(target);
    if (team) return team;
  }
  return null;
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
