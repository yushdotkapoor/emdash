import type { WireComponentWorkerCreateOptions } from '@emdash/wire/worker';
import type { z } from 'zod';
import { type agentChannelComponentConfigSchema, createAgentChannelComponent } from './component';

type AgentChannelComponent = ReturnType<typeof createAgentChannelComponent>;
type AgentChannelWorkerOptions = WireComponentWorkerCreateOptions<
  AgentChannelComponent['requirements'],
  z.infer<typeof agentChannelComponentConfigSchema>
>;

export type AgentChannelWorkerSpecInput = {
  executable: string;
  env: NodeJS.ProcessEnv;
  /** Absolute path of the channel's JSON state file (registrations, port, queued calls). */
  stateFile: string;
};

/** Spawn spec for the agent-channel worker. It depends on no other worker. */
export function agentChannelWorkerSpec(
  input: AgentChannelWorkerSpecInput
): readonly [AgentChannelComponent, AgentChannelWorkerOptions] {
  return [
    createAgentChannelComponent(),
    {
      name: 'agent-channel',
      executable: input.executable,
      env: input.env,
      dependencies: {},
      config: { stateFile: input.stateFile },
    },
  ];
}
