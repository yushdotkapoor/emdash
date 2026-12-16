import type { ChatEventCard, ToolNode, TranscriptItem } from '@emdash/chat-ui';
import type { ChatItemMapperContext } from '@core/features/conversations/api/browser/chat-item-mappers';
import type { ToolCallRecord } from '@core/primitives/project-agent/api/types';
import {
  PLAN_STATUS_LABELS,
  planProgress,
  planProgressLabel,
} from '../../api/browser/plan-display';
import {
  countNoun,
  ROLE_LABELS,
  TIER_LABELS,
  workerModelLabel,
} from '../../api/browser/worker-display';
import { cardActionId } from './card-actions';
import type { TeamMembership, TeamWorker } from './team-data';

/**
 * How calls to emdash's own tools (the agent channel) are drawn in a team chat.
 *
 * A transcript tool item carries the tool's name, its status and the provider's id of the
 * call (`toolCallId`), and nothing of its input or result. What the call was about comes from
 * the record the orchestrator kept under that id (`toolCalls` on the team's Project Agent).
 * A call without a record that is plainly its own is drawn in a plain form that names no
 * worker: an old transcript, a provider that sends no id, a record pruned since.
 *
 * A record is also the only proof that emdash answered at all. The runtime marks a tool
 * call "done" when its turn is committed, even a cancelled one, and a call the user denied
 * never reached emdash. So a card says a call succeeded or was refused only on a record;
 * without one it says nothing emdash did not do.
 */

/** The channel's MCP server name (`CHANNEL_SERVER_NAME`); a test holds the two together. */
export const EMDASH_SERVER = 'emdash';

/** Tools whose completed call is drawn as a card. */
export const EMDASH_CARD_TOOLS = [
  'spawn_worker',
  'stop_worker',
  'escalate_worker',
  'request_review',
  'plan_set',
  'plan_update',
] as const;

/** What each read-only tool did, as the summary of its ordinary tool row. */
const READ_ONLY_SUMMARIES = {
  get_findings: 'Read worker findings',
  list_rules: 'Read the project rules',
  list_workers: 'Listed the workers',
  list_project_agents: 'Listed the Project Agents',
  get_plan: 'Read the tasks',
  list_peers: 'Listed the other workers',
  read_messages: 'Read messages',
} as const;

export const EMDASH_READ_ONLY_TOOLS = Object.keys(READ_ONLY_SUMMARIES) as Array<
  keyof typeof READ_ONLY_SUMMARIES
>;

/** Every channel tool, named as the activity a failed call was attempting. */
const ACTIVITIES: Record<string, string> = {
  spawn_worker: 'Creating a worker',
  stop_worker: 'Stopping a worker',
  escalate_worker: 'Changing a worker’s model or effort',
  request_review: 'Requesting a review',
  plan_set: 'Updating the tasks',
  plan_update: 'Updating a task',
  get_plan: 'Reading the tasks',
  get_findings: 'Reading findings',
  list_rules: 'Reading the rules',
  list_workers: 'Listing the workers',
  list_project_agents: 'Listing the Project Agents',
  list_peers: 'Listing the other workers',
  read_messages: 'Reading messages',
  send_message: 'Sending a message',
  report_findings: 'Reporting findings',
  propose_rule_change: 'Proposing a rule change',
};

export const EMDASH_TOOL_NAMES: ReadonlySet<string> = new Set(Object.keys(ACTIVITIES));

/**
 * The two ways a provider writes server and tool as one name: the MCP tool name itself,
 * `mcp__emdash__spawn_worker`, and the title claude-agent-acp gives the call,
 * `emdash: spawn_worker` (what the app really receives; seen on 2026-12-06).
 */
const PREFIXES = [`mcp__${EMDASH_SERVER}__`, `${EMDASH_SERVER}: `];

function fromFullName(name: string): string | null {
  for (const prefix of PREFIXES) {
    if (!name.startsWith(prefix)) continue;
    const tool = name.slice(prefix.length);
    if (EMDASH_TOOL_NAMES.has(tool)) return tool;
  }
  return null;
}

/**
 * The emdash tool a transcript item is a call of, or null. Matched exactly: the server is
 * named `emdash` and the tool is one the channel has. A provider reports an MCP call either
 * with server and tool apart or as one name; in that form the whole name must be one of
 * `PREFIXES` plus a known tool, so `mcp__fake__emdash__x` and `fake: emdash: x` never match.
 *
 * The name only chooses how a call is drawn. What a card says the call did comes from the
 * record emdash kept, which is found by the call's id and the chat, never by this name.
 */
