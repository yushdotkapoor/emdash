import type { AgentStatus } from '@core/primitives/agents/api/agent-events';
import type { Worker } from '@core/primitives/project-agent/api/types';

const ROLLUP_PRIORITY = ['awaiting-input', 'working', 'error', 'completed'] as const;

const WORKER_ROLLUP: Record<Worker['status'], AgentStatus | null> = {
  spawning: 'working',
  running: 'working',
  'awaiting-input': 'awaiting-input',
  reported: 'completed',
  failed: 'error',
  stopped: null,
};

/**
 * The status shown on a Project Agent's sidebar row: the most urgent of its own status and
 * its workers', in the order awaiting-input, working, error, completed. A stopped worker does
 * not count. With nothing urgent the agent's own status (or null) shows.
 */
export function rollupStatus(workers: Worker[], own: AgentStatus | null): AgentStatus | null {
  const present = new Set<AgentStatus | null>(
    workers.map((worker) => WORKER_ROLLUP[worker.status])
  );
  present.add(own);
  for (const status of ROLLUP_PRIORITY) if (present.has(status)) return status;
  return own;
}
