import { z } from 'zod';
import { defineViewScope } from '@core/primitives/view-scopes/api';
import { DICTATION_COMMAND_DEFS } from './commands';

/** A chat's composer: its dictation shortcut works while focus is inside it. */
export const dictationScope = defineViewScope({
  id: 'dictation.chat',
  params: z.object({ conversationId: z.string().min(1) }),
  commands: DICTATION_COMMAND_DEFS,
  activation: 'focus',
  key: ({ conversationId }) => conversationId,
});