export function emdashToolOf(item: TranscriptItem): string | null {
  if (item.kind === 'mcp-tool-call') {
    if (item.server === undefined) return fromFullName(item.tool);
    return item.server === EMDASH_SERVER && EMDASH_TOOL_NAMES.has(item.tool) ? item.tool : null;
  }
  if (item.kind === 'unknown-tool-call') return fromFullName(item.name);
  return null;
}

type CardTool = (typeof EMDASH_CARD_TOOLS)[number];
type ToolItem = Extract<ToolNode, { kind: 'mcp-tool-call' | 'unknown-tool-call' }>;
type Action = NonNullable<ChatEventCard['actions']>[number];

const DONE_CARDS: Record<CardTool, Pick<ChatEventCard, 'tone' | 'icon' | 'title'>> = {
  spawn_worker: { tone: 'info', icon: 'worker', title: 'Worker created' },
  stop_worker: { tone: 'warning', icon: 'worker', title: 'Worker stopped' },
  escalate_worker: {
    tone: 'neutral',
    icon: 'worker',
    title: 'Worker’s model or effort changed',
  },
  request_review: { tone: 'neutral', icon: 'report', title: 'Review requested' },
  plan_set: { tone: 'info', icon: 'plan', title: 'Tasks updated' },
  plan_update: { tone: 'info', icon: 'plan', title: 'Tasks updated' },
};

const BRIEF_LINES = 4;
const BRIEF_CHARS = 400;

function isCardTool(tool: string): tool is CardTool {
  return (EMDASH_CARD_TOOLS as readonly string[]).includes(tool);
}

function isReadOnlyTool(tool: string): tool is keyof typeof READ_ONLY_SUMMARIES {
  return Object.hasOwn(READ_ONLY_SUMMARIES, tool);
}

/**
 * The record of the call `item` shows, or undefined. A record is used only when it is
 * plainly this call's: it carries the item's provider id, was written for this very
 * conversation and for the Project Agent whose team the chat belongs to, names the same
 * tool, and is the only such record. Only the chat's own team is searched, so another
 * team's record is never read.
 */
function recordOf(
  item: ToolItem,
  tool: string,
  membership: TeamMembership,
  conversationId: string
): ToolCallRecord | undefined {
  const id = item.toolCallId;
  if (!id) return undefined;
  let found: ToolCallRecord | undefined;
  for (const record of membership.agent.toolCalls) {
    if (
      record.toolUseId !== id ||
      record.conversationId !== conversationId ||
      record.projectAgentId !== membership.agent.id ||
      record.tool !== tool
    ) {
      continue;
    }
    if (found) return undefined;
    found = record;
  }
  return found;
}

function workerLine(worker: TeamWorker): string {
  return [ROLE_LABELS[worker.role], TIER_LABELS[worker.tier], workerModelLabel(worker)].join(' · ');
}

/** The first lines of a brief, without blank ones, bounded; `…` marks a cut. */
function firstLines(text: string): string {
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
  let shown = lines.slice(0, BRIEF_LINES).join('\n');
  let cut = lines.length > BRIEF_LINES;
  if (shown.length > BRIEF_CHARS - 1) {
    shown = shown.slice(0, BRIEF_CHARS - 1);
    cut = true;
  }
  return cut ? `${shown}…` : shown;
}

/** What a record says the call was about, as far as the chat's own team still has it. */
function subjectOf(record: ToolCallRecord | undefined, membership: TeamMembership) {
  const { agent } = membership;
  const worker =
    record?.workerId != null
      ? agent.workers.find((candidate) => candidate.id === record.workerId)
      : undefined;
  const planItem =
    record?.planItemId != null
      ? agent.plan.find((candidate) => candidate.id === record.planItemId)
      : undefined;
  // A card in a worker's own chat has no other worker to open.
  const actions: Action[] | undefined =
    worker && worker.id !== membership.worker?.id
      ? [{ id: cardActionId.openWorker(worker.id), label: 'Open worker' }]
      : undefined;
  return { worker, planItem, actions };
}

