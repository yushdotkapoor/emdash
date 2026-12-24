import { formatHostRef, isLocalHostRef, type HostRef } from '@emdash/core/primitives/host/api';
import type { ChannelCall } from '@emdash/core/runtimes/agent-channel/api';
import { err, ok, type Result } from '@emdash/shared';
import { createScope, KeyedMutex, type Scope } from '@emdash/shared/concurrency';
import {
  isSwitchableProvider,
  conversationProviderSwitch,
  providerSwitchHooks,
} from '@core/features/conversations/api/node/provider-switch';
import { sessionMcpServerProviders } from '@core/features/conversations/api/node/session-mcp-servers';
import type { TaskLifecycleInterceptor } from '@core/features/tasks/api/node/task-lifecycle-interceptor';
import {
  projectAgentError,
  type ProjectAgentError,
} from '@core/primitives/project-agent/api/errors';
import { MANAGER_BRIEF } from '@core/primitives/project-agent/api/prompts';
import {
  isProjectAgentProvider,
  resolveModel,
  teamOptions,
} from '@core/primitives/project-agent/api/tiers';
import type { ProjectAgent, Worker } from '@core/primitives/project-agent/api/types';
import { buildWorkspaceConfigFromPreset } from '@core/primitives/workspaces/api';
import type { CreateProjectAgentInput, HostSupport, TeamProviderSwitch } from '../../api/contract';
import {
  deleteAgent,
  getAgent,
  getAgentByConversation,
  insertAgent,
  listAgents,
} from '../repo/agents-repo';
import {
  deleteWorker,
  getWorker,
  getWorkerByConversation,
  listWorkers,
} from '../repo/workers-repo';
import { createCascade, type Cascade } from './cascade';
import { ChannelLink } from './channel-link';
import { hostGivesTools, probeChannelSupport } from './channel-support';
import { withEventLabel } from './event-labels';
import { rehomeLegacyWorkers } from './legacy-workers';
import { createMessageRouter, type MessageRouter } from './message-router';
import {
  errorMessage,
  toolFailure,
  type HostClient,
  type OrchestratorDeps,
  type SessionIdentity,
  type TeamAccess,
  type TeamRuntime,
  type ToolFailure,
  type ToolHandlers,
} from './ports';
import { createProcessedCallStore } from './processed-call-store';
import { createProviderSwitchHook } from './provider-switch-hook';
import {
  registerIdentities,
  resumeTeams,
  settleInterruptedWorkers,
  type ReconcileContext,
} from './reconcile';
import { createSessionObserver, type SessionObserver } from './session-observer';
import { createSpawner } from './spawner';
import { createTeamTools } from './team-tools';
import { recordToolCall } from './tool-call-recorder';
import { createToolHandlers } from './tool-handlers';
import { createWorkerControl, type WorkerControl } from './worker-control';
import { applyWorkerEvent } from './worker-updates';

type ServiceResult<T> = Result<T, ProjectAgentError>;

export type HostAttachment = {
  host: HostRef;
  client: HostClient;
  link: ChannelLink;
  scope: Scope;
  /** The projects whose sessions run on the host, as of the attach. */
  projectIds: Set<string>;
};

/**
 * The Project Agent coordinator in the desktop main process. It holds no state of its own
 * beyond live subscriptions: agents, workers, findings and messages live in the slice store.
 * One code path serves local and SSH projects, through the per-host runtime client.
 */
const RESTART_REASON = 'Restarted by the user.';
const WORKER_RESTART_TEXT =
  'emdash notice: the user restarted you. Your session was ended and started again; your conversation so far is kept. Check where your work stands, carry on with your brief from there, and report with report_findings when you are done. If you had already reported and nothing is left to do, say so in one short report.';
const AGENT_RESTART_TEXT =
  'emdash notice: the user restarted your session. Your conversation so far is kept and your workers were left as they are. Call list_workers and get_plan to see where things stand, then carry on. Do not spawn replacements for workers that are still there.';

