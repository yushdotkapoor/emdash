import { chatEventActions } from '@core/features/conversations/api/browser/chat-item-mappers';

/**
 * A click on an event card's button in a chat transcript: handed to the slice that made the
 * card, with the conversation the card is in. Does nothing when no chat is loaded.
 */
export function runChatEventAction(
  store: { conversationId: string } | null | undefined,
  arg: { itemId: string; actionId: string }
): boolean {
  if (!store) return false;
  return chatEventActions.run({ ...arg, conversationId: store.conversationId });
}
