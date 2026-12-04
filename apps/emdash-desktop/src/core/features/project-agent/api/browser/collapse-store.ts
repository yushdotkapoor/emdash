import { makeAutoObservable, observable } from 'mobx';
import { getMementoClient, type MementoHandle } from '@core/primitives/mementos/browser';
import { appSubject } from '@core/primitives/subjects/api';
import {
  projectAgentSidebarMemento,
  type ProjectAgentSidebarState,
} from '../../contributions/mementos';

/**
 * Which Project Agents are collapsed in the left sidebar. Persisted through the
 * `project-agent.sidebar` memento, attached on first use; until the memento client exists
 * (and in isolated tests) the state lives in memory.
 */
class ProjectAgentCollapseStore {
  private handle: MementoHandle<ProjectAgentSidebarState> | undefined = undefined;
  private memory: ProjectAgentSidebarState = projectAgentSidebarMemento.default;

  constructor() {
    makeAutoObservable<ProjectAgentCollapseStore, 'handle' | 'memory'>(this, {
      handle: observable.ref,
      memory: observable.ref,
    });
  }

  get collapsedIds(): ReadonlySet<string> {
    return new Set(this.state.collapsedProjectAgentIds);
  }

  isCollapsed(agentId: string): boolean {
    return this.state.collapsedProjectAgentIds.includes(agentId);
  }

  toggle(agentId: string): void {
    this.attach();
    const update = (current: ProjectAgentSidebarState): ProjectAgentSidebarState => ({
      ...current,
      collapsedProjectAgentIds: current.collapsedProjectAgentIds.includes(agentId)
        ? current.collapsedProjectAgentIds.filter((id) => id !== agentId)
        : [...current.collapsedProjectAgentIds, agentId],
    });
    if (this.handle) this.handle.update(update);
    else this.memory = update(this.memory);
  }

  /** Binds the memento once the client exists. Safe to call on every read. */
  attach(): void {
    if (this.handle) return;
    try {
      this.handle = getMementoClient().subject(appSubject({})).handle(projectAgentSidebarMemento);
    } catch {
      // The memento client is not initialised yet; keep the in-memory state.
    }
  }

  /** Drops the binding and the in-memory state. */
  resetForTests(): void {
    this.handle = undefined;
    this.memory = projectAgentSidebarMemento.default;
  }

  private get state(): ProjectAgentSidebarState {
    return this.handle?.value ?? this.memory;
  }
}

export const projectAgentCollapseStore = new ProjectAgentCollapseStore();