const REHOME_ATTEMPTS = 60;
const REHOME_RETRY_MS = 5_000;

export class ProjectAgentOrchestrator {
  private readonly attachments = new Map<string, HostAttachment>();
  /** What each host answered when it was last asked for its agent channel. */
  private readonly hostSupport = new Map<string, HostSupport>();
  private readonly hostLocks = new KeyedMutex();
  private readonly inFlight = new Map<string, Promise<void>>();
  private readonly backgroundWork = new Set<Promise<void>>();
  private readonly handlers: ToolHandlers;
  private readonly runtime: TeamRuntime;
  private readonly observer: SessionObserver;
  private readonly spawner: ReturnType<typeof createSpawner>;
  private readonly router: MessageRouter;
  private readonly control: WorkerControl;
  private readonly cascade: Cascade;
  /** Notices kept for a Project Agent until its chat is opened (nothing resumes on boot). */
  private readonly heldNotices = new Map<string, string[]>();
  /** True once the local host was reconciled in this process. */
  private localReconciled = false;
  private unregisterProvider: (() => void) | null = null;
  private readonly disposers: Array<() => void> = [];
  private disposed = false;

  constructor(private readonly deps: OrchestratorDeps) {
    this.runtime = { deps, access: (projectId) => this.access(projectId) };
    this.observer = createSessionObserver(this.runtime);
    this.spawner = createSpawner(this.runtime, {
      sessionStarted: (worker, client) => {
        this.observer.watch(worker, client);
        return this.observer.awaitModel(worker.id);
      },
    });
    this.router = createMessageRouter(this.runtime, this.observer);
    this.control = createWorkerControl(this.runtime, this.observer);
    this.cascade = createCascade(this.runtime, this.observer, this.control);
    this.handlers = createToolHandlers(
      createTeamTools({
        runtime: this.runtime,
        observer: this.observer,
        spawner: this.spawner,
        router: this.router,
        control: this.control,
      })
    );
  }

