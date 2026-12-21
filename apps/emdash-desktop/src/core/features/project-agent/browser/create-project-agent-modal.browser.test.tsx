import { err, ok } from '@emdash/shared';
import { Dialog } from '@emdash/ui/react/primitives';
import '@emdash/ui/style.css';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import {
  makeAgent,
  makeTeam,
  PROJECT_ID,
  seedProjectAgentsSetting,
  seedProjectAgentWire,
  type ProjectAgentWireFake,
} from '../api/browser/testing/fixtures';

const mocks = vi.hoisted(() => ({
  complete: vi.fn(),
  dismiss: vi.fn(),
  navigate: vi.fn(),
  openModal: vi.fn(async () => ({ success: false })),
  agents: [
    { id: 'claude', name: 'Claude Code', capabilities: { acp: { kind: 'supported' } } },
    { id: 'codex', name: 'Codex', capabilities: { acp: { kind: 'supported' } } },
    { id: 'pi', name: 'Pi', capabilities: { acp: { kind: 'supported' } } },
    { id: 'gemini', name: 'Gemini', capabilities: { acp: { kind: 'supported' } } },
    { id: 'legacy', name: 'Legacy', capabilities: { acp: { kind: 'none' } } },
  ],
}));

vi.mock('@core/manifests/browser/modal-api', () => ({
  useModalController: () => ({ complete: mocks.complete, dismiss: mocks.dismiss }),
  useOpenModal: () => mocks.openModal,
}));
vi.mock('@core/primitives/modals/react/use-close-guard', () => ({ useCloseGuard: () => {} }));
vi.mock('@core/primitives/navigation/browser/navigation-hooks', () => ({
  useNavigate: () => ({ navigate: mocks.navigate }),
}));
vi.mock('@core/features/agents/api/browser/use-agents', () => ({
  useAgents: () => ({ data: mocks.agents }),
}));
vi.mock('@core/features/projects/api/browser/stores/project-selectors', () => ({
  getProjectSshConnectionId: () => undefined,
}));
vi.mock('@core/features/conversations/api/browser/provider-preferences', () => ({
  useProviderSettings: () => ({
    settings: { acp: { version: '1', options: {} }, pty: {}, catalogs: [] },
    ready: true,
  }),
}));

import { ProjectAgentCreateButton } from '../contributions/browser/project-agent-create-button';
import { CreateProjectAgentModal } from './create-project-agent-modal';

let container: HTMLDivElement;
let root: Root;
let wire: ProjectAgentWireFake;
const createCalls: unknown[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  createCalls.length = 0;
  seedProjectAgentsSetting(true);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  flushSync(() => root.unmount());
  container.remove();
  await wire.dispose();
});

function seed(team = makeTeam(), create: (input: unknown) => unknown = () => ok(makeAgent())) {
  wire = seedProjectAgentWire(
    {
      createProjectAgent: async (input: unknown) => {
        createCalls.push(input);
        return create(input);
      },
    },
    team
  );
}

function renderModal() {
  flushSync(() =>
    root.render(
      <Dialog.Root open>
        <Dialog.Content>
          <CreateProjectAgentModal projectId={PROJECT_ID} />
        </Dialog.Content>
      </Dialog.Root>
    )
  );
}

// The confirm button's accessible name also carries its keyboard shortcut.
const submitButton = () => page.getByRole('button', { name: /^Create Project Agent/ });

