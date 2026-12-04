import type { HostRef } from '@emdash/core/primitives/host/api';
import type { InjectedMcpServer } from '@emdash/core/runtimes/acp/api/client';
import type { Logger } from '@emdash/shared/logger';

export type SessionMcpServerContext = {
  conversationId: string;
  projectId: string;
  taskId: string;
  host: HostRef;
};

/**
 * Contributes tool servers to one ACP session. Called in main each time a conversation is
 * attached or started; it returns `[]` for conversations it has nothing to add to.
 */
export type SessionMcpServerProvider = (
  context: SessionMcpServerContext
) => Promise<InjectedMcpServer[]>;

const providers: SessionMcpServerProvider[] = [];

/**
 * Registration point for slices that add tool servers to ACP sessions. The conversations
 * slice asks it when it attaches or starts a session and passes the result to the ACP
 * runtime, which never persists it.
 */
export const sessionMcpServerProviders = {
  /** Adds a provider; the returned function removes it again. */
  register(provider: SessionMcpServerProvider): () => void {
    providers.push(provider);
    return () => {
      const index = providers.indexOf(provider);
      if (index !== -1) providers.splice(index, 1);
    };
  },

  /**
   * Concatenates the servers of every provider, in registration order. A provider that fails
   * is logged and contributes nothing, so it cannot stop a session from starting.
   */
  async resolve(
    context: SessionMcpServerContext,
    options: { logger?: Pick<Logger, 'warn'> } = {}
  ): Promise<InjectedMcpServer[]> {
    const results = await Promise.all(
      [...providers].map(async (provider) => {
        try {
          return await provider(context);
        } catch (error) {
          options.logger?.warn('sessionMcpServerProviders: provider failed', {
            conversationId: context.conversationId,
            error: error instanceof Error ? error.message : String(error),
          });
          return [];
        }
      })
    );
    return results.flat();
  },
};
