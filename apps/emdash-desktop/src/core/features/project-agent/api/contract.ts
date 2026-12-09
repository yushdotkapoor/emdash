import { defineContract, fallible, liveModel, liveState, procedure } from '@emdash/wire/rpc';
import { z } from 'zod';
import type { AgentStatus } from '@core/primitives/agents/api/agent-events';
import { projectAgentErrorSchema } from '@core/primitives/project-agent/api/errors';
import {
  agentMessageSchema,
  findingSchema,
  inboxEventSchema,
  planItemSchema,
  projectAgentSchema,
  projectAgentSettingsSchema,
  ruleDraftSchema,
  rulePatchSchema,
  ruleProposalSchema,
  ruleSchema,
  toolCallRecordSchema,
  workerSchema,
} from '@core/primitives/project-agent/api/types';

export const projectAgentDomain = 'projectAgent' as const;

const agentStatusSchema = z.enum([
  'idle',
  'working',
  'awaiting-input',
  'error',
  'completed',
]) satisfies z.ZodType<AgentStatus>;

export const hostSupportSchema = z.enum(['supported', 'needs-update', 'offline', 'unknown']);
export type HostSupport = z.infer<typeof hostSupportSchema>;

/**
 * Everything the workspace UI shows about a project's Project Agents: the sidebar nesting,
 * the Team panel, the worker banner and the pending rule proposals all read this one model.
 */
export const reportFileSchema = z.object({
  name: z.string(),
  title: z.string(),
  planItemId: z.string().nullable(),
  workerId: z.string().nullable(),
  reportCount: z.number().int(),
  path: z.string().nullable(),
});
export type ReportFile = z.infer<typeof reportFileSchema>;

export const teamViewSchema = z.object({
  /** Whether the project's host can run Project Agents (spec 5.16). */
  hostSupport: hostSupportSchema,
  /** The project's Project Agents in creation order, each with its workers in creation order. */
  agents: z.array(
    projectAgentSchema.extend({
      /** Status rolled up over the agent and its workers; null when there is nothing to show. */
      rollup: agentStatusSchema.nullable(),
      /**
       * The agent's plan, ordered by position. Defaults to empty when read, so a view sent
       * without one (an older peer, a test fixture) still parses.
       */
      plan: z.array(planItemSchema).default([]),
      /**
       * What the team's recent calls to emdash's tools were about and how they were answered,
       * oldest first, for the chat cards of those calls. Defaults to empty when read.
       */
      toolCalls: z.array(toolCallRecordSchema).default([]),
      /**
       * What is waiting for the agent to read: reports, messages and notices that arrived
       * while it was busy, oldest first. Defaults to empty when read.
       */
      inbox: z.array(inboxEventSchema).default([]),
      /**
       * The agent's report files: one per task item and one per reporting worker outside
       * every item. `path` is where the file is on this computer, null when none is kept.
       */
      reports: z.array(reportFileSchema).default([]),
      workers: z.array(
        workerSchema.extend({
          /** How many findings the worker has; changes whenever one is stored. */
          findingCount: z.number().int().optional(),
        })
      ),
    })
  ),
  pendingProposals: z.array(ruleProposalSchema),
  /** Short notices for the team, such as a tripped loop guard or a model mismatch. */
  warnings: z.array(z.string()),
});
export type TeamView = z.infer<typeof teamViewSchema>;

const projectIdInput = z.object({ projectId: z.string().min(1) });

export const createProjectAgentInputSchema = z.object({
  projectId: z.string().min(1),
  name: z.string().trim().min(1).max(120),
  provider: z.string().min(1),
  /** The provider's permission mode for the Project Agent's own session. */
  mode: z.string().min(1),
});
export type CreateProjectAgentInput = z.infer<typeof createProjectAgentInputSchema>;

export const teamProviderSwitchSchema = z.object({
  /** The Project Agent's new chat; null when it already ran on the provider or did not move. */
  conversationId: z.string().nullable(),
  /** How many chats moved, the Project Agent's included. */
  moved: z.number(),
  /** One line per chat that did not move: its name and why. */
  failures: z.array(z.string()),
});
export type TeamProviderSwitch = z.infer<typeof teamProviderSwitchSchema>;

