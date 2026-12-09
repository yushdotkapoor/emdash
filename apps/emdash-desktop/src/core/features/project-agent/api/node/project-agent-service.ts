import { join } from 'node:path';
import { err, ok, type Result } from '@emdash/shared';
import type { Logger } from '@emdash/shared/logger';
import { pokeChannel, type PokeChannel } from '@emdash/wire/state';
import type { AgentStatus } from '@core/primitives/agents/api/agent-events';
import {
  projectAgentError,
  type ProjectAgentError,
} from '@core/primitives/project-agent/api/errors';
import {
  projectAgentSettingsSchema,
  ruleDraftSchema,
  INBOX_BODY_VIEW_MAX,
  rulePatchSchema,
  ruleProposalPayloadSchema,
  type AgentMessage,
  type Finding,
  type ProjectAgent,
  type ProjectAgentSettings,
  type Rule,
  type RuleDraft,
  type RulePatch,
  type RuleProposal,
  type RuleProposalKind,
  type RuleProposalPayload,
} from '@core/primitives/project-agent/api/types';
import { listAgents } from '../../node/repo/agents-repo';
import { countFindings, listFindings } from '../../node/repo/findings-repo';
import { listInbox } from '../../node/repo/inbox-repo';
import { listForTeam } from '../../node/repo/messages-repo';
import { listPlan } from '../../node/repo/plan-repo';
import { deleteProjectData } from '../../node/repo/project-data';
import {
  deleteRule,
  getProposal,
  getRule,
  insertProposal,
  insertRule,
  listPendingProposals,
  listRules,
  reorder,
  seedIfEmpty,
  setProposalStatus,
  updateRule,
} from '../../node/repo/rules-repo';
import { getSettings, putSettings } from '../../node/repo/settings-repo';
import { listToolCalls } from '../../node/repo/tool-calls-repo';
import { listWorkers } from '../../node/repo/workers-repo';
import { writeReports, reportsDirectory } from '../../node/reports/report-files';
import { buildReports, type ReportDoc } from '../../node/reports/report-markdown';
import type { ProjectAgentDb } from '../../node/store/open-store';
import type {
  CreateProjectAgentInput,
  HostSupport,
  TeamProviderSwitch,
  TeamView,
} from '../contract';
import { rollupStatus } from './rollup-status';

type ServiceResult<T> = Result<T, ProjectAgentError>;

export type TeamPoke = { projectId: string };

/**
 * The operations that need live sessions. The orchestrator plugs them in when it starts;
 * until then (and when the feature is off) the service answers `disabled`.
 */
export type ProjectAgentOrchestratorDelegate = {
  createProjectAgent?(input: CreateProjectAgentInput): Promise<ServiceResult<ProjectAgent>>;
  stopWorker?(input: { workerId: string }): Promise<ServiceResult<void>>;
  restartWorker?(input: { workerId: string }): Promise<ServiceResult<void>>;
  removeWorker?(input: { workerId: string }): Promise<ServiceResult<void>>;
  restartProjectAgent?(input: { projectAgentId: string }): Promise<ServiceResult<void>>;
  switchTeamProvider?(input: {
    projectAgentId: string;
    provider: string;
    model?: string;
  }): Promise<ServiceResult<TeamProviderSwitch>>;
};

export type ProposeRuleChangeInput = {
  projectId: string;
  projectAgentId: string;
  kind: RuleProposalKind;
  ruleId?: string;
  payload: RuleProposalPayload;
  rationale: string;
};

const MAX_WARNINGS = 20;
const MAX_PENDING_PROPOSALS = 50;
const MAX_MESSAGES = 500;

/** Thrown inside a transaction to roll it back and return a typed error. */
class Rollback extends Error {
  constructor(readonly error: ProjectAgentError) {
    super(error.message);
  }
}

/**
 * Owns a project's rules, proposals and settings, and the team view the UI observes. All
 * state lives in the slice's own store; the orchestrator writes agents, workers, findings and
 * messages through the repositories on `db` and calls `pokeTeam` after each change.
 */
export class ProjectAgentService {
  readonly db: ProjectAgentDb;
  /** Poked whenever a project's team view may have changed; the live model refetches on it. */
  readonly teamPokes: PokeChannel<TeamPoke> = pokeChannel<TeamPoke>('project-agent:team');

