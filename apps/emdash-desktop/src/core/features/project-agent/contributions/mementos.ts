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
