import { observer } from 'mobx-react-lite';
import type { ReactNode } from 'react';
import { getChatBanners } from '@core/features/conversations/api/browser/chat-banners';
import { usePaneContext } from '@core/primitives/workbench-shell/browser/tabs/pane-context';
import type { AcpChatTabResource } from './acp-chat-tab-resource';

/**
 * Lays the registered chat banners (`chat-banners.ts`) above the chat panel for the pane's
 * active conversation. With no banner to show, the panel fills the pane as before.
 */
export const ChatBannerHost = observer(function ChatBannerHost({
  children,
}: {
  children: ReactNode;
}) {
  const { pane } = usePaneContext();
  const activeTab = pane.resolvedTabs.find((tab) => tab.isActive && tab.kind === 'acp-chat');
  const store = activeTab ? (activeTab.resource as AcpChatTabResource).store : null;
  const banners = getChatBanners();

  return (
    <div className="flex h-full min-h-0 flex-col">
      {store
        ? banners.map((banner) => (
            <banner.Component
              key={`${banner.id}:${store.conversationId}`}
              projectId={store.projectId}
              taskId={store.taskId}
              conversationId={store.conversationId}
            />
          ))
        : null}
      <div className="min-h-0 flex-1">{children}</div>
    </div>
  );
});
