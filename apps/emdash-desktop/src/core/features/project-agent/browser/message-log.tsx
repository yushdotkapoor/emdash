import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import type { AgentRef } from '@core/primitives/project-agent/api/types';
import { queryClient } from '@core/primitives/query/browser/query-client';
import { getProjectAgentClient } from '../api/browser/client';
import { isWorkerActive } from '../api/browser/worker-display';
import type { TeamView } from '../api/contract';

const MESSAGE_LIMIT = 200;
const ACTIVE_REFETCH_MS = 5_000;

type TeamAgent = TeamView['agents'][number];

/**
 * The messages exchanged in a Project Agent's team, newest last. Message bodies are written
 * by agents and render as plain text. Messages are not part of the live team model, so the
 * log refetches when a worker changes state and, while any worker is active, on a timer.
 */
export function MessageLog({ agent }: { agent: TeamAgent }) {
  const stamp = agent.workers.map((worker) => `${worker.id}:${worker.status}`).join(',');
  const [open, setOpen] = useState(false);
  const anyActive = agent.workers.some((worker) => isWorkerActive(worker.status));
  const { data: messages = [] } = useQuery(
    {
      queryKey: ['project-agent', 'messages', agent.id, stamp],
      queryFn: async () =>
        (await getProjectAgentClient()).listMessages({
          projectAgentId: agent.id,
          limit: MESSAGE_LIMIT,
        }),
      placeholderData: (previous) => previous,
      refetchInterval: anyActive ? ACTIVE_REFETCH_MS : false,
    },
    queryClient
  );

  const nameOf = (ref: AgentRef): string => {
    if (ref.kind === 'project-agent') return ref.id === agent.id ? agent.name : 'Project Agent';
    return agent.workers.find((worker) => worker.id === ref.id)?.title ?? 'Worker';
  };

  return (
    <section aria-label="Messages" className="flex min-w-0 flex-col">
      <button
        type="button"
        aria-expanded={open}
        disabled={messages.length === 0}
        className="flex items-baseline justify-between gap-2 border-b border-border pb-1.5 text-left"
        onClick={() => setOpen((value) => !value)}
      >
        <h3 className="text-xs font-medium tracking-wide text-foreground-muted uppercase">
          Messages
        </h3>
        <span className="text-xs text-foreground-muted">
          {messages.length === 0 ? 'None yet' : `${messages.length} · ${open ? 'Hide' : 'Show'}`}
        </span>
      </button>
      {!open || messages.length === 0 ? null : (
        <ol className="flex flex-col gap-2 pt-2">
          {[...messages]
            .sort((a, b) => a.createdAt - b.createdAt)
            .map((message) => (
              <li key={message.id} data-team-message className="flex min-w-0 flex-col text-xs">
                <span className="truncate text-foreground-muted">
                  {nameOf(message.from)} → {nameOf(message.to)}
                </span>
                <span data-message-body className="break-words whitespace-pre-wrap">
                  {message.body}
                </span>
              </li>
            ))}
        </ol>
      )}
    </section>
  );
}
