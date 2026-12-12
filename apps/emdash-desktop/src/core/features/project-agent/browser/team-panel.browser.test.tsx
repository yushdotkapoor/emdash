import '@emdash/ui/style.css';
import '../../../../renderer/index.css';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import type { AgentMessage } from '@core/primitives/project-agent/api/types';
import { queryClient } from '@core/primitives/query/browser/query-client';
import {
  makeAgent,
  makeRule,
  makeTeam,
  makeWorker,
  PROJECT_ID,
  seedProjectAgentsSetting,
  seedProjectAgentWire,
  type ProjectAgentWireFake,
} from '../api/browser/testing/fixtures';
import { workerArchiveStore } from '../api/browser/worker-archive-store';

const h = vi.hoisted(() => ({
  confirm: vi.fn(async (_args: unknown) => ({ success: true as boolean })),
  openReport: vi.fn(async (_args: unknown) => ({ success: false })),
}));

vi.mock('@core/manifests/browser/modal-api', () => ({
  useOpenModal: (id: string) => (id === 'projectAgentReportModal' ? h.openReport : h.confirm),
  // The plan's worker chips reach the task view, whose modules import this.
  openModal: vi.fn(),
  useModalController: () => ({ dismiss: vi.fn(), complete: vi.fn() }),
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

import { TeamPanel } from './team-panel';

const AGENT_TASK = 'task-agent-1';
const snapshotRule = {
  id: 'rule-1',
  title: 'Run checks before committing',
  body: 'Snapshot text: run format and lint.',
  category: 'pre-commit' as const,
};
const investigator = makeWorker({
  id: 'w-investigate',
  title: 'Investigate flaky test',
  role: 'investigator',
  tier: 'light',
  tierReason: 'Reading only',
  requestedModel: 'sonnet',
  effectiveModel: 'sonnet',
  status: 'reported',
  createdAt: 1,
});
const implementer = makeWorker({
  id: 'w-fix',
  title: 'Fix retry logic',
  role: 'implementer',
  tier: 'max',
  tierReason: 'Touches the scheduler core',
  requestedModel: 'opus',
  effectiveModel: 'default',
  provider: 'gone',
  rules: [snapshotRule],
  status: 'running',
  createdAt: 2,
});

function message(id: string, body: string, createdAt: number): AgentMessage {
  return {
    id,
    projectId: PROJECT_ID,
    projectAgentId: 'agent-1',
    from: { kind: 'worker', id: 'w-fix' },
    to: { kind: 'project-agent', id: 'agent-1' },
    body,
    inReplyTo: null,
    createdAt,
    deliveredAt: createdAt,
  };
}

let container: HTMLDivElement;
let root: Root;
let wire: ProjectAgentWireFake;
const stopWorker = vi.fn(async (_input: { workerId: string }) => ({
  success: true,
  data: undefined,
}));
const listRules = vi.fn(async () => [
  makeRule({ id: 'rule-1', body: 'EDITED LATER: something else' }),
]);

function mount(taskId = AGENT_TASK) {
  container = document.createElement('div');
  container.style.cssText = 'width: 360px; height: 700px;';
  document.body.appendChild(container);
  root = createRoot(container);
  flushSync(() => root.render(<TeamPanel projectId={PROJECT_ID} taskId={taskId} />));
}

beforeEach(() => {
  workerArchiveStore.resetForTests();
  // Most tests are about the cards themselves: keep the finished fixture in view.
  workerArchiveStore.bringBack('w-investigate');
  vi.clearAllMocks();
  h.confirm.mockImplementation(async () => ({ success: true }));
  queryClient.clear();
  seedProjectAgentsSetting(true);
  wire = seedProjectAgentWire(
    {
      listRules,
      stopWorker,
      listMessages: async () => [
        message('m1', 'Starting on the retry logic.', 10),
        message('m2', '<b>Done</b>, branch pushed.', 20),
      ],
    },
    makeTeam({
      warnings: ['Loop guard tripped for "Fix retry logic"'],
      agents: [
        makeAgent({
          taskId: AGENT_TASK,
          rollup: 'working',
          workers: [investigator, implementer],
          reports: [
            {
              name: 'worker-investigate.md',
              title: 'Investigate flaky test',
              planItemId: null,
              workerId: 'w-investigate',
              reportCount: 1,
              path: '/data/project-agent-reports/worker-investigate.md',
            },
          ],
        }),
      ],
    })
  );
});

afterEach(async () => {
  flushSync(() => root.unmount());
  container.remove();
  await wire.dispose();
});

const card = (title: string) => page.getByRole('article', { name: title });

it('renders a card per worker with role, status, tier and reason', async () => {
  mount();
  await expect.element(card('Investigate flaky test')).toBeVisible();
  await expect.element(card('Fix retry logic')).toBeVisible();

  await card('Fix retry logic')
    .getByRole('button', { name: /Show details/ })
    .click();
  const fix = card('Fix retry logic').element();
  expect(fix.textContent).toContain('Implementer');
  expect(fix.textContent).toContain('Working');
  expect(fix.textContent).toContain('Max');
  expect(fix.textContent).toContain('Touches the scheduler core');
  const investigate = card('Investigate flaky test').element();
  expect(investigate.textContent).toContain('Investigator');
  expect(investigate.textContent).toContain('Reported');
  expect(investigate.textContent).toContain('Light');

  await expect.element(page.getByText('Loop guard tripped for "Fix retry logic"')).toBeVisible();
});

it('marks a worker whose provider runs a different model than requested', async () => {
  mount();
  await expect.element(card('Fix retry logic')).toBeVisible();
  const fix = card('Fix retry logic');
  // The effective model is what is shown.
  expect(fix.element().querySelector('[data-worker-model]')?.textContent).toBe('default');
  await expect
    .element(fix.getByRole('img', { name: 'Requested opus, running default' }))
    .toBeVisible();
  // No mark when they agree.
  expect(
    card('Investigate flaky test').element().querySelector('[data-model-mismatch]')
  ).toBeNull();
});

it('shows the rule text the worker was given, not the current rule', async () => {
  mount();
  const fix = card('Fix retry logic');
  await fix.getByRole('button', { name: /Show details/ }).click();
  await card('Investigate flaky test')
    .getByRole('button', { name: /Show details/ })
    .click();
  await fix.getByRole('button', { name: '1 rule' }).click();
  await expect.element(fix.getByText('Run checks before committing')).toBeVisible();
  await expect.element(fix.getByText('Snapshot text: run format and lint.')).toBeVisible();
  expect(container.textContent).not.toContain('EDITED LATER');
  await expect.element(card('Investigate flaky test').getByText('0 rules')).toBeVisible();
});

it('links a worker to its report file and shows none of the report in the panel', async () => {
  mount();
  const investigate = card('Investigate flaky test');
  const link = investigate.getByRole('button', { name: 'Report' });
  await expect.element(link).toBeVisible();
  expect(container.textContent).not.toContain('The retry test is flaky');
  await link.click();
  expect(h.openReport).toHaveBeenCalledWith({
    projectAgentId: 'agent-1',
    name: 'worker-investigate.md',
    title: 'Investigate flaky test',
  });
  // A worker that has not reported has no file to link to.
  expect(card('Fix retry logic').element().querySelector('[data-report-file]')).toBeNull();
});

it('stops a worker only after the confirmation', async () => {
  h.confirm.mockImplementationOnce(async () => ({ success: false }));
  mount();
  const stop = card('Fix retry logic').getByRole('button', { name: 'Stop' });
  await stop.click();
  expect(h.confirm).toHaveBeenCalledTimes(1);
  await Promise.resolve();
  expect(stopWorker).not.toHaveBeenCalled();

  await stop.click();
  await vi.waitFor(() => expect(stopWorker).toHaveBeenCalledTimes(1));
  expect(stopWorker.mock.calls[0]?.[0]).toEqual({ workerId: 'w-fix' });
  // A worker that has finished has nothing to stop.
  expect(
    card('Investigate flaky test').element().querySelector('button[data-worker-stop]')
  ).toBeNull();
});

it('lists the team messages newest last, as plain text', async () => {
  mount();
  await page.getByRole('region', { name: 'Messages' }).getByRole('button').click();
  await expect.element(page.getByText('<b>Done</b>, branch pushed.')).toBeVisible();
  const bodies = Array.from(container.querySelectorAll('[data-team-message]')).map(
    (el) => el.querySelector('[data-message-body]')?.textContent
  );
  expect(bodies).toEqual(['Starting on the retry logic.', '<b>Done</b>, branch pushed.']);
  expect(container.querySelector('[data-team-message] b')).toBeNull();
  // Sender and recipient are named.
  expect(container.querySelector('[data-team-message]')?.textContent).toContain('Fix retry logic');
  expect(container.querySelector('[data-team-message]')?.textContent).toContain('Release manager');
});

it('is laid out as Tasks, then Workers, then Messages, and never says "team"', async () => {
  mount();
  await expect.element(card('Fix retry logic')).toBeVisible();
  const headings = Array.from(container.querySelectorAll('h3')).map((el) => el.textContent);
  expect(headings).toEqual(['Tasks', 'Workers', 'Messages']);
  const workers = page.getByRole('region', { name: 'Workers' });
  await expect.element(workers.getByRole('article', { name: 'Fix retry logic' })).toBeVisible();
  await expect.element(page.getByRole('region', { name: 'Tasks' })).toBeVisible();
  expect(
    Array.from(container.querySelectorAll('h2, h3, [aria-label]'))
      .map(
        (el) =>
          `${el.tagName === 'H2' || el.tagName === 'H3' ? el.textContent : ''} ${el.getAttribute('aria-label') ?? ''}`
      )
      .join('\n')
  ).not.toMatch(/\b(team|plan)\b/i);
});

it('says so when the task has no Project Agent or no workers', async () => {
  wire.team.set(makeTeam({ agents: [makeAgent({ taskId: AGENT_TASK, workers: [] })] }));
  mount();
  await expect.element(page.getByText('No workers yet')).toBeVisible();
});

it('puts a finished worker under one line that opens', async () => {
  workerArchiveStore.resetForTests();
  mount();
  await expect.element(page.getByText('1 finished')).toBeInTheDocument();
  expect(page.getByText('Investigate flaky test').query()).toBeNull();
  (page.getByText('1 finished').element() as HTMLElement).click();
  await expect.element(page.getByText('Investigate flaky test')).toBeInTheDocument();
});

it("shows each worker's agent before its name", async () => {
  mount();
  const investigate = card('Investigate flaky test');
  await expect.element(investigate.getByTitle('Claude Code')).toBeInTheDocument();
  // An agent that is no longer installed still shows, under its raw id.
  await expect.element(card('Fix retry logic').getByTitle('gone')).toBeInTheDocument();

  // Tailwind does not run in this test project, so "before" is checked in document order.
  const logo = investigate.getByTitle('Claude Code').element();
  const name = investigate.getByText('Investigate flaky test').element();
  expect(logo.compareDocumentPosition(name) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it("lines up a worker's details and report links with its name, not its logo", async () => {
  mount();
  const investigate = card('Investigate flaky test');
  const reports = investigate.getByRole('list', { name: 'Reports' });
  await expect.element(reports).toBeVisible();
  const nameLeft = () =>
    investigate.getByText('Investigate flaky test').element().getBoundingClientRect().left;
  expect(reports.element().getBoundingClientRect().left).toBeGreaterThanOrEqual(nameLeft());

  await investigate.getByRole('button', { name: /Show details/ }).click();
  const detail = investigate.getByText('Reading only').element();
  expect(detail.getBoundingClientRect().left).toBeGreaterThanOrEqual(nameLeft());
});
