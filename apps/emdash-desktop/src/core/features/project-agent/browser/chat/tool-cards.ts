import type { ChatEventCard, ToolNode, TranscriptItem } from '@emdash/chat-ui';
import { planProgress, planProgressLabel } from '../../api/browser/plan-display';
import { cardActionId } from './card-actions';
import type { TeamMembership } from './team-data';

/**
 * How calls to emdash's own tools (the agent channel) are drawn in a team chat.
 *
 * A transcript tool item carries the tool's name and status and nothing of its input or
 * result, and nothing links it to the worker or plan item the call was about. So these cards
 * say what happened and open the team; they cannot name the worker.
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
  get_plan: 'Read the plan',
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
  escalate_worker: 'Changing a worker’s model tier',
  request_review: 'Requesting a review',
  plan_set: 'Updating the plan',
  plan_update: 'Updating the plan',
  get_plan: 'Reading the plan',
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

const PREFIXED = `mcp__${EMDASH_SERVER}__`;

function fromPrefixedName(name: string): string | null {
  if (!name.startsWith(PREFIXED)) return null;
  const tool = name.slice(PREFIXED.length);
  return EMDASH_TOOL_NAMES.has(tool) ? tool : null;
}

/**
 * The emdash tool a transcript item is a call of, or null. Matched exactly: the server is
 * named `emdash` and the tool is one the channel has. A provider reports an MCP call either
 * with server and tool apart or as one name `mcp__<server>__<tool>`; in that form the whole
 * name must be `mcp__emdash__` plus a known tool, so `mcp__fake__emdash__x` never matches.
 */
export function emdashToolOf(item: TranscriptItem): string | null {
  if (item.kind === 'mcp-tool-call') {
    if (item.server === undefined) return fromPrefixedName(item.tool);
    return item.server === EMDASH_SERVER && EMDASH_TOOL_NAMES.has(item.tool) ? item.tool : null;
  }
  if (item.kind === 'unknown-tool-call') return fromPrefixedName(item.name);
  return null;
}

type CardTool = (typeof EMDASH_CARD_TOOLS)[number];

const DONE_CARDS: Record<CardTool, Pick<ChatEventCard, 'tone' | 'icon' | 'title'>> = {
  spawn_worker: { tone: 'info', icon: 'worker', title: 'Worker created' },
  stop_worker: { tone: 'warning', icon: 'worker', title: 'Worker stopped' },
  escalate_worker: {
    tone: 'neutral',
    icon: 'worker',
    title: 'Worker moved to another model tier',
  },
  request_review: { tone: 'neutral', icon: 'report', title: 'Review requested' },
  plan_set: { tone: 'info', icon: 'plan', title: 'Plan updated' },
  plan_update: { tone: 'info', icon: 'plan', title: 'Plan updated' },
};

function isCardTool(tool: string): tool is CardTool {
  return (EMDASH_CARD_TOOLS as readonly string[]).includes(tool);
}

function isReadOnlyTool(tool: string): tool is keyof typeof READ_ONLY_SUMMARIES {
  return Object.hasOwn(READ_ONLY_SUMMARIES, tool);
}

/**
 * What to draw for a call of the emdash tool `tool`; null leaves the ordinary tool row.
 * `item` is known to be that call (see `emdashToolOf`).
 */
export function emdashToolItem(
  item: Extract<ToolNode, { kind: 'mcp-tool-call' | 'unknown-tool-call' }>,
  tool: string,
  membership: TeamMembership
): TranscriptItem | null {
  if (item.status === 'running') return null;
  const { agent } = membership;

  if (item.status === 'error') {
    return {
      kind: 'event-card',
      id: item.id,
      tone: 'danger',
      icon: 'issue',
      title: `${ACTIVITIES[tool] ?? 'An emdash tool call'} failed`,
      body: 'emdash did not complete this call. The agent was told why.',
    };
  }

  if (isCardTool(tool)) {
    const base = DONE_CARDS[tool];
    if (tool === 'plan_set' || tool === 'plan_update') {
      const progress = planProgress(agent.plan);
      return {
        kind: 'event-card',
        id: item.id,
        ...base,
        ...(agent.plan.length > 0 ? { subtitle: `Now ${planProgressLabel(progress)}` } : {}),
        actions: [{ id: cardActionId.openPlan(agent.id), label: 'Open plan' }],
      };
    }
    return {
      kind: 'event-card',
      id: item.id,
      ...base,
      actions: [{ id: cardActionId.openTeam(agent.id), label: 'Open team' }],
    };
  }

  if (isReadOnlyTool(tool)) {
    const summary = READ_ONLY_SUMMARIES[tool];
    if (item.kind === 'mcp-tool-call') {
      return item.inputSummary === undefined ? { ...item, inputSummary: summary } : null;
    }
    // chat-ui draws this kind of row as `name` followed by `toolKind`, and ignores
    // `inputSummary`; both carry the summary so the row reads "emdash · Read the plan".
    return {
      ...item,
      name: EMDASH_SERVER,
      toolKind: item.inputSummary ?? summary,
      inputSummary: item.inputSummary ?? summary,
    };
  }

  return null;
}
