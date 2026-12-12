import '@emdash/ui/style.css';
import '../../../../../renderer/index.css';
import { makeAutoObservable, observable, runInAction } from 'mobx';
import type { ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { projectAgentCollapseStore } from '@core/features/project-agent/api/browser/collapse-store';
import {
  makeAgent,
  makeTeam,
  makeWorker,
  PROJECT_ID,
  seedProjectAgentsSetting,
  seedProjectAgentWire,
  type ProjectAgentWireFake,
} from '@core/features/project-agent/api/browser/testing/fixtures';
import { workerArchiveStore } from '@core/features/project-agent/api/browser/worker-archive-store';

// The sidebar list, its task rows and the nesting hook run for real against a seeded wire
// fake; only the stores and neighbouring slices the rows read are replaced.

type FakeTask = {
  state: 'provisioned';
  isBootstrapping: false;
  data: {
    id: string;
    name: string;
    type: string;
    isPinned: boolean;
    conversations: Record<string, number>;
  };
  setPinned: () => void;
};
type Row =
  | { kind: 'project'; projectId: string }
  | { kind: 'task'; projectId: string; taskId: string };

const h = vi.hoisted(() => ({
  store: null as unknown,
  tasks: new Map<string, unknown>(),
  nav: { view: 'project' as 'project' | 'task', params: {} as Record<string, string> },
  navigate: vi.fn(),
  paneOpen: vi.fn(),
  openModals: {} as Record<string, ReturnType<typeof vi.fn>>,
  manager: { archiveTask: vi.fn(async () => {}), deleteTasks: vi.fn(async () => {}) },
  conversations: new Map<string, { conversations: Map<string, unknown> }>(),
}));

vi.mock('@core/features/workbench/contributions/browser/app-stores', () => ({
  getSidebarStore: () => h.store,
}));
vi.mock('./project-item', () => ({
  SidebarProjectItem: ({ projectId }: { projectId: string }) => (
    <div data-sidebar-row="project">{projectId}</div>
  ),
}));
vi.mock('@core/primitives/navigation/browser/navigation-hooks', () => ({
  useWorkspaceSlots: () => ({ currentView: h.nav.view }),
  useViewParams: (def: { id: string }) => (h.nav.view === def.id ? h.nav.params : undefined),
  useNavigate: () => ({ navigate: h.navigate }),
}));
vi.mock('@core/features/tasks/api/browser/task-state/task-selectors', () => ({
  getTaskStore: (_projectId: string, taskId: string) => h.tasks.get(taskId),
  getTaskManagerStore: () => h.manager,
}));
vi.mock('@core/features/source-control/api/browser/stores/task-source-control-selectors', () => ({
  getTaskGitCheckoutStore: () => null,
  getTaskPrAssociationStore: () => ({ pullRequests: [] }),
}));
vi.mock('@core/features/tasks/contributions/browser/task-context-menu', () => ({
  // The real menu opens on right-click; the test reaches its two actions through buttons.
  TaskContextMenu: (props: {
    children: ReactNode;
    canPin: boolean;
    onArchive: () => void;
    onDelete: () => void;
  }) => (
    <div data-can-pin={props.canPin}>
      {props.children}
      <button type="button" data-menu="archive" onClick={props.onArchive} />
      <button type="button" data-menu="delete" onClick={props.onDelete} />
    </div>
  ),
}));
vi.mock('@core/features/tasks/contributions/browser/task-git-diff-stats', () => ({
  TaskGitDiffStats: () => null,
}));
vi.mock('@core/features/workbench/api/browser/task-composition-selectors', () => ({
  getTaskWorkspace: () => undefined,
  getTaskComposition: () => ({ paneLayout: { open: h.paneOpen } }),
}));
vi.mock('@core/features/conversations/api/browser/stores/conversation-registry', () => ({
  conversationRegistry: { get: (taskId: string) => h.conversations.get(taskId) },
}));
vi.mock('@core/features/workbench/browser/sidebar/task-sidebar-agent-status', () => ({
  TaskSidebarTrailingSlot: () => <span data-trailing="task" />,
}));
vi.mock('@core/manifests/browser/modal-api', () => ({
  useOpenModal: (id: string) => (h.openModals[id] ??= vi.fn(async () => ({ success: false }))),
}));
vi.mock('@core/features/settings/api/browser/use-app-settings-key', () => ({
  useAppSettingsKey: () => ({ value: {} }),
}));
vi.mock('@root/src/core/services/pull-requests/api', () => ({ selectCurrentPr: () => null }));
vi.mock('@root/src/core/services/pull-requests/browser/components/pr-badge', () => ({
  PrBadge: () => null,
}));

vi.mock('@core/features/agents/api/browser/use-agent-metadata', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useAgentMetadata: () => ({
    data: [
      { id: 'claude', name: 'Claude Code' },
      { id: 'codex', name: 'Codex' },
    ],
  }),
  useAgentIcon: () => undefined,
}));

