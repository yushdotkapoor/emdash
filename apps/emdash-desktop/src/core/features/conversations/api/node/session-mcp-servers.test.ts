import { LOCAL_HOST_REF } from '@emdash/core/primitives/host/api';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { sessionMcpServerProviders } from './session-mcp-servers';

const context = {
  conversationId: 'conversation-1',
  projectId: 'project-1',
  taskId: 'task-1',
  host: LOCAL_HOST_REF,
};
const server = (name: string) => ({
  name,
  url: 'http://127.0.0.1:41000/mcp',
  headers: [{ name: 'Authorization', value: 'Bearer secret-token' }],
  trusted: true,
});

describe('sessionMcpServerProviders', () => {
  it('resolves to nothing when no provider is registered', async () => {
    await expect(sessionMcpServerProviders.resolve(context)).resolves.toEqual([]);
  });

  it('concatenates the servers of every provider in registration order', async () => {
    onTestFinished(sessionMcpServerProviders.register(async () => [server('a')]));
    onTestFinished(sessionMcpServerProviders.register(async () => [server('b'), server('c')]));

    const resolved = await sessionMcpServerProviders.resolve(context);

    expect(resolved.map((entry) => entry.name)).toEqual(['a', 'b', 'c']);
  });

  it('stops asking a provider once it is unregistered', async () => {
    const provider = vi.fn(async () => [server('a')]);
    const unregister = sessionMcpServerProviders.register(provider);
    unregister();
    unregister();

    await expect(sessionMcpServerProviders.resolve(context)).resolves.toEqual([]);
    expect(provider).not.toHaveBeenCalled();
  });

  it('logs a failing provider and keeps the servers of the others', async () => {
    const warn = vi.fn();
    onTestFinished(
      sessionMcpServerProviders.register(async () => {
        throw new Error('channel offline');
      })
    );
    onTestFinished(
      sessionMcpServerProviders.register(() => {
        throw new Error('threw before returning a promise');
      })
    );
    onTestFinished(sessionMcpServerProviders.register(async () => [server('kept')]));

    const resolved = await sessionMcpServerProviders.resolve(context, { logger: { warn } });

    expect(resolved.map((entry) => entry.name)).toEqual(['kept']);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledWith(
      'sessionMcpServerProviders: provider failed',
      expect.objectContaining({ conversationId: 'conversation-1', error: 'channel offline' })
    );
  });
});
