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
const outcomeSchema = z.enum(['done', 'blocked', 'failed', 'needs-decision']);
const ruleCategorySchema = z.enum(['pre-commit', 'review-before-push', 'general']);
const empty = z.object({});

export const spawnWorkerInputSchema = z.object({
  role: roleSchema,
  title: z.string().min(1).max(200),
  brief: z.string().min(1).max(50_000),
  tier: tierSchema,
  tierReason: z.string().min(1).max(2_000),
  ruleIds: z.array(z.string().max(200)).max(100),
  provider: z.string().min(1).optional(),
  targetWorkerId: z.string().min(1).optional(),
  baseRef: z.string().min(1).optional(),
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
});

export const workerRefInputSchema = z.object({ workerId: z.string().min(1) });

export const escalateWorkerInputSchema = z.object({
  workerId: z.string().min(1),
  tier: tierSchema,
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
export type WorkerRefInput = z.infer<typeof workerRefInputSchema>;
export type EscalateWorkerInput = z.infer<typeof escalateWorkerInputSchema>;
export type ProposeRuleChangeInput = z.infer<typeof proposeRuleChangeInputSchema>;
export type RequestReviewInput = z.infer<typeof requestReviewInputSchema>;
export type ReadMessagesInput = z.infer<typeof readMessagesInputSchema>;

const sendMessage: ChannelToolDef = {
  name: 'send_message',
  description:
    'Send a message to another agent. `to` is "project-agent" (your own Project Agent), a worker id, or "project-agent:<id>" for another Project Agent. The message is delivered to the recipient as a prompt.',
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
        'Start a worker agent. Choose its role, a short title, a complete brief, the lowest model tier that fits with the reason for it, and the ids of the project rules it will need. A reviewer needs `targetWorkerId` (the implementer to review). `baseRef` starts an implementer from another branch. Returns once the worker session has started.',
      input: spawnWorkerInputSchema,
      delivery: 'wait',
    },
    {
      name: 'list_workers',
      description: 'List your workers with their role, status, tier and model.',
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
        'Move a struggling worker to a different model tier and tell it why. It continues in the same session.',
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
