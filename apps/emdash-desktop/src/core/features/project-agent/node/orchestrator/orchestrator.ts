import { formatHostRef, isLocalHostRef, type HostRef } from '@emdash/core/primitives/host/api';
import type { SpawnWorkerInput } from '@emdash/core/runtimes/agent-channel/api';
import { err, ok, type Result } from '@emdash/shared';
import { createScope, KeyedMutex, type Scope } from '@emdash/shared/concurrency';
import { sessionMcpServerProviders } from '@core/features/conversations/api/node/session-mcp-servers';
import {
  projectAgentError,
  type ProjectAgentError,
} from '@core/primitives/project-agent/api/errors';
import { MANAGER_BRIEF } from '@core/primitives/project-agent/api/prompts';
import { permissionModeFor } from '@core/primitives/project-agent/api/tiers';
import type { ProjectAgent, Worker } from '@core/primitives/project-agent/api/types';
import { buildWorkspaceConfigFromPreset } from '@core/primitives/workspaces/api';
import type { CreateProjectAgentInput, HostSupport } from '../../api/contract';
import { deleteAgent, getAgent, getAgentByConversation, insertAgent } from '../repo/agents-repo';
import { getWorkerByConversation } from '../repo/workers-repo';
import { ChannelLink } from './channel-link';
import { probeChannelSupport } from './channel-support';
import {
  errorMessage,
  toolFailure,
  type HostClient,
  type OrchestratorDeps,
  tool,
  type TeamAccess,
  type TeamRuntime,
  type SessionIdentity,
  type ToolFailure,
  type ToolHandlers,
} from './ports';
import { createProcessedCallStore } from './processed-call-store';
import { createSpawner } from './spawner';
import { createToolHandlers } from './tool-handlers';

type ServiceResult<T> = Result<T, ProjectAgentError>;

export type HostAttachment = {
  host: HostRef;
  client: HostClient;
  link: ChannelLink;
  scope: Scope;
};

/** The provider of a Project Agent or worker session must be one the feature is tested with. */
export function isSupportedProvider(provider: string): boolean {
  return permissionModeFor('balanced', provider) !== null;
}

/**
 * The Project Agent coordinator in the desktop main process. It holds no state of its own
 * beyond live subscriptions: agents, workers, findings and messages live in the slice store.
 * One code path serves local and SSH projects, through the per-host runtime client.
 */
export class ProjectAgentOrchestrator {
  private readonly attachments = new Map<string, HostAttachment>();
  private readonly hostLocks = new KeyedMutex();
  private readonly inFlight = new Map<string, Promise<void>>();
  private readonly handlers: ToolHandlers;
  private readonly runtime: TeamRuntime;
  private readonly spawner: ReturnType<typeof createSpawner>;
  private unregisterProvider: (() => void) | null = null;
  private disposed = false;

  constructor(private readonly deps: OrchestratorDeps) {
    this.runtime = { deps, access: (projectId) => this.access(projectId) };
    this.spawner = createSpawner(this.runtime, {
      sessionStarted: async () => null,
    });
    this.handlers = createToolHandlers({
      spawn_worker: tool<SpawnWorkerInput>((ctx, input) =>
        this.spawner.spawn(ctx.projectAgent, input)
      ),
    });
  }

  /** Plugs the orchestrator into the slice service and the conversations injection point. */
  start(): void {
    if (this.unregisterProvider) return;
    this.deps.service.setOrchestrator({
      createProjectAgent: (input) => this.createProjectAgent(input),
    });
    this.unregisterProvider = sessionMcpServerProviders.register(async (context) => {
      const identity = this.identify(context.conversationId);
      if (!identity) return [];
      const attachment = await this.ensureAttached(context.host);
      if (!attachment) return [];
      const server = await attachment.link.ensureRegistered(
        context.conversationId,
        identity.worker ? 'worker' : 'manager',
        identity.worker ? identity.worker.title : identity.projectAgent.name
      );
      return [server];
    });
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.deps.service.setOrchestrator(null);
    this.unregisterProvider?.();
    this.unregisterProvider = null;
    const attachments = [...this.attachments.values()];
    this.attachments.clear();
    await Promise.all(attachments.map((attachment) => attachment.scope.dispose()));
  }

