import { defineContract, fallible, liveModel, liveState, procedure } from '@emdash/wire/rpc';
import { z } from 'zod';
import {
  agentChannelErrorSchema,
  channelCallSchema,
  channelDescriptionSchema,
  channelSessionSchema,
  registerSessionInputSchema,
  registerSessionResultSchema,
  respondInputSchema,
  unregisterSessionInputSchema,
} from './schemas';

/**
 * The agent-channel runtime: a host-scoped loopback tool server that authenticates agent
 * sessions, validates their tool calls and relays them to the desktop coordinator. It knows
 * conversations and toolsets only; every decision belongs to the client of this contract.
 */
export const agentChannelContract = defineContract({
  /** Capability probe: a host without this runtime answers with an unknown-procedure error. */
  describe: procedure({ input: z.void().optional(), output: channelDescriptionSchema }),

  /**
   * Returns the tool-server entry for a conversation. Idempotent: registering a known
   * conversation again returns the same URL and token while the channel process lives.
   */
  registerSession: fallible({
    input: registerSessionInputSchema,
    data: registerSessionResultSchema,
    error: agentChannelErrorSchema,
  }),

  unregisterSession: fallible({
    input: unregisterSessionInputSchema,
    error: agentChannelErrorSchema,
  }),

  /** Settles a pending call. An unknown `callId` succeeds: the call was already settled. */
  respond: fallible({
    input: respondInputSchema,
    error: agentChannelErrorSchema,
  }),

  /** Tool calls awaiting `respond`, ordered by `seq`. */
  pendingCalls: liveModel({
    key: z.void().optional(),
    states: { list: liveState({ data: z.array(channelCallSchema) }) },
  }),

  /** Registered conversations and whether their running sessions can still reach the channel. */
  sessions: liveModel({
    key: z.void().optional(),
    states: { list: liveState({ data: z.array(channelSessionSchema) }) },
  }),
});

export type AgentChannelContract = typeof agentChannelContract;
