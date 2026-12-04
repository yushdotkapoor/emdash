import path from 'node:path';
import { createController } from '@emdash/wire/rpc';
import { defineWireComponent } from '@emdash/wire/worker';
import { z } from 'zod';
import { agentChannelContract } from '../api';
import { AgentChannelRuntime } from './runtime';

export const agentChannelComponentConfigSchema = z.object({
  stateFile: z
    .string()
    .min(1)
    .refine((value) => path.isAbsolute(value), {
      message: 'Agent channel state file path must be absolute',
    }),
  waitTimeoutMs: z.number().int().positive().optional(),
  maxQueuedCallsPerConversation: z.number().int().positive().optional(),
});

/**
 * The agent-channel worker: sole writer of the host's channel state file and owner of the
 * loopback tool server. It has no dependencies; the application host composes it with ACP.
 */
export function createAgentChannelComponent() {
  return defineWireComponent({
    id: 'agent-channel',
    contract: agentChannelContract,
    requirements: {},
    configSchema: agentChannelComponentConfigSchema,
    create: ({ config, instance, logger, scope }) => {
      const runtime = new AgentChannelRuntime({
        stateFile: config.stateFile,
        waitTimeoutMs: config.waitTimeoutMs,
        maxQueuedCallsPerConversation: config.maxQueuedCallsPerConversation,
        logger,
      });
      scope.add(() => runtime.dispose());
      // Bind the port eagerly; a failure is reported again by every later call.
      void runtime.start().catch((error: unknown) => {
        logger.error('AgentChannel: failed to start', {
          error: error instanceof Error ? error.message : String(error),
        });
      });
      return instance({
        scope,
        controller: createController(agentChannelContract, {
          describe: () => runtime.describe(),
          registerSession: (input) => runtime.registerSession(input),
          unregisterSession: (input) => runtime.unregisterSession(input),
          respond: (input) => runtime.respond(input),
          pendingCalls: runtime.pendingCallsHost,
          sessions: runtime.sessionsHost,
        }),
      });
    },
  });
}
