import { defineContract, fallible, liveModel, liveState } from '@emdash/wire/rpc';
import { z } from 'zod';
import { MAX_PROMPT_CHARS } from './prompt';

export const dictationDomain = 'dictation' as const;

export const dictationErrorSchema = z.object({
  kind: z.enum([
    'helper-missing',
    'model-missing',
    'download-failed',
    'checksum-mismatch',
    'helper-failed',
    'transcribe-failed',
  ]),
  message: z.string(),
});

export type DictationError = z.infer<typeof dictationErrorSchema>;

export const dictationStatusSchema = z.object({
  helper: z.enum(['missing', 'found']),
  model: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('missing') }),
    z.object({ kind: z.literal('downloading'), received: z.number(), total: z.number() }),
    z.object({ kind: z.literal('ready') }),
  ]),
});

export type DictationStatus = z.infer<typeof dictationStatusSchema>;

/** 300 s of 16 kHz 16-bit mono WAV is 9.6 MB, 12.8 MB as base64: under Wire's 16 MB frame. */
const MAX_WAV_BASE64_CHARS = 13_000_000;

export const dictationContract = defineContract({
  status: liveModel({
    key: z.object({}),
    states: { value: liveState({ data: dictationStatusSchema }) },
  }),
  check: fallible({
    input: z.object({}),
    data: dictationStatusSchema,
    error: dictationErrorSchema,
  }),
  downloadModel: fallible({
    input: z.object({}),
    data: z.object({}),
    error: dictationErrorSchema,
  }),
  transcribe: fallible({
    input: z.object({
      wavBase64: z.string().max(MAX_WAV_BASE64_CHARS),
      prompt: z.string().max(MAX_PROMPT_CHARS),
    }),
    data: z.object({ text: z.string() }),
    error: dictationErrorSchema,
  }),
});

export type DictationContract = typeof dictationContract;
