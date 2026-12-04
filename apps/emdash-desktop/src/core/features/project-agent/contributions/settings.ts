import { z } from 'zod';
import { defineSettingsContribution } from '@core/primitives/settings/api';

/**
 * The one app setting that gates the feature (spec 5.15). When off, the create action, the
 * sidebar rows, the Team tab and the settings section are hidden and the agent channel does
 * not start.
 */
export const projectAgentsSettingsContribution = defineSettingsContribution({
  key: 'projectAgents',
  schema: z.object({ enabled: z.boolean() }),
  defaults: { enabled: true },
});
