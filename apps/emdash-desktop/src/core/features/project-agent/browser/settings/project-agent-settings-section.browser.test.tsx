import '@emdash/ui/style.css';
import { LOCAL_HOST_REF } from '@emdash/core/primitives/host/api';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { DEFAULT_SETTINGS } from '@core/primitives/project-agent/api/tiers';
import type {
  ProjectAgentSettings,
  Rule,
  RuleDraft,
} from '@core/primitives/project-agent/api/types';
import { queryClient } from '@core/primitives/query/browser/query-client';
import {
  makeAgent,
  makeProposal,
  makeRule,
  makeTeam,
  PROJECT_ID,
  seedProjectAgentsSetting,
  seedProjectAgentWire,
  type ProjectAgentWireFake,
} from '../../api/browser/testing/fixtures';

const h = vi.hoisted(() => ({
  modals: {} as Record<string, ReturnType<typeof vi.fn>>,
  catalogs: {} as Record<string, unknown[][]>,
}));

vi.mock('@core/manifests/browser/modal-api', () => ({
  useOpenModal: (id: string) => (h.modals[id] ??= vi.fn(async () => ({ success: false }))),
  useModalController: () => ({ complete: vi.fn(), dismiss: vi.fn() }),
}));
vi.mock('@core/features/conversations/api/browser/provider-preferences', () => ({
  useProviderSettings: (input: { providerId: string } | null) => ({
    settings: {
      acp: { version: '1', options: {} },
      pty: {},
      catalogs: input ? (h.catalogs[input.providerId] ?? []) : [],
    },
    ready: true,
  }),
}));

import { ProjectAgentSettingsSection } from './project-agent-settings-section';

const ok = <T,>(data: T) => ({ success: true as const, data });
const err = (type: string, message: string) => ({
  success: false as const,
  error: { type, message },
});

let container: HTMLDivElement;
let root: Root;
let wire: ProjectAgentWireFake;
let rules: Rule[];
let settings: ProjectAgentSettings;

const createRule = vi.fn(async (input: RuleDraft & { projectId: string }) => {
  const rule = makeRule({ ...input, id: `rule-${rules.length + 1}`, position: rules.length });
  rules = [...rules, rule];
  return ok(rule);
});
const updateRule = vi.fn(
  async (input: { id: string; revision: number; patch: Partial<Rule> }): Promise<unknown> => {
    const current = rules.find((rule) => rule.id === input.id)!;
    const next = { ...current, ...input.patch, revision: current.revision + 1 };
    rules = rules.map((rule) => (rule.id === input.id ? next : rule));
    return ok(next);
  }
);
const deleteRule = vi.fn(async (input: { id: string; revision: number }) => {
  rules = rules.filter((rule) => rule.id !== input.id);
  return ok(undefined);
});
const reorderRules = vi.fn(async (input: { projectId: string; orderedIds: string[] }) => {
  rules = input.orderedIds.map((id, position) => ({
    ...rules.find((rule) => rule.id === id)!,
    position,
  }));
  return ok(undefined);
});
const resolveProposal = vi.fn(async (_input: { proposalId: string; decision: string }) =>
  ok(undefined)
);
const updateSettings = vi.fn(
  async (input: { projectId: string; settings: ProjectAgentSettings }) => {
    settings = input.settings;
    return ok(settings);
  }
);

function mount() {
  container = document.createElement('div');
  container.style.cssText = 'width: 720px;';
  document.body.appendChild(container);
  root = createRoot(container);
  flushSync(() =>
    root.render(<ProjectAgentSettingsSection projectId={PROJECT_ID} host={LOCAL_HOST_REF} />)
  );
}

const firstArg = (mock: { mock: { calls: unknown[][] } }, call = 0) => mock.mock.calls[call]?.[0];

