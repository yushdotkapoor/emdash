import type { ChatItemMapper } from '@core/features/conversations/api/browser/chat-item-mappers';
import { parseEnvelope } from '@core/primitives/project-agent/api/event-envelope';
import { envelopeItem } from './event-cards';
import type { ChatTeamData } from './team-data';
import { emdashToolItem, emdashToolOf } from './tool-cards';

const ENVELOPE_START = '[emdash-event ';

/**
 * The Project Agent slice's chat mapper. In a chat that belongs to a team (a Project Agent's
 * own chat or a worker's) it draws the prompts emdash sent as event cards and the calls to
 * emdash's tools as cards or summarised rows. Any other chat is left exactly as it is, even
 * when a message in it starts with an envelope; so is every message the user wrote.
 *
 * Reading the team is a map lookup, so a chat outside every team costs one lookup per item.
 */
export function createProjectAgentChatItemMapper(data: ChatTeamData): ChatItemMapper {
  return (item, ctx) => {
    const membership = data.membership(ctx);
    if (!membership) return null;

    if (item.kind === 'message') {
      if (item.role !== 'user' || !item.text.startsWith(ENVELOPE_START)) return null;
      const parsed = parseEnvelope(item.text);
      if (!parsed) return null;
      return envelopeItem(item, parsed.event, parsed.body, membership, data);
    }

    if (item.kind === 'mcp-tool-call' || item.kind === 'unknown-tool-call') {
      const tool = emdashToolOf(item);
      return tool ? emdashToolItem(item, tool, membership, ctx.conversationId) : null;
    }

    return null;
  };
}
