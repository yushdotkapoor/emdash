import type { Finding } from '@core/primitives/project-agent/api/types';
import type { TeamView } from '../../api/contract';

export type TeamAgent = TeamView['agents'][number];
export type TeamWorker = TeamAgent['workers'][number];

/** The team a chat belongs to: its Project Agent and, in a worker's chat, that worker. */
export type TeamMembership = { agent: TeamAgent; worker?: TeamWorker };

/**
 * The trusted state the chat cards are drawn from. Every read is synchronous and cheap, as
 * it happens for each transcript item; data that is not there yet is `undefined` and the
 * source says so later through its own change signal.
 */
export type ChatTeamData = {
  /** The team of a chat, or undefined for a chat that belongs to none. */
  membership(chat: { conversationId: string; projectId: string }): TeamMembership | undefined;
  /** The project's Project Agents, as far as known. */
  agents(projectId: string): readonly TeamAgent[];
  /** A worker's stored findings; undefined while they are not loaded. */
  findings(worker: TeamWorker): readonly Finding[] | undefined;
};
