import type { HostRuntimesClient } from '@emdash/core/services/runtime-broker/api';
import { WireError } from '@emdash/wire/rpc';

export type ChannelSupport = 'supported' | 'needs-update';

/**
 * Asks a host whether it serves the agent channel this build speaks.
 *
 * `needs-update` means the host answered and does not have it: an older workspace server
 * rejects the call as an unknown procedure, and a newer one may report another version. A
 * host that could not be asked (disconnected, timed out, failed) is not a version answer, so
 * that error is rethrown for the caller to handle.
 */
export async function probeChannelSupport(
  client: Pick<HostRuntimesClient, 'agentChannel'>
): Promise<ChannelSupport> {
  try {
    const description = await client.agentChannel.describe();
    return description.version === 1 ? 'supported' : 'needs-update';
  } catch (error) {
    if (error instanceof WireError && error.code === 'UNKNOWN_PROCEDURE') return 'needs-update';
    throw error;
  }
}
