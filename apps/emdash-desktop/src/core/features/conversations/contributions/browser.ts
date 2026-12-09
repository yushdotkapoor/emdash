import { registerChatBanner } from '@core/features/conversations/api/browser/chat-banners';
import { usageLimitChatBanner } from '../browser/acp/usage-limit-banner';
import { createConversationModal } from '../browser/create-conversation-modal';

export const conversationsBrowserContributions = {
  modalDefs: [createConversationModal],
} as const;

// Registered here because this module is loaded with the browser contributions manifest,
// before any chat tab renders.
registerChatBanner(usageLimitChatBanner);