  // -------------------------------------------------------------------------
  // Hosts
  // -------------------------------------------------------------------------

  /** Probes a host that came up, links its agent channel and brings its teams up to date. */
  attachHost(host: HostRef): Promise<void> {
    return this.hostLocks.runExclusive(formatHostRef(host), () => this.doAttach(host));
  }

  detachHost(host: HostRef): void {
    const key = formatHostRef(host);
    const attachment = this.attachments.get(key);
    if (attachment) {
      this.attachments.delete(key);
      void attachment.scope.dispose();
    }
    void this.publishSupport(host, 'offline');
  }

  private async doAttach(host: HostRef): Promise<void> {
    if (this.disposed) return;
    const key = formatHostRef(host);
    const previous = this.attachments.get(key);
    if (previous) {
      this.attachments.delete(key);
      await previous.scope.dispose();
    }
    // Spec 5.15: with the feature off the channel is not even asked, so it never starts.
    if (!(await this.deps.settingsEnabled())) {
      await this.publishSupport(host, 'unknown');
      return;
    }
    const client = await this.deps.clientFor(host);
    if (!client.success) {
      await this.publishSupport(host, 'offline');
      return;
    }
    let support: Awaited<ReturnType<typeof probeChannelSupport>>;
    try {
      support = await probeChannelSupport(client.data);
    } catch (error) {
      this.deps.logger.warn('Project Agent: could not ask the host for its agent channel', {
        host: key,
        error: errorMessage(error),
      });
      await this.publishSupport(host, 'offline');
      return;
    }
    if (support === 'needs-update') {
      await this.publishSupport(host, 'needs-update');
      return;
    }
    const scope = createScope({ label: `project-agent:${key}` });
    const processed = createProcessedCallStore(this.deps.service.db, this.deps.now);
    processed.prune();
    const link = new ChannelLink({
      client: client.data.agentChannel,
      handlers: this.handlers,
      store: processed,
      identify: (conversationId) => this.identify(conversationId),
      inFlight: this.inFlight,
      logger: this.deps.logger,
      scope,
    });
    const attachment: HostAttachment = {
      host,
      client: client.data,
      link,
      scope,
    };
    this.attachments.set(key, attachment);
    try {
      await link.start();
    } catch (error) {
      if (this.attachments.get(key) === attachment) this.attachments.delete(key);
      await scope.dispose();
      this.deps.logger.warn('Project Agent: could not link the agent channel', {
        host: key,
        error: errorMessage(error),
      });
      await this.publishSupport(host, 'offline');
      return;
    }
    await this.publishSupport(host, 'supported');
  }

  /** The host's attachment, attaching it first when it is not (the setting may be new). */
  private async ensureAttached(host: HostRef): Promise<HostAttachment | null> {
    const key = formatHostRef(host);
    const attached = this.attachments.get(key);
    if (attached) return attached;
    if (this.disposed || !(await this.deps.settingsEnabled())) return null;
    await this.attachHost(host);
    return this.attachments.get(key) ?? null;
  }

  private async publishSupport(host: HostRef, support: HostSupport): Promise<void> {
    try {
      for (const projectId of await this.deps.projects.listOnHost(host)) {
        this.deps.service.setHostSupport(projectId, support);
      }
    } catch (error) {
      this.deps.logger.warn('Project Agent: could not publish host support', {
        host: formatHostRef(host),
        error: errorMessage(error),
      });
    }
  }

  /** The live access to a project's host, or the typed reason there is none. */
  async access(projectId: string): Promise<Result<TeamAccess, ToolFailure>> {
    const project = await this.deps.projects.get(projectId);
    if (!project) return err(toolFailure('not-found', 'The project no longer exists.'));
    const attachment = await this.ensureAttached(project.host);
    if (attachment) return ok({ project, client: attachment.client, link: attachment.link });
    const support = this.deps.service.teamView(projectId).hostSupport;
    return support === 'needs-update'
      ? err(
          toolFailure(
            'host-unsupported',
            'Update the workspace server on this host to use Project Agents.'
          )
        )
      : err(
          toolFailure(
            'host-offline',
            isLocalHostRef(project.host)
              ? 'The agent channel is not running. Try again in a moment.'
              : "The project's host is not connected. Reconnect it and try again."
          )
        );
  }

