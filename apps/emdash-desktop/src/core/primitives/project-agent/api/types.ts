import { z } from 'zod';

export const workerRoleSchema = z.enum(['investigator', 'implementer', 'reviewer', 'custom']);
export type WorkerRole = z.infer<typeof workerRoleSchema>;

export const modelTierSchema = z.enum(['light', 'standard', 'max']);
export type ModelTier = z.infer<typeof modelTierSchema>;

/** What a worker's job is, whatever its role; the project ranks harnesses per kind. */
export const workKindSchema = z.enum(['research', 'implementation', 'review', 'plan', 'other']);
export type WorkKind = z.infer<typeof workKindSchema>;

/** Who an effort setting is for: a tier's workers, or a role that has its own. */
export type EffortSlot = ModelTier | 'reviewer' | 'projectAgent';

export const workerStatusSchema = z.enum([
  'spawning',
  'running',
  'awaiting-input',
  'reported',
  'failed',
  'stopped',
]);
export type WorkerStatus = z.infer<typeof workerStatusSchema>;

export const ruleCategorySchema = z.enum(['pre-commit', 'review-before-push', 'general']);
export type RuleCategory = z.infer<typeof ruleCategorySchema>;

export const autonomySchema = z.enum(['supervised', 'balanced', 'autonomous']);
export type Autonomy = z.infer<typeof autonomySchema>;

export const findingOutcomeSchema = z.enum(['done', 'blocked', 'failed', 'needs-decision']);
export type FindingOutcome = z.infer<typeof findingOutcomeSchema>;

export const ruleOriginSchema = z.enum(['user', 'agent']);
export type RuleOrigin = z.infer<typeof ruleOriginSchema>;

export const findingSourceSchema = z.enum(['reported', 'captured']);
export type FindingSource = z.infer<typeof findingSourceSchema>;

export const agentRefSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('project-agent'), id: z.string() }),
  z.object({ kind: z.literal('worker'), id: z.string() }),
]);
export type AgentRef = z.infer<typeof agentRefSchema>;

// ---------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------

const ruleTitleSchema = z.string().trim().min(1).max(200);
const ruleBodySchema = z.string().min(1).max(20_000);
const appliesWhenSchema = z.string().max(2_000).nullable();

export const ruleSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  title: z.string(),
  body: z.string(),
  category: ruleCategorySchema,
  appliesToRoles: z.array(workerRoleSchema),
  appliesWhen: z.string().nullable(),
  enabled: z.boolean(),
  position: z.number(),
  origin: ruleOriginSchema,
  revision: z.number(),
});
export type Rule = z.infer<typeof ruleSchema>;

/** The exact rule text handed to a worker; it never follows later edits of the rule. */
export const ruleSnapshotSchema = z.object({
  id: z.string(),
  title: z.string(),
  body: z.string(),
  category: ruleCategorySchema,
});
export type RuleSnapshot = z.infer<typeof ruleSnapshotSchema>;

/** The user-editable fields of a new rule. */
export const ruleDraftSchema = z.object({
  title: ruleTitleSchema,
  body: ruleBodySchema,
  category: ruleCategorySchema,
  appliesToRoles: z.array(workerRoleSchema),
  appliesWhen: appliesWhenSchema,
});
export type RuleDraft = z.infer<typeof ruleDraftSchema>;

/** A partial edit of a rule. `position` changes go through reorder, not a patch. */
export const rulePatchSchema = z.object({
  title: ruleTitleSchema.optional(),
  body: ruleBodySchema.optional(),
  category: ruleCategorySchema.optional(),
  appliesToRoles: z.array(workerRoleSchema).optional(),
  appliesWhen: appliesWhenSchema.optional(),
  enabled: z.boolean().optional(),
});
export type RulePatch = z.infer<typeof rulePatchSchema>;

export const ruleProposalKindSchema = z.enum(['add', 'edit', 'remove']);
export type RuleProposalKind = z.infer<typeof ruleProposalKindSchema>;

