import { mkdtemp, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { LiveUpdate } from '@emdash/wire/rpc';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocalAttachmentStore } from '#services/attachments/node/local-attachment-store';
import { conversationsStore } from './persistence/store';
import { ConversationsRuntime } from './runtime';

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function setup() {
  const handle = await conversationsStore.openTemp();
  cleanups.push(() => handle.close());
  const root = await mkdtemp(join(dirname(handle.path), 'conversation-runtime-test-'));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const runtime = new ConversationsRuntime({
    handle,
    attachments: new LocalAttachmentStore(root),
  });
  cleanups.push(() => runtime.dispose());
  for (const conversationId of ['conv-1', 'conv-2']) {
    const created = runtime.create({
      conversationId,
      provider: 'claude-code',
      type: 'acp',
      cwd: '/repo',
      workspacePath: '/repo',
      idRegime: 'provider-minted',
      createdAt: 1,
      title: conversationId,
      config: { initialQueue: [{ text: 'a long brief '.repeat(1_000) }] },
    });
    expect(created.success).toBe(true);
  }
  return runtime;
}

describe('ConversationsRuntime records', () => {
  it('publishes a record change as a patch to that record, not the whole map', async () => {
    const runtime = await setup();
    const lease = runtime.recordsHost.acquireState(undefined, 'list');
    const source = await lease.ready();
    const updates: LiveUpdate[] = [];
    const unsubscribe = await source.subscribe((update) => updates.push(update));

    try {
      expect(runtime.reportSessionActivity({ conversationId: 'conv-1' }).success).toBe(true);

      await vi.waitFor(() => expect(updates).toHaveLength(1));
      const patches = updates[0]!.delta as { path: unknown[] }[];
      expect(patches.length).toBeGreaterThan(0);
      for (const patch of patches) expect(patch.path[0]).toBe('conv-1');
      // A whole-record or whole-map value would carry the brief again.
      expect(JSON.stringify(patches)).not.toContain('a long brief');
    } finally {
      unsubscribe();
      await lease.release();
    }
  });
});
