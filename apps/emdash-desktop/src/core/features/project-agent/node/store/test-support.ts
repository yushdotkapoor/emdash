import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  AgentMessage,
  Finding,
  ProjectAgent,
  Rule,
  Worker,
} from '@core/primitives/project-agent/api/types';
import { openProjectAgentStore, type ProjectAgentDb } from './open-store';

export type TempProjectAgentStore = {
  readonly db: ProjectAgentDb;
  readonly file: string;
  /** Closes the store and reopens the same file, as an app restart does. */
  reopen(): ProjectAgentDb;
  /** Closes the store and removes its directory. */
  cleanup(): void;
};

/** A Project Agent store on its own temp file. Call `cleanup` in `afterEach`. */
export function openTempProjectAgentStore(): TempProjectAgentStore {
  const directory = mkdtempSync(join(tmpdir(), 'emdash-project-agent-'));
  const file = join(directory, 'project-agent.db');
  let store = openProjectAgentStore(file);
  return {
    get db() {
      return store.db;
    },
    file,
    reopen() {
      store.close();
      store = openProjectAgentStore(file);
      return store.db;
    },
    cleanup() {
      store.close();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

export function agentFixture(patch: Partial<ProjectAgent> = {}): ProjectAgent {
  return {
    id: 'pa1',
    projectId: 'p1',
    taskId: 'task-pa1',
    conversationId: 'conv-pa1',
    name: 'Release manager',
    provider: 'claude',
    createdAt: 1_000,
    ...patch,
  };
}

export function workerFixture(patch: Partial<Worker> = {}): Worker {
  const id = patch.id ?? 'w1';
  return {
    id,
    projectAgentId: 'pa1',
    projectId: 'p1',
    taskId: `task-${id}`,
    conversationId: `conv-${id}`,
    ownsTask: true,
    role: 'implementer',
    title: 'Fix retry logic',
    brief: 'Fix the retry logic.',
    tier: 'standard',
    tierReason: 'Implementation work.',
    provider: 'claude',
    requestedModel: 'opus',
    effectiveModel: null,
    rules: [],
    targetWorkerId: null,
    status: 'spawning',
    statusReason: null,
    createdAt: 2_000,
    endedAt: null,
    ...patch,
  };
}

export function ruleFixture(patch: Partial<Rule> = {}): Rule {
  return {
    id: 'r1',
    projectId: 'p1',
    title: 'Run checks',
    body: 'Run the checks before committing.',
    category: 'pre-commit',
    appliesToRoles: ['implementer'],
    appliesWhen: null,
    enabled: true,
    position: 0,
    origin: 'user',
    revision: 1,
    ...patch,
  };
}

export function findingFixture(patch: Partial<Finding> = {}): Finding {
  return {
    id: 'f1',
    workerId: 'w1',
    summary: 'Found the cause.',
    outcome: 'done',
    evidence: [{ claim: 'retry loops forever', source: 'src/retry.ts:42' }],
    openQuestions: ['Is three retries enough?'],
    artifacts: { branch: 'emdash/fix-retry', commits: ['abc123'] },
    source: 'reported',
    createdAt: 3_000,
    ...patch,
  };
}

export function messageFixture(patch: Partial<AgentMessage> = {}): AgentMessage {
  return {
    id: 'm1',
    projectId: 'p1',
    projectAgentId: 'pa1',
    from: { kind: 'project-agent', id: 'pa1' },
    to: { kind: 'worker', id: 'w1' },
    body: 'Please also check the timeout.',
    inReplyTo: null,
    createdAt: 4_000,
    deliveredAt: null,
    ...patch,
  };
}