export const ruleProposalStatusSchema = z.enum(['pending', 'accepted', 'rejected']);
export type RuleProposalStatus = z.infer<typeof ruleProposalStatusSchema>;

/** The rule fields a Project Agent proposes; `add` needs title and body, `remove` none. */
export const ruleProposalPayloadSchema = z.object({
  title: ruleTitleSchema.optional(),
  body: ruleBodySchema.optional(),
  category: ruleCategorySchema.optional(),
  appliesToRoles: z.array(workerRoleSchema).optional(),
  appliesWhen: appliesWhenSchema.optional(),
});
export type RuleProposalPayload = z.infer<typeof ruleProposalPayloadSchema>;

export const ruleProposalSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  projectAgentId: z.string(),
  kind: ruleProposalKindSchema,
  /** The target rule of an `edit` or `remove`; null for `add`. */
  ruleId: z.string().nullable(),
  /** The target rule's revision when the proposal was made; null for `add`. */
  baseRevision: z.number().nullable(),
  payload: ruleProposalPayloadSchema,
  rationale: z.string(),
  status: ruleProposalStatusSchema,
  createdAt: z.number(),
  resolvedAt: z.number().nullable(),
});
export type RuleProposal = z.infer<typeof ruleProposalSchema>;

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export const MIN_CONCURRENT_WORKERS = 1;
export const MAX_CONCURRENT_WORKERS = 12;

export const MAX_ROUTE_ENTRIES = 20;

/** A harness to try, with its model; no model = the harness's model for the worker's tier. */
export const routeEntrySchema = z.object({
  provider: z.string().min(1),
  model: z.string().min(1).optional(),
});
export type RouteEntry = { provider: string; model?: string };

const routeListSchema = z.array(routeEntrySchema).min(1).max(MAX_ROUTE_ENTRIES);

/** One kind's ranking: `all`, or a list per tier where the user set one. */
export const kindRouteSchema = z.object({
  all: routeListSchema,
  light: routeListSchema.optional(),
  standard: routeListSchema.optional(),
  max: routeListSchema.optional(),
});
export type KindRoute = { all: RouteEntry[] } & Partial<Record<ModelTier, RouteEntry[]>>;

export const workerRoutingSchema = z.object({
  /** A missing kind = the default ranking. */
  kinds: z.object({
    research: kindRouteSchema.optional(),
    implementation: kindRouteSchema.optional(),
    review: kindRouteSchema.optional(),
    plan: kindRouteSchema.optional(),
    other: kindRouteSchema.optional(),
  }),
  /** A review tries the harness the work was done on only after every other one. */
  reviewSkipsWorkHarness: z.boolean(),
});
export type WorkerRouting = {
  kinds: Partial<Record<WorkKind, KindRoute>>;
  reviewSkipsWorkHarness: boolean;
};

export const projectAgentSettingsSchema = z.object({
  version: z.literal('1'),
  /** Per provider: tier to the provider's model option value. A missing tier = provider default. */
  tierMap: z.record(
    z.string(),
    z.object({
      light: z.string().optional(),
      standard: z.string().optional(),
      max: z.string().optional(),
    })
  ),
  autonomy: autonomySchema,
  maxConcurrentWorkers: z.number().int().min(MIN_CONCURRENT_WORKERS).max(MAX_CONCURRENT_WORKERS),
  /** Reviewers run on the provider other than their implementer's. Absent (older rows) = on. */
  crossProviderReviews: z.boolean().optional(),
  /**
   * Per provider: how hard each tier thinks, and the reviewers and the Project Agent whatever
   * their tier. A missing entry = the provider's own setting. Absent (older rows) = the defaults.
   */
  effortMap: z
    .record(
      z.string(),
      z.object({
        light: z.string().optional(),
        standard: z.string().optional(),
        max: z.string().optional(),
        reviewer: z.string().optional(),
        projectAgent: z.string().optional(),
      })
    )
    .optional(),
  /** Which harness each kind of work runs on, in order. Absent = the defaults. */
  workerRouting: workerRoutingSchema.optional(),
});
export type ProjectAgentSettings = {
  version: '1';
  tierMap: Record<string, Partial<Record<ModelTier, string>>>;
  autonomy: Autonomy;
  maxConcurrentWorkers: number;
  crossProviderReviews?: boolean;
  effortMap?: Record<string, Partial<Record<EffortSlot, string>>>;
  workerRouting?: WorkerRouting;
};

