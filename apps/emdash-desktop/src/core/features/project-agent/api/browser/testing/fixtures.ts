import { ok } from '@emdash/shared';
import { defineContract } from '@emdash/wire/rpc';
import { cell, expose, type Cell } from '@emdash/wire/state';
import { teamDirectory } from '@core/features/project-agent/api/browser/team-directory';
import { resetProjectAgentTeamForTests } from '@core/features/project-agent/api/browser/use-project-agent-team';
import {
  projectAgentContract,
  projectAgentDomain,
  type TeamView,
} from '@core/features/project-agent/api/contract';
import {
  appSettingsMetaQueryKey,
  type AppSettingsMeta,
} from '@core/features/settings/api/browser/app-settings-client';
import { DEFAULT_SETTINGS } from '@core/primitives/project-agent/api/tiers';
import type {
  Finding,
  ProjectAgent,
  Rule,
  RuleProposal,
  Worker,
} from '@core/primitives/project-agent/api/types';
import { queryClient } from '@core/primitives/query/browser/query-client';
import { seedSliceWire } from '@core/primitives/wire/browser/testing';

/** Test data and a seeded wire fake shared by the slice's browser tests. */

export const PROJECT_ID = 'project-1';

type TeamAgent = TeamView['agents'][number];

export function makeWorker(overrides: Partial<Worker> = {}): Worker {
  return {
    id: 'worker-1',
    projectAgentId: 'agent-1',
    projectId: PROJECT_ID,
    taskId: 'task-agent-1',
    conversationId: 'conversation-worker-1',
    ownsTask: false,
    role: 'investigator',
    title: 'Investigate flaky test',
    brief: 'Find out why the retry test is flaky.',
    tier: 'light',
    tierReason: 'Reading only',
    provider: 'claude',
    requestedModel: 'sonnet',
    effectiveModel: null,
    rules: [],
    targetWorkerId: null,
    status: 'running',
    statusReason: null,
    createdAt: 1_000,
    endedAt: null,
    ...overrides,
  };
}

export function makeAgent(overrides: Partial<TeamAgent> = {}): TeamAgent {
  return {
    id: 'agent-1',
    projectId: PROJECT_ID,
    plan: [],
    toolCalls: [],
    inbox: [],
    reports: [],
    taskId: 'task-agent-1',
    conversationId: 'conversation-agent-1',
    name: 'Release manager',
    provider: 'claude',
    createdAt: 500,
    rollup: null,
    workers: [],
    ...overrides,
  };
}

export function makeTeam(overrides: Partial<TeamView> = {}): TeamView {
  return { hostSupport: 'supported', agents: [], pendingProposals: [], warnings: [], ...overrides };
}

export function makeRule(overrides: Partial<Rule> = {}): Rule {
  return {
    id: 'rule-1',
    projectId: PROJECT_ID,
    title: 'Run checks before committing',
    body: 'Run format, lint, typecheck and tests before every commit.',
    category: 'pre-commit',
    appliesToRoles: ['implementer'],
    appliesWhen: null,
    enabled: true,
    position: 0,
    origin: 'user',
    revision: 1,
    ...overrides,
  };
}

export function makeProposal(overrides: Partial<RuleProposal> = {}): RuleProposal {
  return {
    id: 'proposal-1',
    projectId: PROJECT_ID,
    projectAgentId: 'agent-1',
    kind: 'add',
    ruleId: null,
    baseRevision: null,
    payload: { title: 'Update the changelog', body: 'Add a changelog line for each change.' },
    rationale: 'Two workers forgot the changelog.',
    status: 'pending',
    createdAt: 2_000,
    resolvedAt: null,
    ...overrides,
  };
}

export function makeFinding(overrides: Partial<Finding> = {}): Finding {
  return {
    id: 'finding-1',
    workerId: 'worker-1',
    summary: 'The retry test depends on wall-clock time.',
    outcome: 'done',
    evidence: [{ claim: 'It sleeps for a fixed 50ms', source: 'src/retry.test.ts:41' }],
    openQuestions: [],
    artifacts: {},
    source: 'reported',
    createdAt: 3_000,
    ...overrides,
  };
}

// Live-model providers bind by endpoint id, and ids derive from the mount path, so the fake
// provider is built against the domain-nested def, as production mounts slice contracts.
const nestedContract = defineContract({ [projectAgentDomain]: projectAgentContract })[
  projectAgentDomain
];

export type ProjectAgentWireFake = {
  /** The team view served for every project key. */
  team: Cell<TeamView>;
  dispose(): Promise<void>;
};

/**
 * Seeds the wire seam with a fake Project Agent controller. Procedures not given in `impl`
 * answer with empty data, so each test supplies only what it asserts on.
 */
export function seedProjectAgentWire(
  impl: Record<string, unknown> = {},
  initialTeam: TeamView = makeTeam()
): ProjectAgentWireFake {
  const team = cell<TeamView>(initialTeam);
  const createdAgent: ProjectAgent = makeAgent();
  const handle = seedSliceWire(projectAgentDomain, projectAgentContract, {
    listRules: async () => [],
    createRule: async () => ok(makeRule()),
    updateRule: async () => ok(makeRule()),
    deleteRule: async () => ok(undefined),
    reorderRules: async () => ok(undefined),
    resolveProposal: async () => ok(undefined),
    getSettings: async () => DEFAULT_SETTINGS,
    updateSettings: async (input: { settings: unknown }) => ok(input.settings),
    createProjectAgent: async () => ok(createdAgent),
    stopWorker: async () => ok(undefined),
    listFindings: async () => [],
    listMessages: async () => [],
    ...impl,
    team: expose(nestedContract.team, { value: () => team }),
  });
  return {
    team,
    async dispose() {
      await teamDirectory.resetForTests();
      await resetProjectAgentTeamForTests();
      await handle.dispose();
    },
  };
}

/** Puts the "Project Agents" app setting in the shared query cache, as if already loaded. */
export function seedProjectAgentsSetting(enabled: boolean): void {
  const meta: AppSettingsMeta<'projectAgents'> = {
    value: { enabled },
    defaults: { enabled: true },
    overrides: enabled ? {} : { enabled },
  };
  queryClient.setQueryData(appSettingsMetaQueryKey('projectAgents'), meta);
}
