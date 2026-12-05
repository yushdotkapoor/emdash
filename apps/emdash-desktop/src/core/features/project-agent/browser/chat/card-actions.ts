import type { ChatEventActionHandler } from '@core/features/conversations/api/browser/chat-item-mappers';
import type { ChatTeamData, TeamAgent, TeamWorker } from './team-data';

/**
 * The buttons on this slice's chat cards. A button's id names what to open and the id of
 * the worker or Project Agent, because the click handler is told nothing else about the card.
 */

const PREFIX = 'project-agent';

export type CardAction =
  | { type: 'open-worker'; workerId: string }
  | { type: 'open-team'; agentId: string }
  | { type: 'open-plan'; agentId: string }
  | { type: 'open-agent'; agentId: string };

const TYPES: ReadonlySet<string> = new Set(['open-worker', 'open-team', 'open-plan', 'open-agent']);

export const cardActionId = {
  openWorker: (workerId: string) => `${PREFIX}:open-worker:${workerId}`,
  openTeam: (agentId: string) => `${PREFIX}:open-team:${agentId}`,
  openPlan: (agentId: string) => `${PREFIX}:open-plan:${agentId}`,
  openAgent: (agentId: string) => `${PREFIX}:open-agent:${agentId}`,
};

/** Reads a button id; null when it is not one of this slice's. */
export function parseCardAction(actionId: string): CardAction | null {
  const [prefix, type, ...rest] = actionId.split(':');
  const id = rest.join(':');
  if (prefix !== PREFIX || type === undefined || !TYPES.has(type) || id === '') return null;
  if (type === 'open-worker') return { type, workerId: id };
  return { type: type as Exclude<CardAction['type'], 'open-worker'>, agentId: id };
}

/** What a click does, once its target is found in the team. */
export type CardActionEffects = {
  openWorker(worker: TeamWorker): void;
  openAgent(agent: TeamAgent): void;
  openTeam(agent: TeamAgent, section?: 'plan'): void;
};

/**
 * Runs this slice's card buttons. The id in a button is only looked up: it must name a
 * worker or Project Agent of the project the chat's own team is in, as the team says now.
 * A click from a chat that belongs to no team, or on a target that no longer exists, does
 * nothing, and still counts as handled so nobody else acts on it.
 */
export function createCardActionHandler(
  data: Pick<ChatTeamData, 'agents'> & {
    /** The team of a chat, wherever the chat is. */
    membershipOf(conversationId: string): { agent: TeamAgent } | undefined;
  },
  effects: CardActionEffects
): ChatEventActionHandler {
  return ({ actionId, conversationId }) => {
    const action = parseCardAction(actionId);
    if (!action) return false;
    const home = data.membershipOf(conversationId);
    if (!home) return true;
    const agents = data.agents(home.agent.projectId);
    if (action.type === 'open-worker') {
      for (const agent of agents) {
        const worker = agent.workers.find((candidate) => candidate.id === action.workerId);
        if (worker) {
          effects.openWorker(worker);
          break;
        }
      }
      return true;
    }
    const agent = agents.find((candidate) => candidate.id === action.agentId);
    if (!agent) return true;
    if (action.type === 'open-agent') effects.openAgent(agent);
    else effects.openTeam(agent, action.type === 'open-plan' ? 'plan' : undefined);
    return true;
  };
}
