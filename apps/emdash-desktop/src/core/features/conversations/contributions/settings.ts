import { z } from 'zod';
import { defineSettingsContribution } from '@core/primitives/settings/api';

export const preferredConversationTypeSettingsContribution = defineSettingsContribution({
  key: 'preferredConversationType',
  schema: z.enum(['acp', 'pty']),
  // Chat is the default surface (Project Agent design 5.14); a stored choice still wins.
  defaults: 'acp' as const,
});