  private readonly newId: () => string;
  private readonly now: () => number;
  private readonly logger: Logger;
  private readonly hostSupport = new Map<string, HostSupport>();
  private readonly warnings = new Map<string, string[]>();
  private readonly ownStatus = new Map<string, AgentStatus | null>();
  private orchestrator: ProjectAgentOrchestratorDelegate | null = null;

  /** Where report files are written; null keeps them in memory only. */
  private readonly reportsRoot: string | null;

  constructor(deps: {
    db: ProjectAgentDb;
    reportsRoot?: string | null;
    newId: () => string;
    now: () => number;
    logger: Logger;
  }) {
    this.db = deps.db;
    this.reportsRoot = deps.reportsRoot ?? null;
    this.newId = deps.newId;
    this.now = deps.now;
    this.logger = deps.logger;
  }

  // -------------------------------------------------------------------------
  // Rules
  // -------------------------------------------------------------------------

  /** A project's rules in list order. The first call for a project seeds its three rules. */
  listRules(projectId: string): Rule[] {
    seedIfEmpty(this.db, projectId, this.newId);
    return listRules(this.db, projectId);
  }

  createRule(input: RuleDraft & { projectId: string }): ServiceResult<Rule> {
    const { projectId, ...fields } = input;
    if (!projectId) return err(projectAgentError('invalid', 'A rule needs a project.'));
    const draft = ruleDraftSchema.safeParse(fields);
    if (!draft.success) return err(invalidInput('rule', draft.error.issues));
    const rule: Rule = {
      id: this.newId(),
      projectId,
      ...draft.data,
      enabled: true,
      position: this.nextPosition(projectId),
      origin: 'user',
      revision: 1,
    };
    insertRule(this.db, rule);
    return ok(rule);
  }

  updateRule(input: { id: string; revision: number; patch: RulePatch }): ServiceResult<Rule> {
    const patch = rulePatchSchema.safeParse(input.patch);
    if (!patch.success) return err(invalidInput('rule change', patch.error.issues));
    if (!updateRule(this.db, input.id, input.revision, patch.data)) {
      return err(this.revisionError(input.id));
    }
    const rule = getRule(this.db, input.id);
    return rule ? ok(rule) : err(ruleNotFound(input.id));
  }

  deleteRule(input: { id: string; revision: number }): ServiceResult<void> {
    if (!deleteRule(this.db, input.id, input.revision)) return err(this.revisionError(input.id));
    return ok();
  }

  reorderRules(input: { projectId: string; orderedIds: string[] }): ServiceResult<void> {
    const current = listRules(this.db, input.projectId).map((rule) => rule.id);
    const wanted = new Set(input.orderedIds);
    const samePermutation =
      wanted.size === input.orderedIds.length &&
      wanted.size === current.length &&
      current.every((id) => wanted.has(id));
    if (!samePermutation) {
      return err(
        projectAgentError(
          'invalid',
          'The new order must list every rule of the project exactly once. Reload the rules and try again.'
        )
      );
    }
    reorder(this.db, input.projectId, input.orderedIds);
    return ok();
  }

  // -------------------------------------------------------------------------
  // Proposals
  // -------------------------------------------------------------------------

  /** Records a rule change proposed by a Project Agent. Nothing changes until the user accepts. */
  proposeRuleChange(input: ProposeRuleChangeInput): ServiceResult<RuleProposal> {
    const payload = ruleProposalPayloadSchema.safeParse(input.payload);
    if (!payload.success) return err(invalidInput('proposal', payload.error.issues));
    const rationale = input.rationale.trim();
    if (!rationale) {
      return err(projectAgentError('invalid', 'A proposal needs a rationale for the user.'));
    }
    if (listPendingProposals(this.db, input.projectId).length >= MAX_PENDING_PROPOSALS) {
      return err(
        projectAgentError(
          'invalid',
          `This project already has ${MAX_PENDING_PROPOSALS} proposals waiting for the user. Wait for the user to resolve some before proposing more.`
        )
      );
    }

    let baseRevision: number | null = null;
    let ruleId: string | null = null;
    if (input.kind === 'add') {
      if (!payload.data.title || !payload.data.body) {
        return err(projectAgentError('invalid', 'A proposed new rule needs a title and a body.'));
      }
    } else {
      if (!input.ruleId) {
        return err(
          projectAgentError('invalid', `A proposal to ${input.kind} a rule needs its ruleId.`)
        );
      }
      const rule = getRule(this.db, input.ruleId);
      if (!rule || rule.projectId !== input.projectId) return err(ruleNotFound(input.ruleId));
      if (input.kind === 'edit' && Object.keys(payload.data).length === 0) {
        return err(projectAgentError('invalid', 'A proposed edit must change at least one field.'));
      }
      ruleId = rule.id;
      baseRevision = rule.revision;
    }

    const proposal: RuleProposal = {
      id: this.newId(),
      projectId: input.projectId,
      projectAgentId: input.projectAgentId,
      kind: input.kind,
      ruleId,
      baseRevision,
      payload: input.kind === 'remove' ? {} : payload.data,
      rationale,
      status: 'pending',
      createdAt: this.now(),
      resolvedAt: null,
    };
    insertProposal(this.db, proposal);
    this.pokeTeam(input.projectId);
    return ok(proposal);
  }