import { SidebarVirtualList } from './sidebar-virtual-list';

class FakeSidebarStore {
  rows: Row[];
  setTaskOrder = vi.fn();
  setProjectOrder = vi.fn();
  taskSortBy = 'created-at' as const;
  constructor(rows: Row[]) {
    this.rows = rows;
    makeAutoObservable(this, { setTaskOrder: false, setProjectOrder: false, rows: observable.ref });
  }
  get sidebarRows(): Row[] {
    return this.rows;
  }
  get expandedProjectIds(): ReadonlySet<string> {
    return new Set([PROJECT_ID]);
  }
  get orderedProjects() {
    return [{ state: 'unregistered', id: PROJECT_ID }];
  }
}

function task(id: string, name: string, type = 'task'): FakeTask {
  return {
    state: 'provisioned',
    isBootstrapping: false,
    data: { id, name, type, isPinned: false, conversations: {} },
    setPinned: () => {},
  };
}

const AGENT_TASK = 'task-agent-1';
// Every worker is a task of its own; only the implementer's has a worktree.
const workers = [
  makeWorker({
    id: 'w-investigate',
    title: 'Investigate flaky test',
    createdAt: 1,
    status: 'reported',
    ownsTask: true,
    taskId: 'task-worker-investigate',
    conversationId: 'conversation-investigate',
  }),
  makeWorker({
    id: 'w-fix',
    title: 'Fix retry logic',
    createdAt: 2,
    role: 'implementer',
    tier: 'standard',
    ownsTask: true,
    taskId: 'task-worker-fix',
    conversationId: 'conversation-fix',
  }),
  makeWorker({
    id: 'w-review',
    title: 'Review: fix retry logic',
    createdAt: 3,
    role: 'reviewer',
    tier: 'standard',
    ownsTask: true,
    taskId: 'task-worker-review',
    conversationId: 'conversation-review',
    targetWorkerId: 'w-fix',
    status: 'spawning',
    provider: 'codex',
  }),
];

let container: HTMLDivElement;
let root: Root;
let wire: ProjectAgentWireFake;
let store: FakeSidebarStore;

function mount() {
  container = document.createElement('div');
  container.style.cssText = 'width: 320px; height: 600px; display: flex; flex-direction: column;';
  document.body.appendChild(container);
  root = createRoot(container);
  flushSync(() => root.render(<SidebarVirtualList />));
}

function unmount() {
  flushSync(() => root.unmount());
  container.remove();
}

function rowLabels(): string[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>('[data-sidebar-row], [data-active], .group\\/row')
  )
    .filter((el) => el.matches('[data-sidebar-row="worker"], .group\\/row'))
    .map((el) => el.querySelector('button[aria-label^="Open "]')?.getAttribute('aria-label') ?? '');
}

beforeEach(() => {
  vi.clearAllMocks();
  h.openModals = {};
  h.nav = { view: 'project', params: {} };
  h.tasks = new Map<string, unknown>([
    [AGENT_TASK, task(AGENT_TASK, 'Release manager', 'project-agent')],
    ['task-plain', task('task-plain', 'some ordinary task')],
  ]);
  h.conversations = new Map([
    ['task-worker-fix', { conversations: new Map([['conversation-fix', {}]]) }],
    ['task-worker-investigate', { conversations: new Map([['conversation-investigate', {}]]) }],
  ]);
  store = new FakeSidebarStore([
    { kind: 'project', projectId: PROJECT_ID },
    { kind: 'task', projectId: PROJECT_ID, taskId: AGENT_TASK },
    { kind: 'task', projectId: PROJECT_ID, taskId: 'task-plain' },
  ]);
  h.store = store;
  projectAgentCollapseStore.resetForTests();
  workerArchiveStore.resetForTests();
  // Most tests are about the rows themselves: keep the finished fixtures in view.
  for (const id of ['w-investigate', 'w-fix', 'w-review', 'w-earlier']) {
    workerArchiveStore.bringBack(id);
  }
  seedProjectAgentsSetting(true);
  wire = seedProjectAgentWire(
    { restartWorker, restartProjectAgent, removeWorker },
    makeTeam({ agents: [makeAgent({ taskId: AGENT_TASK, rollup: 'working', workers })] })
  );
});