  /**
   * A task can only be created once its project is attached, which at app start is a little
   * after this. Tries until every old worker is moved, then gives up quietly after a while.
   */
  private async rehomeLegacyWorkersWhenReady(): Promise<void> {
    for (let attempt = 0; attempt < REHOME_ATTEMPTS && !this.disposed; attempt += 1) {
      try {
        const { failed } = await rehomeLegacyWorkers(this.deps);
        if (failed === 0) return;
      } catch (error) {
        this.deps.logger.warn('Project Agent: moving old workers to their own tasks failed', {
          error: errorMessage(error),
        });
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, REHOME_RETRY_MS).unref?.());
    }
  }

  /** Plugs the orchestrator into the slice service and the conversations injection point. */
  start(): void {
    if (this.unregisterProvider) return;
    this.deps.service.setOrchestrator({
      createProjectAgent: (input) => this.createProjectAgent(input),
      stopWorker: (input) => this.stopWorker(input.workerId),
      restartWorker: (input) => this.restartWorker(input.workerId),
      removeWorker: (input) => this.removeWorker(input.workerId),
      restartProjectAgent: (input) => this.restartProjectAgent(input.projectAgentId),
      switchTeamProvider: (input) =>
        this.switchTeamProvider(input.projectAgentId, input.provider, input.model),
    });
    this.disposers.push(
      providerSwitchHooks.register(
        createProviderSwitchHook({
          runtime: this.runtime,
          observer: this.observer,
          identify: (conversationId) => this.identify(conversationId),
        })
      )
    );
    this.unregisterProvider = sessionMcpServerProviders.register(async (context) => {
      const identity = this.identify(context.conversationId);
      if (!identity) return [];
      const attachment = await this.ensureAttached(context.host);
      if (!attachment) return [];
      if (!identity.worker) this.releaseHeldNotices(identity.projectAgent);
      const server = await attachment.link.ensureRegistered(
        context.conversationId,
        identity.worker ? 'worker' : 'manager',
        identity.worker ? identity.worker.title : identity.projectAgent.name
      );
      return [server];
    });
    void this.rehomeLegacyWorkersWhenReady();
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.deps.service.setOrchestrator(null);
    this.unregisterProvider?.();
    this.unregisterProvider = null;
    for (const disposer of this.disposers.splice(0)) disposer();
    this.observer.dispose();
    const attachments = [...this.attachments.values()];
    this.attachments.clear();
    await Promise.all(attachments.map((attachment) => attachment.scope.dispose()));
  }

  /** Registers something to undo when the orchestrator is disposed. */
  onDispose(disposer: () => void): void {
    this.disposers.push(disposer);
  }

  /** Resolves once every tool call and session state seen so far was handled. */
  async settled(): Promise<void> {
    for (const attachment of this.attachments.values()) await attachment.link.idle();
    while (this.backgroundWork.size > 0) await Promise.all([...this.backgroundWork]);
    await this.observer.idle();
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
    void this.dropAttachment(key);
    void this.publishSupport(host, 'offline');
  }

  /** Publishes the host support of a project that was created after its host attached. */
  async onProjectCreated(projectId: string): Promise<void> {
    const project = await this.deps.projects.get(projectId);
    if (!project) return;
    const key = formatHostRef(project.host);
    this.attachments.get(key)?.projectIds.add(projectId);
    this.deps.service.setHostSupport(projectId, this.hostSupport.get(key) ?? 'unknown');
  }

  private dropAttachment(key: string): Promise<void> {
    const attachment = this.attachments.get(key);
    if (!attachment) return Promise.resolve();
    this.attachments.delete(key);
    const { db } = this.deps.service;
    this.observer.unwatchWhere((id) => {
      const projectId = (getWorker(db, id) ?? getAgent(db, id))?.projectId;
      return projectId === undefined || attachment.projectIds.has(projectId);
    });
    return attachment.scope.dispose();
  }

  private async doAttach(host: HostRef): Promise<void> {
    if (this.disposed) return;
    const key = formatHostRef(host);
    await this.dropAttachment(key);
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
      strangerGraceMs: this.deps.strangerGraceMs,
      onAnswered: (call, identity, outcome) => {
        // For the call's chat card. Who called is `identity`, from the registered conversation.
        const stored = recordToolCall(this.deps.service.db, {
          call,
          projectAgent: identity.projectAgent,
          worker: identity.worker,
          outcome,
          now: this.deps.now(),
        });
        if (stored) this.deps.service.pokeTeam(identity.projectAgent.projectId);
      },
      onRefused: (call, outcome) => this.tellRefused(call, outcome),
      logger: this.deps.logger,
      scope,
    });
    const attachment: HostAttachment = {
      host,
      client: client.data,
      link,
      scope,
      projectIds: new Set(await this.projectsOn(host)),
    };
    this.attachments.set(key, attachment);
    try {
      await this.bringUp(attachment);
    } catch (error) {
      await this.dropAttachment(key);
      this.deps.logger.warn('Project Agent: could not link the agent channel', {
        host: key,
        error: errorMessage(error),
      });
      await this.publishSupport(host, 'offline');
      return;
    }
    await this.publishSupport(host, 'supported');
  }

  /** Starts everything that lives as long as a host attachment. */
  private async bringUp(attachment: HostAttachment): Promise<void> {
    const appStart = isLocalHostRef(attachment.host) && !this.localReconciled;
    const context: ReconcileContext = {
      runtime: this.runtime,
      observer: this.observer,
      router: this.router,
      isSpawning: (workerId) => this.spawner.isSpawning(workerId),
      client: attachment.client,
      link: attachment.link,
      projectIds: attachment.projectIds,
      appStart,
      isCurrent: () => this.attachments.get(formatHostRef(attachment.host)) === attachment,
      notify: async (agent, text) => {
        if (appStart) {
          this.heldNotices.set(agent.id, [...(this.heldNotices.get(agent.id) ?? []), text]);
        } else {
          await this.observer.notifyProjectAgent(agent, { kind: 'team-change' }, text);
        }
      },
    };
    const settled = settleInterruptedWorkers(context);
    if (isLocalHostRef(attachment.host)) this.localReconciled = true;
    await attachment.link.start();
    // A spawn cut off by a quit or a dropped connection may have started its session on the
    // host all the same. Nothing of a worker listed as failed keeps running or can report.
    for (const { worker, status } of settled) {
      if (status !== 'failed') continue;
      this.background(
        (async () => {
          await attachment.client.acp.terminate({ conversationId: worker.conversationId });
          await attachment.link.unregister(worker.conversationId);
        })()
      );
    }
    const lost = await registerIdentities(context, settled);
    for (const agent of listAgents(this.deps.service.db)) {
      if (attachment.projectIds.has(agent.projectId)) {
        this.observer.watchAgent(agent, attachment.client);
      }
    }
    // Not awaited: waking sessions must not hold up the other participants of the attach.
    this.background(resumeTeams(context, [...settled, ...lost]));
  }

  /**
   * Tells the sender of a report or message that was accepted on the host and then refused
   * here. Not for the rate limit: a notice would prompt the very turn the limit is holding back.
   */
  private tellRefused(call: ChannelCall, outcome: { code: string; message: string }): void {
    if (outcome.code === 'rate-limited') return;
    const identity = this.identify(call.conversationId);
    if (!identity) return;
    const projectId = identity.worker?.projectId ?? identity.projectAgent.projectId;
    const what = call.tool === 'send_message' ? 'Your message' : `Your ${call.tool} call`;
    const text = `emdash notice: ${what} was not delivered (${outcome.code}): ${outcome.message}`;
    if (!identity.worker) {
      // A Project Agent reads it from its inbox, with whatever else is waiting.
      this.background(
        this.observer
          .notifyProjectAgent(identity.projectAgent, { kind: 'delivery-problem' }, text)
          .then(() => undefined)
      );
      return;
    }
    this.background(
      this.observer
        .deliver(
          projectId,
          call.conversationId,
          { kind: 'delivery-problem', workerId: identity.worker.id },
          text
        )
        .then(() => undefined)
    );
  }

  /** Sends a Project Agent the notices kept since the app started, now that its chat opens. */
  private releaseHeldNotices(agent: ProjectAgent): void {
    const notices = this.heldNotices.get(agent.id);
    if (!notices) return;
    // Taken first: delivering asks for the conversation's tool servers again.
    this.heldNotices.delete(agent.id);
    this.background(
      (async () => {
        for (const text of notices) {
          await this.observer.notifyProjectAgent(agent, { kind: 'team-change' }, text);
        }
      })()
    );
  }

  /** Runs the archive and delete of Project Agent tasks; registered with the tasks slice. */
  get taskLifecycle(): TaskLifecycleInterceptor {
    return this.cascade;
  }

  /** From the task hooks: a task was deleted or archived. Never throws. */
  onWorkerTaskRemoved(taskId: string): Promise<void> {
    return this.cascade.onWorkerTaskRemoved(taskId);
  }

  /** Runs work nobody waits for; `settled` does, and a failure is logged, never thrown. */
  private background(work: Promise<unknown>): void {
    const tracked: Promise<void> = work
      .then(() => undefined)
      .catch((error: unknown) => {
        this.deps.logger.warn('Project Agent: background work failed', {
          error: errorMessage(error),
        });
      })
      .finally(() => this.backgroundWork.delete(tracked));
    this.backgroundWork.add(tracked);
  }

  /** The UI's stop action on a worker. */
  async stopWorker(workerId: string): Promise<ServiceResult<void>> {
    const worker = getWorker(this.deps.service.db, workerId);
    if (!worker) return err(projectAgentError('not-found', 'That worker no longer exists.'));
    const stopped = await this.control.stop(worker, 'Stopped by the user.');
    if (!stopped.success) return err(projectAgentError('host-offline', stopped.error.message));
    return ok<void>(undefined);
  }

  /**
   * The UI's restart of a worker: its session is ended (when it has one), started again from
   * its saved conversation, and told to carry on. A stopped or failed worker comes back.
   */
  async restartWorker(workerId: string): Promise<ServiceResult<void>> {
    const { db } = this.deps.service;
    const worker = getWorker(db, workerId);
    if (!worker) return err(projectAgentError('not-found', 'That worker no longer exists.'));
    const access = await this.access(worker.projectId);
    if (!access.success) return err(projectAgentError('host-offline', access.error.message));
    const stopped = await this.control.stop(worker, RESTART_REASON);
    if (!stopped.success) return err(projectAgentError('host-offline', stopped.error.message));
    const resumed = applyWorkerEvent(this.deps, worker.id, 'resumed');
    if (!resumed) return err(projectAgentError('invalid', 'That worker cannot be restarted.'));
    this.observer.watch(resumed, access.data.client, { mode: 'resumed' });
    const sent = await this.observer.sendAssigned(
      resumed,
      { kind: 'notice', workerId: worker.id },
      WORKER_RESTART_TEXT
    );
    if (!sent.success) {
      this.observer.unwatch(worker.id);
      applyWorkerEvent(this.deps, worker.id, 'stopped', `Restart failed: ${sent.error.message}`);
      return err(projectAgentError('host-offline', sent.error.message));
    }
    return ok<void>(undefined);
  }

  /**
   * The UI's removal of a worker: its session is ended and the worker with its reports is
   * taken off the team, then its Project Agent is told. The worker's task is deleted by the
   * caller afterwards, through the ordinary task deletion.
   */
  async removeWorker(workerId: string): Promise<ServiceResult<void>> {
    const { db } = this.deps.service;
    const worker = getWorker(db, workerId);
    if (!worker) return err(projectAgentError('not-found', 'That worker no longer exists.'));
    // Forced: a worker on a host that cannot be reached must still be removable.
    await this.control.stop(worker, 'Removed by the user.', { force: true });
    deleteWorker(db, worker.id);
    this.deps.service.pokeTeam(worker.projectId);
    const agent = getAgent(db, worker.projectAgentId);
    if (agent) {
      this.background(
        this.observer.notifyProjectAgent(
          agent,
          { kind: 'team-change' },
          `emdash notice: the user removed your worker "${worker.title}" (id ${worker.id}, ${worker.role}). It is gone with its task and can no longer be messaged. What it reported to you earlier still stands. Replace it only if its work is still needed.`
        )
      );
    }
    return ok<void>(undefined);
  }

  /**
   * The UI's restart of a Project Agent: its own session is ended and started again from its
   * saved conversation. Its workers and their sessions are left as they are.
   */
  async restartProjectAgent(projectAgentId: string): Promise<ServiceResult<void>> {
    const agent = getAgent(this.deps.service.db, projectAgentId);
    if (!agent) return err(projectAgentError('not-found', 'That Project Agent no longer exists.'));
    const access = await this.access(agent.projectId);
    if (!access.success) return err(projectAgentError('host-offline', access.error.message));
    const { client, link } = access.data;
    try {
      await client.acp.cancelTurn({ conversationId: agent.conversationId });
      const terminated = await client.acp.terminate({ conversationId: agent.conversationId });
      if (!terminated.success) throw new Error(errorMessage(terminated.error));
      await link.unregister(agent.conversationId);
    } catch (error) {
      return err(
        projectAgentError('host-offline', `The session could not be ended: ${errorMessage(error)}`)
      );
    }
    const sent = await this.observer.deliver(
      agent.projectId,
      agent.conversationId,
      { kind: 'notice' },
      AGENT_RESTART_TEXT
    );
    if (!sent.success) return err(projectAgentError('host-offline', sent.error.message));
    return ok<void>(undefined);
  }

  /**
   * Moves a Project Agent's chat, and those of its workers that are still at work, to another
   * provider. The workers go first, so the Project Agent's new session finds them moved.
   */
  async switchTeamProvider(
    projectAgentId: string,
    provider: string,
    model?: string
  ): Promise<ServiceResult<TeamProviderSwitch>> {
    const { db } = this.deps.service;
    const agent = getAgent(db, projectAgentId);
    if (!agent) return err(projectAgentError('not-found', 'That Project Agent no longer exists.'));
    if (!isSwitchableProvider(provider)) {
      return err(projectAgentError('invalid', 'Teams can move only to Claude or Codex.'));
    }
    const failures: string[] = [];
    let moved = 0;
    const workers = listWorkers(db, agent.id).filter(
      (worker) =>
        worker.provider !== provider &&
        isSwitchableProvider(worker.provider) &&
        (worker.status === 'running' || worker.status === 'awaiting-input')
    );
    for (const worker of workers) {
      const result = await conversationProviderSwitch.run(worker.conversationId, provider);
      if (result.success) moved += 1;
      else failures.push(`${worker.title}: ${result.error.message}`);
    }
    let conversationId: string | null = null;
    if (agent.provider !== provider) {
      const result = await conversationProviderSwitch.run(agent.conversationId, provider, model);
      if (result.success) {
        moved += 1;
        conversationId = result.data.conversationId;
      } else {
        failures.push(`${agent.name}: ${result.error.message}`);
      }
    }
    return ok({ conversationId, moved, failures });
  }

  private async projectsOn(host: HostRef): Promise<string[]> {
    try {
      return await this.deps.projects.listOnHost(host);
    } catch (error) {
      this.deps.logger.warn('Project Agent: could not list the projects of a host', {
        host: formatHostRef(host),
        error: errorMessage(error),
      });
      return [];
    }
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
    this.hostSupport.set(formatHostRef(host), support);
    for (const projectId of await this.projectsOn(host)) {
      this.deps.service.setHostSupport(projectId, support);
    }
  }

  /** The live access to a project's host, or the typed reason there is none. */
  async access(projectId: string): Promise<Result<TeamAccess, ToolFailure>> {
    const project = await this.deps.projects.get(projectId);
    if (!project) return err(toolFailure('not-found', 'The project no longer exists.'));
    const attachment = await this.ensureAttached(project.host);
    const key = formatHostRef(project.host);
    if (attachment) {
      attachment.projectIds.add(projectId);
      this.deps.service.setHostSupport(projectId, 'supported');
      return ok({ project, client: attachment.client, link: attachment.link });
    }
    const support = this.hostSupport.get(key) ?? 'unknown';
    this.deps.service.setHostSupport(projectId, support);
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
    if (!isProjectAgentProvider(input.provider)) {
      return err(
        projectAgentError('invalid', 'Project Agents run on Claude, Codex or Pi in chat mode.')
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
    const { project, client, link } = access.data;
    if (!(await hostGivesTools(client, input.provider))) {
      return err(
        projectAgentError(
          'host-unsupported',
          'The workspace server on this host is too old for a Project Agent on this provider. Update it, or pick another provider.'
        )
      );
    }
    if (!project.repositoryWorkspaceId) {
      return err(
        projectAgentError('invalid', 'The project is not ready yet. Open it and try again.')
      );
    }
    const settings = deps.service.getSettings(project.id);
    // A `latest:` tier picks from the models the provider last reported on this host.
    const models = await deps.modelsOf(project.host, input.provider).catch(() => []);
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
              options: teamOptions(
                settings,
                input.provider,
                input.mode,
                'project-agent',
                resolveModel(settings, input.provider, 'standard', models)
              ),
              // The brief rides the conversation's at-most-once initial queue, so the session
              // opens with it in context before the user's first message.
              initialQueue: [
                {
                  text: withEventLabel(
                    { kind: 'brief' },
                    `You are the Project Agent "${name.replace(/"/g, "'")}". Acknowledge briefly and wait for the goal.`
                  ),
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
    this.observer.watchAgent(agent, client);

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
