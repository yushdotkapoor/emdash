import type { ChatItemMapper } from '@core/features/conversations/api/browser/chat-item-mappers';
import { parseEnvelope } from '@core/primitives/project-agent/api/event-envelope';
import { envelopeItem } from './event-cards';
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
          subtitle: 'Loading the team…',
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
