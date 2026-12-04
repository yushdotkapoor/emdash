import { z } from 'zod';

export const projectAgentErrorTypeSchema = z.enum([
  'not-found',
  'stale-revision',
  'already-resolved',
  'invalid',
  'host-unsupported',
  'host-offline',
  'disabled',
]);
export type ProjectAgentErrorType = z.infer<typeof projectAgentErrorTypeSchema>;

export const projectAgentErrorSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('not-found'), message: z.string() }),
  z.object({ type: z.literal('stale-revision'), message: z.string() }),
  z.object({ type: z.literal('already-resolved'), message: z.string() }),
  z.object({ type: z.literal('invalid'), message: z.string() }),
  z.object({ type: z.literal('host-unsupported'), message: z.string() }),
  z.object({ type: z.literal('host-offline'), message: z.string() }),
  z.object({ type: z.literal('disabled'), message: z.string() }),
]);
export type ProjectAgentError = z.infer<typeof projectAgentErrorSchema>;

export function projectAgentError(type: ProjectAgentErrorType, message: string): ProjectAgentError {
  return { type, message };
}