  // -------------------------------------------------------------------------
  // Identity
  // -------------------------------------------------------------------------

  private identify(
    conversationId: string
  ): { projectAgent: ProjectAgent; worker: Worker | null } | null {
    const { db } = this.deps.service;
    const worker = getWorkerByConversation(db, conversationId);
    if (worker) {
      const projectAgent = getAgent(db, worker.projectAgentId);
      return projectAgent ? { projectAgent, worker } : null;
    }
    const projectAgent = getAgentByConversation(db, conversationId);
    return projectAgent ? { projectAgent, worker: null } : null;
  }

  /** Who a conversation is on the channel; null for a conversation of no team. */
  identityOf(conversationId: string): SessionIdentity | null {
    const identity = this.identify(conversationId);
    if (!identity) return null;
    return {
      projectAgentId: identity.projectAgent.id,
      workerId: identity.worker?.id ?? null,
      toolset: identity.worker ? 'worker' : 'manager',
    };
  }

  // -------------------------------------------------------------------------
  // Project Agents
  // -------------------------------------------------------------------------

  async createProjectAgent(input: CreateProjectAgentInput): Promise<ServiceResult<ProjectAgent>> {
    const { deps } = this;
    if (this.disposed || !(await deps.settingsEnabled())) {
      return err(projectAgentError('disabled', 'Project Agents are switched off in Settings.'));
    }
    const name = input.name.trim();
    if (!name) return err(projectAgentError('invalid', 'A Project Agent needs a name.'));
    if (!isSupportedProvider(input.provider)) {
      return err(
        projectAgentError('invalid', 'Project Agents run on Claude or Codex in chat mode.')
      );
    }
    const access = await this.access(input.projectId);
    if (!access.success) {
      const { code, message } = access.error;
      return err(
        projectAgentError(
          code === 'host-unsupported' || code === 'not-found' ? code : 'host-offline',
          message
        )
      );
    }
    const { project, link } = access.data;
    if (!project.repositoryWorkspaceId) {
      return err(
        projectAgentError('invalid', 'The project is not ready yet. Open it and try again.')
      );
    }

    const agent: ProjectAgent = {
      id: deps.newId(),
      projectId: project.id,
      taskId: deps.newId(),
      conversationId: deps.newId(),
      name,
      provider: input.provider,
      createdAt: deps.now(),
    };
    // The row goes first, so a task of type project-agent never exists without its agent.
    insertAgent(deps.service.db, agent);
    let created: Awaited<ReturnType<OrchestratorDeps['tasks']['create']>>;
    try {
      created = await deps.tasks.create(
        {
          id: agent.taskId,
          projectId: project.id,
          taskConfig: {
            version: '1',
            name,
            initialConversation: {
              id: agent.conversationId,
              provider: input.provider,
              title: name,
              type: 'acp',
              options: { mode: input.mode },
              // The brief rides the conversation's at-most-once initial queue, so the session
              // opens with it in context before the user's first message.
              initialQueue: [
                {
                  text: `You are the Project Agent "${name.replace(/"/g, "'")}". Acknowledge briefly and wait for the goal.`,
                  hiddenContext: MANAGER_BRIEF,
                },
              ],
            },
          },
          workspaceConfig: buildWorkspaceConfigFromPreset('repo-root', {
            repositoryWorkspaceId: project.repositoryWorkspaceId,
          }),
        },
        'project-agent'
      );
    } catch (error) {
      created = err({ message: errorMessage(error) });
    }
    if (!created.success) {
      deleteAgent(deps.service.db, agent.id);
      return err(
        projectAgentError(
          'invalid',
          `The Project Agent could not be created. ${created.error.message}`
        )
      );
    }
    deps.service.pokeTeam(project.id);

    // Best effort from here: the agent exists, and opening its chat provisions and registers
    // again through the normal paths.
    try {
      const provisioned = await deps.tasks.provision(agent.taskId);
      if (!provisioned.success) throw new Error(provisioned.error.message);
      await link.ensureRegistered(agent.conversationId, 'manager', agent.name);
    } catch (error) {
      deps.logger.warn('Project Agent: created, but its workspace is not ready yet', {
        projectAgentId: agent.id,
        error: errorMessage(error),
      });
    }
    return ok(agent);
  }
}
