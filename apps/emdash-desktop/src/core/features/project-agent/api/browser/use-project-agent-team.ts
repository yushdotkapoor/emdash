import { createScope } from '@emdash/shared/concurrency';
import { observe, remote, type RemoteModel } from '@emdash/wire/state';
import { useEffect, useMemo, useState } from 'react';
import { useRemoteModelState } from '@core/primitives/wire/browser/use-remote-model-state';
import { projectAgentContract, type TeamView } from '../contract';
import { getProjectAgentClient } from './client';

type TeamRemote = RemoteModel<typeof projectAgentContract.team>;

let teamRemotePromise: Promise<TeamRemote> | undefined;

/** The shared remote of the team live model; every reader of a team goes through it. */
export function getTeamRemote(): Promise<TeamRemote> {
  teamRemotePromise ??= getProjectAgentClient().then((client) =>
    remote(projectAgentContract.team, client.team, { lingerMs: 15_000 })
  );
  return teamRemotePromise;
}

/**
 * A project's team view: its Project Agents with their workers, the pending rule proposals
 * and the host's support state. `undefined` until the first value arrives, when there is no
 * project, or when `enabled` is false.
 */
export function useProjectAgentTeam(
  projectId: string | undefined,
  options: { enabled?: boolean } = {}
): TeamView | undefined {
  const key = useMemo(() => ({ projectId: projectId ?? '' }), [projectId]);
  const enabled = (options.enabled ?? true) && projectId !== undefined;
  const state = useRemoteModelState(projectAgentContract.team, getTeamRemote, key, 'value', {
    enabled,
  });
  return enabled ? state.value : undefined;
}

/** The team views of several projects at once, keyed by project id (the sidebar's need). */
export function useProjectAgentTeams(
  projectIds: readonly string[],
  options: { enabled?: boolean } = {}
): ReadonlyMap<string, TeamView> {
  const enabled = options.enabled ?? true;
  const idsKey = [...new Set(projectIds)].sort().join('\n');
  const [teams, setTeams] = useState<ReadonlyMap<string, TeamView>>(() => new Map());

  useEffect(() => {
    const ids = enabled && idsKey ? idsKey.split('\n') : [];
    setTeams((current) => {
      const kept = new Map([...current].filter(([id]) => ids.includes(id)));
      return kept.size === current.size ? current : kept;
    });
    if (ids.length === 0) return;
    const scope = createScope({ label: 'project-agent-teams' });
    let disposed = false;
    void getTeamRemote()
      .then((remoteModel) => {
        if (disposed) return;
        for (const projectId of ids) {
          observe(
            remoteModel({ projectId }).states.value,
            (snapshot) => {
              const value = snapshot.value;
              if (disposed || value === undefined) return;
              setTeams((current) => new Map(current).set(projectId, value));
            },
            { scope }
          );
        }
      })
      .catch(() => {
        // The wire is unavailable; callers simply see no teams.
      });
    return () => {
      disposed = true;
      void scope.dispose();
    };
  }, [enabled, idsKey]);

  return teams;
}

export async function resetProjectAgentTeamForTests(): Promise<void> {
  const remoteModel = await teamRemotePromise?.catch(() => undefined);
  teamRemotePromise = undefined;
  await remoteModel?.dispose();
}
