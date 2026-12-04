import { Badge, Button } from '@emdash/ui/react/primitives';
import { useState } from 'react';
import type { Rule, RuleProposal } from '@core/primitives/project-agent/api/types';
import { queryClient } from '@core/primitives/query/browser/query-client';
import { getProjectAgentClient } from '../../api/browser/client';
import { rulesQueryKey } from './use-rules';

const KIND_LABELS: Record<RuleProposal['kind'], string> = {
  add: 'New rule',
  edit: 'Edit',
  remove: 'Remove',
};

function proposalName(proposal: RuleProposal, target: Rule | undefined): string {
  if (proposal.kind === 'add') return `Proposed new rule ${proposal.payload.title ?? ''}`.trim();
  const title = target?.title ?? 'a rule that no longer exists';
  return proposal.kind === 'edit' ? `Proposed edit to ${title}` : `Proposed removal of ${title}`;
}

function ruleText(title: string | undefined, body: string | undefined): string {
  return [title, body].filter((part) => part !== undefined && part !== '').join('\n\n');
}

/**
 * Rule changes a Project Agent has proposed, each for the user to accept or reject. The
 * rationale and rule text are written by an agent and render as plain text.
 */
export function ProposalsList({
  projectId,
  proposals,
  rules,
}: {
  projectId: string;
  proposals: readonly RuleProposal[];
  rules: readonly Rule[];
}) {
  // Hidden as soon as they are resolved; the team model drops them a moment later.
  const [resolved, setResolved] = useState<ReadonlySet<string>>(() => new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pending = proposals.filter(
    (proposal) => proposal.status === 'pending' && !resolved.has(proposal.id)
  );
  if (pending.length === 0) return null;

  const resolve = async (proposal: RuleProposal, decision: 'accept' | 'reject') => {
    setBusy(proposal.id);
    setError(null);
    try {
      const result = await (
        await getProjectAgentClient()
      ).resolveProposal({ proposalId: proposal.id, decision });
      if (result.success || result.error.type === 'already-resolved') {
        setResolved((current) => new Set(current).add(proposal.id));
        await queryClient.invalidateQueries({ queryKey: rulesQueryKey(projectId) });
      } else {
        setError(
          result.error.type === 'stale-revision'
            ? 'The rule changed since this was proposed; reject it or ask the agent to propose again'
            : result.error.message
        );
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not resolve the proposal');
    } finally {
      setBusy(null);
    }
  };

  return (
    <section aria-label="Proposed rule changes" className="flex flex-col gap-2">
      <h3 className="text-sm font-medium">Proposed by your Project Agents</h3>
      {error ? (
        <span role="alert" className="text-xs text-foreground-destructive">
          {error}
        </span>
      ) : null}
      {pending.map((proposal) => {
        const target = rules.find((rule) => rule.id === proposal.ruleId);
        const before = target ? ruleText(target.title, target.body) : '';
        const after =
          proposal.kind === 'remove'
            ? ''
            : ruleText(
                proposal.payload.title ?? target?.title,
                proposal.payload.body ?? target?.body
              );
        return (
          <article
            key={proposal.id}
            data-proposal
            aria-label={proposalName(proposal, target)}
            className="flex flex-col gap-2 rounded-md border border-border p-3"
          >
            <div className="flex items-center gap-2">
              <Badge>{KIND_LABELS[proposal.kind]}</Badge>
              <span className="min-w-0 truncate text-sm">
                {proposal.payload.title ?? target?.title ?? 'Rule'}
              </span>
            </div>
            <p className="text-xs break-words whitespace-pre-wrap text-foreground-muted">
              {proposal.rationale}
            </p>
            <div className="grid grid-cols-2 gap-2">
              <div className="flex min-w-0 flex-col gap-1">
                <span className="text-xs text-foreground-muted">Before</span>
                <p
                  data-proposal-before
                  className="rounded-md border border-border p-2 text-xs break-words whitespace-pre-wrap"
                >
                  {before || '—'}
                </p>
              </div>
              <div className="flex min-w-0 flex-col gap-1">
                <span className="text-xs text-foreground-muted">After</span>
                <p
                  data-proposal-after
                  className="rounded-md border border-border p-2 text-xs break-words whitespace-pre-wrap"
                >
                  {after || '—'}
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={busy === proposal.id}
                onClick={() => void resolve(proposal, 'reject')}
              >
                Reject
              </Button>
              <Button
                type="button"
                variant="primary"
                size="sm"
                disabled={busy === proposal.id}
                onClick={() => void resolve(proposal, 'accept')}
              >
                Accept
              </Button>
            </div>
          </article>
        );
      })}
    </section>
  );
}
