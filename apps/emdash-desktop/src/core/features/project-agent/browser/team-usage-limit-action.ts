import { toast } from '@emdash/ui/react/primitives';
import {
  waitForConversation,
  type UsageLimitActionProvider,
} from '@core/features/conversations/api/browser/provider-switch';
import { getProjectAgentClient } from '../api/browser/client';
import { teamDirectory } from '../api/browser/team-directory';

const AT_WORK = new Set(['running', 'awaiting-input']);

/**
 * On a Project Agent chat that hit its usage limit, offers moving the Project Agent and its
 * workers still at work to the other provider in one go.
 */
export const teamUsageLimitAction: UsageLimitActionProvider = (target) => {
  const membership = teamDirectory.membership(target);
  if (!membership || membership.worker) return null;
  const { agent } = membership;
  const workers = agent.workers.filter(
    (worker) => AT_WORK.has(worker.status) && worker.provider !== target.toProvider
  );
  if (workers.length === 0) return null;
  return {
    label: `Move the team (${workers.length + 1} chats)`,
    async run() {
      const client = await getProjectAgentClient();
      const result = await client.switchTeamProvider({
        projectAgentId: agent.id,
        provider: target.toProvider,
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
