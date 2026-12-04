import { agentChannelContract } from '@emdash/core/runtimes/agent-channel/api';
import { ok } from '@emdash/shared';
import { createController, defineContract, procedure, WireError } from '@emdash/wire/rpc';
import { cell, expose } from '@emdash/wire/state';
import { createTestWire } from '@emdash/wire/testing';
import { describe, expect, it, onTestFinished } from 'vitest';
import { z } from 'zod';
import { probeChannelSupport } from './channel-support';

const ping = procedure({ input: z.void().optional(), output: z.literal('pong') });
const currentContract = defineContract({
  ping,
  agentChannel: agentChannelContract,
});
const olderContract = defineContract({ ping });

type ProbeClient = Parameters<typeof probeChannelSupport>[0];

function channelImpl() {
  return {
    describe: async () => ({
      version: 1 as const,
      toolsets: ['manager' as const, 'worker' as const],
    }),
    registerSession: async () => ok({ server: unreachable() }),
    unregisterSession: async () => ok<void>(undefined),
    respond: async () => ok<void>(undefined),
    pendingCalls: expose(currentContract.agentChannel.pendingCalls, { list: () => cell([]) }),
    sessions: expose(currentContract.agentChannel.sessions, { list: () => cell([]) }),
  };
}

function unreachable(): never {
  return undefined as never;
}

/** A client of the current contract talking to a host that serves `controller`. */
function clientOf(controller: ReturnType<typeof createController>) {
  const wire = createTestWire(currentContract, controller);
  onTestFinished(() => wire.dispose());
  return wire.client;
}

describe('probeChannelSupport', () => {
  it('reports supported when the host serves version 1 of the channel', async () => {
    const client = clientOf(
      createController(currentContract, {
        ping: async () => 'pong' as const,
        agentChannel: channelImpl(),
      })
    );
    await expect(probeChannelSupport(client)).resolves.toBe('supported');
  });

  it('reports needs-update when the host was built without the channel domain', async () => {
    const client = clientOf(createController(olderContract, { ping: async () => 'pong' as const }));
    await expect(probeChannelSupport(client)).resolves.toBe('needs-update');
  });

  it('reports needs-update when the host serves another channel version', async () => {
    const describe = async () => ({ version: 2, toolsets: [] });
    const client = {
      agentChannel: { describe },
    } as unknown as ProbeClient;
    await expect(probeChannelSupport(client)).resolves.toBe('needs-update');
  });

  it.each(['DISCONNECTED', 'TIMEOUT', 'HANDLER_ERROR'] as const)(
    'rethrows a %s failure instead of guessing',
    async (code) => {
      const failure = new WireError(code, 'the host did not answer');
      const client = {
        agentChannel: { describe: async () => Promise.reject(failure) },
      } as unknown as ProbeClient;
      await expect(probeChannelSupport(client)).rejects.toBe(failure);
    }
  );

  it('rethrows an error that is not a Wire error', async () => {
    const failure = new Error('boom');
    const client = {
      agentChannel: { describe: async () => Promise.reject(failure) },
    } as unknown as ProbeClient;
    await expect(probeChannelSupport(client)).rejects.toBe(failure);
  });
});
