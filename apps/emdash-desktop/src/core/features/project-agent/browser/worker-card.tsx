import { AgentStatus } from '@emdash/ui/react/components';
import { Badge, Button } from '@emdash/ui/react/primitives';
import { useQuery } from '@tanstack/react-query';
import { TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { useOpenModal } from '@core/manifests/browser/modal-api';
import type { Finding, FindingOutcome, Worker } from '@core/primitives/project-agent/api/types';
import { queryClient } from '@core/primitives/query/browser/query-client';
import { getProjectAgentClient } from '../api/browser/client';
import {
  hasModelMismatch,
  isWorkerActive,
  ROLE_LABELS,
  TIER_LABELS,
  WORKER_STATUS_LABELS,
  workerIndicatorStatus,
  workerModelLabel,
} from '../api/browser/worker-display';
import { RuleSnapshots } from './rule-snapshots';

const OUTCOME_LABELS: Record<FindingOutcome, string> = {
  done: 'Done',
  blocked: 'Blocked',
  failed: 'Failed',
  'needs-decision': 'Needs decision',
};

/**
 * One worker in the Team panel. Everything a model wrote (title, tier reason, findings,
 * rule text) renders as plain text.
 */
export function WorkerCard({ worker }: { worker: Worker & { findingCount?: number } }) {
  const openConfirm = useOpenModal('confirmActionModal');
  const [stopError, setStopError] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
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

  return (
    <article
      aria-label={worker.title}
      className="flex min-w-0 flex-col gap-1.5 rounded-md border border-border p-2"
    >
      <div className="flex min-w-0 items-center justify-between gap-2">
        <span className="min-w-0 truncate text-sm font-medium">{worker.title}</span>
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
      <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-foreground-muted">
        <Badge variant="outline">{ROLE_LABELS[worker.role]}</Badge>
        <span className="flex items-center gap-1">
          {indicator ? <AgentStatus status={indicator} size="1rem" aria-hidden /> : null}
          {WORKER_STATUS_LABELS[worker.status]}
        </span>
        {worker.statusReason ? (
          <span className="min-w-0 break-words">({worker.statusReason})</span>
        ) : null}
      </div>
      <div className="flex min-w-0 flex-wrap items-baseline gap-1.5 text-xs">
        <Badge>{TIER_LABELS[worker.tier]}</Badge>
        <span className="min-w-0 break-words text-foreground-muted">{worker.tierReason}</span>
      </div>
      <div className="flex min-w-0 items-center gap-1.5 text-xs text-foreground-muted">
        <span>Model</span>
        <span data-worker-model className="truncate font-mono">
          {workerModelLabel(worker)}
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
      </div>
      <RuleSnapshots rules={worker.rules} />
      {findings.length > 0 ? (
        <ul className="flex flex-col gap-2 border-t border-border pt-1.5">
          {findings.map((finding) => (
            <FindingItem key={finding.id} finding={finding} />
          ))}
        </ul>
      ) : null}
      {stopError ? (
        <span role="alert" className="text-xs text-foreground-destructive">
          {stopError}
        </span>
      ) : null}
    </article>
  );
}

function FindingItem({ finding }: { finding: Finding }) {
  return (
    <li className="flex min-w-0 flex-col gap-1 text-xs">
      <div className="flex items-center gap-1.5">
        <Badge variant="outline">{OUTCOME_LABELS[finding.outcome]}</Badge>
        {finding.source === 'captured' ? (
          <span className="text-foreground-muted">captured from the last message</span>
        ) : null}
      </div>
      <p className="break-words whitespace-pre-wrap">{finding.summary}</p>
      {finding.evidence.length > 0 ? (
        <ul className="flex flex-col gap-1">
          {finding.evidence.map((evidence, index) => (
            <li key={index} className="flex min-w-0 flex-col">
              <span className="break-words">{evidence.claim}</span>
              <span className="font-mono break-all text-foreground-muted">{evidence.source}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {finding.openQuestions.length > 0 ? (
        <ul className="flex flex-col gap-0.5 text-foreground-muted">
          {finding.openQuestions.map((question, index) => (
            <li key={index} className="break-words">
              {question}
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  );
}