beforeEach(() => {
  vi.clearAllMocks();
  h.modals = {};
  h.catalogs = {
    claude: [
      [
        {
          id: 'model',
          name: 'Model',
          category: 'model',
          type: 'select',
          currentValue: 'opus',
          options: [
            { value: 'haiku', name: 'Haiku' },
            { value: 'sonnet', name: 'Sonnet' },
            { value: 'opus', name: 'Opus' },
            { value: 'fable', name: 'Fable' },
          ],
        },
      ],
    ],
  };
  queryClient.clear();
  seedProjectAgentsSetting(true);
  rules = [
    makeRule({ id: 'rule-1', title: 'Run checks before committing', position: 0, revision: 3 }),
    makeRule({
      id: 'rule-2',
      title: 'Review before pushing',
      position: 1,
      revision: 1,
      category: 'review-before-push',
    }),
  ];
  settings = structuredClone(DEFAULT_SETTINGS);
  wire = seedProjectAgentWire(
    {
      listRules: async () => rules,
      createRule,
      updateRule,
      deleteRule,
      reorderRules,
      resolveProposal,
      getSettings: async () => settings,
      updateSettings,
    },
    makeTeam({
      agents: [makeAgent()],
      pendingProposals: [
        makeProposal({
          id: 'proposal-edit',
          kind: 'edit',
          ruleId: 'rule-1',
          baseRevision: 3,
          payload: { body: 'Run format, lint and the affected tests.' },
          rationale: 'The full suite takes twenty minutes.',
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

const ruleRow = (title: string) => page.getByRole('listitem', { name: title });

it('lists the rules in order and adds one through the rule dialog', async () => {
  const draft: RuleDraft = {
    title: 'Update the changelog',
    body: 'Add a changelog line for each change.',
    category: 'general',
    appliesToRoles: ['implementer'],
    appliesWhen: null,
  };
  h.modals.projectAgentRuleModal = vi.fn(async () => ({ success: true, data: draft }));
  mount();
  await expect.element(ruleRow('Run checks before committing')).toBeVisible();
  await expect.element(ruleRow('Review before pushing')).toBeVisible();
  await page.getByRole('button', { name: 'Add rule' }).click();

  await vi.waitFor(() => expect(createRule).toHaveBeenCalledTimes(1));
  expect(firstArg(createRule)).toEqual({ projectId: PROJECT_ID, ...draft });
  await expect.element(ruleRow('Update the changelog')).toBeVisible();
  const titles = Array.from(container.querySelectorAll('[data-rule-row]')).map((el) =>
    el.getAttribute('aria-label')
  );
  expect(titles).toEqual([
    'Run checks before committing',
    'Review before pushing',
    'Update the changelog',
  ]);
});

it('toggles a rule with the revision it was shown at', async () => {
  mount();
  const toggle = ruleRow('Run checks before committing').getByRole('switch');
  await expect.element(toggle).toBeChecked();
  await toggle.click();

  await vi.waitFor(() => expect(updateRule).toHaveBeenCalledTimes(1));
  expect(firstArg(updateRule)).toEqual({ id: 'rule-1', revision: 3, patch: { enabled: false } });
  await expect.element(toggle).not.toBeChecked();
});

it('rolls back and says so when the rule changed underneath', async () => {
  updateRule.mockImplementationOnce(async () => {
    // Someone else renamed it in the meantime.
    rules = rules.map((rule) =>
      rule.id === 'rule-1' ? { ...rule, title: 'Run the fast checks', revision: 4 } : rule
    );
    return err('stale-revision', 'Rule was changed');
  });
  mount();
  await ruleRow('Run checks before committing').getByRole('switch').click();

  await expect.element(page.getByText('This rule changed; review and save again')).toBeVisible();
  // Refetched: the newer title shows, and the toggle is back on.
  const row = ruleRow('Run the fast checks');
  await expect.element(row).toBeVisible();
  await expect.element(row.getByRole('switch')).toBeChecked();
});

it('deletes a rule only after the confirmation, and reorders', async () => {
  mount();
  await expect.element(ruleRow('Review before pushing')).toBeVisible();

  const menu = () => page.getByRole('button', { name: 'Actions for Review before pushing' });
  await menu().click();
  await page.getByRole('menuitem', { name: 'Move up' }).click();
  await vi.waitFor(() => expect(reorderRules).toHaveBeenCalledTimes(1));
  expect(firstArg(reorderRules)).toEqual({
    projectId: PROJECT_ID,
    orderedIds: ['rule-2', 'rule-1'],
  });
  await vi.waitFor(() =>
    expect(
      Array.from(container.querySelectorAll('[data-rule-row]')).map((el) =>
        el.getAttribute('aria-label')
      )
    ).toEqual(['Review before pushing', 'Run checks before committing'])
  );

  await menu().click();
  await page.getByRole('menuitem', { name: 'Delete…' }).click();
  expect(h.modals.confirmActionModal).toHaveBeenCalledTimes(1);
  await Promise.resolve();
  expect(deleteRule).not.toHaveBeenCalled();

  h.modals.confirmActionModal!.mockImplementationOnce(async () => ({ success: true }));
  await menu().click();
  await page.getByRole('menuitem', { name: 'Delete…' }).click();
  await vi.waitFor(() => expect(deleteRule).toHaveBeenCalledTimes(1));
  expect(firstArg(deleteRule)).toEqual({ id: 'rule-2', revision: 1 });
  await vi.waitFor(() => expect(container.querySelectorAll('[data-rule-row]')).toHaveLength(1));
});

it('shows a proposal with its rationale and before/after, and accepting removes it', async () => {
  mount();
  const proposal = page.getByRole('article', {
    name: 'Proposed edit to Run checks before committing',
  });
  await expect.element(proposal).toBeVisible();
  await expect.element(proposal.getByText('The full suite takes twenty minutes.')).toBeVisible();
  expect(proposal.element().querySelector('[data-proposal-before]')?.textContent).toContain(
    'Run format, lint, typecheck and tests before every commit.'
  );
  expect(proposal.element().querySelector('[data-proposal-after]')?.textContent).toContain(
    'Run format, lint and the affected tests.'
  );

  await proposal.getByRole('button', { name: 'Accept' }).click();
  await vi.waitFor(() => expect(resolveProposal).toHaveBeenCalledTimes(1));
  expect(firstArg(resolveProposal)).toEqual({ proposalId: 'proposal-edit', decision: 'accept' });
  await vi.waitFor(() => expect(container.querySelector('[data-proposal]')).toBeNull());
});

it('changes one tier and sends the settings with only that tier changed', async () => {
  mount();
  const max = page.getByRole('combobox', { name: 'Claude Code max model' });
  await expect.element(max).toBeVisible();
  // The stored mapping shows as stored: the light tier defaults to Sonnet.
  await expect
    .element(page.getByRole('combobox', { name: 'Claude Code light model' }))
    .toHaveTextContent('Sonnet');
  await max.click();
  await expect.element(page.getByRole('option', { name: 'Haiku' })).toBeVisible();
  await expect.element(page.getByRole('option', { name: 'Provider default' })).toBeVisible();
  await page.getByRole('option', { name: 'Opus' }).click();

  await vi.waitFor(() => expect(updateSettings).toHaveBeenCalledTimes(1));
  expect(firstArg(updateSettings)).toEqual({
    projectId: PROJECT_ID,
    settings: {
      ...DEFAULT_SETTINGS,
      tierMap: {
        ...DEFAULT_SETTINGS.tierMap,
        claude: { light: 'sonnet', standard: 'opus', max: 'opus' },
      },
    },
  });
});

it('shows the efforts and saves a changed one, also for settings stored without any', async () => {
  const { effortMap: _, ...older } = settings;
  settings = older;
  mount();
  const effort = (who: string) => page.getByRole('combobox', { name: `${who} effort` });
  await expect.element(effort('Claude Code standard')).toHaveTextContent('Medium');
  await expect.element(effort('Claude Code reviewer')).toHaveTextContent('High');
  await expect.element(effort('Claude Code Project Agent')).toHaveTextContent('High');
  await expect.element(effort('Codex standard')).toHaveTextContent('High');
  await expect.element(effort('Pi light')).toHaveTextContent('Low');
  await expect.element(effort('Pi Project Agent')).toHaveTextContent('High');
  await effort('Claude Code standard').click();
  await page.getByRole('option', { name: 'Extra high' }).click();

  await vi.waitFor(() => expect(updateSettings).toHaveBeenCalledTimes(1));
  expect((firstArg(updateSettings) as { settings: ProjectAgentSettings }).settings).toEqual({
    ...DEFAULT_SETTINGS,
    effortMap: {
      ...DEFAULT_SETTINGS.effortMap,
      claude: { ...DEFAULT_SETTINGS.effortMap?.claude, standard: 'xhigh' },
    },
  });
});

it('never preselects a Haiku model for an unmapped tier', async () => {
  h.catalogs.codex = [
    [
      {
        id: 'model',
        name: 'Model',
        category: 'model',
        type: 'select',
        currentValue: 'gpt-haiku',
        options: [{ value: 'gpt-haiku', name: 'GPT Haiku' }],
      },
    ],
  ];
  mount();
  for (const tier of ['standard', 'max']) {
    await expect
      .element(page.getByRole('combobox', { name: `Codex ${tier} model` }))
      .toHaveTextContent('Provider default');
  }
  // The light default names a family, not a model.
  await expect
    .element(page.getByRole('combobox', { name: 'Codex light model' }))
    .toHaveTextContent('Newest Sol');
  expect(updateSettings).not.toHaveBeenCalled();
});

it('saves autonomy and a clamped worker limit', async () => {
  mount();
  const autonomy = page.getByRole('combobox', { name: 'Worker autonomy' });
  await expect.element(autonomy).toHaveTextContent('Balanced');
  await autonomy.click();
  await page.getByRole('option', { name: /^Supervised/ }).click();
  await vi.waitFor(() => expect(updateSettings).toHaveBeenCalledTimes(1));
  expect((firstArg(updateSettings) as { settings: ProjectAgentSettings }).settings).toEqual({
    ...DEFAULT_SETTINGS,
    autonomy: 'supervised',
  });

  const limit = page.getByRole('spinbutton', { name: 'Maximum concurrent workers' });
  await limit.fill('40');
  limit.element().dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
  await vi.waitFor(() => expect(updateSettings).toHaveBeenCalledTimes(2));
  expect(
    (firstArg(updateSettings, 1) as { settings: ProjectAgentSettings }).settings
      .maxConcurrentWorkers
  ).toBe(12);
});

const saved = (call = 0) =>
  (firstArg(updateSettings, call) as { settings: ProjectAgentSettings }).settings;
const harness = (prefix: string, n: number) =>
  page.getByRole('combobox', { name: `${prefix} ${n} harness` });

it('shows the default ranking', async () => {
  mount();
  await expect.element(harness('Research', 1)).toHaveTextContent('Codex');
  await expect.element(harness('Research', 2)).toHaveTextContent('Claude Code');
  await expect.element(harness('Research', 3)).toHaveTextContent('Pi');
  await expect.element(harness('Implementation', 1)).toHaveTextContent('Claude Code');
});

it('moves an entry down', async () => {
  mount();
  await page.getByRole('button', { name: 'Move Research 1 down' }).click();
  await vi.waitFor(() => expect(updateSettings).toHaveBeenCalledTimes(1));
  expect(saved().workerRouting).toEqual({
    reviewSkipsWorkHarness: true,
    kinds: {
      research: { all: [{ provider: 'claude' }, { provider: 'codex' }, { provider: 'pi' }] },
    },
  });
});

it('adds and removes entries', async () => {
  mount();
  await page.getByRole('button', { name: 'Remove Plan 3' }).click();
  await vi.waitFor(() => expect(updateSettings).toHaveBeenCalledTimes(1));
  await page.getByRole('button', { name: 'Remove Plan 2' }).click();
  await vi.waitFor(() => expect(updateSettings).toHaveBeenCalledTimes(2));
  expect(saved(1).workerRouting?.kinds.plan).toEqual({ all: [{ provider: 'claude' }] });
  await expect.element(page.getByRole('button', { name: 'Remove Plan 1' })).toBeDisabled();
  await page.getByRole('button', { name: 'Add to Plan' }).click();
  await vi.waitFor(() => expect(updateSettings).toHaveBeenCalledTimes(3));
  expect(saved(2).workerRouting?.kinds.plan).toEqual({
    all: [{ provider: 'claude' }, { provider: 'codex' }],
  });
});

it('sets an entry model', async () => {
  mount();
  const model = page.getByRole('combobox', { name: 'Implementation 1 model' });
  await expect.element(model).toHaveTextContent("Tier's model");
  await model.click();
  await page.getByRole('option', { name: 'Fable', exact: true }).click();
  await vi.waitFor(() => expect(updateSettings).toHaveBeenCalledTimes(1));
  expect(saved().workerRouting?.kinds.implementation?.all[0]).toEqual({
    provider: 'claude',
    model: 'fable',
  });
  await expect.element(model).toHaveTextContent('Fable');
  await model.click();
  await page.getByRole('option', { name: "Tier's model" }).click();
  await vi.waitFor(() => expect(updateSettings).toHaveBeenCalledTimes(2));
  expect(saved(1).workerRouting?.kinds.implementation?.all[0]).toEqual({ provider: 'claude' });
});

it('turns on different per tier', async () => {
  mount();
  await page.getByRole('checkbox', { name: 'Research different per tier' }).click();
  await vi.waitFor(() => expect(updateSettings).toHaveBeenCalledTimes(1));
  const research = saved().workerRouting?.kinds.research;
  expect(research?.light).toEqual(research?.all);
  expect(research?.standard).toEqual(research?.all);
  expect(research?.max).toEqual(research?.all);
  await expect.element(harness('Research max', 1)).toHaveTextContent('Codex');
});

it('turns off the review skip', async () => {
  mount();
  // It sits on the review row.
  const toggle = page
    .getByRole('group', { name: 'Review' })
    .getByRole('checkbox', { name: 'Skip the harness the work was done on' });
  await expect.element(toggle).toBeChecked();
  await toggle.click();
  await vi.waitFor(() => expect(updateSettings).toHaveBeenCalledTimes(1));
  expect(saved().workerRouting).toEqual({ reviewSkipsWorkHarness: false, kinds: {} });
});

it('shows a saved model the harness no longer reports', async () => {
  settings = {
    ...settings,
    workerRouting: {
      reviewSkipsWorkHarness: true,
      kinds: { research: { all: [{ provider: 'claude', model: 'retired-model' }] } },
    },
  };
  mount();
  await expect
    .element(page.getByRole('combobox', { name: 'Research 1 model' }))
    .toHaveTextContent('retired-model');
});

it('offers the newest of each Codex family in the tier table', async () => {
  h.catalogs.codex = [
    [
      {
        id: 'model',
        name: 'Model',
        category: 'model',
        type: 'select',
        currentValue: 'gpt-6.2-sol',
        options: [
          { value: 'gpt-6.2-sol', name: 'GPT-6.2 Sol' },
          { value: 'gpt-6.1-terra', name: 'GPT-6.1 Terra' },
        ],
      },
    ],
  ];
  mount();
  await page.getByRole('combobox', { name: 'Codex standard model' }).click();
  await expect.element(page.getByRole('option', { name: 'Newest Terra' })).toBeVisible();
  await page.getByRole('option', { name: 'Newest Sol' }).click();
  await vi.waitFor(() => expect(updateSettings).toHaveBeenCalledTimes(1));
  expect(saved().tierMap.codex?.standard).toBe('latest:sol');
});

it('is absent while the Project Agents setting is off', async () => {
  seedProjectAgentsSetting(false);
  mount();
  await new Promise((resolve) => setTimeout(resolve, 150));
  expect(container.textContent).toBe('');
});
