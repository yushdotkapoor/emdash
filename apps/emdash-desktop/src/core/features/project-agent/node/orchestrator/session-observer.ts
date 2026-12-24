import { randomUUID } from 'node:crypto';
import {
  acpApiContract,
  type SessionConfigState,
  type SessionState,
  type SessionUsage,
} from '@emdash/core/runtimes/acp/api';
import type { ReportFindingsInput } from '@emdash/core/runtimes/agent-channel/api';
import { err, ok, type Result } from '@emdash/shared';
import { createScope, KeyedMutex, type Scope } from '@emdash/shared/concurrency';
import { observe, remote } from '@emdash/wire/state';
import type { AgentStatus } from '@core/primitives/agents/api/agent-events';
import { composeFindingNotice } from '@core/primitives/project-agent/api/prompts';
import type { Finding, ProjectAgent, Worker } from '@core/primitives/project-agent/api/types';
import { exhaustedWindow, limitNotice } from '@core/primitives/project-agent/api/usage-limits';
import { isTerminalWorkerStatus } from '@core/primitives/project-agent/api/worker-state';
import { getAgent } from '../repo/agents-repo';
import { insertFinding } from '../repo/findings-repo';
import { getWorkerPlanItem } from '../repo/plan-repo';
import { getWorker, updateWorker } from '../repo/workers-repo';
import { createAgentInbox } from './agent-inbox';
import { withEventLabel, type EventLabel } from './event-labels';
import {
  errorMessage,
  toolFailure,
  type Failure,
  type HostClient,
  type TeamRuntime,
  type ToolContext,
  type ToolResult,
} from './ports';
import { publishUsageNotice } from './routing-notices';
import { describeAcpError } from './spawner';
import { readUsage } from './usage-reader';
import { applyWorkerEvent } from './worker-updates';

export const REMINDER_TEXT =
  'You ended your turn without calling report_findings. Call report_findings now with a summary, an outcome (done, blocked, failed or needs-decision) and evidence for what you did or found. If you already reported everything, report once more with a one-line summary.';

export const NO_OUTPUT_SUMMARY = 'Worker ended without output';

const DEFAULT_MODEL_CHECK_TIMEOUT_MS = 5_000;

/** Spec 5.6: nothing is running, nothing is queued and nobody is being asked. */
export function isTurnFinished(state: SessionState): boolean {
  return (
    !state.isGenerating && state.queuedPrompts.length === 0 && state.pendingPermissions.length === 0
  );
}

function isBusy(state: SessionState): boolean {
  return state.isGenerating || state.activeTurnId !== null;
}

type WorkerWatch = {
  workerId: string;
  conversationId: string;
  scope: Scope;
  /** Prompts the orchestrator sent that have not been seen to finish yet. */
  assigned: Set<string>;
  /** True until the first prompt of a fresh session (the brief) was seen to finish. */
  briefPending: boolean;
  /** True once the worker was reminded to report and has not reported since. */
  reminded: boolean;
  busySeen: boolean;
  lastSeq: number | null;
  /** A re-attached watch judges the first state it sees, as it missed what led to it. */
  judgeFirstState: boolean;
  first: boolean;
  /**
   * True for a worker brought back by a message until its session is seen working again:
   * until then the session still shows how it ended (closed, or a failed last turn).
   */
  awaitingRestart: boolean;
  /** The worker had reported when the permission request it is waiting on came up. */
  reportedBeforePermission: boolean;
  modelOptionId: string | null;
  model: string | null;
  modelWaiters: Array<() => void>;
  contextTokens: number | null;
  /** Worked since `contextTokens` and the time were last written to the worker. */
  worked: boolean;
  chain: Promise<void>;
};

type AgentWatch = { scope: Scope };

/** A conversation's session once it runs, and the options saved with its chat. */
export type StartedSession = {
  client: HostClient;
  savedOptions: Readonly<Record<string, unknown>>;
};

/** Runs between the start of the session and the prompt. */
type BeforePrompt = (session: StartedSession) => Promise<void>;

/**
 * How a watch begins: on a session just `spawned` (its brief is the first assignment), on one
 * `reattached` after the desktop was away, or on one `resumed` by a new assignment.
 */
export type WatchMode = 'spawned' | 'reattached' | 'resumed';

