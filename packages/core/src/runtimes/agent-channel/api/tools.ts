import { z } from 'zod';

export type ToolsetId = 'manager' | 'worker';

/**
 * `acknowledge` calls are written to the host's durable queue and answered at once;
 * `wait` calls are held until the coordinator responds or the wait times out.
 */
export type ToolDelivery = 'acknowledge' | 'wait';

export type ChannelToolDef = {
  name: string;
  description: string;
  input: z.ZodType;
  delivery: ToolDelivery;
};

export const toolsetIdSchema = z.enum(['manager', 'worker']);

const roleSchema = z.enum(['investigator', 'implementer', 'reviewer', 'custom']);
const tierSchema = z.enum(['light', 'standard', 'max']);
/** What a worker's job is, whatever its role; the project ranks harnesses per kind. */
export const kindSchema = z.enum(['research', 'implementation', 'review', 'plan', 'other']);
const effortSchema = z.enum(['low', 'medium', 'high', 'xhigh', 'max']);
const outcomeSchema = z.enum(['done', 'blocked', 'failed', 'needs-decision']);
const ruleCategorySchema = z.enum(['pre-commit', 'review-before-push', 'general']);
const empty = z.object({});

/** Limits of a Project Agent's plan. Bounded so a plan stays readable and cheap to send. */
export const PLAN_MAX_ITEMS = 200;
export const PLAN_TITLE_MAX = 200;
export const PLAN_DETAIL_MAX = 4_000;
export const PLAN_NOTE_MAX = 2_000;

const planItemStatusSchema = z.enum([
  'planned',
  'in-progress',
  'in-review',
  'done',
  'blocked',
  'dropped',
]);
const planItemIdSchema = z.string().min(1).max(200);
const planTitleSchema = z.string().min(1).max(PLAN_TITLE_MAX);
const planDetailSchema = z.string().max(PLAN_DETAIL_MAX);

export const spawnWorkerInputSchema = z.object({
  role: roleSchema,
  title: z.string().min(1).max(200),
  brief: z.string().min(1).max(50_000),
  tier: tierSchema,
  tierReason: z.string().min(1).max(2_000),
  ruleIds: z.array(z.string().max(200)).max(100),
  kind: kindSchema
    .describe(
      'The kind of work, whatever the role: research, implementation, review, plan or other. emdash picks the harness from the project ranking for it. Defaults from the role.'
    )
    .optional(),
  provider: z
    .string()
    .min(1)
    .describe(
      'claude, codex or pi; leave it out so the project ranking picks one for the kind of work, unless the user asked for a harness'
    )
    .optional(),
  targetWorkerId: z
    .string()
    .min(1)
    .describe(
      'The worker whose work this checks: required for a reviewer (an implementer), optional for any other review.'
    )
    .optional(),
  baseRef: z.string().min(1).optional(),
  planItemId: planItemIdSchema.optional(),
});

export const reportFindingsInputSchema = z.object({
  // Bounded: reports wait in the host's durable queue while the desktop is away.
  summary: z.string().min(1).max(20_000),
  outcome: outcomeSchema,
  evidence: z
    .array(z.object({ claim: z.string().max(4_000), source: z.string().max(2_000) }))
    .max(100),
  openQuestions: z.array(z.string().max(2_000)).max(50).optional(),
  artifacts: z
    .object({
      branch: z.string().max(500).optional(),
      commits: z.array(z.string().max(500)).max(200).optional(),
      files: z.array(z.string().max(1_000)).max(500).optional(),
    })
    .optional(),
});

export const sendMessageInputSchema = z.object({
  to: z.string().min(1),
  body: z.string().min(1).max(20_000),
  inReplyTo: z.string().optional(),
  planItemId: planItemIdSchema.optional(),
  tier: tierSchema.optional(),
  effort: effortSchema.optional(),
});

export const planSetInputSchema = z.object({
  items: z
    .array(
      z.object({
        id: planItemIdSchema.optional(),
        title: planTitleSchema,
        detail: planDetailSchema.optional(),
      })
    )
    .max(PLAN_MAX_ITEMS),
});

