import { AgentStatus, InlineMarkdown, Markdown } from '@emdash/ui/react/components';
import { Badge, Button } from '@emdash/ui/react/primitives';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, TriangleAlert } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useOpenModal } from '@core/manifests/browser/modal-api';
import type { Finding, Worker } from '@core/primitives/project-agent/api/types';
import { queryClient } from '@core/primitives/query/browser/query-client';
import { cn } from '@core/primitives/styling/browser/cn';
import { getProjectAgentClient } from '../api/browser/client';
import { openAgentChat } from '../api/browser/open-worker-chat';
import {
  hasModelMismatch,
  isWorkerActive,
  OUTCOME_LABELS,
  ROLE_LABELS,
  TIER_LABELS,
  WORKER_STATUS_LABELS,
  workerIndicatorStatus,
  workerModelLabel,
} from '../api/browser/worker-display';
import { RuleSnapshots } from './rule-snapshots';

/**
 * One worker in the Tasks panel: a single row that says who it is and where it stands, with
 * its latest report clamped to two lines. The reason for its tier, its rules and its full
 * reports open on demand. Everything a model wrote (title, tier reason, findings,
 * rule text) renders as plain text.
 */
export function WorkerCard({ worker }: { worker: Worker & { findingCount?: number } }) {
  const openConfirm = useOpenModal('confirmActionModal');
  const [stopError, setStopError] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const [expanded, setExpanded] = useState(false);
  // Findings arrive as the worker reports: its finding count changes, and usually its status.
  const { data: findings = [] } = useQuery(
    {
      queryKey: ['project-agent', 'findings', worker.id, worker.status, worker.findingCount ?? 0],
      queryFn: async () => (await getProjectAgentClient()).listFindings({ workerId: worker.id }),
    },
    queryClient
  );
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

  const latest = findings.at(-1);
  // A worker that had already reported when the app restarted is finished, not cut off.
  const reportedBeforeRestart =
    worker.status === 'stopped' && worker.statusReason === 'app-restart' && latest !== undefined;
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
      {!expanded && latest ? (
        <div data-worker-summary>
          <InlineMarkdown
            content={latest.summary}
            className="mb-2 ml-5.5 line-clamp-2 text-xs break-words text-foreground-muted"
          />
        </div>
      ) : null}
      {expanded ? (
        <div className="mb-3 ml-5.5 flex min-w-0 flex-col gap-2 text-xs">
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
          {findings.length > 0 ? (
            <ul className="flex flex-col gap-3">
              {findings.map((finding) => (
                <FindingItem key={finding.id} finding={finding} />
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      {stopError ? (
        <span role="alert" className="mb-2 ml-5.5 block text-xs text-foreground-destructive">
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

function Labelled({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="text-foreground-muted">{label}</span>
      {children}
    </div>
  );
}

function FindingItem({ finding }: { finding: Finding }) {
  return (
    <li className="flex min-w-0 flex-col gap-1.5 border-t border-border pt-2">
      <div className="flex items-center gap-1.5">
        <span className="text-foreground-muted">Report</span>
        <Badge variant="outline">{OUTCOME_LABELS[finding.outcome]}</Badge>
        {finding.source === 'captured' ? (
          <span className="text-foreground-muted">captured from the last message</span>
        ) : null}
      </div>
      <Markdown
        content={finding.summary}
        variant="compact"
        className="min-w-0 text-xs break-words"
      />
      {finding.evidence.length > 0 ? (
        <Labelled label="Evidence">
          <ul className="flex flex-col gap-1">
            {finding.evidence.map((evidence, index) => (
              <li key={index} className="flex min-w-0 flex-col">
                <span className="break-words">{evidence.claim}</span>
                <span className="font-mono break-all text-foreground-muted">{evidence.source}</span>
              </li>
            ))}
          </ul>
        </Labelled>
      ) : null}
      {finding.openQuestions.length > 0 ? (
        <Labelled label="Open questions">
          <ul className="flex list-disc flex-col gap-0.5 pl-4">
            {finding.openQuestions.map((question, index) => (
              <li key={index} className="break-words">
                {question}
              </li>
            ))}
          </ul>
        </Labelled>
      ) : null}
    </li>
  );
}
