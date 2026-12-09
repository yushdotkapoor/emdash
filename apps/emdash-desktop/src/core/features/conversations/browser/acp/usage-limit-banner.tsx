import { Button } from '@emdash/ui/react/primitives';
import { observer } from 'mobx-react-lite';
import { useState } from 'react';
import type {
  ChatBanner,
  ChatBannerTarget,
} from '@core/features/conversations/api/browser/chat-banners';
import {
  providerDisplayName,
  switchChatProvider,
  switchTarget,
  usageLimitActions,
  usageLimitNotice,
} from '@core/features/conversations/api/browser/provider-switch';
import { conversationRegistry } from '@core/features/conversations/api/browser/stores/conversation-registry';
import { useTabLayout } from '@core/features/workbench/api/browser/task-tab-registry';
import { getAcpChatResourceManager } from './acp-chat-resource-manager';

/**
 * Asks, when the agent's last message says it hit its usage limit, whether to continue the
 * chat on the other provider. Nothing moves until the user picks a button.
 */
export const UsageLimitBanner = observer(function UsageLimitBanner({
  projectId,
  taskId,
  conversationId,
}: ChatBannerTarget) {
  const layout = useTabLayout();
  const [dismissedText, setDismissedText] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const store = getAcpChatResourceManager(taskId, projectId).get(conversationId);
  const providerId = conversationRegistry.get(taskId)?.conversations.get(conversationId)
    ?.data.providerId;
  const target = switchTarget(providerId);
  const text = store?.lastAssistantText ?? null;
  const notice = usageLimitNotice(text);
  if (!target || !notice || text === dismissedText) return null;

  const move = async (run: () => Promise<string | null>) => {
    setBusy(true);
    try {
      const next = await run();
      if (next) layout.open('acp-chat', { conversationId: next }, { preview: false });
    } finally {
      setBusy(false);
    }
  };
  const extras = usageLimitActions({
    projectId,
    taskId,
    conversationId,
    toProvider: target.provider,
  });
  const reset = notice.reset ? ` (resets ${notice.reset})` : '';

  return (
    <div
      role="alert"
      aria-label="Usage limit"
      className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-3 py-1.5 text-xs"
    >
      <span className="min-w-0 flex-1 text-foreground-muted">
        {providerDisplayName(providerId)} hit its usage limit{reset}. Continue this chat on{' '}
        {target.name}? Its history goes along as a file.
      </span>
      {extras.map((action) => (
        <Button
          key={action.label}
          size="sm"
          variant="secondary"
          disabled={busy}
          onClick={() => void move(action.run)}
        >
          {action.label}
        </Button>
      ))}
      <Button
        size="sm"
        variant="primary"
        disabled={busy}
        onClick={() =>
          void move(() => switchChatProvider({ taskId, conversationId }, target.provider))
        }
      >
        Continue on {target.name}
      </Button>
      <Button size="sm" variant="ghost" disabled={busy} onClick={() => setDismissedText(text)}>
        Not now
      </Button>
    </div>
  );
});

export const usageLimitChatBanner: ChatBanner = {
  id: 'conversations.usage-limit',
  Component: UsageLimitBanner,
};