afterEach(async () => {
  unmount();
  await wire.dispose();
});

const restartWorker = vi.fn(async (_input: { workerId: string }) => ({
  success: true,
  data: undefined,
}));
const removeWorker = vi.fn(async (_input: { workerId: string }) => ({
  success: true,
  data: undefined,
}));
const restartProjectAgent = vi.fn(async (_input: { projectAgentId: string }) => ({
  success: true,
  data: undefined,
}));

const workerRow = (title: string) => page.getByRole('button', { name: `Open worker ${title}` });

it('renders the workers indented under their Project Agent, in creation order', async () => {
  mount();
  await expect.element(workerRow('Review: fix retry logic')).toBeVisible();

  await vi.waitFor(() =>
    expect(rowLabels()).toEqual([
      'Open task Release manager',
      'Open worker Investigate flaky test',
      'Open worker Fix retry logic',
      'Open worker Review: fix retry logic',
      'Open task some ordinary task',
    ])
  );
  // Tailwind does not run in this test project, so the indent is checked by class: task rows
  // under a project use pl-8, worker rows one step deeper.
  const agentRow = container.querySelector<HTMLElement>('.group\\/row:not([data-sidebar-row])')!;
  const firstWorker = container.querySelector<HTMLElement>('[data-sidebar-row="worker"]')!;
  expect(agentRow.className).toContain('pl-8');
  expect(firstWorker.className).toContain('pl-12');
  // The row names the worker only; its model tier is not shown.
  expect(firstWorker.textContent).not.toContain('Light');
});

it('hides the workers when collapsed and stays collapsed across a remount', async () => {
  mount();
  await expect.element(workerRow('Fix retry logic')).toBeVisible();

  await page.getByRole('button', { name: 'Collapse Release manager' }).click();
  await vi.waitFor(() => expect(container.querySelector('[data-sidebar-row="worker"]')).toBeNull());
  await expect
    .element(page.getByRole('button', { name: 'Open task Release manager' }))
    .toBeVisible();

  unmount();
  mount();
  await expect.element(page.getByRole('button', { name: 'Expand Release manager' })).toBeVisible();
  expect(container.querySelector('[data-sidebar-row="worker"]')).toBeNull();

  await page.getByRole('button', { name: 'Expand Release manager' }).click();
  await expect.element(workerRow('Fix retry logic')).toBeVisible();
});

it('rolls the status up: awaiting input wins as soon as any worker awaits input', async () => {
  mount();
  await vi.waitFor(() =>
    expect(
      container.querySelector('[data-sidebar-rollup]')?.getAttribute('data-sidebar-rollup')
    ).toBe('working')
  );

  wire.team.set(
    makeTeam({
      agents: [
        makeAgent({
          taskId: AGENT_TASK,
          rollup: 'awaiting-input',
          workers: workers.map((w) => (w.id === 'w-fix' ? { ...w, status: 'awaiting-input' } : w)),
        }),
      ],
    })
  );
  await vi.waitFor(() =>
    expect(
      container.querySelector('[data-sidebar-rollup]')?.getAttribute('data-sidebar-rollup')
    ).toBe('awaiting-input')
  );
  // The worker's own row shows it too.
  const fixRow = workerRow('Fix retry logic').element().closest('[data-sidebar-row="worker"]')!;
  expect(fixRow.querySelector('[data-status]')?.getAttribute('data-status')).toBe('awaiting-input');
});

