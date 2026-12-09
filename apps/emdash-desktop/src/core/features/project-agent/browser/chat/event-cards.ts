import type { ChatEventCard, TranscriptItem } from '@emdash/chat-ui';
import {
  EMDASH_EVENT_KINDS,
  parseDigest,
  type EmdashEvent,
} from '@core/primitives/project-agent/api/event-envelope';
import type { Finding, FindingOutcome, InboxEvent } from '@core/primitives/project-agent/api/types';
import {
  OUTCOME_LABELS,
  ROLE_LABELS,
  TIER_LABELS,
  workerModelLabel,
} from '../../api/browser/worker-display';
import { cardActionId } from './card-actions';
import { failureReason, findFence, noticeText, parseFindingNotice } from './prompt-text';
import type { ChatTeamData, TeamAgent, TeamMembership, TeamWorker } from './team-data';

/**
 * How a prompt emdash sent (one that starts with an event envelope) is drawn in a team chat.
 *
 * The envelope only names ids. What a card says comes from the team and the stored findings
 * when those ids resolve there, and from the prompt's own text otherwise. Every string ends
 * up in a plain-text field of the card. The card keeps the id of the message it replaces, so
 * it stays the same row when its data arrives later.
 */

type TranscriptMessage = Extract<TranscriptItem, { kind: 'message' }>;
type Card = Omit<ChatEventCard, 'kind' | 'id'>;
type Action = NonNullable<ChatEventCard['actions']>[number];
type Detail = NonNullable<ChatEventCard['details']>[number];

const OUTCOME_TONES: Record<FindingOutcome, ChatEventCard['tone']> = {
  done: 'success',
  blocked: 'warning',
  'needs-decision': 'warning',
  failed: 'danger',
};

function workerLine(worker: TeamWorker): string {
  return [ROLE_LABELS[worker.role], TIER_LABELS[worker.tier], workerModelLabel(worker)].join(' · ');
}

function openWorker(worker: TeamWorker | undefined, label = 'Open worker'): Action[] | undefined {
  return worker ? [{ id: cardActionId.openWorker(worker.id), label }] : undefined;
}

/**
 * What a `team-change` notice is about, in plain words. emdash sends it after a restart or
 * a reconnect, listing the workers that are no longer running; anything else is just a change.
 */
function teamChangeTitle(text: string): string {
  return text.includes('no longer running') ? 'Workers stopped' : 'Workers changed';
}

function openTeam(agent: TeamAgent): Action[] {
  return [{ id: cardActionId.openTeam(agent.id), label: 'Open tasks' }];
}

/** Leaves out the optional fields that have nothing in them. */
function card(input: {
  tone: ChatEventCard['tone'];
  icon?: ChatEventCard['icon'];
  title: string;
  subtitle?: string | undefined;
  body?: string | undefined;
  details?: Detail[] | undefined;
  actions?: Action[] | undefined;
}): Card {
  return {
    tone: input.tone,
    ...(input.icon ? { icon: input.icon } : {}),
    title: input.title,
    ...(input.subtitle ? { subtitle: input.subtitle } : {}),
    ...(input.body ? { body: input.body } : {}),
    ...(input.details?.length ? { details: input.details } : {}),
    ...(input.actions?.length ? { actions: input.actions } : {}),
  };
}

function findingDetails(finding: Finding): Detail[] {
  const details: Detail[] = [];
  if (finding.evidence.length > 0) {
    details.push({
      label: 'Evidence',
      text: finding.evidence.map((item) => `- ${item.claim} (source: ${item.source})`).join('\n'),
    });
  }
  if (finding.openQuestions.length > 0) {
    details.push({
      label: 'Open questions',
      text: finding.openQuestions.map((question) => `- ${question}`).join('\n'),
    });
  }
  const { branch, commits, files } = finding.artifacts;
  const artifacts: string[] = [];
  if (branch) artifacts.push(`branch: ${branch}`);
  if (commits?.length) artifacts.push(`commits: ${commits.join(', ')}`);
  if (files?.length) artifacts.push(`files: ${files.join(', ')}`);
  if (artifacts.length > 0) details.push({ label: 'Artifacts', text: artifacts.join('\n') });
  return details;
}

const CAPTURED_DETAIL: Detail = {
  label: 'Unverified',
  text: 'The worker ended its turn without reporting. This is its last message, captured by emdash.',
};

