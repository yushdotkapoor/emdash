import '@emdash/ui/style.css';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import type { PlanItem, PlanItemStatus } from '@core/primitives/project-agent/api/types';
import { queryClient } from '@core/primitives/query/browser/query-client';
import {
  makeAgent,
  makeTeam,
  makeWorker,
  PROJECT_ID,
  seedProjectAgentsSetting,
  seedProjectAgentWire,
  type ProjectAgentWireFake,
} from '../api/browser/testing/fixtures';

const h = vi.hoisted(() => ({ navigate: vi.fn(), openTab: vi.fn() }));

vi.mock('@core/manifests/browser/modal-api', () => ({
  useOpenModal: () => vi.fn(),
  useModalController: () => ({ dismiss: vi.fn(), complete: vi.fn() }),
}));
// Where opening a worker ends up: a navigation to its task and its chat tab opened there.
vi.mock('@core/primitives/navigation/browser/navigation-selectors', () => ({
  getNavigation: () => ({ navigate: h.navigate }),
}));
vi.mock('@core/features/tasks/contributions/views', () => ({
  taskViewDef: (params: unknown) => ({ viewId: 'task', params }),
}));
vi.mock('@core/features/workbench/api/browser/task-composition-selectors', () => ({
  getTaskComposition: () => ({ paneLayout: { open: h.openTab } }),
}));
vi.mock('@core/features/conversations/api/browser/stores/conversation-registry', () => ({
  conversationRegistry: { get: () => ({ conversations: { has: () => true } }) },
}));

// Worker cards show their agent's logo, which reads the agent list through React Query.
vi.mock('@core/features/agents/api/browser/use-agent-metadata', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useAgentMetadata: () => ({ data: [] }),
  useAgentIcon: () => undefined,
}));
import { teamPanelFocus } from '../api/browser/open-worker-chat';
import { TeamPanel } from './team-panel';

const AGENT_TASK = 'task-agent-1';
const worker = makeWorker({ id: 'w-fix', title: 'Fix retry logic', createdAt: 1 });