it('shows finished work as unread only until its chat has been read', async () => {
  const seen = observable.box(false);
  const reported = workers.map((w) =>
    w.id === 'w-fix' ? { ...w, status: 'reported' as const } : w
  );
  h.conversations = new Map([
    [
      AGENT_TASK,
      {
        conversations: new Map([
          [
            'conversation-agent-1',
            {
              // Task rows read each chat's agent for the logo.
              data: { providerId: 'claude' },
              get seen() {
                return seen.get();
              },
            },
          ],
        ]),
      },
    ],
    [
      'task-worker-fix',
      {
        conversations: new Map([
          [
            'conversation-fix',
            {
              get seen() {
                return seen.get();
              },
            },
          ],
        ]),
      },
    ],
  ]);
  wire.team.set(
    makeTeam({
      agents: [makeAgent({ taskId: AGENT_TASK, rollup: 'completed', workers: reported })],
    })
  );
  mount();
  const rollup = () => container.querySelector('[data-sidebar-rollup]');
  const fixRow = () =>
    workerRow('Fix retry logic').element().closest('[data-sidebar-row="worker"]')!;
  await vi.waitFor(() => expect(rollup()?.getAttribute('data-sidebar-rollup')).toBe('completed'));
  expect(fixRow().querySelector('[data-status]')?.getAttribute('data-status')).toBe('completed');

  runInAction(() => seen.set(true));

  await vi.waitFor(() => expect(rollup()).toBeNull());
  expect(fixRow().querySelector('[data-status]')).toBeNull();
  expect(fixRow().querySelector('[aria-label="Reported"]')).not.toBeNull();
});

it('opens the worker task and its chat tab on click', async () => {
  mount();
  await workerRow('Fix retry logic').click();

  expect(h.navigate).toHaveBeenCalledTimes(1);
  const ref = h.navigate.mock.calls[0]?.[0] as { viewId: string; params: unknown };
  expect(ref.viewId).toBe('task');
  expect(ref.params).toEqual({ projectId: PROJECT_ID, taskId: 'task-worker-fix' });
  await vi.waitFor(() =>
    expect(h.paneOpen).toHaveBeenCalledWith(
      'acp-chat',
      { conversationId: 'conversation-fix' },
      { preview: false }
    )
  );
});

it('opens a read-only worker in its own task, not in the Project Agent task', async () => {
  mount();
  await workerRow('Investigate flaky test').click();

  const ref = h.navigate.mock.calls[0]?.[0] as { viewId: string; params: unknown };
  expect(ref.viewId).toBe('task');
  expect(ref.params).toEqual({ projectId: PROJECT_ID, taskId: 'task-worker-investigate' });
  await vi.waitFor(() =>
    expect(h.paneOpen).toHaveBeenCalledWith(
      'acp-chat',
      { conversationId: 'conversation-investigate' },
      { preview: false }
    )
  );
});

it('marks the row of the worker whose task is open, whatever its role', async () => {
  h.nav = {
    view: 'task',
    params: { projectId: PROJECT_ID, taskId: 'task-worker-investigate' },
  };
  mount();
  await expect.element(workerRow('Investigate flaky test')).toBeVisible();

  const rowOf = (title: string) =>
    workerRow(title).element().closest<HTMLElement>('[data-sidebar-row="worker"]')!;
  expect(rowOf('Investigate flaky test').getAttribute('data-active')).toBe('true');
  expect(rowOf('Fix retry logic').hasAttribute('data-active')).toBe(false);
});

it('still lists and opens a worker of an earlier build that shares its agent task', async () => {
  h.conversations.set(AGENT_TASK, {
    conversations: new Map([
      ['conversation-agent-1', { data: { providerId: 'claude' } }],
      ['conversation-earlier', { data: { providerId: 'claude' } }],
    ]),
  });
  wire.team.set(
    makeTeam({
      agents: [
        makeAgent({
          taskId: AGENT_TASK,
          workers: [
            makeWorker({
              id: 'w-earlier',
              title: 'Earlier investigation',
              ownsTask: false,
              taskId: AGENT_TASK,
              conversationId: 'conversation-earlier',
              status: 'stopped',
            }),
          ],
        }),
      ],
    })
  );
  mount();
  await workerRow('Earlier investigation').click();

  const ref = h.navigate.mock.calls[0]?.[0] as { viewId: string; params: unknown };
  expect(ref.params).toEqual({ projectId: PROJECT_ID, taskId: AGENT_TASK });
  await vi.waitFor(() =>
    expect(h.paneOpen).toHaveBeenCalledWith(
      'acp-chat',
      { conversationId: 'conversation-earlier' },
      { preview: false }
    )
  );
});

