import { describe, expect, it } from 'vitest';
import type { InjectedServer } from '../api';
import {
  connectAgent,
  startChannel,
  tempStateFile,
  validReport,
  type AgentClient,
  type ChannelHarness,
} from './channel-test-support';

/**
 * Law: for any sequence of acknowledged calls, wait calls, responds and channel restarts,
 * `pendingCalls` is strictly ordered by `seq`, never contains a settled call, and never loses
 * an acknowledged call that has not been settled.
 *
 * The workspace has no property-testing library, so sequences come from a seeded generator;
 * a failure prints the seed and the operation list that produced it.
 */

type Operation = 'acknowledge' | 'wait' | 'respond' | 'restart';

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function generate(seed: number, length: number): Operation[] {
  const random = mulberry32(seed);
  const weighted: Operation[] = [
    'acknowledge',
    'acknowledge',
    'acknowledge',
    'wait',
    'respond',
    'respond',
    'restart',
  ];
  return Array.from({ length }, () => weighted[Math.floor(random() * weighted.length)]!);
}

async function runSequence(seed: number, operations: Operation[]): Promise<void> {
  const temp = tempStateFile();
  const random = mulberry32(seed ^ 0x9e3779b9);
  const conversations = ['conv-a', 'conv-b'];
  /** Acknowledged calls the agent was told were accepted and nobody has settled yet. */
  const unsettledAcknowledged = new Set<string>();
  const settled = new Set<string>();
  const heldWaits: Promise<unknown>[] = [];
  let channel: ChannelHarness | undefined;
  let servers = new Map<string, InjectedServer>();
  let agents = new Map<string, AgentClient>();

  const open = async () => {
    channel = await startChannel({ stateFile: temp.file, waitTimeoutMs: 60_000 });
    servers = new Map();
    agents = new Map();
    for (const conversationId of conversations) {
      const server = await channel.register(conversationId, 'manager');
      servers.set(conversationId, server);
      agents.set(conversationId, await connectAgent(server));
    }
  };
  const close = async () => {
    for (const agent of agents.values()) await agent.close().catch(() => {});
    await channel?.dispose();
    await Promise.all(heldWaits.splice(0));
  };

  const check = async (step: string) => {
    const current = channel!;
    await current.waitForPending((calls) =>
      [...unsettledAcknowledged].every((id) => calls.some((call) => call.callId === id))
    );
    const calls = current.pending();
    const context = `seed ${seed}, after ${step}: ${JSON.stringify(operations)}`;
    for (let index = 1; index < calls.length; index += 1) {
      expect(calls[index]!.seq, context).toBeGreaterThan(calls[index - 1]!.seq);
    }
    for (const call of calls) expect(settled.has(call.callId), context).toBe(false);
    for (const id of unsettledAcknowledged) {
      expect(
        calls.some((call) => call.callId === id),
        context
      ).toBe(true);
    }
  };

  try {
    await open();
    for (const [index, operation] of operations.entries()) {
      const conversationId = conversations[Math.floor(random() * conversations.length)]!;
      const agent = agents.get(conversationId)!;
      if (operation === 'acknowledge') {
        const result = await agent.call('send_message', { to: 'project-agent', body: `m${index}` });
        unsettledAcknowledged.add((JSON.parse(result.text) as { callId: string }).callId);
      } else if (operation === 'wait') {
        const before = channel!.pending().length;
        heldWaits.push(agent.call('list_rules', {}).catch(() => undefined));
        await channel!.waitForPending((calls) => calls.length > before);
      } else if (operation === 'respond') {
        const calls = channel!.pending();
        if (calls.length > 0) {
          const target = calls[Math.floor(random() * calls.length)]!;
          await channel!.client.respond({
            callId: target.callId,
            outcome: { ok: true, result: null },
          });
          settled.add(target.callId);
          unsettledAcknowledged.delete(target.callId);
          await channel!.waitForPending((next) =>
            next.every((call) => call.callId !== target.callId)
          );
        }
      } else {
        // A restart drops held wait calls; their agents see a failed call, never a result.
        for (const call of channel!.pending()) {
          if (call.delivery === 'wait') settled.add(call.callId);
        }
        await close();
        await open();
      }
      await check(`${index}:${operation}`);
    }
  } finally {
    await close();
    temp.cleanup();
  }
}

describe('agent channel pending-call laws', () => {
  it.each([1, 2, 3, 5, 8, 13, 21, 34, 55, 89, 144, 233])(
    'holds for the operation sequence of seed %i',
    async (seed) => {
      await runSequence(seed, generate(seed, 14));
    },
    30_000
  );

  it('holds when report_findings is the acknowledged call across two restarts', async () => {
    const temp = tempStateFile();
    const ids: string[] = [];
    try {
      for (let round = 0; round < 3; round += 1) {
        const channel = await startChannel({ stateFile: temp.file });
        const worker = await connectAgent(await channel.register('conv-w', 'worker'));
        const result = await worker.call('report_findings', validReport);
        ids.push((JSON.parse(result.text) as { callId: string }).callId);
        const calls = await channel.waitForPending((pending) => pending.length === ids.length);
        expect(calls.map((call) => call.callId)).toEqual(ids);
        await worker.close();
        await channel.dispose();
      }
    } finally {
      temp.cleanup();
    }
  });
});