// ---------------------------------------------------------------------------
// Findings
// ---------------------------------------------------------------------------

export const evidenceSchema = z.object({
  claim: z.string(),
  source: z.string(),
});
export type Evidence = z.infer<typeof evidenceSchema>;

export const findingArtifactsSchema = z.object({
  branch: z.string().optional(),
  commits: z.array(z.string()).optional(),
  files: z.array(z.string()).optional(),
});
export type FindingArtifacts = z.infer<typeof findingArtifactsSchema>;

export const findingSchema = z.object({
  id: z.string(),
  workerId: z.string(),
  summary: z.string(),
  outcome: findingOutcomeSchema,
  evidence: z.array(evidenceSchema),
  openQuestions: z.array(z.string()),
  artifacts: findingArtifactsSchema,
  source: findingSourceSchema,
  createdAt: z.number(),
});
export type Finding = z.infer<typeof findingSchema>;

// ---------------------------------------------------------------------------
// Agents, workers, messages
// ---------------------------------------------------------------------------

export const workerSchema = z.object({
  id: z.string(),
  projectAgentId: z.string(),
  projectId: z.string(),
  taskId: z.string(),
  conversationId: z.string(),
  /**
   * True when the worker's task was created for it and goes with it. Every worker spawned now
   * owns its task; false marks a worker of an earlier build, whose chat is a second
   * conversation in its Project Agent's task (or, for a reviewer, in its implementer's).
   */
  ownsTask: z.boolean(),
  role: workerRoleSchema,
  title: z.string(),
  brief: z.string(),
  tier: modelTierSchema,
  tierReason: z.string(),
  provider: z.string(),
  requestedModel: z.string().nullable(),
  effectiveModel: z.string().nullable(),
  rules: z.array(ruleSnapshotSchema),
  targetWorkerId: z.string().nullable(),
  status: workerStatusSchema,
  statusReason: z.string().nullable(),
  createdAt: z.number(),
  endedAt: z.number().nullable(),
  /** The plan item the worker was last assigned to; absent when it has none. */
  planItemId: z.string().optional(),
  /** The effort its session last reported. Absent, as the two below, before it did. */
  effort: z.string().optional(),
  /** How much history its session had read when it last stopped working, and when that was. */
  contextTokens: z.number().optional(),
  lastActiveAt: z.number().optional(),
  /** The kind of work it was started for; absent on workers from before kinds existed. */
  kind: workKindSchema.optional(),
});
export type Worker = z.infer<typeof workerSchema>;

// ---------------------------------------------------------------------------
// The plan
// ---------------------------------------------------------------------------

/** Limits of a Project Agent's plan; the channel tools enforce the same ones. */
export const PLAN_MAX_ITEMS = 200;
export const PLAN_TITLE_MAX = 200;
export const PLAN_DETAIL_MAX = 4_000;
export const PLAN_NOTE_MAX = 2_000;

export const planItemStatusSchema = z.enum([
  'planned',
  'in-progress',
  'in-review',
  'done',
  'blocked',
  'dropped',
]);
export type PlanItemStatus =
  | 'planned'
  | 'in-progress'
  | 'in-review'
  | 'done'
  | 'blocked'
  | 'dropped';

