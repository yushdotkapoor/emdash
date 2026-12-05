import { createScope, type Scope } from '@emdash/shared/concurrency';
import { observe } from '@emdash/wire/state';
import type { Finding } from '@core/primitives/project-agent/api/types';
import type { TeamView } from '../contract';
import { getProjectAgentClient } from './client';
import { getTeamRemote } from './use-project-agent-team';

type TeamAgent = TeamView['agents'][number];
type TeamWorker = TeamAgent['workers'][number];
type Membership = { agent: TeamAgent; worker?: TeamWorker };

type FindingsEntry = {
  /** The worker state the findings were asked for; a different one means ask again. */
  stamp: string;
  loading: boolean;
  findings: readonly Finding[] | undefined;
};

/**
 * The team views and findings of the projects whose chats are open, readable synchronously.
 *
 * The chat transcript maps every item it shows, far from React, and needs to know at once
 * whether a chat belongs to a team and what the team says about a worker. This keeps the
 * live team model of each project it was asked about, indexed by conversation, and tells
 * its listeners when a project's data changed so they can map again. A project is watched
 * from the first question about it until the app closes.
 */
function createTeamDirectory() {
  const teams = new Map<string, TeamView>();
  const byConversation = new Map<string, Membership>();
  const watched = new Set<string>();
  const findings = new Map<string, FindingsEntry>();
  const listeners = new Set<(projectId: string) => void>();
  let scope: Scope = createScope({ label: 'project-agent-team-directory' });
  let generation = 0;

  const emit = (projectId: string): void => {
    for (const listener of [...listeners]) listener(projectId);
  };

  const reindex = (): void => {
    byConversation.clear();
    for (const team of teams.values()) {
      for (const agent of team.agents) {
        byConversation.set(agent.conversationId, { agent });
        for (const worker of agent.workers) {
          byConversation.set(worker.conversationId, { agent, worker });
        }
      }
    }
  };

  const setTeam = (projectId: string, team: TeamView): void => {
    teams.set(projectId, team);
    reindex();
    emit(projectId);
  };

  const watch = (projectId: string): void => {
    if (projectId === '' || watched.has(projectId)) return;
    watched.add(projectId);
    const startedIn = generation;
    void getTeamRemote()
      .then((remoteModel) => {
        if (startedIn !== generation) return;
        observe(
          remoteModel({ projectId }).states.value,
          (snapshot) => {
            if (startedIn !== generation || snapshot.value === undefined) return;
            setTeam(projectId, snapshot.value);
          },
          { scope }
        );
      })
      .catch(() => {
        // The wire is unavailable: the project's chats stay unmapped, and the next
        // question about the project tries again.
        if (startedIn === generation) watched.delete(projectId);
      });
  };

  const loadFindings = (worker: TeamWorker, stamp: string): void => {
    const entry: FindingsEntry = {
      stamp,
      loading: true,
      findings: findings.get(worker.id)?.findings,
    };
    findings.set(worker.id, entry);
    const startedIn = generation;
    void getProjectAgentClient()
      .then((client) => client.listFindings({ workerId: worker.id }))
      .then((list) => {
        if (startedIn !== generation) return;
        entry.findings = list;
        entry.loading = false;
        emit(worker.projectId);
      })
      .catch(() => {
        // Not asked again until the worker reports something new.
        entry.loading = false;
      });
  };

  return {
    /** The team of a chat in a project. The first question about a project starts its watch. */
    membership(chat: { conversationId: string; projectId: string }): Membership | undefined {
      watch(chat.projectId);
      const found = byConversation.get(chat.conversationId);
      return found?.agent.projectId === chat.projectId ? found : undefined;
    },

    /** The team of a chat among the projects watched so far. */
    membershipOf(conversationId: string): Membership | undefined {
      return byConversation.get(conversationId);
    },

    /** Whether a project's team has arrived. False also for a project never asked about. */
    loaded(projectId: string): boolean {
      return teams.has(projectId);
    },

    agents(projectId: string): readonly TeamAgent[] {
      return teams.get(projectId)?.agents ?? [];
    },

    /**
     * A worker's stored findings, loaded on the first question and again when the worker
     * has reported since. Undefined until the first load ends.
     */
    findings(worker: TeamWorker): readonly Finding[] | undefined {
      const stamp = `${worker.status}:${worker.findingCount ?? 0}`;
      const entry = findings.get(worker.id);
      if (!entry || (entry.stamp !== stamp && !entry.loading)) loadFindings(worker, stamp);
      return findings.get(worker.id)?.findings;
    },

    /** Called with the project whose team or findings changed. Returns the undo. */
    onChange(listener: (projectId: string) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    /** Forgets everything and stops watching; listeners stay. */
    async resetForTests(): Promise<void> {
      generation += 1;
      teams.clear();
      byConversation.clear();
      watched.clear();
      findings.clear();
      const previous = scope;
      scope = createScope({ label: 'project-agent-team-directory' });
      await previous.dispose();
    },
  };
}

export const teamDirectory = createTeamDirectory();
