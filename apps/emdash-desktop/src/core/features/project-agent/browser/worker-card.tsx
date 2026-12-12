import { AgentStatus } from '@emdash/ui/react/components';
import { Button } from '@emdash/ui/react/primitives';
import { ChevronRight, TriangleAlert } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { StackedAgentLogos } from '@core/features/agents/contributions/browser/stacked-agent-logos';
import { useOpenModal } from '@core/manifests/browser/modal-api';
import type { Worker } from '@core/primitives/project-agent/api/types';
import { cn } from '@core/primitives/styling/browser/cn';
import { getProjectAgentClient } from '../api/browser/client';
import { openAgentChat } from '../api/browser/open-worker-chat';
import {
  hasModelMismatch,
  isWorkerActive,
  ROLE_LABELS,
  TIER_LABELS,
  WORKER_STATUS_LABELS,
  workerIndicatorStatus,
  workerModelLabel,
} from '../api/browser/worker-display';
import type { ReportFile } from '../api/contract';
import { ReportLinks } from './report-modal';
import { RuleSnapshots } from './rule-snapshots';

/**
 * One worker in the Tasks panel: a single row that says who it is and where it stands. What
 * it reported is not shown here: it lives in the report files the row links to. The reason
 * for its tier and its rules open on demand, as plain text.
 */
export function WorkerCard({
  worker,
  reports = [],
}: {
  worker: Worker & { findingCount?: number };
  reports?: readonly ReportFile[];
}) {
  const openConfirm = useOpenModal('confirmActionModal');
  const [stopError, setStopError] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const indicator = workerIndicatorStatus(worker.status);
  const mismatch = hasModelMismatch(worker);

  const stop = async () => {
    const outcome = await openConfirm({
      title: 'Stop worker?',
      description: `"${worker.title}" will be stopped. What it has reported so far is kept.`,
      confirmLabel: 'Stop',
    });
    if (!outcome.success) return;
    setStopping(true);
    setStopError(null);
    try {
      const result = await (await getProjectAgentClient()).stopWorker({ workerId: worker.id });
      if (!result.success) setStopError(result.error.message);
    } catch (error) {
      setStopError(error instanceof Error ? error.message : 'Could not stop the worker');
    } finally {
      setStopping(false);
    }
  };

  // A worker that had already reported when the app restarted is finished, not cut off.
  const reportedBeforeRestart =
    worker.status === 'stopped' &&
    worker.statusReason === 'app-restart' &&
    (worker.findingCount ?? 0) > 0;
  const statusLabel = reportedBeforeRestart ? 'Reported' : WORKER_STATUS_LABELS[worker.status];
  const statusReason = reportedBeforeRestart
    ? null
    : worker.statusReason === 'app-restart'
      ? 'emdash was restarted while it was working'
      : worker.statusReason;
  const meta = [ROLE_LABELS[worker.role], TIER_LABELS[worker.tier], workerModelLabel(worker)];

  return (
    <article aria-label={worker.title} className="min-w-0 border-b border-border last:border-b-0">
      <div className="flex min-w-0 items-center gap-2 py-2">
        <button
          type="button"
          aria-expanded={expanded}
          aria-label={`${expanded ? 'Hide' : 'Show'} details of ${worker.title}`}
          className="flex min-w-0 flex-1 items-start gap-2 text-left"
          onClick={() => setExpanded((value) => !value)}
        >
          <ChevronRight
            aria-hidden
            className={cn(
              'mt-0.5 size-3.5 shrink-0 text-foreground-passive transition-transform',
              expanded && 'rotate-90'
            )}
          />
          <StackedAgentLogos stats={{ [worker.provider]: 1 }} />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="truncate text-sm font-medium">{worker.title}</span>
            <span className="flex min-w-0 items-center gap-1 text-xs text-foreground-muted">
              <span className="truncate">
                {meta[0]} · {meta[1]} · <span data-worker-model>{meta[2]}</span>
              </span>
              {mismatch ? (
                <span
                  role="img"
                  data-model-mismatch
                  aria-label={`Requested ${worker.requestedModel}, running ${worker.effectiveModel}`}
                  title={`Requested ${worker.requestedModel}, running ${worker.effectiveModel}`}
                  className="flex shrink-0 items-center"
                >
                  <TriangleAlert aria-hidden className="size-3.5 text-foreground-warning" />
                </span>
              ) : null}
            </span>
          </span>
        </button>
        <span className="flex shrink-0 items-center gap-1 text-xs text-foreground-muted">
          {indicator ? <AgentStatus status={indicator} size="1rem" aria-hidden /> : null}
          {statusLabel}
        </span>
        {isWorkerActive(worker.status) ? (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            data-worker-stop
            disabled={stopping}
            onClick={() => void stop()}
          >
            Stop
          </Button>
        ) : null}
      </div>
      {!expanded ? (
        <ReportLinks
          projectAgentId={worker.projectAgentId}
          reports={reports}
          className="mb-2 ml-12.5 flex min-w-0 flex-col gap-1"
        />
      ) : null}
      {expanded ? (
        <div className="mb-3 ml-12.5 flex min-w-0 flex-col gap-2 text-xs">
          <div>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => openAgentChat(worker)}
            >
              Open chat
            </Button>
          </div>
          {statusReason ? <Detail label="Status">{statusReason}</Detail> : null}
          <Detail label={`Why ${TIER_LABELS[worker.tier]}`}>{worker.tierReason}</Detail>
          <RuleSnapshots rules={worker.rules} />
          <ReportLinks
            projectAgentId={worker.projectAgentId}
            reports={reports}
            className="flex min-w-0 flex-col gap-1"
          />
        </div>
      ) : null}
      {stopError ? (
        <span role="alert" className="mb-2 ml-12.5 block text-xs text-foreground-destructive">
          {stopError}
        </span>
      ) : null}
    </article>
  );
}

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <p className="min-w-0 break-words">
      <span className="text-foreground-muted">{label}: </span>
      {children}
    </p>
  );
}
