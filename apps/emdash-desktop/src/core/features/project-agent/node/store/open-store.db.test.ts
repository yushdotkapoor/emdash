import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  betterSqlite3Driver,
  defineDurableSqliteStore,
  readDrizzleMigrations,
} from '@emdash/core/primitives/sqlite-store/node';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { getAgent, insertAgent } from '../repo/agents-repo';
import { listPlan } from '../repo/plan-repo';
import { getWorker, updateWorker } from '../repo/workers-repo';
import { migrations } from './migrations/migrations.generated';
import { openProjectAgentStore, projectAgentDatabasePath } from './open-store';
import {
  agentFixture,
  openTempProjectAgentStore,
  type TempProjectAgentStore,
} from './test-support';

let store: TempProjectAgentStore | undefined;

afterEach(() => {
  store?.cleanup();
  store = undefined;
});

function appliedMigrations(current: TempProjectAgentStore): number {
  const row = current.db.get<{ count: number }>(
    sql`SELECT COUNT(*) AS count FROM __emdash_migrations`
  );
  return row?.count ?? 0;
}

describe('bundled migrations', () => {
  it('match the generated SQL files (rerun `pnpm run db:generate project-agent` if not)', () => {
    const directory = join(dirname(fileURLToPath(import.meta.url)), 'migrations');
    expect(migrations).toEqual(readDrizzleMigrations(directory));
    expect(migrations.length).toBeGreaterThan(0);
  });
});

describe('openProjectAgentStore', () => {
  it('creates every table of the design plus processed_calls', () => {
    store = openTempProjectAgentStore();
    const tables = store.db
      .all<{ name: string }>(sql`SELECT name FROM sqlite_master WHERE type = 'table'`)
      .map((row) => row.name)
      .filter((name) => !name.startsWith('sqlite_') && !name.startsWith('__'))
      .sort();
    expect(tables).toEqual([
      'plan_items',
      'processed_calls',
      'project_agent_findings',
      'project_agent_inbox',
      'project_agent_messages',
      'project_agent_rule_proposals',
      'project_agent_rules',
      'project_agent_settings',
      'project_agent_workers',
      'project_agents',
      'tool_call_records',
    ]);
  });

  it('upgrades a store made before plans existed and keeps its workers', () => {
    const directory = mkdtempSync(join(tmpdir(), 'emdash-project-agent-upgrade-'));
    const file = join(directory, 'project-agent.db');
    try {
      // The store as the first release created it: only the first migration applied.
      const before = defineDurableSqliteStore({
        name: 'project-agent',
        driver: betterSqlite3Driver,
        migrations: migrations.slice(0, 1),
        createOrm: (connection) => drizzle(connection.native),
        backup: { retain: 2 },
      }).open(file);
      before.db.run(sql`
        INSERT INTO project_agent_workers
          (id, project_agent_id, project_id, task_id, conversation_id, owns_task, role, title,
           brief, tier, tier_reason, provider, rules_snapshot, status, created_at)
        VALUES
          ('w-old', 'pa1', 'p1', 'task-old', 'conv-old', 1, 'implementer', 'Old worker',
           'Brief.', 'standard', 'Reason.', 'claude', '{"version":"1","rules":[]}', 'reported', 5)
      `);
      before.close();

      const upgraded = openProjectAgentStore(file);
      try {
        const worker = getWorker(upgraded.db, 'w-old');
        expect(worker).toMatchObject({ id: 'w-old', title: 'Old worker', status: 'reported' });
        expect(worker).not.toHaveProperty('planItemId');
        expect(listPlan(upgraded.db, 'pa1')).toEqual([]);
        updateWorker(upgraded.db, 'w-old', { planItemId: 'item-1' });
        expect(getWorker(upgraded.db, 'w-old')?.planItemId).toBe('item-1');
      } finally {
        upgraded.close();
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('opens twice without re-running migrations and keeps the data', () => {
    store = openTempProjectAgentStore();
    insertAgent(store.db, agentFixture());
    expect(appliedMigrations(store)).toBe(migrations.length);

    store.reopen();

    expect(appliedMigrations(store)).toBe(migrations.length);
    expect(getAgent(store.db, 'pa1')).toEqual(agentFixture());
  });

  it('enforces the unique indexes', () => {
    store = openTempProjectAgentStore();
    const db = store.db;
    insertAgent(db, agentFixture());
    expect(() => insertAgent(db, agentFixture({ id: 'pa2' }))).toThrow(/UNIQUE/i);
  });

  it('keeps its files next to the database file', () => {
    store = openTempProjectAgentStore();
    const names = readdirSync(dirname(store.file));
    expect(names.every((name) => name.startsWith('project-agent.db'))).toBe(true);
  });
});

describe('projectAgentDatabasePath', () => {
  it('is project-agent.db in the directory of the app database', () => {
    expect(projectAgentDatabasePath('/data/emdash/emdash4.db')).toBe(
      '/data/emdash/project-agent.db'
    );
    expect(projectAgentDatabasePath('/tmp/scratch/one.db')).toBe('/tmp/scratch/project-agent.db');
  });
});
