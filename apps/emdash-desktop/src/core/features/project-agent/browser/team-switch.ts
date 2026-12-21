import { toast } from '@emdash/ui/react/primitives';
import {
  switchTarget,
  waitForConversation,
  type TeamSwitchProvider,
} from '@core/features/conversations/api/browser/provider-switch';
import { getProjectAgentClient } from '../api/browser/client';
import { teamDirectory } from '../api/browser/team-directory';

const AT_WORK = new Set(['running', 'awaiting-input']);

/**
 * When a Project Agent's chat moves to another provider, offers taking its workers still at
 * work along. Each worker keeps its tier's model on the new provider.
 */
export const projectAgentTeamSwitch: TeamSwitchProvider = (target) => {
  const membership = teamDirectory.membership(target);
  if (!membership || membership.worker) return null;
  const { agent } = membership;
  const count = agent.workers.filter(
    (worker) =>
      AT_WORK.has(worker.status) && switchTarget(worker.provider)?.provider === target.toProvider
  ).length;
  if (count === 0) return null;
  return {
    count,
    async run(model) {
      const client = await getProjectAgentClient();
      const result = await client.switchTeamProvider({
        projectAgentId: agent.id,
        provider: target.toProvider,
        ...(model ? { model } : {}),
      });
      if (!result.success) {
        toast.error('The team could not be moved', { description: result.error.message });
        return null;
      }
      if (result.data.failures.length > 0) {
        toast.warning('Some chats did not move', {
          description: result.data.failures.join('\n'),
        });
      }
      if (result.data.conversationId === null) return null;
      await waitForConversation(target.taskId, result.data.conversationId);
      return result.data.conversationId;
    },
  };
};