function workerReport(
  event: EmdashEvent,
  body: string,
  worker: TeamWorker | undefined,
  data: ChatTeamData
): Card {
  const stored =
    worker && event.findingId !== undefined
      ? data.findings(worker)?.find((finding) => finding.id === event.findingId)
      : undefined;
  const title = worker ? `Worker reported: ${worker.title}` : 'Worker reported';
  const subtitle = (outcome: FindingOutcome | undefined) =>
    [outcome ? OUTCOME_LABELS[outcome] : undefined, worker ? workerLine(worker) : undefined]
      .filter((part) => part !== undefined)
      .join(' · ');

  if (stored) {
    return card({
      tone: OUTCOME_TONES[stored.outcome],
      icon: 'report',
      title,
      subtitle: subtitle(stored.outcome),
      body: stored.summary,
      details: [
        ...(stored.source === 'captured' ? [CAPTURED_DETAIL] : []),
        ...findingDetails(stored),
      ],
      actions: openWorker(worker),
    });
  }

  // The finding is not loaded, or is not one of this team's: read the prompt itself.
  const fence = findFence(body);
  const notice = parseFindingNotice(fence?.kind === 'Worker report from' ? fence.inner : body);
  const details: Detail[] = [];
  if (notice.captured) details.push(CAPTURED_DETAIL);
  if (notice.evidence) details.push({ label: 'Evidence', text: notice.evidence });
  if (notice.openQuestions) details.push({ label: 'Open questions', text: notice.openQuestions });
  if (notice.artifacts) details.push({ label: 'Artifacts', text: notice.artifacts });
  return card({
    tone: notice.outcome ? OUTCOME_TONES[notice.outcome] : 'info',
    icon: 'report',
    title,
    subtitle: subtitle(notice.outcome),
    body: notice.summary,
    details,
    actions: openWorker(worker),
  });
}

function agentMessage(
  event: EmdashEvent,
  body: string,
  membership: TeamMembership,
  data: ChatTeamData
): Card {
  const fence = findFence(body);
  const text = fence?.kind === 'Message from' ? fence.inner : noticeText(body);
  const senderId = event.fromAgentId;
  const worker = membership.agent.workers.find((candidate) => candidate.id === senderId);
  if (worker) {
    return card({
      tone: 'info',
      icon: 'message',
      title: `Message from ${worker.title}`,
      subtitle: ROLE_LABELS[worker.role],
      body: text,
      actions: openWorker(worker, 'Open sender'),
    });
  }
  const agent = data
    .agents(membership.agent.projectId)
    .find((candidate) => candidate.id === senderId);
  if (agent) {
    return card({
      tone: 'info',
      icon: 'message',
      title: `Message from ${agent.name}`,
      subtitle: 'Project Agent',
      body: text,
      actions: [{ id: cardActionId.openAgent(agent.id), label: 'Open sender' }],
    });
  }
  return card({
    tone: 'info',
    icon: 'message',
    title: fence?.from ? `Message from ${fence.from}` : 'Message from another agent',
    body: text,
  });
}

/** The first prompt of a Project Agent's own chat, as emdash writes it. */
const MANAGER_FIRST_PROMPT =
  /^You are the Project Agent ".*"\. Acknowledge briefly and wait for the goal\.$/;

function brief(
  item: TranscriptMessage,
  body: string,
  membership: TeamMembership
): TranscriptItem | Card {
  const { agent, worker } = membership;
  if (worker) {
    return card({
      tone: 'info',
      icon: 'worker',
      title: `Brief from ${agent.name}`,
      subtitle: workerLine(worker),
      body: worker.brief,
      details:
        worker.rules.length > 0
          ? [
              {
                label: 'Rules handed over',
                text: worker.rules.map((rule) => `${rule.title}\n${rule.body}`).join('\n\n'),
              },
            ]
          : undefined,
    });
  }
  const text = body.trim();
  if (text === '' || MANAGER_FIRST_PROMPT.test(text)) {
    return card({
      tone: 'neutral',
      title: 'Project Agent started',
      body: `emdash gave ${agent.name} its instructions.`,
    });
  }
  // The user's own first message: theirs to see as they wrote it, without the label.
  return { ...item, text: body };
}

/**
 * What to draw for the user-role message `item`, whose text parsed as the envelope `event`
 * followed by `body`, in a chat of the team `membership`.
 */
