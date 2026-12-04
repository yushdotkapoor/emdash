import type {
  ChatBanner,
  ChatBannerTarget,
} from '@core/features/conversations/api/browser/chat-banners';
import { useProjectAgentTeam } from '../api/browser/use-project-agent-team';
import { useProjectAgentsEnabled } from '../api/browser/use-project-agents-enabled';
import {
  countNoun,
  ROLE_LABELS,
  TIER_LABELS,
  workerModelLabel,
} from '../api/browser/worker-display';
import { RuleSnapshots } from './rule-snapshots';

/**
 * The strip above a worker's chat: whose worker this is, in what role, on which tier and
 * model, and under which rules (spec 5.14). Renders nothing for any other conversation.
 */
export function WorkerBanner({ projectId, conversationId }: ChatBannerTarget) {
  const enabled = useProjectAgentsEnabled();
  const team = useProjectAgentTeam(projectId, { enabled });
  if (!team) return null;
  for (const agent of team.agents) {
    const worker = agent.workers.find((candidate) => candidate.conversationId === conversationId);
    if (!worker) continue;
    const line = [
      agent.name,
      ROLE_LABELS[worker.role],
      `${TIER_LABELS[worker.tier]} (${workerModelLabel(worker)})`,
      countNoun(worker.rules.length, 'rule'),
    ].join(' · ');
    return (
      <div
        role="status"
        aria-label={`Worker of ${agent.name}`}
        className="flex shrink-0 flex-col gap-1 border-b border-border px-3 py-1.5"
      >
        <span data-banner-line className="truncate text-xs text-foreground-muted">
          {line}
        </span>
        {worker.rules.length > 0 ? <RuleSnapshots rules={worker.rules} /> : null}
      </div>
    );
  }
  return null;
}

export const workerChatBanner: ChatBanner = {
  id: 'project-agent.worker',
  Component: WorkerBanner,
};
