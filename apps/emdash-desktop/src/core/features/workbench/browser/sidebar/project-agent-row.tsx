import { AgentStatus } from '@emdash/ui/react/components';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { observer } from 'mobx-react-lite';
import type { ReactNode } from 'react';
import { projectAgentCollapseStore } from '@core/features/project-agent/api/browser/collapse-store';
import { isChatUnread } from '@core/features/project-agent/api/browser/open-worker-chat';
import {
  planProgress,
  planProgressLabel,
} from '@core/features/project-agent/api/browser/plan-display';
import { projectAgentRemovalNote } from '@core/features/project-agent/api/browser/worker-display';
import type { SidebarTeamAgent } from './use-agent-sidebar-rows';

/** What a task row needs to render as a Project Agent row. Absent for ordinary tasks. */
export type SidebarProjectAgent = SidebarTeamAgent;

/** The collapse chevron that leads a Project Agent row. */
export const ProjectAgentChevron = observer(function ProjectAgentChevron({
  agent,
}: {
  agent: SidebarProjectAgent;
}) {
  const collapsed = projectAgentCollapseStore.isCollapsed(agent.id);
  const Icon = collapsed ? ChevronRight : ChevronDown;
  return (
    <button
      type="button"
      aria-label={`${collapsed ? 'Expand' : 'Collapse'} ${agent.name}`}
      aria-expanded={!collapsed}
      className="-ml-5 flex size-4 shrink-0 items-center justify-center rounded-sm text-foreground-tertiary-muted hover:text-foreground-tertiary"
      onMouseDown={(event) => event.preventDefault()}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        projectAgentCollapseStore.toggle(agent.id);
      }}
    >
      <Icon aria-hidden className="size-3.5" />
    </button>
  );
});

/**
 * The trailing slot of a Project Agent row: how far its plan is, as a small count such as
 * "3/7" when it has one, then the status rolled up over the agent and its workers, through
 * the same indicator ordinary task rows use. With nothing to roll up the ordinary task slot
 * takes that place.
 */
export const ProjectAgentTrailing = observer(function ProjectAgentTrailing({
  agent,
  fallback,
}: {
  agent: SidebarProjectAgent;
  fallback: ReactNode;
}) {
  const progress = planProgress(agent.plan);
  // No count for no plan, or for one whose every item was dropped.
  const count =
    progress.total > 0 ? (
      <span
        data-sidebar-plan-progress
        aria-label={`Tasks: ${planProgressLabel(progress)}`}
        className="shrink-0 text-xs text-foreground-passive tabular-nums"
      >
        {progress.done}/{progress.total}
      </span>
    ) : null;
  // Working and awaiting input are what is happening now. Finished and failed are news: they
  // show until the agent's chat, where every worker's result arrives as a card, has been read.
  const isNews = agent.rollup === 'completed' || agent.rollup === 'error';
  const rollup = isNews && !isChatUnread(agent.taskId, agent.conversationId) ? null : agent.rollup;
  if (!rollup || rollup === 'idle') {
    return (
      <>
        {count}
        {fallback}
      </>
    );
  }
  return (
    <>
      {count}
      <span data-sidebar-rollup={rollup} className="flex w-[3ch] shrink-0 items-center justify-end">
        <AgentStatus status={rollup} tooltip />
      </span>
    </>
  );
});

/** The sentence a Project Agent's archive and delete confirmations add. */
export function projectAgentRemovalWarning(agent: SidebarProjectAgent): string {
  return projectAgentRemovalNote(agent.workers);
}
