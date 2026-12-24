import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import {
  storedAppliesToRoles,
  storedArtifacts,
  storedEvidence,
  storedOpenQuestions,
  storedPlanWorkerIds,
  storedProposalPayload,
  storedRulesSnapshot,
  storedSettings,
} from '@core/primitives/project-agent/api/stored';
import { versionedJsonColumn } from '@core/services/app-db/node/versioned-column';

/**
 * The Project Agent slice's own database (spec 5.3). It is a standalone SQLite file with its
 * own migrations, so it never adds a migration to the app database. There are no foreign keys
 * into the app database: `project_id`, `task_id` and `conversation_id` are plain ids, and rows
 * of a deleted project are removed in code.
 *
 * Timestamps are integer milliseconds since the epoch.
 */

export const projectAgents = sqliteTable(
  'project_agents',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id').notNull(),
    taskId: text('task_id').notNull(),
    conversationId: text('conversation_id').notNull(),
    name: text('name').notNull(),
    provider: text('provider').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('project_agents_task_id_unique').on(table.taskId),
    index('project_agents_project_id_idx').on(table.projectId),
  ]
);

export const projectAgentWorkers = sqliteTable(
  'project_agent_workers',
  {
    id: text('id').primaryKey(),
    projectAgentId: text('project_agent_id').notNull(),
    projectId: text('project_id').notNull(),
    taskId: text('task_id').notNull(),
    conversationId: text('conversation_id').notNull(),
    ownsTask: integer('owns_task', { mode: 'boolean' }).notNull(),
    role: text('role').notNull(),
    title: text('title').notNull(),
    brief: text('brief').notNull(),
    tier: text('tier').notNull(),
    tierReason: text('tier_reason').notNull(),
    provider: text('provider').notNull(),
    requestedModel: text('requested_model'),
    effectiveModel: text('effective_model'),
    rulesSnapshot: versionedJsonColumn(storedRulesSnapshot)('rules_snapshot').notNull(),
    targetWorkerId: text('target_worker_id'),
    status: text('status').notNull(),
    statusReason: text('status_reason'),
    createdAt: integer('created_at').notNull(),
    endedAt: integer('ended_at'),
    /** The plan item the worker was last assigned to; a plain id, the item may be gone. */
    planItemId: text('plan_item_id'),
    effort: text('effort'),
    contextTokens: integer('context_tokens'),
    lastActiveAt: integer('last_active_at'),
    /** The kind of work it was started for; null on workers from before kinds existed. */
    kind: text('kind'),
  },
  (table) => [
    uniqueIndex('project_agent_workers_conversation_id_unique').on(table.conversationId),
    index('project_agent_workers_agent_idx').on(table.projectAgentId, table.createdAt),
    index('project_agent_workers_task_idx').on(table.taskId),
    index('project_agent_workers_project_idx').on(table.projectId),
    index('project_agent_workers_status_idx').on(table.status),
  ]
);

export const projectAgentRules = sqliteTable(
  'project_agent_rules',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id').notNull(),
    title: text('title').notNull(),
    body: text('body').notNull(),
    category: text('category').notNull(),
    appliesToRoles: versionedJsonColumn(storedAppliesToRoles)('applies_to_roles').notNull(),
    appliesWhen: text('applies_when'),
    enabled: integer('enabled', { mode: 'boolean' }).notNull(),
    position: integer('position').notNull(),
    origin: text('origin').notNull(),
    revision: integer('revision').notNull(),
  },
  (table) => [index('project_agent_rules_project_idx').on(table.projectId, table.position)]
);

export const projectAgentRuleProposals = sqliteTable(
  'project_agent_rule_proposals',
  {
    id: text('id').primaryKey(),
    projectId: text('project_id').notNull(),
    projectAgentId: text('project_agent_id').notNull(),
    kind: text('kind').notNull(),
    ruleId: text('rule_id'),
    baseRevision: integer('base_revision'),
    payload: versionedJsonColumn(storedProposalPayload)('payload').notNull(),
    rationale: text('rationale').notNull(),
    status: text('status').notNull(),
    createdAt: integer('created_at').notNull(),
    resolvedAt: integer('resolved_at'),
  },
  (table) => [index('project_agent_rule_proposals_project_idx').on(table.projectId, table.status)]
);

export const projectAgentSettings = sqliteTable('project_agent_settings', {
  projectId: text('project_id').primaryKey(),
  /** Null until the user changes a setting; reads then give the defaults. */
  config: versionedJsonColumn(storedSettings)('config'),
  /** Set once the seed rules were inserted, so deleting them all does not bring them back. */
  rulesSeededAt: integer('rules_seeded_at'),
});

