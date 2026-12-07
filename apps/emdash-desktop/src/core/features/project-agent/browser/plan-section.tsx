import { Badge, type BadgeProps } from '@emdash/ui/react/primitives';
import { observer } from 'mobx-react-lite';
import { useEffect, useRef, useState } from 'react';
import type { PlanItem, PlanItemStatus } from '@core/primitives/project-agent/api/types';
import { openAgentChat, teamPanelFocus } from '../api/browser/open-worker-chat';
import {
  PLAN_STATUS_LABELS,
  planInDisplayOrder,
  planProgress,
  planProgressLabel,
} from '../api/browser/plan-display';
import type { ReportFile, TeamView } from '../api/contract';
import { ReportLinks } from './report-modal';

type TeamAgent = TeamView['agents'][number];
type TeamWorker = TeamAgent['workers'][number];

const STATUS_BADGES: Record<PlanItemStatus, Pick<BadgeProps, 'tone' | 'variant'>> = {
  planned: { tone: 'neutral', variant: 'soft' },
  'in-progress': { tone: 'info', variant: 'soft' },
  'in-review': { tone: 'warning', variant: 'soft' },
  done: { tone: 'success', variant: 'soft' },
  blocked: { tone: 'error', variant: 'soft' },
  dropped: { tone: 'neutral', variant: 'outline' },
};

/** Details longer than this, or with a line break, get a "Show more" toggle. */
const LONG_DETAIL = 120;

/**
 * The tasks of a Project Agent in its Tasks panel (its plan, as the agent's tools call it):
 * the pieces of work it is going through, where each stands and which workers have it. The
 * agent owns the list; the user reads it here and asks for changes in chat. Titles, details and notes are model-written and render as plain
 * text.
 */
export const PlanSection = observer(function PlanSection({ agent }: { agent: TeamAgent }) {
  const sectionRef = useRef<HTMLElement>(null);
  const requested = teamPanelFocus.requested(agent.taskId) === 'plan';
  useEffect(() => {
    if (!requested) return;
    sectionRef.current?.scrollIntoView({ block: 'start' });
    teamPanelFocus.clear(agent.taskId);
  }, [requested, agent.taskId]);

  const items = planInDisplayOrder(agent.plan);
  const progress = planProgress(agent.plan);
  const workers = new Map(agent.workers.map((worker) => [worker.id, worker]));

  return (
    <section ref={sectionRef} aria-label="Tasks" className="flex min-w-0 flex-col">
      <div className="flex min-w-0 items-baseline justify-between gap-2 border-b border-border pb-1.5">
        <h3 className="text-xs font-medium tracking-wide text-foreground-muted uppercase">Tasks</h3>
        {items.length > 0 ? (
          <span data-plan-progress className="shrink-0 text-xs text-foreground-muted">
            {planProgressLabel(progress)}
          </span>
        ) : null}
      </div>
      {items.length === 0 ? (
        <span className="pt-2 text-xs text-foreground-muted">
          No tasks yet. Ask the Project Agent to break the work down.
        </span>
      ) : (
        <ol className="flex flex-col">
          {items.map((item) => (
            <PlanRow
              key={item.id}
              item={item}
              workers={workers}
              agentId={agent.id}
              reports={agent.reports.filter(
                (report) => report.planItemId === item.id && report.reportCount > 0
              )}
            />
          ))}
        </ol>
      )}
    </section>
  );
});

function PlanRow({
  item,
  workers,
  agentId,
  reports,
}: {
  item: PlanItem;
  workers: ReadonlyMap<string, TeamWorker>;
  agentId: string;
  reports: readonly ReportFile[];
}) {
  const [expanded, setExpanded] = useState(false);
  const dropped = item.status === 'dropped';
  const longDetail = item.detail.length > LONG_DETAIL || item.detail.includes('\n');

  return (
    <li
      data-plan-item={item.id}
      data-plan-status={item.status}
      className="flex min-w-0 flex-col gap-1 border-b border-border py-2 text-xs last:border-b-0"
    >
      <div className="flex min-w-0 items-start justify-between gap-2">
        <span
          data-plan-title
          className={
            dropped
              ? 'min-w-0 text-sm break-words text-foreground-muted line-through'
              : 'min-w-0 text-sm font-medium break-words'
          }
        >
          {item.title}
        </span>
        <Badge {...STATUS_BADGES[item.status]} className="shrink-0">
          {PLAN_STATUS_LABELS[item.status]}
        </Badge>
      </div>
      {item.detail ? (
        <div className="flex min-w-0 flex-col items-start gap-0.5">
          <p
            data-plan-detail
            className={
              expanded
                ? 'break-words whitespace-pre-wrap text-foreground-muted'
                : 'line-clamp-2 break-words whitespace-pre-wrap text-foreground-muted'
            }
          >
            {item.detail}
          </p>
          {longDetail ? (
            <button
              type="button"
              aria-expanded={expanded}
              className="text-foreground-passive hover:text-foreground"
              onClick={() => setExpanded((value) => !value)}
            >
              {expanded ? 'Show less' : 'Show more'}
            </button>
          ) : null}
        </div>
      ) : null}
      {item.note ? (
        <p data-plan-note className="break-words whitespace-pre-wrap">
          <span className="text-foreground-muted">Note: </span>
          {item.note}
        </p>
      ) : null}
      {item.workerIds.length > 0 ? (
        <ul aria-label="Assigned workers" className="flex min-w-0 flex-wrap items-center gap-1">
          {item.workerIds.map((workerId) => {
            const worker = workers.get(workerId);
            return (
              <li key={workerId} className="min-w-0">
                {worker ? (
                  <Badge
                    variant="outline"
                    className="max-w-full cursor-pointer hover:text-foreground"
                    render={
                      <button
                        type="button"
                        data-plan-worker={worker.id}
                        aria-label={`Open worker ${worker.title}`}
                        onClick={() => openAgentChat(worker)}
                      />
                    }
                  >
                    <span className="truncate">{worker.title}</span>
                  </Badge>
                ) : (
                  <span data-plan-worker-gone className="text-foreground-passive">
                    Removed worker
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      ) : null}
      <ReportLinks projectAgentId={agentId} reports={reports} className="flex min-w-0 flex-col" />
    </li>
  );
}