export const planUpdateInputSchema = z.object({
  itemId: planItemIdSchema,
  status: planItemStatusSchema.optional(),
  title: planTitleSchema.optional(),
  detail: planDetailSchema.optional(),
  note: z.string().max(PLAN_NOTE_MAX).optional(),
  position: z
    .number()
    .int()
    .min(0)
    .max(PLAN_MAX_ITEMS - 1)
    .optional(),
});

export const workerRefInputSchema = z.object({ workerId: z.string().min(1) });

export const escalateWorkerInputSchema = z.object({
  workerId: z.string().min(1),
  tier: tierSchema,
  effort: effortSchema.optional(),
  reason: z.string().min(1),
});

export const proposeRuleChangeInputSchema = z.object({
  kind: z.enum(['add', 'edit', 'remove']),
  ruleId: z.string().optional(),
  title: z.string().optional(),
  body: z.string().optional(),
  category: ruleCategorySchema.optional(),
  appliesToRoles: z.array(roleSchema).optional(),
  appliesWhen: z.string().optional(),
  rationale: z.string().min(1),
});

export const requestReviewInputSchema = z.object({ note: z.string().optional() });
export const readMessagesInputSchema = z.object({ sinceId: z.string().optional() });

export type SpawnWorkerInput = z.infer<typeof spawnWorkerInputSchema>;
export type ReportFindingsInput = z.infer<typeof reportFindingsInputSchema>;
export type SendMessageInput = z.infer<typeof sendMessageInputSchema>;
export type PlanSetInput = z.infer<typeof planSetInputSchema>;
export type PlanUpdateInput = z.infer<typeof planUpdateInputSchema>;
export type WorkerRefInput = z.infer<typeof workerRefInputSchema>;
export type EscalateWorkerInput = z.infer<typeof escalateWorkerInputSchema>;
export type ProposeRuleChangeInput = z.infer<typeof proposeRuleChangeInputSchema>;
export type RequestReviewInput = z.infer<typeof requestReviewInputSchema>;
export type ReadMessagesInput = z.infer<typeof readMessagesInputSchema>;

const sendMessage: ChannelToolDef = {
  name: 'send_message',
  description:
    'Send a message to another agent. `to` is "project-agent" (your own Project Agent), a worker id, or "project-agent:<id>" for another Project Agent. The message is delivered to the recipient as a prompt. A message from a Project Agent to one of its own workers that stopped or finished brings that worker back with its context. A Project Agent messaging one of its own workers may pass `planItemId` to assign that worker to the plan item the message is about. When the message gives the worker its next job, also pass `tier`, the lowest tier the job needs, as for a new worker: emdash then sets the effort for that tier and picks the cheaper of moving the worker to it and keeping a higher one. Pass `effort` to set another effort, for example high for work that failed its tests or its review.',
  input: sendMessageInputSchema,
  delivery: 'acknowledge',
};

const readMessages: ChannelToolDef = {
  name: 'read_messages',
  description:
    'List messages addressed to you. Pass `sinceId` to read only messages after that one.',
  input: readMessagesInputSchema,
  delivery: 'wait',
};

