import { dirname, join } from 'node:path';
import {
  betterSqlite3Driver,
  defineDurableSqliteStore,
} from '@emdash/core/primitives/sqlite-store/node';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { migrations } from './migrations/migrations.generated';
import * as schema from './schema';

export type ProjectAgentDb = BetterSQLite3Database<typeof schema>;

/**
 * The Project Agent slice's own SQLite database (spec 5.3): a durable store with its own
 * bundled Drizzle migrations, outside the app database and its migration sequence. A backup
 * is taken beside the file before a migration changes existing data.
 */
const projectAgentSqliteStore = defineDurableSqliteStore({
  name: 'project-agent',
  driver: betterSqlite3Driver,
  migrations,
  createOrm: (connection) => drizzle(connection.native, { schema }),
  backup: { retain: 2 },
});

/** Opens the store at `file`, applying any migrations it has not seen. `close` is idempotent. */
export function openProjectAgentStore(file: string): { db: ProjectAgentDb; close(): void } {
  const handle = projectAgentSqliteStore.open(file);
  return { db: handle.db, close: () => handle.close() };
}

/**
 * `project-agent.db` in the directory of the app database: `userData/project-agent.db` in a
 * normal install. Following the app database's directory keeps a scratch database
 * (`EMDASH_DB_FILE`) from sharing, and its startup sweep from emptying, the real store.
 */
export function projectAgentDatabasePath(appDatabasePath: string): string {
  return join(dirname(appDatabasePath), 'project-agent.db');
}
