import { defineVersionedSchema } from '@emdash/core/primitives/versioned-schema/api';
import { z } from 'zod';
import { defineMemento } from '@core/primitives/mementos/api';
import { appSubject } from '@core/primitives/subjects/api';

const dictationWordsV1Schema = z.object({
  version: z.literal('1'),
  /** Words the user wants voice input to expect, first in every hint. */
  words: z.array(z.string()),
});

export const dictationWordsSchema = defineVersionedSchema()
  .initial('1', dictationWordsV1Schema)
  .build();

export type DictationWordsState = typeof dictationWordsSchema.Type;

/** The user's own list of words for voice input, one list for the whole app. */
export const dictationWordsMemento = defineMemento({
  id: 'dictation.words',
  subject: appSubject,
  schema: dictationWordsSchema,
  default: { version: '1' as const, words: [] },
});
