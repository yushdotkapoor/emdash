/**
 * Bundles the Project Agent store's drizzle-kit migrations into a TypeScript module, so the
 * packaged app carries them in its main bundle instead of reading SQL files at runtime.
 * Runs as the second half of `pnpm run db:generate project-agent`.
 */
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  readDrizzleMigrations,
  renderBundledMigrationsModule,
} from '@emdash/core/primitives/sqlite-store/node';

export const PROJECT_AGENT_MIGRATIONS_DIR = 'src/core/features/project-agent/node/store/migrations';

/** The renderer emits the import path used inside packages/core; the app imports the package. */
export function renderProjectAgentMigrationsModule(migrationsDir: string): string {
  return renderBundledMigrationsModule(readDrizzleMigrations(migrationsDir)).replace(
    "'#primitives/sqlite-store/api'",
    "'@emdash/core/primitives/sqlite-store/api'"
  );
}

function main(): void {
  const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const migrationsDir = path.join(appRoot, PROJECT_AGENT_MIGRATIONS_DIR);
  const outFile = path.join(migrationsDir, 'migrations.generated.ts');
  writeFileSync(outFile, renderProjectAgentMigrationsModule(migrationsDir), 'utf-8');
  console.log(`Bundled Project Agent migrations into ${outFile}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
