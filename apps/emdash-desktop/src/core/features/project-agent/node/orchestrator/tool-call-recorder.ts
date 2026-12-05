import {
  parseToolUseId,
  type ChannelCall,
  type RespondOutcome,
} from '@emdash/core/runtimes/agent-channel/api';
import {
  planItemStatusSchema,
  TOOL_CALL_ERROR_CODE_MAX,
  TOOL_CALL_ERROR_MESSAGE_MAX,
  TOOL_CALL_LABEL_MAX,
  TOOL_CALL_RECORDS_PER_AGENT,
  type PlanItem,
  type ProjectAgent,
  type ToolCallRecord,
  type Worker,
} from '@core/primitives/project-agent/api/types';
import { getPlanItem } from '../repo/plan-repo';
import { pruneToolCalls, putToolCall } from '../repo/tool-calls-repo';
import { getWorker } from '../repo/workers-repo';
import type { ProjectAgentDb } from '../store/open-store';

/** The tools whose completed call the chat draws as a card that names what it was about. */
const CARD_TOOLS: ReadonlySet<string> = new Set([
  'spawn_worker',
  'stop_worker',
  'escalate_worker',
  'request_review',
  'plan_set',
  'plan_update',
]);

export type AnsweredCall = {
  call: ChannelCall;
  /** Who the call's conversation is, as the orchestrator identified it. */
  projectAgent: ProjectAgent;
  worker: Worker | null;
  outcome: RespondOutcome;
  now: number;
};

function bounded(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

/**
 * The record of an answered call, or null when the chat has no use for one: the call carried
 * no well-formed tool-use id, its agent was answered before the coordinator saw it
 * (`acknowledge`), or it succeeded and its tool has no card.
 *
 * Who made the call comes from `projectAgent` and `worker`, which the orchestrator derived
 * from the registered conversation. The tool-use id only labels the record. A worker or plan
 * item is named only when it belongs to the calling Project Agent, so a record never points
 * into another team, whatever ids the call's input held.
 */
export function describeToolCall(
  db: ProjectAgentDb,
  answered: AnsweredCall
): ToolCallRecord | null {
  const { call, projectAgent, outcome } = answered;
  const toolUseId = parseToolUseId(call.toolUseId);
  if (toolUseId === undefined || call.delivery !== 'wait') return null;
  if (outcome.ok && !CARD_TOOLS.has(call.tool)) return null;

  const ownWorker = (id: unknown): Worker | null => {
    if (typeof id !== 'string') return null;
    const found = getWorker(db, id);
    return found && found.projectAgentId === projectAgent.id ? found : null;
  };
  const ownItem = (id: unknown): PlanItem | null => {
    if (typeof id !== 'string') return null;
    const found = getPlanItem(db, id);
    return found && found.projectAgentId === projectAgent.id ? found : null;
  };

  const result = outcome.ok ? outcome.result : undefined;
  let worker: Worker | null = null;
  let item: PlanItem | null = null;
  let planStatus: ToolCallRecord['planStatus'] = null;
  let itemCount: number | null = null;
  switch (call.tool) {
    case 'spawn_worker':
      worker = ownWorker(field(result, 'workerId'));
      item = ownItem(field(result, 'planItemId'));
      break;
    case 'stop_worker':
    case 'escalate_worker':
      worker = ownWorker(field(call.input, 'workerId'));
      break;
    case 'request_review':
      worker = answered.worker;
      break;
    case 'plan_set': {
      const items = field(result, 'items');
      if (Array.isArray(items)) itemCount = items.length;
      break;
    }
    case 'plan_update': {
      item = ownItem(field(call.input, 'itemId'));
      const status = planItemStatusSchema.safeParse(field(call.input, 'status'));
      if (outcome.ok && item && status.success) planStatus = status.data;
      break;
    }
  }

  const label = worker?.title ?? item?.title ?? null;
  return {
    toolUseId,
    conversationId: call.conversationId,
    projectAgentId: projectAgent.id,
    tool: call.tool,
    ok: outcome.ok,
    workerId: worker?.id ?? null,
    planItemId: item?.id ?? null,
    label: label === null ? null : bounded(label, TOOL_CALL_LABEL_MAX),
    planStatus,
    itemCount,
    errorCode: outcome.ok ? null : bounded(outcome.code, TOOL_CALL_ERROR_CODE_MAX),
    errorMessage: outcome.ok ? null : bounded(outcome.message, TOOL_CALL_ERROR_MESSAGE_MAX),
    createdAt: answered.now,
  };
}

/**
 * Stores the record of an answered call and drops the agent's oldest beyond `keep`.
 * Returns whether a record was stored.
 */
export function recordToolCall(
  db: ProjectAgentDb,
  answered: AnsweredCall,
  options: { keep?: number } = {}
): boolean {
  const record = describeToolCall(db, answered);
  if (!record) return false;
  putToolCall(db, record);
  pruneToolCalls(db, record.projectAgentId, options.keep ?? TOOL_CALL_RECORDS_PER_AGENT);
  return true;
}