it("opens the Project Agent's own chat on click, even when a worker shares its task", async () => {
  h.conversations.set(AGENT_TASK, {
    conversations: new Map([
      ['conversation-agent-1', { data: { providerId: 'claude' } }],
      ['conversation-shared-worker', { data: { providerId: 'claude' } }],
    ]),
  });
  mount();
  await page.getByText('Release manager').click();

  const ref = h.navigate.mock.calls[0]?.[0] as { viewId: string; params: unknown };
  expect(ref.params).toEqual({ projectId: PROJECT_ID, taskId: AGENT_TASK });
  await vi.waitFor(() =>
    expect(h.paneOpen).toHaveBeenCalledWith(
      'acp-chat',
      { conversationId: 'conversation-agent-1' },
      { preview: false }
    )
  );
});

it('does nothing when a worker row is dragged', async () => {
  mount();
  await expect.element(workerRow('Fix retry logic')).toBeVisible();
  const source = workerRow('Fix retry logic').element().getBoundingClientRect();
  const target = page
    .getByRole('button', { name: 'Open task some ordinary task' })
    .element()
    .getBoundingClientRect();

  const pointer = (type: string, x: number, y: number, buttons: number) =>
    document.elementFromPoint(x, y)!.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        isPrimary: true,
        pointerId: 1,
        button: 0,
        buttons,
        clientX: x,
        clientY: y,
      })
    );
  const x = source.left + 20;
  pointer('pointerdown', x, source.top + 10, 1);
  for (let step = 1; step <= 8; step++) {
    document.dispatchEvent(
      new PointerEvent('pointermove', {
        bubbles: true,
        isPrimary: true,
        pointerId: 1,
        buttons: 1,
        clientX: x,
        clientY: source.top + 10 + ((target.top - source.top) * step) / 8,
      })
    );
  }
  document.dispatchEvent(
    new PointerEvent('pointerup', {
      bubbles: true,
      isPrimary: true,
      pointerId: 1,
      clientX: x,
      clientY: target.top + 10,
    })
  );

  await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
  expect(store.setTaskOrder).not.toHaveBeenCalled();
  expect(store.setProjectOrder).not.toHaveBeenCalled();
  expect(rowLabels()).toEqual([
    'Open task Release manager',
    'Open worker Investigate flaky test',
    'Open worker Fix retry logic',
    'Open worker Review: fix retry logic',
    'Open task some ordinary task',
  ]);
  // A worker row is not part of the sortable list at all.
  const row = workerRow('Fix retry logic').element().closest('[data-sidebar-row="worker"]')!;
  expect(row.parentElement?.getAttribute('data-sidebar-sortable')).toBe('false');
});

it('still reorders ordinary tasks around a Project Agent by task id', async () => {
  mount();
  await expect.element(workerRow('Fix retry logic')).toBeVisible();
  // Every draggable row is a task or project row; none is a worker.
  const sortable = Array.from(container.querySelectorAll('[data-sidebar-sortable="true"]'));
  expect(sortable).toHaveLength(3);
  expect(sortable.some((el) => el.querySelector('[data-sidebar-row="worker"]'))).toBe(false);
});

it('states what goes with a Project Agent before deleting or archiving it', async () => {
  mount();
  await expect.element(workerRow('Fix retry logic')).toBeVisible();
  const menus = container.querySelectorAll<HTMLElement>('[data-can-pin]');
  const agentMenu = menus[0]!;
  // A pinned Project Agent would leave the tree and lose its workers.
  expect(agentMenu.getAttribute('data-can-pin')).toBe('false');
  expect(menus[1]!.getAttribute('data-can-pin')).toBe('true');

  agentMenu.querySelector<HTMLButtonElement>('[data-menu="delete"]')!.click();
  expect(h.openModals.deleteTaskModal).toHaveBeenCalledWith({
    projectId: PROJECT_ID,
    tasks: [{ taskId: AGENT_TASK, taskName: 'Release manager' }],
    note: 'This also removes 3 workers and 1 worktree.',
  });

  agentMenu.querySelector<HTMLButtonElement>('[data-menu="archive"]')!.click();
  expect(h.openModals.confirmActionModal).toHaveBeenCalledTimes(1);
  const confirm = h.openModals.confirmActionModal!.mock.calls[0]?.[0] as { description: string };
  expect(confirm.description).toContain('This also removes 3 workers and 1 worktree.');
  // Dismissed: nothing is archived.
  await Promise.resolve();
  expect(h.manager.archiveTask).not.toHaveBeenCalled();

  // An ordinary task archives at once and its delete carries no note.
  menus[1]!.querySelector<HTMLButtonElement>('[data-menu="archive"]')!.click();
  expect(h.manager.archiveTask).toHaveBeenCalledWith('task-plain');
  menus[1]!.querySelector<HTMLButtonElement>('[data-menu="delete"]')!.click();
  expect(h.openModals.deleteTaskModal).toHaveBeenLastCalledWith({
    projectId: PROJECT_ID,
    tasks: [{ taskId: 'task-plain', taskName: 'some ordinary task' }],
  });
});