export function envelopeItem(
  item: TranscriptMessage,
  event: EmdashEvent,
  body: string,
  membership: TeamMembership,
  data: ChatTeamData
): TranscriptItem {
  const { agent } = membership;
  const worker =
    event.workerId !== undefined
      ? agent.workers.find((candidate) => candidate.id === event.workerId)
      : undefined;
  // A card in a worker's own chat has no other worker to open.
  const otherWorker = worker && worker.id !== membership.worker?.id ? worker : undefined;

  const drawn = ((): TranscriptItem | Card => {
    switch (event.kind) {
      case 'worker-report':
        return workerReport(event, body, worker, data);
      case 'worker-failed':
        return card({
          tone: 'danger',
          icon: 'issue',
          title: worker ? `Worker failed: ${worker.title}` : 'Worker failed',
          subtitle: worker ? workerLine(worker) : undefined,
          // The reason this very notice gave. The worker's current reason may be from a
          // later failure, so it only stands in when the notice names none.
          body:
            (worker ? failureReason(body) : undefined) ??
            (worker?.status === 'failed' && worker.statusReason
              ? worker.statusReason
              : noticeText(body)),
          actions: openWorker(otherWorker),
        });
      case 'delivery-problem':
        return card({
          tone: 'danger',
          icon: 'issue',
          title: 'Not delivered',
          body: noticeText(body),
          actions: openWorker(otherWorker),
        });
      case 'worker-stopped':
        return card({
          tone: 'warning',
          icon: 'worker',
          title: worker
            ? `Worker stopped: ${worker.title}`
            : event.workerId !== undefined
              ? 'Worker stopped'
              : 'Workers stopped',
          body: noticeText(body),
          actions: openTeam(agent),
        });
      case 'team-change':
        return card({
          tone: 'warning',
          icon: 'worker',
          title: teamChangeTitle(noticeText(body)),
          body: noticeText(body),
          actions: openTeam(agent),
        });
      case 'agent-message':
        return agentMessage(event, body, membership, data);
      case 'reminder':
        return card({ tone: 'neutral', title: 'Reminder from emdash', body: noticeText(body) });
      case 'notice':
        return card({
          tone: 'neutral',
          title: 'Notice from emdash',
          body: noticeText(body),
          actions: openWorker(otherWorker),
        });
      case 'brief':
        return brief(item, body, membership);
      case 'digest':
        // A digest is drawn as its events (see `digestItems`); this is one that holds none.
        return card({ tone: 'neutral', title: 'Updates from emdash', body: noticeText(body) });
    }
  })();

  return 'kind' in drawn ? drawn : { kind: 'event-card', id: item.id, ...drawn };
}

/**
 * The cards of a digest: one per event it carries, in order, each with an id made from the
 * message's so the rows stay the same when data arrives later. Empty when it carries none.
 */
export function digestItems(
  item: TranscriptMessage,
  digestId: string,
  body: string,
  membership: TeamMembership,
  data: ChatTeamData
): TranscriptItem[] {
  return parseDigest(digestId, body).map((section, index) =>
    envelopeItem(
      { ...item, id: `${item.id}:${index + 1}` },
      section.event,
      section.body,
      membership,
      data
    )
  );
}

/** How a card says that the agent has not been handed its event yet. */
export const NOT_READ = 'Not read yet';

const EVENT_KINDS: ReadonlySet<string> = new Set(EMDASH_EVENT_KINDS);

/**
 * The cards of what is waiting in a Project Agent's inbox, for the end of its running turn:
 * the same cards the events get once the agent has read them, marked as not read yet.
 */
export function inboxItems(
  events: readonly InboxEvent[],
  membership: TeamMembership,
  data: ChatTeamData
): TranscriptItem[] {
  return events.map((entry) => {
    const { body, createdAt: _createdAt, kind, ...references } = entry;
    const event: EmdashEvent = {
      ...references,
      kind: EVENT_KINDS.has(kind) && kind !== 'digest' ? (kind as EmdashEvent['kind']) : 'notice',
    };
    const item: TranscriptMessage = {
      kind: 'message',
      id: `inbox:${entry.id}`,
      seq: 0,
      role: 'user',
      text: body,
    };
    const drawn = envelopeItem(item, event, body, membership, data);
    if (drawn.kind !== 'event-card') {
      return {
        kind: 'event-card',
        id: item.id,
        tone: 'neutral',
        title: 'Update from emdash',
        subtitle: NOT_READ,
        body: noticeText(body),
        ephemeral: true,
      };
    }
    return {
      ...drawn,
      subtitle: drawn.subtitle ? `${NOT_READ} · ${drawn.subtitle}` : NOT_READ,
      ephemeral: true,
    };
  });
}