function item(
  id: string,
  status: PlanItemStatus,
  position: number,
  overrides: Partial<PlanItem> = {}
): PlanItem {
  return {
    id,
    projectAgentId: 'agent-1',
    title: `Item ${id}`,
    detail: '',
    status,
    position,
    workerIds: [],
    note: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

const LONG_DETAIL = Array.from({ length: 8 }, (_, i) => `Detail line ${i + 1}.`).join('\n');
const plan: PlanItem[] = [
  item('dropped', 'dropped', 0, { title: 'Rewrite the scheduler' }),
  item('done', 'done', 1, { title: 'Find the flaky test' }),
  item('review', 'in-review', 2, {
    title: 'Fix retry logic',
    detail: LONG_DETAIL,
    note: '<b>Waiting</b> on the reviewer',
    workerIds: ['w-fix', 'w-gone'],
  }),
  item('progress', 'in-progress', 3, { title: '<img src=x onerror=alert(1)>' }),
  item('blocked', 'blocked', 4, { detail: 'Short detail.' }),
  item('planned', 'planned', 5),
  item('done-2', 'done', 6),
];

let container: HTMLDivElement;
let root: Root;
let wire: ProjectAgentWireFake;

function mount() {
  container = document.createElement('div');
  container.style.cssText = 'width: 360px; height: 300px;';
  document.body.appendChild(container);
  root = createRoot(container);
  flushSync(() => root.render(<TeamPanel projectId={PROJECT_ID} taskId={AGENT_TASK} />));
}

function seed(agentPlan: PlanItem[]) {
  wire = seedProjectAgentWire(
    {},
    makeTeam({ agents: [makeAgent({ taskId: AGENT_TASK, workers: [worker], plan: agentPlan })] })
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  queryClient.clear();
  seedProjectAgentsSetting(true);
});

afterEach(async () => {
  flushSync(() => root.unmount());
  container.remove();
  teamPanelFocus.clear(AGENT_TASK);
  await wire.dispose();
});

const planSection = () => page.getByRole('region', { name: 'Tasks' });
const row = (id: string) => container.querySelector<HTMLElement>(`[data-plan-item="${id}"]`);

it('lists every item with its status, in order, dropped ones last and struck through', async () => {
  seed(plan);
  mount();
  await expect.element(planSection()).toBeVisible();
  const rows = [...container.querySelectorAll<HTMLElement>('[data-plan-item]')];
  expect(rows.map((el) => el.dataset.planItem)).toEqual([
    'done',
    'review',
    'progress',
    'blocked',
    'planned',
    'done-2',
    'dropped',
  ]);
  const pill = (id: string) => row(id)?.querySelector('[data-slot="badge"]')?.textContent;
  expect(pill('planned')).toBe('Planned');
  expect(pill('progress')).toBe('In progress');
  expect(pill('review')).toBe('In review');
  expect(pill('done')).toBe('Done');
  expect(pill('blocked')).toBe('Blocked');
  expect(pill('dropped')).toBe('Dropped');

  const droppedTitle = row('dropped')?.querySelector<HTMLElement>('[data-plan-title]');
  expect(droppedTitle?.textContent).toBe('Rewrite the scheduler');
  // The test page has no Tailwind build, so the utility class is what can be checked.
  expect(droppedTitle?.classList.contains('line-through')).toBe(true);
  const doneTitle = row('done')?.querySelector<HTMLElement>('[data-plan-title]');
  expect(doneTitle?.classList.contains('line-through')).toBe(false);
});

it('shows the plan above the workers, with progress that leaves dropped items out', async () => {
  seed(plan);
  mount();
  await expect.element(planSection()).toBeVisible();
  expect(container.querySelector('[data-plan-progress]')?.textContent).toBe('2 of 6 done');
  const section = planSection().element();
  const workerCard = page.getByRole('article', { name: 'Fix retry logic' }).element();
  expect(
    section.compareDocumentPosition(workerCard) & Node.DOCUMENT_POSITION_FOLLOWING
  ).toBeTruthy();
});

it('shows the note and the detail as plain text, the detail two lines until expanded', async () => {
  seed(plan);
  mount();
  await expect.element(planSection()).toBeVisible();
  const review = row('review') as HTMLElement;
  expect(review.querySelector('[data-plan-note]')?.textContent).toBe(
    'Note: <b>Waiting</b> on the reviewer'
  );
  expect(row('progress')?.querySelector('[data-plan-title]')?.textContent).toBe(
    '<img src=x onerror=alert(1)>'
  );
  expect(container.querySelector('[data-plan-item] b')).toBeNull();
  expect(container.querySelector('[data-plan-item] img')).toBeNull();

  const detail = review.querySelector<HTMLElement>('[data-plan-detail]') as HTMLElement;
  expect(detail.textContent).toBe(LONG_DETAIL);
  // Collapsed to two lines by the `line-clamp-2` utility (no Tailwind build in the test page).
  expect(detail.classList.contains('line-clamp-2')).toBe(true);
  const more = page.getByRole('button', { name: 'Show more' });
  expect(more.element().getAttribute('aria-expanded')).toBe('false');
  await more.click();
  expect(detail.classList.contains('line-clamp-2')).toBe(false);
  const less = page.getByRole('button', { name: 'Show less' });
  expect(less.element().getAttribute('aria-expanded')).toBe('true');
  await less.click();
  expect(detail.classList.contains('line-clamp-2')).toBe(true);
  // A short detail has nothing to expand.
  expect(row('blocked')?.querySelector('button[aria-expanded]')).toBeNull();
  expect(row('blocked')?.querySelector('[data-plan-detail]')?.textContent).toBe('Short detail.');
});

it('opens a worker from its chip, and names a removed worker without a link', async () => {
  seed(plan);
  mount();
  await expect.element(planSection()).toBeVisible();
  const review = row('review') as HTMLElement;
  expect(review.querySelector('[data-plan-worker-gone]')?.textContent).toBe('Removed worker');
  expect(review.querySelectorAll('button[data-plan-worker]')).toHaveLength(1);
  await planSection().getByRole('button', { name: 'Open worker Fix retry logic' }).click();
  expect(h.navigate).toHaveBeenCalledTimes(1);
  expect(h.navigate).toHaveBeenCalledWith({
    viewId: 'task',
    params: { projectId: PROJECT_ID, taskId: worker.taskId },
  });
  expect(h.openTab).toHaveBeenCalledWith(
    'acp-chat',
    { conversationId: worker.conversationId },
    { preview: false }
  );
});

it('says so when there is no plan, and follows the plan as it changes', async () => {
  seed([]);
  mount();
  await expect
    .element(page.getByText('No tasks yet. Ask the Project Agent to break the work down.'))
    .toBeVisible();
  expect(container.querySelector('[data-plan-progress]')).toBeNull();

  wire.team.set(
    makeTeam({
      agents: [makeAgent({ taskId: AGENT_TASK, workers: [worker], plan: [item('a', 'done', 0)] })],
    })
  );
  await vi.waitFor(() =>
    expect(container.querySelector('[data-plan-progress]')?.textContent).toBe('1 of 1 done')
  );
  expect(container.textContent).not.toContain('No tasks yet');
});

it('scrolls the plan into view when it was asked for, once', async () => {
  seed(plan);
  teamPanelFocus.request(AGENT_TASK, 'plan');
  const scrolled = vi.spyOn(HTMLElement.prototype, 'scrollIntoView');
  mount();
  await expect.element(planSection()).toBeVisible();
  await vi.waitFor(() => expect(scrolled).toHaveBeenCalledTimes(1));
  expect(scrolled.mock.instances[0]).toBe(planSection().element());
  expect(teamPanelFocus.requested(AGENT_TASK)).toBeUndefined();
  scrolled.mockRestore();
});