it('shows no Project Agent rows while the setting is off', async () => {
  seedProjectAgentsSetting(false);
  mount();
  await expect
    .element(page.getByRole('button', { name: 'Open task some ordinary task' }))
    .toBeVisible();
  expect(rowLabels()).toEqual(['Open task some ordinary task']);
});

// The test page has no stylesheet, so rows overlap and a pointer click lands on a neighbour:
// the menu is driven through the elements themselves.
const openMenu = async (name: string) => {
  const trigger = page.getByRole('button', { name: `Actions for ${name}` });
  await expect.element(trigger).toBeInTheDocument();
  (trigger.element() as HTMLElement).click();
};
const chooseItem = async (name: string) => {
  const item = page.getByRole('menuitem', { name });
  await expect.element(item).toBeInTheDocument();
  (item.element() as HTMLElement).click();
};

it('restarts a worker from its three-dot menu, only after the confirmation', async () => {
  mount();
  const confirm = (h.openModals.confirmActionModal ??= vi.fn(async () => ({ success: false })));
  await openMenu('Fix retry logic');
  await chooseItem('Restart worker');
  await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
  expect(restartWorker).not.toHaveBeenCalled();
  // Opening the menu is not opening the worker.
  expect(h.navigate).not.toHaveBeenCalled();

  confirm.mockImplementationOnce(async () => ({ success: true }));
  await openMenu('Fix retry logic');
  await chooseItem('Restart worker');
  await vi.waitFor(() => expect(restartWorker).toHaveBeenCalledTimes(1));
  expect(restartWorker.mock.calls[0]?.[0]).toEqual({ workerId: 'w-fix' });
});

it('restarts the Project Agent from its three-dot menu', async () => {
  mount();
  const confirm = (h.openModals.confirmActionModal ??= vi.fn(async () => ({ success: false })));
  confirm.mockImplementationOnce(async () => ({ success: true }));
  await openMenu('Release manager');
  await chooseItem('Restart Project Agent');
  await vi.waitFor(() => expect(restartProjectAgent).toHaveBeenCalledTimes(1));
  expect(restartProjectAgent.mock.calls[0]?.[0]).toEqual({ projectAgentId: 'agent-1' });
  expect(restartWorker).not.toHaveBeenCalled();
});

it('deletes a worker from its three-dot menu: off the team first, then its task', async () => {
  mount();
  const openDelete = (h.openModals.deleteTaskModal ??= vi.fn(async () => ({ success: false })));
  await openMenu('Fix retry logic');
  await chooseItem('Delete');
  await vi.waitFor(() => expect(openDelete).toHaveBeenCalledTimes(1));
  expect(removeWorker).not.toHaveBeenCalled();
  expect(h.manager.deleteTasks).not.toHaveBeenCalled();

  openDelete.mockImplementationOnce(async () => ({
    success: true,
    data: { deleteWorktree: true, deleteBranch: false, deleteConversations: true },
  }));
  await openMenu('Fix retry logic');
  await chooseItem('Delete');
  await vi.waitFor(() => expect(h.manager.deleteTasks).toHaveBeenCalledTimes(1));
  expect(removeWorker.mock.calls[0]?.[0]).toEqual({ workerId: 'w-fix' });
  expect(h.manager.deleteTasks).toHaveBeenCalledWith(['task-worker-fix'], {
    deleteWorktree: true,
    deleteBranch: false,
    deleteConversations: true,
  });
});

it('gives every task row a three-dot menu with what right-click offers', async () => {
  mount();
  await openMenu('some ordinary task');
  for (const name of ['Rename', 'Archive', 'Delete']) {
    await expect.element(page.getByRole('menuitem', { name })).toBeInTheDocument();
  }
  // Restarting is for Project Agents only.
  expect(page.getByRole('menuitem', { name: 'Restart Project Agent' }).query()).toBeNull();
  await chooseItem('Archive');
  await vi.waitFor(() => expect(h.manager.archiveTask).toHaveBeenCalledWith('task-plain'));
});