it('creates a Project Agent from the form values and opens its task', async () => {
  seed(makeTeam(), () =>
    ok(makeAgent({ id: 'agent-9', taskId: 'task-9', name: 'Release manager' }))
  );
  renderModal();

  await expect.element(submitButton()).toBeDisabled();
  await page.getByLabelText('Name', { exact: true }).fill('Release manager');
  await page.getByRole('combobox', { name: 'Provider', exact: true }).click();
  await expect.element(page.getByRole('option', { name: 'Claude Code' })).toBeVisible();
  // Only the supported chat providers are offered.
  expect(page.getByRole('option', { name: 'Gemini' }).query()).toBeNull();
  expect(page.getByRole('option', { name: 'Legacy' }).query()).toBeNull();
  await page.getByRole('option', { name: 'Codex', exact: true }).click();
  await page.getByRole('combobox', { name: 'Permission mode', exact: true }).click();
  await page.getByRole('option', { name: /read-only/i }).click();
  await submitButton().click();

  await vi.waitFor(() =>
    expect(createCalls).toEqual([
      { projectId: PROJECT_ID, name: 'Release manager', provider: 'codex', mode: 'read-only' },
    ])
  );
  await vi.waitFor(() => expect(mocks.complete).toHaveBeenCalledTimes(1));
  expect(mocks.navigate).toHaveBeenCalledTimes(1);
  const ref = mocks.navigate.mock.calls[0]?.[0] as { viewId: string; params: unknown };
  expect(ref.viewId).toBe('task');
  expect(ref.params).toEqual({ projectId: PROJECT_ID, taskId: 'task-9' });
});

it('defaults to Claude with the balanced permission mode', async () => {
  seed();
  renderModal();
  await page.getByLabelText('Name', { exact: true }).fill('Lead');
  await submitButton().click();
  await vi.waitFor(() =>
    expect(createCalls).toEqual([
      { projectId: PROJECT_ID, name: 'Lead', provider: 'claude', mode: 'auto' },
    ])
  );
});

it('creates a Project Agent on Pi, which asks only when told to', async () => {
  seed();
  renderModal();
  await page.getByLabelText('Name', { exact: true }).fill('Lead');
  await page.getByRole('combobox', { name: 'Provider', exact: true }).click();
  await page.getByRole('option', { name: 'Pi', exact: true }).click();
  const mode = page.getByRole('combobox', { name: 'Permission mode', exact: true });
  await expect.element(mode).toHaveTextContent('Act without asking');
  await mode.click();
  await expect.element(page.getByRole('option', { name: 'Ask before acting' })).toBeVisible();
  await page.getByRole('option', { name: 'Act without asking' }).click();
  await submitButton().click();
  await vi.waitFor(() =>
    expect(createCalls).toEqual([
      { projectId: PROJECT_ID, name: 'Lead', provider: 'pi', mode: 'full' },
    ])
  );
});

it('blocks creation on a host whose workspace server lacks Project Agents', async () => {
  seed(makeTeam({ hostSupport: 'needs-update' }));
  renderModal();
  await page.getByLabelText('Name', { exact: true }).fill('Lead');
  await expect
    .element(
      page.getByText('Update the workspace server on this host to use Project Agents', {
        exact: true,
      })
    )
    .toBeVisible();
  await expect.element(submitButton()).toBeDisabled();
  expect(createCalls).toEqual([]);
});

it('shows the reason when the backend refuses', async () => {
  seed(makeTeam(), () => err({ type: 'host-offline', message: 'The host is not connected.' }));
  renderModal();
  await page.getByLabelText('Name', { exact: true }).fill('Lead');
  await submitButton().click();
  await expect.element(page.getByText('The host is not connected.')).toBeVisible();
  expect(mocks.complete).not.toHaveBeenCalled();
  expect(mocks.navigate).not.toHaveBeenCalled();
});

it('offers the create button only while the Project Agents setting is on', async () => {
  seed();
  flushSync(() => root.render(<ProjectAgentCreateButton projectId={PROJECT_ID} />));
  const button = page.getByRole('button', { name: 'New Project Agent', exact: true });
  await expect.element(button).toBeVisible();
  await button.click();
  expect(mocks.openModal).toHaveBeenCalledWith({ projectId: PROJECT_ID });

  seedProjectAgentsSetting(false);
  await vi.waitFor(() => expect(button.query()).toBeNull());
});
