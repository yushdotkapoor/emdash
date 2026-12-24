import { formatHostRef, type HostRef } from '@emdash/core/primitives/host/api';
import type { UsageWindow } from '@emdash/core/primitives/provider-usage/api';
import type { ProjectAgent } from '@core/primitives/project-agent/api/types';
import { limitNotice } from '@core/primitives/project-agent/api/usage-limits';
import type { OrchestratorDeps } from './ports';

export const USAGE_NOTIFICATION_KIND = 'project-agent-usage';

/** One entry the ranking passed over: "codex (gpt-6.2-sol): <why>". */
export function skipReason(provider: string, model: string | null, reason: string): string {
  return `${provider}${model ? ` (${model})` : ''}: ${reason}`;
}

/** What the spawn result tells the Project Agent; undefined when there is nothing to say. */
export function startedNote(
  provider: string,
  model: string | null,
  skipped: string[],
  remarks: string[]
): string | undefined {
  const parts = [
    ...(skipped.length > 0
      ? [`Started on ${provider}${model ? ` (${model})` : ''}. Skipped: ${skipped.join('; ')}.`]
      : []),
    ...remarks,
  ];
  return parts.length > 0 ? parts.join(' ') : undefined;
}

/**
 * Tells the user a harness ran out, once per limit until it resets: the notification service
 * keeps one notification per dedupe key.
 */
export function publishUsageNotice(
  deps: Pick<OrchestratorDeps, 'notify'>,
  agent: ProjectAgent,
  host: HostRef,
  provider: string,
  window: UsageWindow
): void {
  deps.notify({
    kind: USAGE_NOTIFICATION_KIND,
    groupKey: `${USAGE_NOTIFICATION_KIND}:${agent.projectId}`,
    title: `${provider} is out of usage`,
    body: `${limitNotice(provider, window)}. ${agent.name} starts its workers elsewhere until then.`,
    target: { kind: 'task', projectId: agent.projectId, taskId: agent.taskId },
    source: { kind: 'app' },
    sound: null,
    dedupeKey: [
      USAGE_NOTIFICATION_KIND,
      formatHostRef(host),
      provider,
      window.id,
      window.resetsAt ?? 'none',
    ].join(':'),
  });
}

/** Tells the user no harness of the ranking could start a worker. */
export function publishNoHarness(
  deps: Pick<OrchestratorDeps, 'notify'>,
  agent: ProjectAgent,
  reasons: string[]
): void {
  deps.notify({
    kind: USAGE_NOTIFICATION_KIND,
    groupKey: `${USAGE_NOTIFICATION_KIND}:${agent.projectId}`,
    title: 'No harness could start a worker',
    body: `${agent.name}: ${reasons.join('; ')}.`,
    target: { kind: 'task', projectId: agent.projectId, taskId: agent.taskId },
    source: { kind: 'app' },
    sound: null,
  });
}