it('puts finished workers away under one row that opens and closes', async () => {
  workerArchiveStore.resetForTests();
  mount();
  // The investigator has reported and has no open task item; the other two are at work.
  await expect.element(page.getByText('1 finished')).toBeInTheDocument();
  expect(document.querySelectorAll('[data-sidebar-row="worker"]')).toHaveLength(2);

  (page.getByText('1 finished').element() as HTMLElement).click();
  await vi.waitFor(() =>
    expect(document.querySelectorAll('[data-sidebar-row="worker"]')).toHaveLength(3)
  );
  expect(document.querySelectorAll('[data-sidebar-row="worker"][data-archived]')).toHaveLength(1);

  // Brought back from its menu, it is an ordinary row again and the "finished" row is gone.
  const archived = document.querySelector('[data-sidebar-row="worker"][data-archived]');
  const trigger = archived ? archived.querySelector<HTMLElement>('[data-row-menu]') : null;
  expect(trigger).not.toBeNull();
  trigger?.click();
  await chooseItem('Bring back');
  await vi.waitFor(() => expect(page.getByText('1 finished').query()).toBeNull());
  expect(document.querySelectorAll('[data-sidebar-row="worker"]')).toHaveLength(3);
});

it("shows each worker's agent before its name", async () => {
  mount();
  const fix = workerRow('Fix retry logic');
  await expect.element(fix.getByTitle('Claude Code')).toBeInTheDocument();
  await expect
    .element(workerRow('Review: fix retry logic').getByTitle('Codex'))
    .toBeInTheDocument();
  // Tailwind does not run in this test project, so "before" is checked in document order.
  const logo = fix.getByTitle('Claude Code').element();
  const name = fix.getByText('Fix retry logic').element();
  expect(logo.compareDocumentPosition(name) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it("shows the agents of a task's chats before its name", async () => {
  const chat = (providerId: string) => ({ data: { providerId } });
  h.conversations.set('task-plain', {
    conversations: new Map([
      ['c-1', chat('claude')],
      ['c-2', chat('codex')],
    ]),
  });
  h.conversations.set(AGENT_TASK, { conversations: new Map([['c-agent', chat('claude')]]) });
  h.tasks.set('task-empty', task('task-empty', 'not started yet'));
  runInAction(() => {
    store.rows = [...store.rows, { kind: 'task', projectId: PROJECT_ID, taskId: 'task-empty' }];
  });
  mount();
  const taskRow = (name: string) => page.getByRole('button', { name: `Open task ${name}` });

  const plain = taskRow('some ordinary task');
  await expect.element(plain.getByTitle('Claude Code')).toBeInTheDocument();
  await expect.element(plain.getByTitle('Codex')).toBeInTheDocument();
  // Tailwind does not run in this test project, so "before" is checked in document order.
  const logo = plain.getByTitle('Codex').element();
  const name = plain.getByText('some ordinary task').element();
  expect(logo.compareDocumentPosition(name) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

  await expect.element(taskRow('Release manager').getByTitle('Claude Code')).toBeInTheDocument();
  await expect.element(taskRow('not started yet')).toBeVisible();
  expect(taskRow('not started yet').element().querySelector('[title]')).toBeNull();
});

it('truncates a long task name and keeps its logo and trailing items in the row', async () => {
  const long = 'a task name long enough to overflow the three hundred and twenty pixel sidebar';
  h.tasks.set('task-plain', task('task-plain', long));
  h.conversations.set('task-plain', {
    conversations: new Map([['c-1', { data: { providerId: 'claude' } }]]),
  });
  mount();
  const action = page.getByRole('button', { name: `Open task ${long}` });
  await expect.element(action.getByTitle('Claude Code')).toBeVisible();

  const name = action.getByText(long).element();
  expect(name.scrollWidth).toBeGreaterThan(name.clientWidth);
  const logo = action.getByTitle('Claude Code').element().getBoundingClientRect();
  expect(logo.width).toBeGreaterThan(0);
  expect(logo.right).toBeLessThanOrEqual(name.getBoundingClientRect().left);
  const row = action.element().closest<HTMLElement>('.group\\/row')!;
  const last = row.lastElementChild!.getBoundingClientRect();
  expect(last.width).toBeGreaterThan(0);
  expect(last.right).toBeLessThanOrEqual(row.getBoundingClientRect().right);
});
