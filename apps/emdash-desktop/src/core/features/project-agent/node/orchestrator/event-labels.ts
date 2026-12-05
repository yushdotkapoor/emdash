import { randomUUID } from 'node:crypto';
import {
  isEnvelopeId,
  withEnvelope,
  type EmdashEvent,
} from '@core/primitives/project-agent/api/event-envelope';

/** What a prompt of the orchestrator is about. The event id is added when it is sent. */
export type EventLabel = Omit<EmdashEvent, 'id'>;

const REFERENCES = ['workerId', 'findingId', 'planItemId', 'fromAgentId', 'messageId'] as const;

/**
 * Puts the event envelope on a prompt the orchestrator sends. Every such prompt goes through
 * here. It never throws: the event id is generated, and a reference that cannot be carried
 * in an envelope is left out rather than failing the delivery, since the label is only how
 * the chat draws the prompt.
 */
export function withEventLabel(label: EventLabel, body: string): string {
  const event: EmdashEvent = { kind: label.kind, id: randomUUID() };
  for (const key of REFERENCES) {
    const value = label[key];
    if (value !== undefined && isEnvelopeId(value)) event[key] = value;
  }
  return withEnvelope(event, body);
}