  /**
   * Accepts or rejects a pending proposal. Accepting applies the change with `origin: agent`
   * only if the target rule is still at the revision the proposal was made against; otherwise
   * nothing changes and the proposal stays pending for the user to reject or the agent to redo.
   */
  resolveProposal(input: {
    proposalId: string;
    decision: 'accept' | 'reject';
  }): ServiceResult<void> {
    const proposal = getProposal(this.db, input.proposalId);
    if (!proposal) {
      return err(projectAgentError('not-found', `Proposal ${input.proposalId} was not found.`));
    }
    const alreadyResolved = () =>
      projectAgentError('already-resolved', 'This proposal was already accepted or rejected.');
    if (proposal.status !== 'pending') return err(alreadyResolved());

    const resolvedAt = this.now();
    if (input.decision === 'reject') {
      if (!setProposalStatus(this.db, proposal.id, 'rejected', resolvedAt)) {
        return err(alreadyResolved());
      }
      this.pokeTeam(proposal.projectId);
      return ok();
    }

    try {
      // better-sqlite3 transactions are synchronous and connection-wide, so the repository
      // calls below run inside this transaction: the status flip and the rule change commit
      // together or not at all.
      this.db.transaction(() => {
        if (!setProposalStatus(this.db, proposal.id, 'accepted', resolvedAt)) {
          throw new Rollback(alreadyResolved());
        }
        const failure = this.applyProposal(proposal);
        if (failure) throw new Rollback(failure);
      });
    } catch (error) {
      if (error instanceof Rollback) return err(error.error);
      throw error;
    }
    this.pokeTeam(proposal.projectId);
    return ok();
  }

  private applyProposal(proposal: RuleProposal): ProjectAgentError | null {
    const { payload } = proposal;
    if (proposal.kind === 'add') {
      if (!payload.title || !payload.body) {
        return projectAgentError('invalid', 'The proposed rule has no title or body.');
      }
      insertRule(this.db, {
        id: this.newId(),
        projectId: proposal.projectId,
        title: payload.title,
        body: payload.body,
        category: payload.category ?? 'general',
        appliesToRoles: payload.appliesToRoles ?? [],
        appliesWhen: payload.appliesWhen ?? null,
        enabled: true,
        position: this.nextPosition(proposal.projectId),
        origin: 'agent',
        revision: 1,
      });
      return null;
    }
    if (proposal.ruleId === null || proposal.baseRevision === null) {
      return projectAgentError('invalid', 'The proposal does not name the rule it changes.');
    }
    const applied =
      proposal.kind === 'edit'
        ? updateRule(this.db, proposal.ruleId, proposal.baseRevision, {
            ...payload,
            origin: 'agent',
          })
        : deleteRule(this.db, proposal.ruleId, proposal.baseRevision);
    if (applied) return null;
    const error = this.revisionError(proposal.ruleId);
    return error.type === 'stale-revision'
      ? projectAgentError(
          'stale-revision',
          'The rule changed after this proposal was made, so it was not applied. Reject it, or ask the Project Agent to propose again.'
        )
      : projectAgentError(
          'not-found',
          'The rule this proposal changes no longer exists. Reject the proposal.'
        );
  }

  // -------------------------------------------------------------------------
  // Settings
  // -------------------------------------------------------------------------

  getSettings(projectId: string): ProjectAgentSettings {
    return getSettings(this.db, projectId);
  }

  updateSettings(input: {
    projectId: string;
    settings: ProjectAgentSettings;
  }): ServiceResult<ProjectAgentSettings> {
    const settings = projectAgentSettingsSchema.safeParse(input.settings);
    if (!settings.success) return err(invalidInput('settings', settings.error.issues));
    putSettings(this.db, input.projectId, settings.data);
    return ok(getSettings(this.db, input.projectId));
  }