export const TOOLSETS: Record<ToolsetId, ChannelToolDef[]> = {
  manager: [
    {
      name: 'spawn_worker',
      description:
        'Start a new worker agent. A new worker reads everything from scratch, so first check list_workers: a follow-up on what a worker already read or did goes to that worker with send_message instead (a reviewer is always new). Choose its role, a short title, a complete brief (the goal and why it matters, what is already known, what to hand back and in what form, the files, tools or sources to use, what is out of scope, and a "Done when" check that proves it), the lowest model tier that fits with the reason for it (light runs the cheapest model and suits lookups, reading and narrow investigations), and the ids of the project rules it will need. A reviewer needs `targetWorkerId` (the implementer to review); Set `kind` to the kind of work whatever the role. Unless you name a `provider`, emdash starts the worker on the first harness the project ranks for that kind and tier that can start it and has usage left, and the result says which and why. `baseRef` starts an implementer from another branch. Pass `planItemId` when the worker does the work of one item of your plan: the worker is assigned to that item, and an item that was `planned` becomes `in-progress`. Returns once the worker session has started.',
      input: spawnWorkerInputSchema,
      delivery: 'wait',
    },
    {
      name: 'list_workers',
      description:
        'List your workers with their title, role, status, tier, model, effort and plan item, to find one that already knows the material before you spawn another.',
      input: empty,
      delivery: 'wait',
    },
    {
      name: 'get_findings',
      description: 'Read the findings a worker has reported: summary, outcome and evidence.',
      input: workerRefInputSchema,
      delivery: 'wait',
    },
    sendMessage,
    readMessages,
    {
      name: 'stop_worker',
      description: 'Cancel a worker and end its session. Its worktree and transcript are kept.',
      input: workerRefInputSchema,
      delivery: 'wait',
    },
    {
      name: 'escalate_worker',
      description:
        'Give a struggling worker more to work with and tell it why; it continues in the same session. When its work fails its tests or its review, first pass its current tier with `effort` high. Move it to a higher tier only when that fails too.',
      input: escalateWorkerInputSchema,
      delivery: 'wait',
    },
    {
      name: 'list_rules',
      description:
        'List the enabled rules of this project, with the roles each always applies to and its "applies when" hint.',
      input: empty,
      delivery: 'wait',
    },
    {
      name: 'propose_rule_change',
      description:
        'Propose adding, editing or removing a project rule. The user accepts or rejects the proposal; nothing changes until they do.',
      input: proposeRuleChangeInputSchema,
      delivery: 'wait',
    },
    {
      name: 'list_project_agents',
      description: 'List the Project Agents in this app, so you can message one of them.',
      input: empty,
      delivery: 'wait',
    },
    {
      name: 'plan_set',
      description:
        'Write or rewrite your plan: the ordered list of sub-tasks the goal breaks into, which the user sees live. A plan item is one unit of work a single worker could own (an investigation, a change, a review), with a short `title` and an optional `detail`. The list you pass replaces the plan, in the order given. To keep an existing item, with its status, workers and note, pass its `id` (with the new title or detail if they changed; an omitted detail is kept); an item without an `id` is new and starts as `planned`. Items you leave out are removed, except ones that are `in-progress` or `in-review`: those stay at the end and are named in `keptItemIds`. Finish or drop them with plan_update first if they should go. Returns the whole plan with the item ids.',
      input: planSetInputSchema,
      delivery: 'wait',
    },
    {
      name: 'plan_update',
      description:
        'Change one item of your plan. Update `status` whenever it changes, so the user always sees where the work stands: `in-progress` when a worker starts on it, `in-review` when its work is with a reviewer, `done` when the work is finished and reviewed, `blocked` when it cannot go on (say why in `note`), `dropped` when it will not be done. `note` is one short line on the latest state; an empty note clears it. `title` and `detail` reword the item, and `position` (0 is first) moves it. Nothing but spawning a worker with `planItemId` changes a status for you: when a worker reports, update its item yourself.',
      input: planUpdateInputSchema,
      delivery: 'wait',
    },
    {
      name: 'get_plan',
      description:
        'Read your plan: every item in order with its id, status, assigned workers and note.',
      input: empty,
      delivery: 'wait',
    },
  ],
  worker: [
    {
      name: 'report_findings',
      description:
        'Report your result to your Project Agent before ending your turn: a summary, the outcome, and evidence where every claim cites a file, command or output.',
      input: reportFindingsInputSchema,
      delivery: 'acknowledge',
    },
    sendMessage,
    readMessages,
    {
      name: 'list_peers',
      description: 'List the other workers on your team, so you can message one of them.',
      input: empty,
      delivery: 'wait',
    },
    {
      name: 'request_review',
      description:
        'Tell your Project Agent that your committed work is ready for an independent review.',
      input: requestReviewInputSchema,
      delivery: 'wait',
    },
  ],
};
