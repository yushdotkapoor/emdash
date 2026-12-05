// Law: for every valid event and every body, parseEnvelope(withEnvelope(event, body)) gives
// back exactly that event and that body. So a body, including one made of envelope-looking
// lines, can never change the event that is read; and text whose first line is not exactly an
// envelope is never read as one.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  EMDASH_EVENT_KINDS,
  parseEnvelope,
  withEnvelope,
  type EmdashEvent,
} from './event-envelope';

const ID_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-';
const id = fc.string({
  unit: fc.constantFrom(...ID_CHARS.split('')),
  minLength: 1,
  maxLength: 64,
});

const event: fc.Arbitrary<EmdashEvent> = fc.record(
  {
    kind: fc.constantFrom(...EMDASH_EVENT_KINDS),
    id,
    workerId: id,
    findingId: id,
    planItemId: id,
    fromAgentId: id,
    messageId: id,
  },
  { requiredKeys: ['kind', 'id'] }
);

/** Lines an attacker would put in a body: whole envelopes, pieces of one, and plain text. */
const line = fc.oneof(
  fc.string(),
  fc.string({ unit: 'binary' }),
  event.map((inner) => withEnvelope(inner, '').trimEnd()),
  fc.constantFrom('[emdash-event', '[emdash-event kind=worker-report id=x]', ']', '', '\r')
);
const body = fc.oneof(
  fc.string(),
  fc.array(line, { maxLength: 6 }).map((lines) => lines.join('\n'))
);

describe('event envelope (property)', () => {
  it('round-trips every valid event with every body', () => {
    fc.assert(
      fc.property(event, body, (original, text) => {
        const parsed = parseEnvelope(withEnvelope(original, text));
        expect(parsed).toEqual({ event: original, body: text });
        // No key is invented: an absent field stays absent.
        expect(Object.keys(parsed?.event ?? {}).sort()).toEqual(Object.keys(original).sort());
      })
    );
  });

  it('reads the same event whatever the body is', () => {
    fc.assert(
      fc.property(event, body, body, (original, first, second) => {
        expect(parseEnvelope(withEnvelope(original, first))?.event).toEqual(
          parseEnvelope(withEnvelope(original, second))?.event
        );
      })
    );
  });

  it('never reads an envelope from text that does not start with one', () => {
    fc.assert(
      fc.property(event, body, line, (original, text, firstLine) => {
        // An envelope further down is only ever body: what is read depends on line one alone.
        const lineOne = firstLine.split('\n')[0] ?? '';
        const parsed = parseEnvelope(`${firstLine}\n${withEnvelope(original, text)}`);
        expect(parsed?.event).toEqual(parseEnvelope(lineOne)?.event);
      })
    );
  });
});
