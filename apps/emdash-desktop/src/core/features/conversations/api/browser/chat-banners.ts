import type { ComponentType } from 'react';

/** The conversation a chat tab is showing. */
export type ChatBannerTarget = {
  projectId: string;
  taskId: string;
  conversationId: string;
};

/**
 * A strip another slice shows above a chat conversation. The component decides for itself
 * whether it has anything to say about the conversation and renders nothing otherwise.
 */
export type ChatBanner = {
  id: string;
  Component: ComponentType<ChatBannerTarget>;
};

const banners = new Map<string, ChatBanner>();

/** Registers a banner; registering the same id again replaces it. Returns the undo. */
export function registerChatBanner(banner: ChatBanner): () => void {
  banners.set(banner.id, banner);
  return () => {
    if (banners.get(banner.id) === banner) banners.delete(banner.id);
  };
}

export function getChatBanners(): readonly ChatBanner[] {
  return [...banners.values()];
}
