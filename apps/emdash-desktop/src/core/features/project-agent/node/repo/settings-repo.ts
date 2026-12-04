import { eq } from 'drizzle-orm';
import { DEFAULT_SETTINGS } from '@core/primitives/project-agent/api/tiers';
import type { ProjectAgentSettings } from '@core/primitives/project-agent/api/types';
import type { ProjectAgentDb } from '../store/open-store';
import { projectAgentSettings } from '../store/schema';

/**
 * A project's settings: the stored ones, or a fresh copy of the defaults when none were
 * stored or the stored JSON cannot be read (the column helper logs that warning).
 */
export function getSettings(db: ProjectAgentDb, projectId: string): ProjectAgentSettings {
  const row = db
    .select({ config: projectAgentSettings.config })
    .from(projectAgentSettings)
    .where(eq(projectAgentSettings.projectId, projectId))
    .get();
  return row?.config ?? structuredClone(DEFAULT_SETTINGS);
}

/** Stores a project's settings, leaving the seed marker of the same row untouched. */
export function putSettings(
  db: ProjectAgentDb,
  projectId: string,
  settings: ProjectAgentSettings
): void {
  db.insert(projectAgentSettings)
    .values({ projectId, config: settings, rulesSeededAt: null })
    .onConflictDoUpdate({ target: projectAgentSettings.projectId, set: { config: settings } })
    .run();
}
