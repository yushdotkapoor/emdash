import { err, ok } from '@emdash/shared';
import { createScope } from '@emdash/shared/concurrency';
import { createStubLogger, deferred, waitFor } from '@emdash/shared/testing';
import { snapshot } from '@emdash/wire/state';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { agentFixture, openTempProjectAgentStore } from '../store/test-support';
import { ChannelLink } from './channel-link';
import type { ToolHandlers } from './ports';
import { createProcessedCallStore } from './processed-call-store';
import { createFakeChannel, type FakeChannel } from './test-support';

describe('ChannelLink', () => {
  let channel: FakeChannel;
  let store: ReturnType<typeof openTempProjectAgentStore>;
  const scopes: Array<ReturnType<typeof createScope>> = [];
  const inFlight = new Map<string, Promise<void>>();

  beforeEach(() => {
    channel = createFakeChannel();
    store = openTempProjectAgentStore();
  });

  afterEach(async () => {
    for (const scope of scopes.splice(0)) await scope.dispose();
    await channel.dispose();
    store.cleanup();
  });

  async function link(
    handlers: ToolHandlers,
    options: { knows?: string; inFlight?: Map<string, Promise<void>> } = {}
  ): Promise<ChannelLink> {
    const scope = createScope({ label: 'channel-link-test' });
    scopes.push(scope);
    const knows = options.knows ?? 'conv-pa1';
    const created = new ChannelLink({
      client: channel.client,
      handlers,
      store: createProcessedCallStore(store.db, () => 1),
      identify: (conversationId) =>
        conversationId === knows ? { projectAgent: agentFixture(), worker: null } : null,
      inFlight: options.inFlight ?? inFlight,
      strangerGraceMs: 40,
      logger: createStubLogger().logger,
      scope,
    });
    await created.start();
    return created;
  }

  it('handles the calls of one conversation in seq order', async () => {
    const order: string[] = [];
    const gate = deferred();
    await link({
      slow: async () => {
        await gate.promise;
        order.push('slow');
        return ok('first');
      },
      fast: async () => {
        order.push('fast');
        return ok('second');
      },
    });
    const first = channel.pushCall('conv-pa1', 'slow', {});
    const second = channel.pushCall('conv-pa1', 'fast', {});
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(order).toEqual([]);
    gate.resolve();
    await channel.waitForResponse(second.callId);
    expect(order).toEqual(['slow', 'fast']);
    expect(channel.responses.map((entry) => entry.callId)).toEqual([first.callId, second.callId]);
    expect(channel.responseTo(first.callId)).toEqual({
      ok: true,
      result: 'first',
    });
  });

  it('answers a redelivered call from the record without running the handler again', async () => {
    const handler = vi.fn(async () => ok({ stored: true }));
    channel.failRespond = true;
    const first = await link({ report_findings: handler });
    const call = channel.pushCall('conv-pa1', 'report_findings', {}, 'acknowledge');
    await waitFor(() => handler.mock.calls.length === 1);
    await first.idle();
    expect(snapshot(channel.pending).value).toHaveLength(1);

    // The desktop restarts: a new link on the same store sees the call still queued.
    await scopes.splice(0)[0]?.dispose();
    channel.failRespond = false;
    await link({ report_findings: handler });
    expect(await channel.waitForResponse(call.callId)).toEqual({
      ok: true,
      result: { stored: true },
    });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('answers a typed failure of the handler to the agent', async () => {
    const handler = vi.fn(async () => err({ code: 'unknown-rule', message: 'No such rule.' }));
    await link({ spawn_worker: handler });
    const call = channel.pushCall('conv-pa1', 'spawn_worker', {});
    expect(await channel.waitForResponse(call.callId)).toEqual({
      ok: false,
      code: 'unknown-rule',
      message: 'No such rule.',
    });
  });

  it('leaves a call unprocessed when its handler throws', async () => {
    const created = await link({
      list_rules: async () => {
        throw new Error('boom');
      },
      report_findings: async () => {
        throw new Error('boom');
      },
    });
    const waited = channel.pushCall('conv-pa1', 'list_rules', {}, 'wait');
    const acknowledged = channel.pushCall('conv-pa1', 'report_findings', {}, 'acknowledge');
    expect(await channel.waitForResponse(waited.callId)).toMatchObject({
      ok: false,
      code: 'internal-error',
    });
    await created.idle();
    const processed = createProcessedCallStore(store.db, () => 1);
    expect(processed.getProcessed(waited.callId)).toBeNull();
    expect(processed.getProcessed(acknowledged.callId)).toBeNull();
    // The acknowledged call was accepted from the agent already: it stays in the host queue.
    expect(channel.responseTo(acknowledged.callId)).toBeUndefined();
    expect(snapshot(channel.pending).value.map((entry) => entry.callId)).toEqual([
      acknowledged.callId,
    ]);
  });

  it('rejects a call from a conversation nobody answers for, after a grace period', async () => {
    const handler = vi.fn(async () => ok(null));
    await link({ list_rules: handler });
    const call = channel.pushCall('conv-stranger', 'list_rules', {});
    await new Promise((resolve) => setTimeout(resolve, 10));
    // Not at once: another emdash on the same host may be the one that knows it.
    expect(channel.responseTo(call.callId)).toBeUndefined();
    expect(await channel.waitForResponse(call.callId)).toMatchObject({
      ok: false,
      code: 'unknown-session',
    });
    expect(handler).not.toHaveBeenCalled();
  });

  it('leaves another emdash on the same host to answer its own conversations', async () => {
    // Two apps attached to one host: each knows only its own team.
    const gate = deferred();
    await link(
      {
        list_rules: async () => {
          await gate.promise;
          return ok('from the owner');
        },
      },
      { knows: 'conv-pa1' }
    );
    await link(
      { list_rules: async () => ok('from the other app') },
      {
        knows: 'conv-other',
        inFlight: new Map(),
      }
    );
    const waited = channel.pushCall('conv-pa1', 'list_rules', {}, 'wait');
    const acknowledged = channel.pushCall('conv-pa1', 'report_findings', {}, 'acknowledge');
    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(channel.responseTo(waited.callId)).toBeUndefined();
    gate.resolve();
    expect(await channel.waitForResponse(waited.callId)).toEqual({
      ok: true,
      result: 'from the owner',
    });
    // An accepted call of a conversation the other app does not know is never dropped by it.
    await new Promise((resolve) => setTimeout(resolve, 80));
    const answer = channel.responseTo(acknowledged.callId);
    expect(answer === undefined || answer.ok || answer.code !== 'unknown-session').toBe(true);
  });

  it('commits handler writes and the processed record together, once', async () => {
    const writes = vi.fn();
    await link({
      report_findings: async (ctx) => {
        expect(ctx.commit(ok({ accepted: true }), writes)).toBe(true);
        expect(ctx.commit(ok({ accepted: true }), writes)).toBe(false);
        return ok({ accepted: true });
      },
    });
    const call = channel.pushCall('conv-pa1', 'report_findings', {}, 'acknowledge');
    await channel.waitForResponse(call.callId);
    expect(writes).toHaveBeenCalledTimes(1);
  });

  it('answers a call whose answer was lost when the queue next changes, without a restart', async () => {
    const handler = vi.fn(async () => ok({ stored: true }));
    channel.failRespond = true;
    const created = await link({
      report_findings: handler,
      list_rules: async () => ok([]),
    });
    const lost = channel.pushCall('conv-pa1', 'report_findings', {}, 'acknowledge');
    await waitFor(() => handler.mock.calls.length === 1);
    await created.idle();
    channel.failRespond = false;
    const next = channel.pushCall('conv-pa1', 'list_rules', {});
    await channel.waitForResponse(next.callId);
    expect(await channel.waitForResponse(lost.callId)).toEqual({
      ok: true,
      result: { stored: true },
    });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('gives up on a call whose handler keeps throwing', async () => {
    const handler = vi.fn(async () => {
      throw new Error('boom');
    });
    const created = await link({
      report_findings: handler,
      list_rules: async () => ok([]),
    });
    channel.pushCall('conv-pa1', 'report_findings', {}, 'acknowledge');
    for (let round = 0; round < 8; round += 1) {
      const next = channel.pushCall('conv-pa1', 'list_rules', {});
      await channel.waitForResponse(next.callId);
      await created.idle();
    }
    expect(handler.mock.calls.length).toBeLessThanOrEqual(5);
    expect(snapshot(channel.pending).value).toHaveLength(1);
  });

  it('registers a conversation and returns its tool-server entry', async () => {
    const created = await link({});
    const server = await created.ensureRegistered('conv-pa1', 'manager', 'Release manager');
    expect(server).toMatchObject({ name: 'emdash', trusted: true });
    expect(channel.registered.get('conv-pa1')).toMatchObject({
      toolset: 'manager',
    });
  });
});