export const projectAgentMessages = sqliteTable(
  'project_agent_messages',
  {
    /** Insertion order; message ids are random, so ordering and `sinceId` use this. */
    seq: integer('seq').primaryKey({ autoIncrement: true }),
    id: text('id').notNull(),
    projectId: text('project_id').notNull(),
    projectAgentId: text('project_agent_id').notNull(),
    fromKind: text('from_kind').notNull(),
    fromId: text('from_id').notNull(),
    toKind: text('to_kind').notNull(),
    toId: text('to_id').notNull(),
    body: text('body').notNull(),
    inReplyTo: text('in_reply_to'),
    createdAt: integer('created_at').notNull(),
    deliveredAt: integer('delivered_at'),
    tier: text('tier'),
    effort: text('effort'),
  },
  (table) => [
    uniqueIndex('project_agent_messages_id_unique').on(table.id),
    index('project_agent_messages_team_idx').on(table.projectAgentId, table.createdAt),
    index('project_agent_messages_to_idx').on(table.toKind, table.toId),
    index('project_agent_messages_from_idx').on(table.fromKind, table.fromId),
    index('project_agent_messages_project_idx').on(table.projectId),
  ]
);

export const projectAgentFindings = sqliteTable(
  'project_agent_findings',
  {
    /** Insertion order: a worker's findings are listed in the order they were stored. */
    seq: integer('seq').primaryKey({ autoIncrement: true }),
    id: text('id').notNull(),
    workerId: text('worker_id').notNull(),
    summary: text('summary').notNull(),
    outcome: text('outcome').notNull(),
    evidence: versionedJsonColumn(storedEvidence)('evidence').notNull(),
    openQuestions: versionedJsonColumn(storedOpenQuestions)('open_questions').notNull(),
    artifacts: versionedJsonColumn(storedArtifacts)('artifacts').notNull(),
    source: text('source').notNull(),
    /** The channel call id of a reported finding, so a redelivered call stores nothing new. */
    dedupeKey: text('dedupe_key'),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('project_agent_findings_id_unique').on(table.id),
    uniqueIndex('project_agent_findings_dedupe_key_unique').on(table.dedupeKey),
    index('project_agent_findings_worker_idx').on(table.workerId),
  ]
);

/** Channel calls already applied, so draining a host's queue twice applies each call once. */
export const processedCalls = sqliteTable('processed_calls', {
  callId: text('call_id').primaryKey(),
  processedAt: integer('processed_at').notNull(),
  /** The JSON outcome answered the first time, replayed when the call is delivered again. */
  outcome: text('outcome'),
});

/** The plan of a Project Agent (follow-up spec, section 5): its sub-tasks, in order. */
export const planItems = sqliteTable(
  'plan_items',
  {
    id: text('id').primaryKey(),
    projectAgentId: text('project_agent_id').notNull(),
    title: text('title').notNull(),
    detail: text('detail').notNull(),
    status: text('status').notNull(),
    /** 0..n-1 within one Project Agent's plan, without gaps. */
    position: integer('position').notNull(),
    workerIds: versionedJsonColumn(storedPlanWorkerIds)('worker_ids').notNull(),
    note: text('note'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [index('plan_items_agent_idx').on(table.projectAgentId, table.position)]
);

/**
 * What a call to an emdash tool was about and how it was answered, for the chat card of that
 * call. One row per tool use of a conversation; a Project Agent keeps only its newest rows.
 */
export const toolCallRecords = sqliteTable(
  'tool_call_records',
  {
    /** Insertion order: pruning keeps the highest. */
    seq: integer('seq').primaryKey({ autoIncrement: true }),
    /** The provider's id of the tool use. Written by the calling CLI: display only. */
    toolUseId: text('tool_use_id').notNull(),
    conversationId: text('conversation_id').notNull(),
    projectAgentId: text('project_agent_id').notNull(),
    tool: text('tool').notNull(),
    ok: integer('ok', { mode: 'boolean' }).notNull(),
    workerId: text('worker_id'),
    planItemId: text('plan_item_id'),
    label: text('label'),
    planStatus: text('plan_status'),
    itemCount: integer('item_count'),
    errorCode: text('error_code'),
    errorMessage: text('error_message'),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('tool_call_records_tool_use_unique').on(table.conversationId, table.toolUseId),
    index('tool_call_records_agent_idx').on(table.projectAgentId, table.seq),
  ]
);

/**
 * Events waiting for a Project Agent to read them: worker reports, messages and notices
 * that arrived while it was busy. A row is removed once its event was handed to the agent's
 * session, so the table is the unread inbox.
 */
export const projectAgentInbox = sqliteTable(
  'project_agent_inbox',
  {
    /** Insertion order: events are handed over oldest first. */
    seq: integer('seq').primaryKey({ autoIncrement: true }),
    id: text('id').notNull(),
    projectId: text('project_id').notNull(),
    projectAgentId: text('project_agent_id').notNull(),
    /** The event's label without its id, as JSON. */
    label: text('label').notNull(),
    body: text('body').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('project_agent_inbox_id_unique').on(table.id),
    index('project_agent_inbox_agent_idx').on(table.projectAgentId, table.seq),
    index('project_agent_inbox_project_idx').on(table.projectId),
  ]
);