  // -------------------------------------------------------------------------
  // Operations owned by the orchestrator
  // -------------------------------------------------------------------------

  /** Plugs in (or, with `null`, removes) the orchestrator behind the session operations. */
  setOrchestrator(delegate: ProjectAgentOrchestratorDelegate | null): void {
    this.orchestrator = delegate;
  }

  async createProjectAgent(input: CreateProjectAgentInput): Promise<ServiceResult<ProjectAgent>> {
    const create = this.orchestrator?.createProjectAgent;
    if (!create) return err(notRunning());
    return create(input);
  }

  async restartWorker(input: { workerId: string }): Promise<ServiceResult<void>> {
    const restart = this.orchestrator?.restartWorker;
    if (!restart) return err(notRunning());
    return restart(input);
  }

  async removeWorker(input: { workerId: string }): Promise<ServiceResult<void>> {
    const remove = this.orchestrator?.removeWorker;
    if (!remove) return err(notRunning());
    return remove(input);
  }

  async restartProjectAgent(input: { projectAgentId: string }): Promise<ServiceResult<void>> {
    const restart = this.orchestrator?.restartProjectAgent;
    if (!restart) return err(notRunning());
    return restart(input);
  }

  async switchTeamProvider(input: {
    projectAgentId: string;
    provider: string;
    model?: string;
  }): Promise<ServiceResult<TeamProviderSwitch>> {
    const switchTeam = this.orchestrator?.switchTeamProvider;
    if (!switchTeam) return err(notRunning());
    return switchTeam(input);
  }

  async stopWorker(input: { workerId: string }): Promise<ServiceResult<void>> {
    const stop = this.orchestrator?.stopWorker;
    if (!stop) return err(notRunning());
    return stop(input);
  }

  // -------------------------------------------------------------------------
  // Reads
  // -------------------------------------------------------------------------

  listFindings(workerId: string): Finding[] {
    return listFindings(this.db, workerId);
  }

  /** The latest `limit` messages of a team (1 to 500), newest last. */
  listMessages(projectAgentId: string, limit: number): AgentMessage[] {
    const bounded = Math.min(Math.max(Math.floor(limit) || 1, 1), MAX_MESSAGES);
    return listForTeam(this.db, projectAgentId, bounded);
  }

  // -------------------------------------------------------------------------
  // Team view
  // -------------------------------------------------------------------------

  teamView(projectId: string): TeamView {
    return {
      hostSupport: this.hostSupport.get(projectId) ?? 'unknown',
      agents: listAgents(this.db, projectId).map((agent) => {
        const workers = listWorkers(this.db, agent.id);
        const counts = countFindings(this.db, agent.projectId);
        const directory = this.reportsDirectoryOf(agent);
        return {
          ...agent,
          rollup: rollupStatus(workers, this.ownStatus.get(agent.id) ?? null),
          reports: this.reportDocs(agent, workers).map(({ markdown: _markdown, ...file }) => ({
            ...file,
            path: directory ? join(directory, file.name) : null,
          })),
          plan: listPlan(this.db, agent.id),
          toolCalls: listToolCalls(this.db, agent.id),
          inbox: listInbox(this.db, agent.id).map((event) => ({
            ...event.label,
            id: event.id,
            body:
              event.body.length > INBOX_BODY_VIEW_MAX
                ? `${event.body.slice(0, INBOX_BODY_VIEW_MAX)}…`
                : event.body,
            createdAt: event.createdAt,
          })),
          workers: workers.map((worker) => ({
            ...worker,
            findingCount: counts.get(worker.id) ?? 0,
          })),
        };
      }),
      pendingProposals: listPendingProposals(this.db, projectId),
      warnings: [...(this.warnings.get(projectId) ?? [])],
    };
  }

  /** Tells observers of a project's team view to read it again. */
  pokeTeam(projectId: string): void {
    this.syncReports(projectId);
    this.teamPokes.poke({ projectId });
  }

  // -------------------------------------------------------------------------
  // Report files
  // -------------------------------------------------------------------------

  private reportsDirectoryOf(agent: ProjectAgent): string | null {
    return this.reportsRoot ? reportsDirectory(this.reportsRoot, agent.projectId, agent.id) : null;
  }

