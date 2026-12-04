import { useQuery } from '@tanstack/react-query';
import { useCallback, useState } from 'react';
import type { ProjectAgentError } from '@core/primitives/project-agent/api/errors';
import type {
  ProjectAgentSettings,
  Rule,
  RuleDraft,
  RulePatch,
} from '@core/primitives/project-agent/api/types';
import { queryClient } from '@core/primitives/query/browser/query-client';
import { getProjectAgentClient } from '../../api/browser/client';

export const STALE_RULE_MESSAGE = 'This rule changed; review and save again';

export const rulesQueryKey = (projectId: string) => ['project-agent', 'rules', projectId] as const;
export const settingsQueryKey = (projectId: string) =>
  ['project-agent', 'settings', projectId] as const;

type Outcome = { success: true } | { success: false; error: ProjectAgentError };

function byPosition(rules: readonly Rule[]): Rule[] {
  return [...rules].sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
}

/**
 * Runs one optimistic change against a query's cached value: apply `optimistic` at once,
 * call the server, and on a failure put the previous value back. Either way the query is
 * then refetched, so the cache ends on the server's state.
 */
async function optimisticChange<T>(
  queryKey: readonly unknown[],
  optimistic: (current: T) => T,
  request: () => Promise<Outcome>
): Promise<Outcome> {
  await queryClient.cancelQueries({ queryKey });
  const previous = queryClient.getQueryData<T>(queryKey);
  if (previous !== undefined) queryClient.setQueryData<T>(queryKey, optimistic(previous));
  let outcome: Outcome;
  try {
    outcome = await request();
  } catch (error) {
    outcome = {
      success: false,
      error: {
        type: 'invalid',
        message: error instanceof Error ? error.message : 'The change could not be saved',
      },
    };
  }
  if (!outcome.success && previous !== undefined) queryClient.setQueryData<T>(queryKey, previous);
  await queryClient.invalidateQueries({ queryKey });
  return outcome;
}

/** A project's rules in list order, with optimistic edits that roll back on failure. */
export function useRules(projectId: string, options: { enabled: boolean }) {
  const queryKey = rulesQueryKey(projectId);
  const query = useQuery(
    {
      queryKey,
      queryFn: async () => (await getProjectAgentClient()).listRules({ projectId }),
      enabled: options.enabled,
    },
    queryClient
  );
  const [notice, setNotice] = useState<string | null>(null);

  const run = useCallback(
    async (optimistic: (rules: Rule[]) => Rule[], request: () => Promise<Outcome>) => {
      setNotice(null);
      const outcome = await optimisticChange<Rule[]>(rulesQueryKey(projectId), optimistic, request);
      if (!outcome.success) {
        setNotice(
          outcome.error.type === 'stale-revision' ? STALE_RULE_MESSAGE : outcome.error.message
        );
      }
      return outcome.success;
    },
    [projectId]
  );

  const rules = byPosition(query.data ?? []);

  return {
    rules,
    isLoading: query.isLoading,
    /** The last failure, in words for the user; cleared by the next change. */
    notice,
    createRule: (draft: RuleDraft) =>
      run(
        (current) => [
          ...current,
          {
            ...draft,
            id: `pending-${current.length}`,
            projectId,
            enabled: true,
            position: Math.max(-1, ...current.map((rule) => rule.position)) + 1,
            origin: 'user',
            revision: 0,
          },
        ],
        async () => (await getProjectAgentClient()).createRule({ projectId, ...draft })
      ),
    updateRule: (rule: Rule, patch: RulePatch) =>
      run(
        (current) => current.map((item) => (item.id === rule.id ? { ...item, ...patch } : item)),
        async () =>
          (await getProjectAgentClient()).updateRule({
            id: rule.id,
            revision: rule.revision,
            patch,
          })
      ),
    deleteRule: (rule: Rule) =>
      run(
        (current) => current.filter((item) => item.id !== rule.id),
        async () =>
          (await getProjectAgentClient()).deleteRule({ id: rule.id, revision: rule.revision })
      ),
    /** Moves a rule one place up (-1) or down (+1). */
    moveRule: (rule: Rule, direction: -1 | 1) => {
      const ids = rules.map((item) => item.id);
      const from = ids.indexOf(rule.id);
      const to = from + direction;
      if (from < 0 || to < 0 || to >= ids.length) return Promise.resolve(false);
      ids.splice(to, 0, ...ids.splice(from, 1));
      return run(
        (current) => current.map((item) => ({ ...item, position: ids.indexOf(item.id) })),
        async () => (await getProjectAgentClient()).reorderRules({ projectId, orderedIds: ids })
      );
    },
  };
}

/** A project's Project Agent settings, saved whole on each change with rollback. */
export function useProjectAgentSettings(projectId: string, options: { enabled: boolean }) {
  const queryKey = settingsQueryKey(projectId);
  const query = useQuery(
    {
      queryKey,
      queryFn: async () => (await getProjectAgentClient()).getSettings({ projectId }),
      enabled: options.enabled,
    },
    queryClient
  );
  const [error, setError] = useState<string | null>(null);

  const save = useCallback(
    async (change: (current: ProjectAgentSettings) => ProjectAgentSettings) => {
      const current = queryClient.getQueryData<ProjectAgentSettings>(settingsQueryKey(projectId));
      if (!current) return;
      const next = change(current);
      setError(null);
      const outcome = await optimisticChange<ProjectAgentSettings>(
        settingsQueryKey(projectId),
        () => next,
        async () => (await getProjectAgentClient()).updateSettings({ projectId, settings: next })
      );
      if (!outcome.success) setError(outcome.error.message);
    },
    [projectId]
  );

  return { settings: query.data, error, save };
}
