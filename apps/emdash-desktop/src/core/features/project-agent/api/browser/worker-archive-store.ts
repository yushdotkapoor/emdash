import { makeAutoObservable, observable } from 'mobx';
import { getMementoClient, type MementoHandle } from '@core/primitives/mementos/browser';
import { appSubject } from '@core/primitives/subjects/api';
import {
  projectAgentWorkerArchiveMemento,
  type ProjectAgentWorkerArchiveState,
} from '../../contributions/mementos';
import type { WorkerArchiveOverrides } from './worker-archive';

type State = ProjectAgentWorkerArchiveState;

const CLOCK_TICK_MS = 5 * 60 * 1000;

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
  /**
   * The time the lists judge idle workers at. It moves on every few minutes once attached, so
   * a worker that passes its follow-up window is put away even when nothing else changes.
   */
  now = Date.now();
  private handle: MementoHandle<State> | undefined = undefined;
  private memory: State = projectAgentWorkerArchiveMemento.default;
  private clock: ReturnType<typeof setInterval> | undefined = undefined;

  constructor() {
    makeAutoObservable<WorkerArchiveStore, 'handle' | 'memory' | 'clock'>(this, {
      handle: observable.ref,
      memory: observable.ref,
      clock: false,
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

  /** Binds the memento once the client exists and starts the clock. Safe to call on every read. */
  attach(): void {
    this.clock ??= setInterval(() => this.tick(), CLOCK_TICK_MS);
    if (this.handle) return;
    try {
      this.handle = getMementoClient()
        .subject(appSubject({}))
        .handle(projectAgentWorkerArchiveMemento);
    } catch {
      // The memento client is not initialised yet; keep the in-memory state.
    }
  }

  tick(): void {
    this.now = Date.now();
  }

  /** Drops the binding, the clock and the in-memory state. */
  resetForTests(): void {
    clearInterval(this.clock);
    this.clock = undefined;
    this.now = Date.now();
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
