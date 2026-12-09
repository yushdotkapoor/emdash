import type {
  ChatItemExpander,
  ChatItemMapper,
  ChatTailProvider,
} from '@core/features/conversations/api/browser/chat-item-mappers';
import { parseEnvelope } from '@core/primitives/project-agent/api/event-envelope';
import { digestItems, envelopeItem, inboxItems } from './event-cards';
import type { ChatMapperOptions, ChatTeamData } from './team-data';
import { emdashToolItem, emdashToolOf } from './tool-cards';

const ENVELOPE_START = '[emdash-event ';

/**
 * The Project Agent slice's chat mapper. In a chat that belongs to a team (a Project Agent's
 * own chat or a worker's) it draws the prompts emdash sent as event cards and the calls to
 * emdash's tools as cards or summarised rows. Any other chat is left exactly as it is, even
 * when a message in it starts with an envelope; so is every message the user wrote.
 *
 * Reading the team is a map lookup, so a chat outside every team costs one lookup per item.
 * With the "Project Agents" setting off nothing is mapped and no team is read or watched.
 *
 * A team chat can be opened before its team has loaded. Until then a prompt emdash sent is
 * held as a neutral card instead of flashing as a raw labelled bubble, but only in a chat
 * the app already knows to sit in a Project Agent's or a worker's task; any other chat is
 * left alone until the team says otherwise.
 */
export function createProjectAgentChatItemMapper(
  data: ChatTeamData,
  options: ChatMapperOptions = {}
): ChatItemMapper {
  const enabled = options.enabled ?? (() => true);
  return (item, ctx) => {
    if (!enabled()) return null;
    const membership = data.membership(ctx);
    if (!membership) {
      if (
        item.kind === 'message' &&
        item.role === 'user' &&
        item.text.startsWith(ENVELOPE_START) &&
        data.loaded?.(ctx.projectId) === false &&
        options.isTeamTask?.(ctx) === true &&
        parseEnvelope(item.text)
      ) {
        return {
          kind: 'event-card',
          id: item.id,
          tone: 'neutral',
          title: 'emdash',
          subtitle: 'Loading…',
        };
      }
      return null;
    }

    if (item.kind === 'message') {
      if (item.role !== 'user' || !item.text.startsWith(ENVELOPE_START)) return null;
      const parsed = parseEnvelope(item.text);
      if (!parsed) return null;
      return envelopeItem(item, parsed.event, parsed.body, membership, data);
    }

    if (item.kind === 'mcp-tool-call' || item.kind === 'unknown-tool-call') {
      const tool = emdashToolOf(item);
      return tool ? emdashToolItem(item, tool, membership, ctx) : null;
    }

    return null;
  };
}

/**
 * What a Project Agent's own chat shows at the end of its running turn: the events waiting
 * in its inbox, so a report or a message is on screen when it arrives and not only once the
 * agent gets to it. A worker's chat and any chat outside a team get nothing.
 */
export function createProjectAgentChatTail(
  data: ChatTeamData,
  options: ChatMapperOptions = {}
): ChatTailProvider {
  const enabled = options.enabled ?? (() => true);
  return (ctx) => {
    if (!enabled()) return [];
    const membership = data.membership(ctx);
    if (!membership || membership.worker) return [];
    const waiting = membership.agent.inbox;
    return waiting.length > 0 ? inboxItems(waiting, membership, data) : [];
  };
}

const DIGEST_START = '[emdash-event kind=digest ';

/**
 * Draws a digest (several events emdash handed a Project Agent in one prompt) as one card
 * per event. Anything else, and a digest that carries nothing, is left to the mapper.
 */
export function createProjectAgentDigestExpander(
  data: ChatTeamData,
  options: ChatMapperOptions = {}
): ChatItemExpander {
  const enabled = options.enabled ?? (() => true);
  return (item, ctx) => {
    if (item.kind !== 'message' || item.role !== 'user') return null;
    if (!item.text.startsWith(DIGEST_START) || !enabled()) return null;
    const membership = data.membership(ctx);
    if (!membership) return null;
    const parsed = parseEnvelope(item.text);
    if (!parsed || parsed.event.kind !== 'digest') return null;
    const cards = digestItems(item, parsed.event.id, parsed.body, membership, data);
    return cards.length > 0 ? cards : null;
  };
}
