import { randomUUID } from 'node:crypto';
import { existsSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Logger } from '@emdash/shared/logger';
import type { AppDb } from '@core/services/app-db/node/db';
import { projects } from '@core/services/app-db/node/schema';
import { sweepMissingProjects } from '../../node/repo/project-data';
import { openProjectAgentStore, projectAgentDatabasePath } from '../../node/store/open-store';
import { ProjectAgentService } from './project-agent-service';

export type ProjectAgentServiceHandle = {
  readonly service: ProjectAgentService;
  /** Closes the slice's store. Idempotent. */
  close(): void;
};

/**
 * Opens the slice's store, removes the rows of projects that no longer exist, and builds the
 * service. `liveProjectIds` is every project the app database still has a row for.
 *
 * An empty list skips the sweep: a fresh, replaced or unreadable app database must not empty
 * the store. Rows left over by that are removed by the next start that sees a project.
 */
export function startProjectAgentService(options: {
  databasePath: string;
  /** Folder for the markdown report files; none are written without one. */
  reportsRoot?: string | null;
  liveProjectIds: readonly string[];
  logger: Logger;
}): ProjectAgentServiceHandle {
  const store = openStoreOrStartOver(options.databasePath, options.logger);
  try {
    if (options.liveProjectIds.length > 0) {
      const removed = sweepMissingProjects(store.db, [...options.liveProjectIds]);
      if (removed > 0) {
        options.logger.info('Removed Project Agent data of projects that no longer exist', {
          projects: removed,
        });
      }
    }
  } catch (error) {
    // The sweep is housekeeping; a failure must not keep the app from starting.
    options.logger.warn('Project Agent startup sweep failed', { error: String(error) });
  }
  const service = new ProjectAgentService({
    db: store.db,
    reportsRoot: options.reportsRoot ?? null,
    newId: randomUUID,
    now: Date.now,
    logger: options.logger,
  });
  service.syncReports();
  return { service, close: () => store.close() };
}

/**
 * Opens the store. The whole app starts through here, also for people who never use Project
 * Agents, so a store that cannot be opened (corrupt, or written by a newer build) must not
 * stop it: the file is set aside under a new name and a fresh store is used, and if even that
 * fails the feature runs on a store kept in memory until the next start.
 */
function openStoreOrStartOver(databasePath: string, logger: Logger) {
  try {
    return openProjectAgentStore(databasePath);
  } catch (error) {
    logger.error('Could not open the Project Agent store; starting with an empty one', {
      error: String(error),
    });
  }
  try {
    for (const suffix of ['', '-wal', '-shm']) {
      const file = `${databasePath}${suffix}`;
      if (existsSync(file)) renameSync(file, `${databasePath}.unreadable-${Date.now()}${suffix}`);
    }
    return openProjectAgentStore(databasePath);
  } catch (error) {
    logger.error('Could not replace the Project Agent store; keeping it in memory', {
      error: String(error),
    });
    return openProjectAgentStore(':memory:');
  }
}

/**
 * Desktop composition: the store sits beside the app database, and the live projects are
 * every row of the app database's `projects` table, including ones still being deleted (their
 * rows go when the project-deleted hook fires).
 */
export async function bootProjectAgentService(options: {
  appDb: AppDb;
  appDatabasePath: string;
  logger: Logger;
}): Promise<ProjectAgentServiceHandle> {
  let liveProjectIds: string[] = [];
  try {
    const rows = await options.appDb.select({ id: projects.id }).from(projects);
    liveProjectIds = rows.map((row) => row.id);
  } catch (error) {
    options.logger.warn('Could not list projects for the Project Agent startup sweep', {
      error: String(error),
    });
  }
  return startProjectAgentService({
    databasePath: projectAgentDatabasePath(options.appDatabasePath),
    reportsRoot: join(dirname(options.appDatabasePath), 'project-agent-reports'),
    liveProjectIds,
    logger: options.logger,
  });
}
