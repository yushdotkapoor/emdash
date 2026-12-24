import type {
  EscalateWorkerInput,
  ProposeRuleChangeInput,
  ReadMessagesInput,
  ReportFindingsInput,
  RequestReviewInput,
  SendMessageInput,
  SpawnWorkerInput,
  WorkerRefInput,
} from '@emdash/core/runtimes/agent-channel/api';
import { err, ok } from '@emdash/shared';
import { wrapAgentMessage } from '@core/primitives/project-agent/api/prompts';
import { effortOptionId, resolveEffort } from '@core/primitives/project-agent/api/tiers';
import type { AgentRef, ProjectAgent, Worker } from '@core/primitives/project-agent/api/types';
import { isTerminalWorkerStatus } from '@core/primitives/project-agent/api/worker-state';
import { listAgents } from '../repo/agents-repo';
import { listFindings } from '../repo/findings-repo';
import { listFor } from '../repo/messages-repo';
import { getWorker, listWorkers, updateWorker } from '../repo/workers-repo';
import type { MessageRouter } from './message-router';
import { createPlanTools } from './plan-tools';
import {
  tool,
  toolFailure,
  type TeamRuntime,
  type ToolFailure,
  type ToolHandlers,
  type ToolResult,
} from './ports';
import { routedModel } from './routed-model';
import type { SessionObserver } from './session-observer';
import type { createSpawner } from './spawner';
import type { WorkerControl } from './worker-control';
import { setWorkerOption } from './worker-options';

export type TeamToolParts = {
  runtime: TeamRuntime;
  observer: SessionObserver;
  spawner: ReturnType<typeof createSpawner>;
  router: MessageRouter;
  control: WorkerControl;
};

function address(ref: AgentRef): string {
  return ref.kind === 'worker' ? ref.id : `project-agent:${ref.id}`;
}

