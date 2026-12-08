import { makeAutoObservable, observable } from 'mobx';
import { getMementoClient, type MementoHandle } from '@core/primitives/mementos/browser';
import { appSubject } from '@core/primitives/subjects/api';
import {
  projectAgentWorkerArchiveMemento,
  type ProjectAgentWorkerArchiveState,
} from '../../contributions/mementos';
import type { WorkerArchiveOverrides } from './worker-archive';

type State = ProjectAgentWorkerArchiveState;

function without(ids: string[], id: string): string[] {
  return ids.filter((entry) => entry !== id);
}

/**
 * Which workers the user put away or brought back by hand, and which Project Agents show
 * their put-away workers. Persisted through the `project-agent.worker-archive` memento,
 * attached on first use; until the memento client exists (and in isolated tests) the state
 * lives in memory.
 */
class WorkerArchiveStore {
  private handle: MementoHandle<State> | undefined = undefined;
  private memory: State = projectAgentWorkerArchiveMemento.default;

  constructor() {
    makeAutoObservable<WorkerArchiveStore, 'handle' | 'memory'>(this, {
      handle: observable.ref,
      memory: observable.ref,
    });
  }

  get overrides(): WorkerArchiveOverrides {
    return {
      archivedIds: new Set(this.state.archivedWorkerIds),
      keptIds: new Set(this.state.keptWorkerIds),
    };
  }

  /** Project Agents whose put-away workers are listed. */
  get shownAgentIds(): ReadonlySet<string> {
    return new Set(this.state.shownAgentIds);
  }

  /** A stable text of the whole state, for memo keys. */
  get key(): string {
    const { archivedWorkerIds, keptWorkerIds, shownAgentIds } = this.state;
    return [archivedWorkerIds, keptWorkerIds, shownAgentIds].map((ids) => ids.join(',')).join('|');
  }

  archive(workerId: string): void {
    this.update((current) => ({
      ...current,
      keptWorkerIds: without(current.keptWorkerIds, workerId),
      archivedWorkerIds: [...without(current.archivedWorkerIds, workerId), workerId],
    }));
  }

  bringBack(workerId: string): void {
    this.update((current) => ({
      ...current,
      archivedWorkerIds: without(current.archivedWorkerIds, workerId),
      keptWorkerIds: [...without(current.keptWorkerIds, workerId), workerId],
    }));
  }

  toggleShown(agentId: string): void {
    this.update((current) => ({
      ...current,
      shownAgentIds: current.shownAgentIds.includes(agentId)
        ? without(current.shownAgentIds, agentId)
        : [...current.shownAgentIds, agentId],
    }));
  }

  /** Binds the memento once the client exists. Safe to call on every read. */
  attach(): void {
    if (this.handle) return;
    try {
      this.handle = getMementoClient()
        .subject(appSubject({}))
        .handle(projectAgentWorkerArchiveMemento);
    } catch {
      // The memento client is not initialised yet; keep the in-memory state.
    }
  }

  /** Drops the binding and the in-memory state. */
  resetForTests(): void {
    this.handle = undefined;
    this.memory = projectAgentWorkerArchiveMemento.default;
  }

  private update(change: (current: State) => State): void {
    this.attach();
    if (this.handle) this.handle.update(change);
    else this.memory = change(this.memory);
  }

  private get state(): State {
    return this.handle?.value ?? this.memory;
  }
}

export const workerArchiveStore = new WorkerArchiveStore();
