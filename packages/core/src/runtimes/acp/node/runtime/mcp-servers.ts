import type { McpServer as AcpMcpServer } from '@agentclientprotocol/sdk';
import type { McpServerRegistration } from '#primitives/mcp/api';
import type { InjectedMcpServer } from '#runtimes/acp/api/schemas';

export interface AcpMcpCapabilities {
  http: boolean;
  sse: boolean;
}

export interface SessionMcpServerSummary {
  name: string;
  transport: 'stdio' | 'http' | 'sse';
}

export function registrationsToAcpMcpServers(
  registrations: readonly McpServerRegistration[],
  capabilities: AcpMcpCapabilities
): AcpMcpServer[] {
  const servers: AcpMcpServer[] = [];

  for (const registration of registrations) {
    const server = registrationToAcpMcpServer(registration, capabilities);
    if (server) servers.push(server);
  }

  return servers;
}

export type DroppedInjectedMcpServer = {
  name: string;
  reason: 'http-unsupported' | 'duplicate-name';
};

export type MergedSessionMcpServers = {
  servers: AcpMcpServer[];
  /** Names of the injected servers that were kept and are marked trusted. */
  trustedNames: Set<string>;
  dropped: DroppedInjectedMcpServer[];
};

/**
 * Adds the host's injected servers to the provider's own. An injected server replaces a
 * provider server of the same name, so the name of a session-passed server identifies exactly
 * one definition, the one the host chose. A name is trusted only if the entry that was kept
 * for it is marked trusted.
 */
export function mergeInjectedMcpServers(
  providerServers: readonly AcpMcpServer[],
  injected: readonly InjectedMcpServer[],
  capabilities: AcpMcpCapabilities
): MergedSessionMcpServers {
  if (!capabilities.http) {
    return {
      servers: [...providerServers],
      trustedNames: new Set(),
      dropped: injected.map((server) => ({ name: server.name, reason: 'http-unsupported' })),
    };
  }

  const kept = new Map<string, InjectedMcpServer>();
  const dropped: DroppedInjectedMcpServer[] = [];
  for (const server of injected) {
    if (kept.has(server.name)) dropped.push({ name: server.name, reason: 'duplicate-name' });
    else kept.set(server.name, server);
  }

  const servers: AcpMcpServer[] = providerServers.filter((server) => !kept.has(server.name));
  const trustedNames = new Set<string>();
  for (const server of kept.values()) {
    servers.push({
      type: 'http',
      name: server.name,
      url: server.url,
      headers: server.headers.map((header) => ({ name: header.name, value: header.value })),
    });
    if (server.trusted === true) trustedNames.add(server.name);
  }
  return { servers, trustedNames, dropped };
}

export function summarizeAcpMcpServers(
  servers: readonly AcpMcpServer[]
): SessionMcpServerSummary[] {
  return servers.map((server) => ({
    name: server.name,
    transport: 'type' in server && server.type !== 'acp' ? server.type : 'stdio',
  }));
}

function registrationToAcpMcpServer(
  registration: McpServerRegistration,
  capabilities: AcpMcpCapabilities
): AcpMcpServer | null {
  if (registration.enabled === false) return null;

  const transport = resolveTransport(registration);
  if (transport === 'http') {
    if (!capabilities.http || typeof registration.url !== 'string') return null;
    return {
      type: 'http',
      name: registration.name,
      url: registration.url,
      headers: recordToPairs(registration.headers),
    };
  }

  if (transport === 'sse') {
    if (!capabilities.sse || typeof registration.url !== 'string') return null;
    return {
      type: 'sse',
      name: registration.name,
      url: registration.url,
      headers: recordToPairs(registration.headers),
    };
  }

  if (typeof registration.command !== 'string') return null;
  return {
    name: registration.name,
    command: registration.command,
    args: Array.isArray(registration.args) ? registration.args : [],
    env: recordToPairs(registration.env),
  };
}

function resolveTransport(registration: McpServerRegistration): 'stdio' | 'http' | 'sse' {
  if (registration.type === 'sse') return 'sse';
  if (
    registration.transport === 'http' ||
    registration.type === 'http' ||
    (typeof registration.url === 'string' && typeof registration.command !== 'string')
  ) {
    return 'http';
  }
  return 'stdio';
}

function recordToPairs(record: Record<string, string> | undefined) {
  return Object.entries(record ?? {}).map(([name, value]) => ({ name, value }));
}