/** The handlers of every tool the channel offers (spec 5.4), by tool name. */
export function createTeamTools(parts: TeamToolParts): ToolHandlers {
  const { runtime, observer, spawner, router, control } = parts;
  const { deps } = runtime;
  const { db } = deps.service;
  const plans = createPlanTools(runtime);

  /** One of the calling Project Agent's own workers. */
  function ownWorker(agent: ProjectAgent, workerId: string): Worker | ToolFailure {
    const worker = getWorker(db, workerId);
    if (!worker || worker.projectAgentId !== agent.id) {
      return toolFailure(
        'unknown-worker',
        `You have no worker ${workerId}. Call list_workers for the ids.`
      );
    }
    return worker;
  }
  const isFailure = (value: Worker | ToolFailure): value is ToolFailure => 'code' in value;

  return {
    ...plans.handlers,

    spawn_worker: tool<SpawnWorkerInput>(async (ctx, input): Promise<ToolResult> => {
      if (input.planItemId === undefined) return spawner.spawn(ctx.projectAgent, input);
      // Checked before anything is started: no worker for an item that is not the caller's.
      const item = plans.ownItem(ctx.projectAgent, input.planItemId);
      if ('code' in item) return err(item);
      const spawned = await spawner.spawn(ctx.projectAgent, input);
      if (!spawned.success) return spawned;
      // Only a worker whose session started takes the item up.
      const worker = getWorker(db, spawned.data.workerId);
      const assigned = worker ? plans.assign(worker, item.id, { start: true }) : null;
      deps.service.pokeTeam(ctx.projectAgent.projectId);
      return ok({ ...spawned.data, ...(assigned ? { planItemId: assigned.id } : {}) });
    }),

    report_findings: tool<ReportFindingsInput>((ctx, input) => observer.reportFindings(ctx, input)),

    send_message: tool<SendMessageInput>(async (ctx, input): Promise<ToolResult> => {
      const { planItemId, tier, effort } = input;
      if (planItemId === undefined && tier === undefined && effort === undefined) {
        return router.send(ctx, input);
      }
      if (ctx.worker) {
        return err(
          toolFailure(
            'not-allowed',
            'Only a Project Agent gives out jobs. Send the message without planItemId, tier and effort.'
          )
        );
      }
      const recipient = getWorker(db, input.to.trim());
      if (!recipient || recipient.projectAgentId !== ctx.projectAgent.id) {
        return err(
          toolFailure(
            'not-allowed',
            'planItemId, tier and effort are for a job, so they can only go with a message to one of your own workers.'
          )
        );
      }
      if (planItemId === undefined) return router.send(ctx, input);
      const item = plans.ownItem(ctx.projectAgent, planItemId);
      if ('code' in item) return err(item);
      // The assignment is written with the message, so a redelivered call assigns once.
      const sent = await router.send(
        {
          ...ctx,
          commit: (outcome, writes) =>
            ctx.commit(outcome, () => {
              writes?.();
              plans.assign(recipient, item.id, { start: false });
            }),
        },
        input
      );
      if (sent.success) deps.service.pokeTeam(ctx.projectAgent.projectId);
      return sent;
    }),

    read_messages: tool<ReadMessagesInput>(async (ctx, input) => {
      const self: AgentRef = ctx.worker
        ? { kind: 'worker', id: ctx.worker.id }
        : { kind: 'project-agent', id: ctx.projectAgent.id };
      return ok({
        messages: listFor(db, self, input.sinceId).map((message) => ({
          id: message.id,
          from: address(message.from),
          to: address(message.to),
          body: message.body,
          inReplyTo: message.inReplyTo,
          sentAt: new Date(message.createdAt).toISOString(),
          delivered: message.deliveredAt !== null,
        })),
      });
    }),

    list_workers: tool<Record<string, never>>(async (ctx) =>
      ok({
        workers: listWorkers(db, ctx.projectAgent.id).map((worker) => ({
          id: worker.id,
          title: worker.title,
          role: worker.role,
          status: worker.status,
          statusReason: worker.statusReason,
          tier: worker.tier,
          provider: worker.provider,
          requestedModel: worker.requestedModel,
          effectiveModel: worker.effectiveModel,
          effort: worker.effort ?? null,
          targetWorkerId: worker.targetWorkerId,
          planItemId: worker.planItemId ?? null,
        })),
      })
    ),

    get_findings: tool<WorkerRefInput>(async (ctx, input) => {
      const worker = ownWorker(ctx.projectAgent, input.workerId);
      if (isFailure(worker)) return err(worker);
      return ok({
        workerId: worker.id,
        status: worker.status,
        findings: listFindings(db, worker.id).map((finding) => ({
          summary: finding.summary,
          outcome: finding.outcome,
          evidence: finding.evidence,
          openQuestions: finding.openQuestions,
          artifacts: finding.artifacts,
          source: finding.source,
          reportedAt: new Date(finding.createdAt).toISOString(),
        })),
      });
    }),

    stop_worker: tool<WorkerRefInput>(async (ctx, input) => {
      const worker = ownWorker(ctx.projectAgent, input.workerId);
      if (isFailure(worker)) return err(worker);
      const stopped = await control.stop(worker, 'Stopped by the Project Agent.');
      if (!stopped.success) return err(toolFailure('stop-failed', stopped.error.message));
      return ok({ workerId: worker.id, status: 'stopped' });
    }),

    escalate_worker: tool<EscalateWorkerInput>(async (ctx, input): Promise<ToolResult> => {
      const worker = ownWorker(ctx.projectAgent, input.workerId);
      if (isFailure(worker)) return err(worker);
      if (isTerminalWorkerStatus(worker.status)) {
        return err(
          toolFailure(
            'worker-not-running',
            `That worker is ${worker.status}. Bring it back with send_message, passing the tier and effort its next job needs, or spawn a new one.`
          )
        );
      }
      const settings = deps.service.getSettings(worker.projectId);
      const { conversationId, provider } = worker;
      const effort =
        input.effort ?? resolveEffort(settings, provider, { role: worker.role, tier: input.tier });
      const effortOnly = input.effort !== undefined && input.tier === worker.tier;
      let model = worker.requestedModel;
      if (!effortOnly) {
        const routed = await routedModel(runtime, worker, input.tier);
        if (routed.warning) deps.service.addWarning(worker.projectId, routed.warning);
        model = routed.model;
      }
      if (model === null && !effortOnly) {
        return err(
          toolFailure(
            'no-model-for-tier',
            `No ${worker.provider} model is mapped to the ${input.tier} tier in this project's settings, so the worker's model was not changed. Ask the user to map it, or spawn a worker on another provider.`
          )
        );
      }
      const access = await runtime.access(worker.projectId);
      if (!access.success) return err(access.error);
      const { client } = access.data;
      if (model !== null && !effortOnly) {
        const changed = await setWorkerOption(runtime, client, {
          conversationId,
          configId: observer.modelOptionId(worker.id) ?? 'model',
          value: model,
        });
        if (!changed.success) {
          return err(
            toolFailure(
              'escalation-failed',
              `The model could not be changed: ${changed.error.message}`
            )
          );
        }
        updateWorker(db, worker.id, { tier: input.tier, requestedModel: model });
      }
      let effortSet: string | null = null;
      const effortId = effortOptionId(provider);
      if (effort !== null && effortId !== null) {
        const changed = await setWorkerOption(runtime, client, {
          conversationId,
          configId: effortId,
          value: effort,
        });
        if (changed.success) effortSet = effort;
        else if (effortOnly) {
          return err(
            toolFailure(
              'escalation-failed',
              `The effort could not be changed: ${changed.error.message}`
            )
          );
        }
      }
      deps.service.pokeTeam(worker.projectId);
      const told = await observer.sendAssigned(
        { ...worker, tier: input.tier, requestedModel: model },
        { kind: 'notice', workerId: worker.id },
        [
          `emdash notice: your Project Agent ${effortOnly ? `set your effort to ${effort}` : `moved you to the ${input.tier} model tier (${model})`}. Its reason follows. Carry on with your assignment and report with report_findings.`,
          wrapAgentMessage({
            fromName: ctx.projectAgent.name,
            fromRole: 'Project Agent',
            body: input.reason,
          }),
        ].join('\n')
      );
      return ok({
        workerId: worker.id,
        tier: input.tier,
        requestedModel: model,
        // Null when the model has no such level: it then runs at the provider's own setting.
        effort: effortSet,
        workerTold: told.success,
      });
    }),

    list_rules: tool<Record<string, never>>(async (ctx) =>
      ok({
        rules: deps.service
          .listRules(ctx.projectAgent.projectId)
          .filter((rule) => rule.enabled)
          .map((rule) => ({
            id: rule.id,
            title: rule.title,
            category: rule.category,
            appliesToRoles: rule.appliesToRoles,
            appliesWhen: rule.appliesWhen,
            body: rule.body,
          })),
      })
    ),

    propose_rule_change: tool<ProposeRuleChangeInput>(async (ctx, input) => {
      const proposal = deps.service.proposeRuleChange({
        projectId: ctx.projectAgent.projectId,
        projectAgentId: ctx.projectAgent.id,
        kind: input.kind,
        ...(input.ruleId !== undefined ? { ruleId: input.ruleId } : {}),
        payload: {
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.body !== undefined ? { body: input.body } : {}),
          ...(input.category !== undefined ? { category: input.category } : {}),
          ...(input.appliesToRoles !== undefined ? { appliesToRoles: input.appliesToRoles } : {}),
          ...(input.appliesWhen !== undefined ? { appliesWhen: input.appliesWhen } : {}),
        },
        rationale: input.rationale,
      });
      if (!proposal.success) {
        return err(toolFailure(proposal.error.type, proposal.error.message));
      }
      return ok({
        proposalId: proposal.data.id,
        status: 'pending',
        note: 'The user decides. Nothing changed yet.',
      });
    }),

    list_project_agents: tool<Record<string, never>>(async (ctx) => {
      const names = new Map<string, string>();
      const agents = listAgents(db);
      for (const projectId of new Set(agents.map((agent) => agent.projectId))) {
        names.set(projectId, (await deps.projects.get(projectId))?.name ?? 'Unknown project');
      }
      return ok({
        projectAgents: agents.map((agent) => ({
          id: agent.id,
          name: agent.name,
          projectName: names.get(agent.projectId) ?? 'Unknown project',
          you: agent.id === ctx.projectAgent.id,
        })),
      });
    }),

    list_peers: tool<Record<string, never>>(async (ctx) =>
      ok({
        projectAgent: { address: 'project-agent', name: ctx.projectAgent.name },
        peers: listWorkers(db, ctx.projectAgent.id)
          .filter((worker) => worker.id !== ctx.worker?.id)
          .map((worker) => ({
            id: worker.id,
            title: worker.title,
            role: worker.role,
            status: worker.status,
          })),
      })
    ),

    request_review: tool<RequestReviewInput>(async (ctx, input) => {
      const { worker } = ctx;
      if (!worker) return err(toolFailure('not-allowed', 'Only a worker requests a review.'));
      if (worker.role !== 'implementer' || !worker.ownsTask) {
        return err(
          toolFailure(
            'not-reviewable',
            'Only an implementer with its own branch can ask for a review. Report with report_findings instead.'
          )
        );
      }
      const lines = [
        `emdash notice: your worker "${worker.title}" (id ${worker.id}, implementer) asks for an independent review of its committed work. To review it, call spawn_worker with role "reviewer" and targetWorkerId "${worker.id}".`,
      ];
      if (input.note?.trim()) {
        lines.push(
          'Its note:',
          wrapAgentMessage({ fromName: worker.title, fromRole: worker.role, body: input.note })
        );
      }
      const told = await observer.notifyProjectAgent(
        ctx.projectAgent,
        { kind: 'notice', workerId: worker.id },
        lines.join('\n')
      );
      if (!told) {
        return err(
          toolFailure(
            'project-agent-unreachable',
            'Your Project Agent could not be reached just now. Try again shortly.'
          )
        );
      }
      return ok({ requested: true });
    }),
  };
}
