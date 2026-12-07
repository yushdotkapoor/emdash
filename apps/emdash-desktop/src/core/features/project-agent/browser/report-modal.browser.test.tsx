import { Dialog } from '@emdash/ui/react/primitives';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { queryClient } from '@core/primitives/query/browser/query-client';
import {
  makeTeam,
  seedProjectAgentWire,
  type ProjectAgentWireFake,
} from '../api/browser/testing/fixtures';

vi.mock('@core/manifests/browser/modal-api', () => ({
  useModalController: () => ({ dismiss: vi.fn(), complete: vi.fn() }),
  useOpenModal: () => vi.fn(),
  openModal: vi.fn(),
}));
vi.mock('@core/primitives/external-links/browser', () => ({
  useMarkdownLinkOpener: () => () => true,
}));

import { ReportModal } from './report-modal';

let container: HTMLDivElement;
let root: Root;
let wire: ProjectAgentWireFake;
const readReport = vi.fn(async ({ name }: { projectAgentId: string; name: string }) =>
  name === 'task-fix.md'
    ? {
        markdown:
          '# Fix the test\n\nThe retry test is **flaky** <img src=x onerror=alert(1)>\n\n- It sleeps 50ms (`src/retry.test.ts:41`)\n',
        path: '/data/project-agent-reports/p/a/task-fix.md',
      }
    : null
);

function mount(name: string) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  flushSync(() =>
    root.render(
      <Dialog.Root open>
        <Dialog.Content>
          <ReportModal projectAgentId="agent-1" name={name} title="Fix the test" />
        </Dialog.Content>
      </Dialog.Root>
    )
  );
}

beforeEach(() => {
  queryClient.clear();
  wire = seedProjectAgentWire({ readReport }, makeTeam());
});

afterEach(async () => {
  flushSync(() => root.unmount());
  container.remove();
  await wire.dispose();
});

it('renders the report file as formatted text that cannot inject markup', async () => {
  mount('task-fix.md');
  await expect.element(page.getByText('The retry test is')).toBeVisible();
  expect(document.body.querySelector('strong')?.textContent).toBe('flaky');
  expect(document.body.querySelector('img')).toBeNull();
  expect(document.body.querySelector('[onerror]')).toBeNull();
  await expect.element(page.getByText('src/retry.test.ts:41')).toBeVisible();
  expect(document.body.querySelector('[data-report-path]')?.textContent).toBe(
    '/data/project-agent-reports/p/a/task-fix.md'
  );
});

it('says so when the file is gone', async () => {
  mount('missing.md');
  await expect.element(page.getByText('This report no longer exists')).toBeVisible();
});
