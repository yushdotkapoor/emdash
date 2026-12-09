import { Button } from '@emdash/ui/react/primitives';
import { observer } from 'mobx-react-lite';
import { useState } from 'react';
import type {
  ChatBanner,
  ChatBannerTarget,
} from '@core/features/conversations/api/browser/chat-banners';
import {
  providerDisplayName,
  switchTarget,
  usageLimitNotice,
} from '@core/features/conversations/api/browser/provider-switch';
import { conversationRegistry } from '@core/features/conversations/api/browser/stores/conversation-registry';
import { getAcpChatResourceManager } from './acp-chat-resource-manager';

/**
 * When the agent's last message says it hit its usage limit, points to the model picker,
 * where a model of the other provider continues the chat there. Nothing moves until the user
 * picks one and confirms.
 */
export const UsageLimitBanner = observer(function UsageLimitBanner({
  projectId,
  taskId,
  conversationId,
}: ChatBannerTarget) {
  const [dismissedText, setDismissedText] = useState<string | null>(null);
  const store = getAcpChatResourceManager(taskId, projectId).get(conversationId);
  const providerId = conversationRegistry.get(taskId)?.conversations.get(conversationId)
    ?.data.providerId;
  const target = switchTarget(providerId);
  const text = store?.lastAssistantText ?? null;
  const notice = usageLimitNotice(text);
  if (!store || !target || !notice || text === dismissedText) return null;
  const reset = notice.reset ? ` (resets ${notice.reset})` : '';

  return (
    <div
      role="alert"
      aria-label="Usage limit"
      className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-3 py-1.5 text-xs"
    >
      <span className="min-w-0 flex-1 text-foreground-muted">
        {providerDisplayName(providerId)} hit its usage limit{reset}. To keep going, pick a{' '}
        {target.name} model: the chat continues there with its turns so far.
      </span>
      <Button size="sm" variant="primary" onClick={() => store.setModelPickerOpen(true)}>
        Choose a model
      </Button>
      <Button size="sm" variant="ghost" onClick={() => setDismissedText(text)}>
        Not now
      </Button>
    </div>
  );
});

export const usageLimitChatBanner: ChatBanner = {
  id: 'conversations.usage-limit',
  Component: UsageLimitBanner,
};
