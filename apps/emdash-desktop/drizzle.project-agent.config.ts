import { defineConfig } from 'drizzle-kit';

/**
 * The Project Agent slice's own SQLite store. Generation only diffs the schema against the
 * migrations folder, so it needs no database connection and never touches `./drizzle` (the
 * app database). Run through `pnpm run db:generate project-agent`.
 */
export default defineConfig({
  schema: './src/core/features/project-agent/node/store/schema.ts',
  out: './src/core/features/project-agent/node/store/migrations',
  dialect: 'sqlite',
  strict: true,
  verbose: true,
});