  private reportDocs(agent: ProjectAgent, workers = listWorkers(this.db, agent.id)): ReportDoc[] {
    return buildReports({
      plan: listPlan(this.db, agent.id),
      workers,
      findings: new Map(workers.map((worker) => [worker.id, listFindings(this.db, worker.id)])),
    });
  }

  /**
   * Brings the report files of a project's agents (of every project when none is given) in
   * line with what its workers reported. Reports stay in the store either way, so a folder
   * that cannot be written is logged and nothing else.
   */
  syncReports(projectId?: string): void {
    if (!this.reportsRoot) return;
    for (const agent of listAgents(this.db, projectId)) {
      const directory = this.reportsDirectoryOf(agent);
      if (!directory) continue;
      try {
        writeReports(directory, this.reportDocs(agent));
      } catch (error) {
        this.logger.warn('Could not write Project Agent report files', {
          projectAgentId: agent.id,
          error: String(error),
        });
      }
    }
  }

  readReport(
    projectAgentId: string,
    name: string
  ): { markdown: string; path: string | null } | null {
    const agent = listAgents(this.db).find((candidate) => candidate.id === projectAgentId);
    if (!agent) return null;
    const doc = this.reportDocs(agent).find((candidate) => candidate.name === name);
    if (!doc) return null;
    const directory = this.reportsDirectoryOf(agent);
    return { markdown: doc.markdown, path: directory ? join(directory, doc.name) : null };
  }

  setHostSupport(projectId: string, support: TeamView['hostSupport']): void {
    if ((this.hostSupport.get(projectId) ?? 'unknown') === support) return;
    this.hostSupport.set(projectId, support);
    this.pokeTeam(projectId);
  }

  /** The status of a Project Agent's own session, which takes part in its rolled-up status. */
  setOwnStatus(projectAgentId: string, status: AgentStatus | null): void {
    if ((this.ownStatus.get(projectAgentId) ?? null) === status) return;
    this.ownStatus.set(projectAgentId, status);
    for (const agent of listAgents(this.db)) {
      if (agent.id === projectAgentId) this.pokeTeam(agent.projectId);
    }
  }

  /** Adds a notice to a project's team view. A repeated text is shown once; old ones drop off. */
  addWarning(projectId: string, text: string): void {
    const current = this.warnings.get(projectId) ?? [];
    if (current.includes(text)) return;
    this.warnings.set(projectId, [...current, text].slice(-MAX_WARNINGS));
    this.pokeTeam(projectId);
  }

  clearWarnings(projectId: string): void {
    if (!this.warnings.get(projectId)?.length) return;
    this.warnings.delete(projectId);
    this.pokeTeam(projectId);
  }

  // -------------------------------------------------------------------------
  // Project lifecycle
  // -------------------------------------------------------------------------

  /** Removes everything stored for a deleted project. The store has no cascade of its own. */
  onProjectDeleted(projectId: string): void {
    for (const agent of listAgents(this.db, projectId)) this.ownStatus.delete(agent.id);
    deleteProjectData(this.db, projectId);
    this.hostSupport.delete(projectId);
    this.warnings.delete(projectId);
    this.logger.info('Removed Project Agent data of a deleted project', { projectId });
    this.pokeTeam(projectId);
  }

  // -------------------------------------------------------------------------

  private nextPosition(projectId: string): number {
    const positions = listRules(this.db, projectId).map((rule) => rule.position);
    return positions.length === 0 ? 0 : Math.max(...positions) + 1;
  }

  /** Why a revision-checked write changed nothing: the rule is gone, or it moved on. */
  private revisionError(ruleId: string): ProjectAgentError {
    return getRule(this.db, ruleId)
      ? projectAgentError(
          'stale-revision',
          'This rule changed since it was loaded. Reload it and apply the change again.'
        )
      : ruleNotFound(ruleId);
  }
}

function ruleNotFound(ruleId: string): ProjectAgentError {
  return projectAgentError('not-found', `Rule ${ruleId} was not found.`);
}

function notRunning(): ProjectAgentError {
  return projectAgentError('disabled', 'Project Agents are not running in this app.');
}

function invalidInput(
  what: string,
  issues: ReadonlyArray<{ path: PropertyKey[]; message: string }>
): ProjectAgentError {
  const detail = issues
    .map((issue) => `${issue.path.map(String).join('.') || what}: ${issue.message}`)
    .join('; ');
  return projectAgentError('invalid', `Invalid ${what}. ${detail}`);
}
