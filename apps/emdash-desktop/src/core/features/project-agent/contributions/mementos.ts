import { defineVersionedSchema } from '@emdash/core/primitives/versioned-schema/api';
import { z } from 'zod';
import { defineMemento } from '@core/primitives/mementos/api';
import { appSubject } from '@core/primitives/subjects/api';

const projectAgentSidebarV1Schema = z.object({
  version: z.literal('1'),
  /** Project Agents whose worker rows are hidden in the left sidebar. */
  collapsedProjectAgentIds: z.array(z.string()),
});

export const projectAgentSidebarSchema = defineVersionedSchema()
  .initial('1', projectAgentSidebarV1Schema)
  .build();

export type ProjectAgentSidebarState = typeof projectAgentSidebarSchema.Type;

/**
 * Which Project Agent rows are collapsed in the left sidebar. It is its own memento rather
 * than a new version of `workbench.sidebar`: that schema's version numbers belong to
 * upstream, and a fork-only version there would collide with upstream's next one.
 */
export const projectAgentSidebarMemento = defineMemento({
  id: 'project-agent.sidebar',
  subject: appSubject,
  schema: projectAgentSidebarSchema,
  default: {
    version: '1' as const,
    collapsedProjectAgentIds: [],
  },
});

const projectAgentWorkerArchiveV1Schema = z.object({
  version: z.literal('1'),
  /** Workers the user put away by hand. */
  archivedWorkerIds: z.array(z.string()),
  /** Workers the user brought back by hand; the automatic rule leaves them in view. */
  keptWorkerIds: z.array(z.string()),
  /** Project Agents whose put-away workers are listed in the left sidebar. */
  shownAgentIds: z.array(z.string()),
});

export const projectAgentWorkerArchiveSchema = defineVersionedSchema()
  .initial('1', projectAgentWorkerArchiveV1Schema)
  .build();

export type ProjectAgentWorkerArchiveState = typeof projectAgentWorkerArchiveSchema.Type;

/** Which finished workers are put away, beyond what the automatic rule decides. */
export const projectAgentWorkerArchiveMemento = defineMemento({
  id: 'project-agent.worker-archive',
  subject: appSubject,
  schema: projectAgentWorkerArchiveSchema,
  default: {
    version: '1' as const,
    archivedWorkerIds: [],
    keptWorkerIds: [],
    shownAgentIds: [],
  },
});
