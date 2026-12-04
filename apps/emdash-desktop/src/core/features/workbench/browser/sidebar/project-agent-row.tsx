import { AgentStatus } from '@emdash/ui/react/components';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { observer } from 'mobx-react-lite';
import type { ReactNode } from 'react';
import { projectAgentCollapseStore } from '@core/features/project-agent/api/browser/collapse-store';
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
 * The trailing slot of a Project Agent row: the status rolled up over the agent and its
 * workers, through the same indicator ordinary task rows use. With nothing to roll up it
 * falls back to the ordinary task slot.
 */
export function ProjectAgentTrailing({
  agent,
  fallback,
}: {
  agent: SidebarProjectAgent;
  fallback: ReactNode;
}) {
  if (!agent.rollup || agent.rollup === 'idle') return <>{fallback}</>;
  return (
    <span
      data-sidebar-rollup={agent.rollup}
      className="flex w-[3ch] shrink-0 items-center justify-end"
    >
      <AgentStatus status={agent.rollup} tooltip />
    </span>
  );
}

/** The sentence a Project Agent's archive and delete confirmations add. */
export function projectAgentRemovalWarning(agent: SidebarProjectAgent): string {
  return projectAgentRemovalNote(agent.workers);
}
