import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readDrizzleMigrations } from '@emdash/core/primitives/sqlite-store/node';
import { sql } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { getAgent, insertAgent } from '../repo/agents-repo';
import { migrations } from './migrations/migrations.generated';
import { projectAgentDatabasePath } from './open-store';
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
      'processed_calls',
      'project_agent_findings',
      'project_agent_messages',
      'project_agent_rule_proposals',
      'project_agent_rules',
      'project_agent_settings',
      'project_agent_workers',
      'project_agents',
    ]);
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