/** One sub-task of a Project Agent's plan: a unit of work a worker could own. */
export type PlanItem = {
  id: string;
  projectAgentId: string;
  title: string;
  detail: string;
  status: PlanItemStatus;
  /** 0-based place in the plan; the positions of a plan are 0..n-1 without gaps. */
  position: number;
  /** The workers assigned to the item, in the order they were assigned. */
  workerIds: string[];
  /** The latest status note; null when there is none. */
  note: string | null;
  createdAt: number;
  updatedAt: number;
};

export const planItemSchema = z.object({
  id: z.string(),
  projectAgentId: z.string(),
  title: z.string(),
  detail: z.string(),
  status: planItemStatusSchema,
  position: z.number(),
  workerIds: z.array(z.string()),
  note: z.string().nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
}) satisfies z.ZodType<PlanItem>;

// ---------------------------------------------------------------------------
// Tool call records
// ---------------------------------------------------------------------------

/** Records kept per Project Agent. The card of an older call falls back to its plain form. */
export const TOOL_CALL_RECORDS_PER_AGENT = 300;
export const TOOL_CALL_LABEL_MAX = 200;
export const TOOL_CALL_ERROR_CODE_MAX = 100;
export const TOOL_CALL_ERROR_MESSAGE_MAX = 600;

/**
 * What one call to an emdash tool was about and how it was answered, kept so the chat can
 * say so on the call's card. `toolUseId` is the provider's own id of the tool use, which the
 * transcript shows as the tool item's `toolCallId`. It is text the calling CLI wrote: it ties
 * a card to a record of the same conversation and decides nothing else.
 */
export const toolCallRecordSchema = z.object({
  toolUseId: z.string(),
  /** The conversation the call came from: the Project Agent's or one of its workers'. */
  conversationId: z.string(),
  projectAgentId: z.string(),
  tool: z.string(),
  ok: z.boolean(),
  /** The team's worker the call created or was about; null when there is none. */
  workerId: z.string().nullable(),
  /** The agent's plan item the call was about; null when there is none. */
  planItemId: z.string().nullable(),
  /** The title of that worker, or else of that plan item, when the call was answered. */
  label: z.string().nullable(),
  /** The status a `plan_update` call set. */
  planStatus: planItemStatusSchema.nullable(),
  /** How many items the plan had after a `plan_set` call. */
  itemCount: z.number().int().nullable(),
  /** What a refused call was answered with. */
  errorCode: z.string().nullable(),
  errorMessage: z.string().nullable(),
  createdAt: z.number(),
});
export type ToolCallRecord = z.infer<typeof toolCallRecordSchema>;

export const projectAgentSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  taskId: z.string(),
  conversationId: z.string(),
  name: z.string(),
  provider: z.string(),
  createdAt: z.number(),
});
export type ProjectAgent = z.infer<typeof projectAgentSchema>;

export const agentMessageSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  /** The team the message is logged under: the sender's Project Agent. */
  projectAgentId: z.string(),
  from: agentRefSchema,
  to: agentRefSchema,
  body: z.string(),
  inReplyTo: z.string().nullable(),
  createdAt: z.number(),
  deliveredAt: z.number().nullable(),
  /** With a job for a worker: the least tier it needs, and the effort to do it at. */
  tier: modelTierSchema.optional(),
  effort: z.string().optional(),
});
export type AgentMessage = z.infer<typeof agentMessageSchema>;

/** Longest body of an inbox event sent to the window; a longer one is cut there. */
export const INBOX_BODY_VIEW_MAX = 4_000;

/**
 * An event waiting for a Project Agent to read it: a worker's report, a message or a notice
 * that arrived while the agent was busy. The label fields are those of its event envelope.
 */
export const inboxEventSchema = z.object({
  id: z.string(),
  kind: z.string(),
  workerId: z.string().optional(),
  findingId: z.string().optional(),
  planItemId: z.string().optional(),
  fromAgentId: z.string().optional(),
  messageId: z.string().optional(),
  body: z.string(),
  createdAt: z.number(),
});
export type InboxEvent = z.infer<typeof inboxEventSchema>;
