import '@emdash/ui/style.css';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import {
  getChatBanners,
  registerChatBanner,
} from '@core/features/conversations/api/browser/chat-banners';
import {
  makeAgent,
  makeTeam,
  makeWorker,
  PROJECT_ID,
  seedProjectAgentsSetting,
  seedProjectAgentWire,
  type ProjectAgentWireFake,
} from '../api/browser/testing/fixtures';
import { WorkerBanner, workerChatBanner } from './worker-banner';

const worker = makeWorker({
  id: 'w-fix',
  title: 'Fix retry logic',
  role: 'implementer',
  tier: 'standard',
  taskId: 'task-worker-fix',
  conversationId: 'conversation-fix',
  ownsTask: true,
  requestedModel: 'sonnet',
  effectiveModel: null,
  rules: [
    {
      id: 'r1',
      title: 'Run checks',
      body: '<script>alert(1)</script> run lint',
      category: 'pre-commit',
    },
    { id: 'r2', title: 'Small commits', body: 'One change per commit.', category: 'general' },
  ],
});

let container: HTMLDivElement;
let root: Root;
let wire: ProjectAgentWireFake;

function mount(conversationId: string, taskId = 'task-worker-fix') {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  flushSync(() =>
    root.render(
      <WorkerBanner projectId={PROJECT_ID} taskId={taskId} conversationId={conversationId} />
    )
  );
}

beforeEach(() => {
  seedProjectAgentsSetting(true);
  wire = seedProjectAgentWire({}, makeTeam({ agents: [makeAgent({ workers: [worker] })] }));
});

afterEach(async () => {
  flushSync(() => root.unmount());
  container.remove();
  await wire.dispose();
});

it('names the Project Agent, role, tier, model and rule count for a worker conversation', async () => {
  mount('conversation-fix');
  const banner = page.getByRole('status', { name: 'Worker of Release manager' });
  await expect.element(banner).toBeVisible();
  expect(banner.element().querySelector('[data-banner-line]')?.textContent).toBe(
    'Release manager · Implementer · Standard (sonnet) · 2 rules'
  );
});

it('expands to the rules the worker was given, as plain text', async () => {
  mount('conversation-fix');
  await page.getByRole('button', { name: '2 rules' }).click();
  await expect.element(page.getByText('Small commits')).toBeVisible();
  await expect.element(page.getByText('<script>alert(1)</script> run lint')).toBeVisible();
  expect(container.querySelector('script')).toBeNull();
});

it('renders nothing for an ordinary conversation', async () => {
  mount('conversation-agent-1', 'task-agent-1');
  // Give the team model time to arrive; the banner must stay absent.
  await new Promise((resolve) => setTimeout(resolve, 150));
  expect(container.textContent).toBe('');
  expect(container.querySelector('[role="status"]')).toBeNull();
});

it('renders nothing while the setting is off', async () => {
  seedProjectAgentsSetting(false);
  mount('conversation-fix');
  await new Promise((resolve) => setTimeout(resolve, 150));
  expect(container.textContent).toBe('');
});

it('registers with the chat banner slot once, and unregisters', () => {
  mount('conversation-agent-1');
  const before = getChatBanners().length;
  const off = registerChatBanner(workerChatBanner);
  const again = registerChatBanner(workerChatBanner);
  expect(getChatBanners().filter((banner) => banner.id === workerChatBanner.id)).toHaveLength(1);
  again();
  off();
  expect(getChatBanners().length).toBeLessThanOrEqual(before);
});