function failedCard(
  item: ToolItem,
  tool: string,
  record: ToolCallRecord | undefined,
  membership: TeamMembership
): TranscriptItem {
  const what = ACTIVITIES[tool] ?? 'An emdash tool call';
  if (!record) {
    // emdash has no answer on record: the call was denied, cancelled or never got through.
    return {
      kind: 'event-card',
      id: item.id,
      tone: 'danger',
      icon: 'issue',
      title: `${what} did not run`,
    };
  }
  const activity = `${what} failed`;
  const { worker, planItem, actions } = subjectOf(record, membership);
  const name = worker?.title ?? planItem?.title ?? record.label;
  return {
    kind: 'event-card',
    id: item.id,
    tone: 'danger',
    icon: 'issue',
    title: name ? `${activity}: ${name}` : activity,
    ...(record.errorCode ? { subtitle: record.errorCode } : {}),
    body: record.ok
      ? // The agent stopped waiting (a timeout, a cancel) before emdash had finished.
        'The agent was told this call failed, but emdash completed it afterwards.'
      : record.errorMessage || 'emdash refused this call.',
    ...(actions ? { actions } : {}),
  };
}

function planCard(
  item: ToolItem,
  tool: 'plan_set' | 'plan_update',
  record: ToolCallRecord | undefined,
  membership: TeamMembership
): TranscriptItem {
  const { agent } = membership;
  const base = DONE_CARDS[tool];
  const now = agent.plan.length > 0 ? `Now ${planProgressLabel(planProgress(agent.plan))}` : null;
  const parts: string[] = [];
  let title = base.title;
  if (record && tool === 'plan_update') {
    const name = subjectOf(record, membership).planItem?.title ?? record.label;
    if (name) title = `Task updated: ${name}`;
    if (record.planStatus) parts.push(`Set to ${PLAN_STATUS_LABELS[record.planStatus]}`);
  }
  if (record && tool === 'plan_set' && record.itemCount !== null) {
    parts.push(countNoun(record.itemCount, 'item'));
  }
  if (now) parts.push(now);
  return {
    kind: 'event-card',
    id: item.id,
    ...base,
    title,
    ...(parts.length > 0 ? { subtitle: parts.join(' · ') } : {}),
    actions: [{ id: cardActionId.openPlan(agent.id), label: 'Open tasks' }],
  };
}

function workerCard(
  item: ToolItem,
  tool: Exclude<CardTool, 'plan_set' | 'plan_update'>,
  record: ToolCallRecord | undefined,
  membership: TeamMembership
): TranscriptItem {
  const { agent } = membership;
  const base = DONE_CARDS[tool];
  const { worker, planItem, actions } = subjectOf(record, membership);
  const name = worker?.title ?? record?.label;
  const subtitle = worker
    ? [workerLine(worker), ...(planItem ? [`Task: ${planItem.title}`] : [])].join(' · ')
    : undefined;
  const body = worker && tool === 'spawn_worker' ? firstLines(worker.brief) : '';
  return {
    kind: 'event-card',
    id: item.id,
    ...base,
    title: name ? `${base.title}: ${name}` : base.title,
    ...(subtitle ? { subtitle } : {}),
    ...(body ? { body } : {}),
    actions: actions ?? [{ id: cardActionId.openTeam(agent.id), label: 'Open tasks' }],
  };
}

/**
 * What to draw for a call of the emdash tool `tool` in the chat `chat` of the team
 * `membership`; null leaves the ordinary tool row. `item` is known to be that call (see
 * `emdashToolOf`). Every string of a card goes into a plain-text field.
 */
export function emdashToolItem(
  item: ToolItem,
  tool: string,
  membership: TeamMembership,
  chat: Pick<ChatItemMapperContext, 'conversationId' | 'turnOutcome'>
): TranscriptItem | null {
  if (item.status === 'running') return null;
  const record = recordOf(item, tool, membership, chat.conversationId);

  // What emdash answered is the truth, whatever the row's status says.
  if (item.status === 'error' || record?.ok === false) {
    return failedCard(item, tool, record, membership);
  }
  // "Done" without a record, in a turn that did not end normally: the runtime closes every
  // running call when it commits a turn, so this one may never have completed.
  if (!record && chat.turnOutcome !== undefined && chat.turnOutcome !== 'done') return null;

  if (isCardTool(tool)) {
    return tool === 'plan_set' || tool === 'plan_update'
      ? planCard(item, tool, record, membership)
      : workerCard(item, tool, record, membership);
  }

  if (isReadOnlyTool(tool)) {
    const summary = READ_ONLY_SUMMARIES[tool];
    if (item.kind === 'mcp-tool-call') {
      return item.inputSummary === undefined ? { ...item, inputSummary: summary } : null;
    }
    // chat-ui draws this kind of row as `name` followed by `toolKind`, and ignores
    // `inputSummary`; both carry the summary so the row reads "emdash · Read the tasks".
    return {
      ...item,
      name: EMDASH_SERVER,
      toolKind: item.inputSummary ?? summary,
      inputSummary: item.inputSummary ?? summary,
    };
  }

  return null;
}
