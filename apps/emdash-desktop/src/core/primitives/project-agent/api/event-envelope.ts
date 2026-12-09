/**
 * The routing label on prompts emdash itself sends (follow-up spec, section 1): one
 * machine-readable first line, so the chat can draw the prompt as an event card instead of a
 * user message. The rest of the prompt is what the agent reads.
 *
 * The envelope is presentation only. Anyone can type one, so nothing may grant authority or
 * change state because of a parsed envelope: it names ids, and whoever reads it looks those
 * ids up in trusted state.
 */

export const EMDASH_EVENT_KINDS = [
  'worker-report',
  'worker-failed',
  'worker-stopped',
  'team-change',
  'agent-message',
  'delivery-problem',
  'reminder',
  'brief',
  'notice',
  'digest',
] as const satisfies readonly EmdashEventKind[];

export type EmdashEventKind =
  | 'worker-report'
  | 'worker-failed'
  | 'worker-stopped'
  | 'team-change'
  | 'agent-message'
  | 'delivery-problem'
  | 'reminder'
  | 'brief'
  | 'notice'
  | 'digest';

export type EmdashEvent = {
  kind: EmdashEventKind;
  /** Unique per event. */
  id: string;
  workerId?: string;
  findingId?: string;
  planItemId?: string;
  fromAgentId?: string;
  messageId?: string;
};

const ID = '[A-Za-z0-9_-]{1,64}';
const ID_PATTERN = new RegExp(`^${ID}$`);

/** The optional fields, in the one order they are written and read in. */
const OPTIONAL_FIELDS = [
  ['worker', 'workerId'],
  ['finding', 'findingId'],
  ['plan-item', 'planItemId'],
  ['from', 'fromAgentId'],
  ['message', 'messageId'],
] as const satisfies ReadonlyArray<readonly [string, keyof EmdashEvent]>;

const LINE_PATTERN = new RegExp(
  `^\\[emdash-event kind=([a-z-]+) id=(${ID})${OPTIONAL_FIELDS.map(
    ([label]) => `(?: ${label}=(${ID}))?`
  ).join('')}\\]$`
);

const KINDS: ReadonlySet<string> = new Set(EMDASH_EVENT_KINDS);

function isKind(value: string): value is EmdashEventKind {
  return KINDS.has(value);
}

/** True when `value` can be carried as an id in an envelope. */
export function isEnvelopeId(value: string): boolean {
  return ID_PATTERN.test(value);
}

/**
 * Puts the envelope line in front of `body`, which is left exactly as it is. Throws a
 * `TypeError` for an unknown kind or an id outside `[A-Za-z0-9_-]{1,64}`: such an envelope
 * could not be read back, so writing it would be a bug in the caller.
 */
export function withEnvelope(event: EmdashEvent, body: string): string {
  if (!isKind(event.kind)) throw new TypeError(`Unknown emdash event kind: ${String(event.kind)}`);
  if (!isEnvelopeId(event.id)) throw new TypeError('An emdash event id must be 1 to 64 id chars.');
  let line = `[emdash-event kind=${event.kind} id=${event.id}`;
  for (const [label, key] of OPTIONAL_FIELDS) {
    const value = event[key];
    if (value === undefined) continue;
    if (!isEnvelopeId(value)) {
      throw new TypeError(`The ${label} id of an emdash event must be 1 to 64 id chars.`);
    }
    line += ` ${label}=${value}`;
  }
  return `${line}]\n${body}`;
}

/**
 * Reads the envelope of a prompt. Returns null unless the first line is exactly an envelope
 * as `withEnvelope` writes it: a known kind, well-formed ids, the fields in order, nothing
 * else on the line. Only the first line is ever looked at; everything after it is the body.
 */
export function parseEnvelope(text: string): { event: EmdashEvent; body: string } | null {
  const end = text.indexOf('\n');
  const line = end === -1 ? text : text.slice(0, end);
  const match = LINE_PATTERN.exec(line);
  if (!match) return null;
  const [, kind, id] = match;
  if (kind === undefined || id === undefined || !isKind(kind)) return null;
  const event: EmdashEvent = { kind, id };
  OPTIONAL_FIELDS.forEach(([, key], index) => {
    const value = match[index + 3];
    if (value !== undefined) event[key] = value;
  });
  return { event, body: end === -1 ? '' : text.slice(end + 1) };
}

/** One of the events a digest carries: its label and the text the agent reads for it. */
export type DigestSection = { event: Omit<EmdashEvent, 'id'>; body: string };

function sectionId(digestId: string, index: number): string {
  return `${digestId}-${index + 1}`;
}

/**
 * One prompt that hands an agent several events at once (kind `digest`): an intro, then each
 * event behind its own envelope line. The section ids are made from the digest's id, which
 * is how `parseDigest` tells a real section line from an envelope quoted inside a body.
 */
export function composeDigest(
  digestId: string,
  intro: string,
  sections: readonly DigestSection[]
): string {
  const parts = sections.map((section, index) =>
    withEnvelope({ ...section.event, id: sectionId(digestId, index) }, section.body)
  );
  return withEnvelope({ kind: 'digest', id: digestId }, [intro, ...parts].join('\n\n'));
}

/**
 * The events of a digest's body, in order. A line starts a section only when it is the
 * envelope the digest itself would have written at that position; anything else, including
 * an envelope typed into a body, is text.
 */
export function parseDigest(
  digestId: string,
  body: string
): Array<{ event: EmdashEvent; body: string }> {
  const sections: Array<{ event: EmdashEvent; lines: string[] }> = [];
  for (const line of body.split('\n')) {
    if (line.startsWith('[emdash-event ')) {
      const parsed = parseEnvelope(line);
      if (parsed && parsed.event.id === sectionId(digestId, sections.length)) {
        sections.push({ event: parsed.event, lines: [] });
        continue;
      }
    }
    sections[sections.length - 1]?.lines.push(line);
  }
  return sections.map(({ event, lines }) => ({
    event,
    body: lines.join('\n').replace(/\n+$/, ''),
  }));
}