export const projectAgentContract = defineContract({
  /** A project's rules in list order. The first call for a project seeds its three rules. */
  listRules: procedure({ input: projectIdInput, output: z.array(ruleSchema) }),
  createRule: fallible({
    input: ruleDraftSchema.extend({ projectId: z.string().min(1) }),
    data: ruleSchema,
    error: projectAgentErrorSchema,
  }),
  /** `revision` is the revision the edit was made against; a moved one is `stale-revision`. */
  updateRule: fallible({
    input: z.object({ id: z.string(), revision: z.number().int(), patch: rulePatchSchema }),
    data: ruleSchema,
    error: projectAgentErrorSchema,
  }),
  deleteRule: fallible({
    input: z.object({ id: z.string(), revision: z.number().int() }),
    data: z.void(),
    error: projectAgentErrorSchema,
  }),
  /** `orderedIds` must be exactly the project's rule ids, in the new order. */
  reorderRules: fallible({
    input: z.object({ projectId: z.string().min(1), orderedIds: z.array(z.string()) }),
    data: z.void(),
    error: projectAgentErrorSchema,
  }),
  resolveProposal: fallible({
    input: z.object({ proposalId: z.string(), decision: z.enum(['accept', 'reject']) }),
    data: z.void(),
    error: projectAgentErrorSchema,
  }),
  getSettings: procedure({ input: projectIdInput, output: projectAgentSettingsSchema }),
  updateSettings: fallible({
    input: z.object({ projectId: z.string().min(1), settings: projectAgentSettingsSchema }),
    data: projectAgentSettingsSchema,
    error: projectAgentErrorSchema,
  }),
  createProjectAgent: fallible({
    input: createProjectAgentInputSchema,
    data: projectAgentSchema,
    error: projectAgentErrorSchema,
  }),
  stopWorker: fallible({
    input: z.object({ workerId: z.string() }),
    data: z.void(),
    error: projectAgentErrorSchema,
  }),
  /** Ends a worker's session, starts it again and tells it to carry on. */
  restartWorker: fallible({
    input: z.object({ workerId: z.string() }),
    data: z.void(),
    error: projectAgentErrorSchema,
  }),
  /** Ends a worker's session and takes the worker and its reports off the team. */
  removeWorker: fallible({
    input: z.object({ workerId: z.string() }),
    data: z.void(),
    error: projectAgentErrorSchema,
  }),
  /** Ends a Project Agent's own session and starts it again; its workers are left alone. */
  restartProjectAgent: fallible({
    input: z.object({ projectAgentId: z.string() }),
    data: z.void(),
    error: projectAgentErrorSchema,
  }),
  /**
   * Moves a Project Agent and its workers still at work to another provider; `model` is the
   * Project Agent's, the workers keep their tier's.
   */
  switchTeamProvider: fallible({
    input: z.object({
      projectAgentId: z.string(),
      provider: z.string(),
      model: z.string().optional(),
    }),
    data: teamProviderSwitchSchema,
    error: projectAgentErrorSchema,
  }),
  listFindings: procedure({
    input: z.object({ workerId: z.string() }),
    output: z.array(findingSchema),
  }),
  /** The markdown of one report file of a Project Agent; null when there is no such file. */
  readReport: procedure({
    input: z.object({ projectAgentId: z.string(), name: z.string() }),
    output: z.object({ markdown: z.string(), path: z.string().nullable() }).nullable(),
  }),
  /** The latest `limit` messages of a Project Agent's team, newest last. */
  listMessages: procedure({
    input: z.object({ projectAgentId: z.string(), limit: z.number().int().min(1).max(500) }),
    output: z.array(agentMessageSchema),
  }),
  team: liveModel({
    key: z.object({ projectId: z.string() }),
    states: { value: liveState({ data: teamViewSchema }) },
  }),
});

export type ProjectAgentContract = typeof projectAgentContract;