/** The model option of a session's config, when the provider reports one. */
function modelOption(config: SessionConfigState): { id: string; value: string } | null {
  const option = config.options?.find((entry) => entry.category === 'model');
  if (!option || typeof option.currentValue !== 'string') return null;
  return { id: option.id, value: option.currentValue };
}

/** The effort of a session, when its model has one. */
function effortOf(config: SessionConfigState): string | null {
  const option = config.options?.find((entry) => entry.category === 'thought_level');
  return typeof option?.currentValue === 'string' ? option.currentValue : null;
}

function ownStatusOf(state: SessionState): AgentStatus | null {
  if (state.pendingPermissions.length > 0) return 'awaiting-input';
  if (isBusy(state) || state.queuedPrompts.length > 0) return 'working';
  if (state.lastTurnErrored) return 'error';
  return null;
}

/**
 * Watches the sessions of a team (spec 5.6, 5.8, 5.9): it drives each worker's status from
 * its session state, collects findings, and wakes the Project Agent. Which turns owe a
 * report is known only in memory, so it starts over when the desktop restarts.
 */
export function createSessionObserver(runtime: TeamRuntime) {
  const { deps } = runtime;
  const { db } = deps.service;
  const workers = new Map<string, WorkerWatch>();
  const agents = new Map<string, AgentWatch>();
  const lanes = new KeyedMutex();
  const pending = new Set<Promise<void>>();

  function track(work: Promise<void>): void {
    pending.add(work);
    void work.finally(() => pending.delete(work));
  }

  // -------------------------------------------------------------------------
  // Delivery
  // -------------------------------------------------------------------------

  /**
   * Sends a prompt to a conversation, starting or waking its session the way the renderer
   * does: the conversations slice builds the ACP input, then attach, start, send. The prompt
   * goes out behind the event envelope of `label`; `text` is what the agent reads.
   */
  function deliver(
    projectId: string,
    conversationId: string,
    label: EventLabel,
    text: string,
    promptId: string = randomUUID(),
    beforePrompt?: BeforePrompt
  ): Promise<Result<void, Failure>> {
    const prompt = withEventLabel(label, text);
    return deliverText(projectId, conversationId, prompt, promptId, beforePrompt);
  }

  /** `deliver` for a prompt that already carries its envelope. */
  function deliverText(
    projectId: string,
    conversationId: string,
    prompt: string,
    promptId: string = randomUUID(),
    beforePrompt?: BeforePrompt
  ): Promise<Result<void, Failure>> {
    return lanes.runExclusive(conversationId, async () => {
      try {
        const access = await runtime.access(projectId);
        if (!access.success) return err({ message: access.error.message });
        const { acp } = access.data.client;
        const start = await deps.conversations.resolveStart(conversationId);
        if (!start.success) return err(start.error);
        const attached = await acp.attach(start.data);
        if (!attached.success) return err({ message: describeAcpError(attached.error) });
        const started = await acp.startSession(
          { ...start.data, mode: attached.data.sessionId ? 'resume' : 'fresh' },
          { timeoutMs: 0 }
        );
        if (!started.success) return err({ message: describeAcpError(started.error) });
        await beforePrompt?.({
          client: access.data.client,
          savedOptions: start.data.options ?? {},
        });
        const sent = await acp.sendPrompt({
          conversationId,
          promptId,
          prompt: { text: prompt },
        });
        if (!sent.success) return err({ message: describeAcpError(sent.error) });
        return ok<void>(undefined);
      } catch (error) {
        return err({ message: errorMessage(error) });
      }
    });
  }

  /** Sends a worker a prompt that owes a report, and counts it as an assignment. */
  async function sendAssigned(
    worker: Worker,
    label: EventLabel,
    text: string,
    beforePrompt?: BeforePrompt
  ): Promise<Result<void, Failure>> {
    const { projectId, conversationId } = worker;
    const promptId = randomUUID();
    recordAssignment(worker.id, promptId);
    const sent = await deliver(projectId, conversationId, label, text, promptId, beforePrompt);
    if (!sent.success) {
      workers.get(worker.id)?.assigned.delete(promptId);
      return sent;
    }
    // A worker that had reported is at work again (spec 5.6).
    applyWorkerEvent(deps, worker.id, 'turn-started');
    return sent;
  }

  const inbox = createAgentInbox({
    db,
    now: deps.now,
    newId: randomUUID,
    logger: deps.logger,
    pokeTeam: (projectId) => deps.service.pokeTeam(projectId),
    addWarning: (projectId, text) => deps.service.addWarning(projectId, text),
    send: (agent, text) => deliverText(agent.projectId, agent.conversationId, text),
    ...(deps.inboxSettleMs !== undefined ? { settleMs: deps.inboxSettleMs } : {}),
    track,
  });

  /**
   * Tells a Project Agent something: the event goes to its inbox, which hands it over at
   * once when the agent is free and with whatever else arrived when its turn ends. Stored is
   * told, so this is false only when the event could not be stored.
   */
  async function notifyProjectAgent(
    agent: ProjectAgent,
    label: EventLabel,
    text: string
  ): Promise<boolean> {
    try {
      await inbox.post(agent, label, text);
      return true;
    } catch (error) {
      deps.logger.warn('Project Agent: could not store a notice', {
        projectAgentId: agent.id,
        error: errorMessage(error),
      });
      deps.service.addWarning(
        agent.projectId,
        `${agent.name} could not be told about a change to its workers: ${errorMessage(error)}`
      );
      return false;
    }
  }

  function recordAssignment(workerId: string, promptId: string): void {
    workers.get(workerId)?.assigned.add(promptId);
  }

  // -------------------------------------------------------------------------
  // Findings
  // -------------------------------------------------------------------------

  /** Stores a finding with the worker's transition, then wakes the Project Agent. */
  async function storeFinding(
    worker: Worker,
    finding: Finding,
    dedupeKey: string,
    commit: (writes: () => void) => boolean
  ): Promise<boolean> {
    let stored = false;
    commit(() => {
      stored = insertFinding(db, finding, dedupeKey);
      if (stored) applyWorkerEvent(deps, worker.id, 'finding-stored');
    });
    if (!stored) return false;
    deps.service.pokeTeam(worker.projectId);
    const watch = workers.get(worker.id);
    if (watch) watch.reminded = false;
    const agent = getAgent(db, worker.projectAgentId);
    if (agent) {
      // The item the worker has now, if its plan still holds it: the notice names it so the
      // agent updates it. The report itself never changes the plan.
      const planItemId = getWorkerPlanItem(db, getWorker(db, worker.id) ?? worker)?.id;
      await notifyProjectAgent(
        agent,
        {
          kind: 'worker-report',
          workerId: worker.id,
          findingId: finding.id,
          ...(planItemId !== undefined ? { planItemId } : {}),
        },
        composeFindingNotice(worker, finding, undefined, { planItemId })
      );
    }
    return true;
  }

  /** The `report_findings` tool. */
  async function reportFindings(ctx: ToolContext, input: ReportFindingsInput): Promise<ToolResult> {
    const { worker } = ctx;
    if (!worker) return err(toolFailure('not-allowed', 'Only a worker reports findings.'));
    const result = ok({ accepted: true });
    await storeFinding(
      worker,
      {
        id: deps.newId(),
        workerId: worker.id,
        summary: input.summary,
        outcome: input.outcome,
        evidence: input.evidence,
        openQuestions: input.openQuestions ?? [],
        artifacts: input.artifacts ?? {},
        source: 'reported',
        createdAt: deps.now(),
      },
      ctx.call.callId,
      (writes) => ctx.commit(result, writes)
    );
    return result;
  }

  /** Stores the worker's last message as its finding, when it would not report (spec 5.6). */
  async function captureFinding(worker: Worker, watch: WorkerWatch): Promise<void> {
    let text = '';
    try {
      const access = await runtime.access(worker.projectId);
      if (access.success) {
        const history = await access.data.client.acp.loadHistory({
          conversationId: worker.conversationId,
          limit: 1,
        });
        if (history.success && history.data.kind === 'available') {
          for (const turn of history.data.turns) {
            for (const item of turn.items) {
              if (item.kind === 'message' && item.role === 'assistant' && item.text.trim()) {
                text = item.text.trim();
              }
            }
          }
        }
      }
    } catch (error) {
      deps.logger.warn("Project Agent: could not read a worker's last message", {
        workerId: worker.id,
        error: errorMessage(error),
      });
    }
    await storeFinding(
      worker,
      {
        id: deps.newId(),
        workerId: worker.id,
        summary: text || NO_OUTPUT_SUMMARY,
        outcome: 'needs-decision',
        evidence: [],
        openQuestions: [],
        artifacts: {},
        source: 'captured',
        createdAt: deps.now(),
      },
      `captured:${worker.id}:${watch.lastSeq ?? 'none'}:${deps.now()}`,
      (writes) => {
        db.transaction(() => writes());
        return true;
      }
    );
  }

  // -------------------------------------------------------------------------
  // Worker sessions
  // -------------------------------------------------------------------------

  async function failWorker(worker: Worker, reason: string): Promise<void> {
    const failed = applyWorkerEvent(deps, worker.id, 'errored', reason);
    unwatch(worker.id);
    if (!failed) return;
    const agent = getAgent(db, worker.projectAgentId);
    if (agent) {
      await notifyProjectAgent(
        agent,
        {
          kind: 'worker-failed',
          workerId: worker.id,
          ...(worker.planItemId !== undefined ? { planItemId: worker.planItemId } : {}),
        },
        `emdash notice: your worker "${worker.title}" (id ${worker.id}, ${worker.role}) failed: ${reason} Its transcript and worktree are kept. Decide whether to replace it or tell the user.`
      );
    }
  }

  /**
   * Why a worker's turn failed: its harness's usage limit when a fresh reading shows one full,
   * so its Project Agent starts the work again elsewhere; otherwise the plain error.
   */
  async function turnErrorReason(worker: Worker): Promise<string> {
    const plain = 'The last turn ended with an error.';
    const access = await runtime.access(worker.projectId);
    if (!access.success) return plain;
    const usage = await readUsage(access.data.client, worker.provider, { force: true });
    const full =
      exhaustedWindow(worker.provider, worker.effectiveModel, usage, deps.now()) ??
      exhaustedWindow(worker.provider, worker.requestedModel, usage, deps.now());
    if (!full) return plain;
    const agent = getAgent(db, worker.projectAgentId);
    if (agent) publishUsageNotice(deps, agent, access.data.project.host, worker.provider, full);
    return `${limitNotice(worker.provider, full)}. Start the work again: new workers skip ${worker.provider} until then.`;
  }

  async function onAssignedTurnFinished(watch: WorkerWatch): Promise<void> {
    const worker = getWorker(db, watch.workerId);
    if (!worker || isTerminalWorkerStatus(worker.status)) return;
    if (worker.status === 'reported') {
      watch.reminded = false;
      return;
    }
    if (!watch.reminded) {
      watch.reminded = true;
      const sent = await sendAssigned(
        worker,
        { kind: 'reminder', workerId: worker.id },
        REMINDER_TEXT
      );
      if (sent.success) return;
      deps.logger.warn('Project Agent: could not remind a worker to report', {
        workerId: worker.id,
        error: sent.error.message,
      });
    }
    await captureFinding(worker, watch);
  }

  /** Keeps what the cost of the worker's next job depends on (`planReuse`). */
  function recordWork(watch: WorkerWatch): void {
    if (!watch.worked) return;
    watch.worked = false;
    updateWorker(db, watch.workerId, {
      lastActiveAt: deps.now(),
      ...(watch.contextTokens !== null ? { contextTokens: watch.contextTokens } : {}),
    });
  }

  async function onWorkerState(watch: WorkerWatch, state: SessionState): Promise<void> {
    if (isBusy(state)) watch.worked = true;
    else recordWork(watch);
    const worker = getWorker(db, watch.workerId);
    if (!worker || isTerminalWorkerStatus(worker.status)) {
      unwatch(watch.workerId);
      return;
    }
    const seq = state.transcript?.lastCommittedTurnSeq ?? null;
    const first = watch.first;
    watch.first = false;
    if (first) watch.lastSeq = seq;

    if (watch.awaitingRestart) {
      const advanced = !first && seq !== null && seq !== watch.lastSeq;
      if (!isBusy(state) && !advanced) return;
      watch.awaitingRestart = false;
    }

    // A worker that already reported has done its work: its idle session ending (an app quit,
    // a host restart) is no failure. A message from its Project Agent starts it again.
    const done = worker.status === 'reported';
    if (state.lifecycle === 'closed' && state.suspended !== true) {
      if (!done) await failWorker(worker, 'The session ended.');
      return;
    }
    if (state.lastTurnErrored && !isBusy(state)) {
      if (!done) await failWorker(worker, await turnErrorReason(worker));
      return;
    }

    if (state.pendingPermissions.length > 0) {
      if (worker.status === 'reported') watch.reportedBeforePermission = true;
      applyWorkerEvent(deps, worker.id, 'permission-pending');
    } else {
      if (worker.status === 'awaiting-input') {
        applyWorkerEvent(deps, worker.id, 'permission-cleared');
        // Answering a prompt does not take back a report: the worker returns to where it was.
        if (watch.reportedBeforePermission) applyWorkerEvent(deps, worker.id, 'finding-stored');
      }
      watch.reportedBeforePermission = false;
    }

    if (isBusy(state)) {
      watch.busySeen = true;
      return;
    }
    if (!isTurnFinished(state)) return;
    const advanced = seq !== null && seq !== watch.lastSeq;
    const judge = watch.busySeen || advanced || (first && watch.judgeFirstState);
    watch.busySeen = false;
    watch.lastSeq = seq;
    if (!judge) return;
    // The session is idle with an empty queue: every prompt sent so far has run.
    const owed = watch.assigned.size > 0 || watch.briefPending || (first && watch.judgeFirstState);
    watch.assigned.clear();
    watch.briefPending = false;
    if (owed) await onAssignedTurnFinished(watch);
  }

  function onWorkerUsage(watch: WorkerWatch, usage: SessionUsage): void {
    if (usage.contextUsed <= 0) return;
    watch.contextTokens = usage.contextUsed;
    // It may arrive after the state that ended the turn.
    if (!watch.worked) updateWorker(db, watch.workerId, { contextTokens: usage.contextUsed });
  }

  function onWorkerConfig(watch: WorkerWatch, config: SessionConfigState): void {
    const effort = effortOf(config);
    if (effort !== null && getWorker(db, watch.workerId)?.effort !== effort) {
      updateWorker(db, watch.workerId, { effort });
    }
    const option = modelOption(config);
    if (!option) return;
    watch.modelOptionId = option.id;
    if (watch.model !== option.value) {
      watch.model = option.value;
      const worker = getWorker(db, watch.workerId);
      if (worker && worker.effectiveModel !== option.value) {
        updateWorker(db, worker.id, { effectiveModel: option.value });
        if (worker.requestedModel !== null && worker.requestedModel !== option.value) {
          deps.service.addWarning(
            worker.projectId,
            `Worker "${worker.title}" was asked to run on ${worker.requestedModel} but runs on ${option.value}. Check the model mapping in the Project Agent settings.`
          );
        }
        deps.service.pokeTeam(worker.projectId);
      }
    }
    for (const resolve of watch.modelWaiters.splice(0)) resolve();
  }

  /**
   * Starts watching a worker's session. `reattached` is for a worker that was already at work
   * (after a reconnect): the state it is found in is judged as the end of an assigned turn.
   */
  function watch(worker: Worker, client: HostClient, options: { mode?: WatchMode } = {}): void {
    const mode = options.mode ?? 'spawned';
    unwatch(worker.id);
    const scope = createScope({ label: `project-agent:worker:${worker.id}` });
    const entry: WorkerWatch = {
      workerId: worker.id,
      conversationId: worker.conversationId,
      scope,
      assigned: new Set(),
      briefPending: mode === 'spawned',
      reminded: false,
      busySeen: false,
      lastSeq: null,
      judgeFirstState: mode === 'reattached' && worker.status !== 'reported',
      first: true,
      awaitingRestart: mode === 'resumed',
      reportedBeforePermission: false,
      modelOptionId: null,
      model: worker.effectiveModel,
      modelWaiters: [],
      contextTokens: null,
      worked: false,
      chain: Promise.resolve(),
    };
    workers.set(worker.id, entry);
    const session = remote(acpApiContract.session, client.acp.session, { scope })({
      conversationId: worker.conversationId,
    });
    const enqueue = (work: () => Promise<void> | void): void => {
      entry.chain = entry.chain
        .then(async () => {
          if (workers.get(worker.id) === entry) await work();
        })
        .catch((error: unknown) => {
          deps.logger.warn('Project Agent: failed to apply a worker session state', {
            workerId: worker.id,
            error: errorMessage(error),
          });
        });
      track(entry.chain);
    };
    observe(
      session.states.state,
      (snapshot) => {
        if (snapshot.status === 'loading' || !snapshot.value) return;
        const state = snapshot.value;
        enqueue(() => onWorkerState(entry, state));
      },
      { scope }
    );
    observe(
      session.states.config,
      (snapshot) => {
        if (snapshot.status === 'loading' || !snapshot.value) return;
        const config = snapshot.value;
        enqueue(() => onWorkerConfig(entry, config));
      },
      { scope }
    );
    observe(
      session.states.usage,
      (snapshot) => {
        if (snapshot.status === 'loading' || !snapshot.value) return;
        const usage = snapshot.value;
        enqueue(() => onWorkerUsage(entry, usage));
      },
      { scope }
    );
  }

  function unwatch(workerId: string): void {
    const entry = workers.get(workerId);
    if (!entry) return;
    workers.delete(workerId);
    recordWork(entry);
    for (const resolve of entry.modelWaiters.splice(0)) resolve();
    void entry.scope.dispose();
  }

  /** The model the worker's session reports, waiting up to the model-check timeout for it. */
  async function awaitModel(workerId: string): Promise<string | null> {
    const entry = workers.get(workerId);
    if (!entry) return null;
    const timeoutMs = deps.modelCheckTimeoutMs ?? DEFAULT_MODEL_CHECK_TIMEOUT_MS;
    if (entry.modelOptionId === null && timeoutMs > 0) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, timeoutMs);
        entry.modelWaiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    return entry.modelOptionId === null ? null : entry.model;
  }

  // -------------------------------------------------------------------------
  // The Project Agent's own session
  // -------------------------------------------------------------------------

  function watchAgent(agent: ProjectAgent, client: HostClient): void {
    unwatchAgent(agent.id);
    const scope = createScope({ label: `project-agent:agent:${agent.id}` });
    agents.set(agent.id, { scope });
    const session = remote(acpApiContract.session, client.acp.session, { scope })({
      conversationId: agent.conversationId,
    });
    observe(
      session.states.state,
      (snapshot) => {
        if (snapshot.status === 'loading' || !snapshot.value) return;
        const state = snapshot.value;
        deps.service.setOwnStatus(agent.id, ownStatusOf(state));
        inbox.onSession(agent.id, {
          busy: !isTurnFinished(state) || isBusy(state),
          seq: state.transcript?.lastCommittedTurnSeq ?? null,
        });
      },
      { scope }
    );
  }

  function unwatchAgent(projectAgentId: string): void {
    const entry = agents.get(projectAgentId);
    if (!entry) return;
    agents.delete(projectAgentId);
    inbox.forget(projectAgentId);
    void entry.scope.dispose();
  }

  return {
    watch,
    unwatch,
    watchAgent,
    unwatchAgent,
    isWatching: (workerId: string) => workers.has(workerId),
    /** In a turn right now, also one that goes on after its report. */
    isWorking: (workerId: string) => workers.get(workerId)?.worked === true,
    recordAssignment,
    sendAssigned,
    notifyProjectAgent,
    /** Hands over again the inboxes of these projects that are still waiting. */
    retryInboxes: (projectIds: ReadonlySet<string>) => inbox.retry(projectIds),
    deliver,
    reportFindings,
    awaitModel,
    /** The id of the session's model option, when the provider reported one. */
    modelOptionId: (workerId: string) => workers.get(workerId)?.modelOptionId ?? null,
    /** Stops every watch whose worker or agent `matches`; used when a host goes away. */
    unwatchWhere(matches: (id: string) => boolean): void {
      for (const id of [...workers.keys()]) if (matches(id)) unwatch(id);
      for (const id of [...agents.keys()]) if (matches(id)) unwatchAgent(id);
    },
    /** Resolves once every state seen so far was applied. */
    async idle(): Promise<void> {
      while (pending.size > 0) await Promise.allSettled([...pending]);
    },
    dispose(): void {
      for (const id of [...workers.keys()]) unwatch(id);
      for (const id of [...agents.keys()]) unwatchAgent(id);
      inbox.dispose();
    },
  };
}

export type SessionObserver = ReturnType<typeof createSessionObserver>;
