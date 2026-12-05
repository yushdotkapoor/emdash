// Law: for any message text and any emdash tool item, mapping is a pure function of the item
// and the team. The same item maps to an equal result every time, the result keeps the
// item's id, a card never carries the envelope line, and a chat outside every team is never
// mapped at all.
import type { TranscriptItem } from '@emdash/chat-ui';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  EMDASH_EVENT_KINDS,
  withEnvelope,
} from '@core/primitives/project-agent/api/event-envelope';
import { makeAgent, makeFinding, makeWorker } from '../../api/browser/testing/fixtures';
import { createProjectAgentChatItemMapper } from './chat-item-mapper';
import type { ChatTeamData } from './team-data';
import { EMDASH_TOOL_NAMES } from './tool-cards';

const PROJECT = 'project-1';
const worker = makeWorker({ id: 'w1', conversationId: 'conversation-w1' });
const agent = makeAgent({ workers: [worker] });
const data: ChatTeamData = {
  membership({ conversationId, projectId }) {
    if (projectId !== PROJECT) return undefined;
    if (conversationId === agent.conversationId) return { agent };
    if (conversationId === worker.conversationId) return { agent, worker };
    return undefined;
  },
  agents: () => [agent],
  findings: () => [makeFinding({ id: 'f1', workerId: 'w1' })],
};
const map = createProjectAgentChatItemMapper(data);

const idChars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-';
const envelopeId = fc.string({
  unit: fc.constantFrom(...idChars.split('')),
  minLength: 1,
  maxLength: 12,
});
const knownId = (known: string) => fc.oneof(fc.constant(known), envelopeId);

const envelopedText = fc
  .record({
    kind: fc.constantFrom(...EMDASH_EVENT_KINDS),
    id: envelopeId,
    workerId: fc.option(knownId('w1'), { nil: undefined }),
    findingId: fc.option(knownId('f1'), { nil: undefined }),
    fromAgentId: fc.option(fc.oneof(knownId('w1'), fc.constant('agent-1')), { nil: undefined }),
    body: fc.string(),
  })
  .map(({ body, ...event }) => {
    const defined = Object.fromEntries(
      Object.entries(event).filter(([, value]) => value !== undefined)
    ) as Parameters<typeof withEnvelope>[0];
    return withEnvelope(defined, body);
  });

/** Free text, text that looks like an envelope, and real envelopes. */
const messageText = fc.oneof(
  fc.string(),
  fc.string().map((text) => `[emdash-event ${text}`),
  fc.string().map((text) => `[emdash-event kind=notice id=e1]${text}`),
  envelopedText
);

const messageItem = fc
  .record({
    id: fc.string({ minLength: 1 }),
    role: fc.constantFrom('user' as const, 'assistant' as const),
    text: messageText,
  })
  .map(({ id, role, text }): TranscriptItem => ({ kind: 'message', id, seq: 0, role, text }));

const toolItem = fc
  .record({
    id: fc.string({ minLength: 1 }),
    name: fc.oneof(
      fc.constantFrom(...EMDASH_TOOL_NAMES).map((tool) => `mcp__emdash__${tool}`),
      fc.string()
    ),
    status: fc.constantFrom('running' as const, 'done' as const, 'error' as const),
  })
  .map(({ id, name, status }): TranscriptItem => ({
    kind: 'unknown-tool-call',
    id,
    seq: 1,
    toolCallId: `call-${id}`,
    title: name,
    name,
    toolKind: 'other',
    status,
  }));

const anyItem = fc.oneof(messageItem, toolItem);
const teamChat = fc.constantFrom(agent.conversationId, worker.conversationId);

describe('project agent chat mapper laws', () => {
  it('maps the same item to an equal result that keeps its id', () => {
    fc.assert(
      fc.property(anyItem, teamChat, (item, conversationId) => {
        const ctx = { conversationId, projectId: PROJECT, taskId: 't' };
        const before = structuredClone(item);
        const first = map(item, ctx);
        const second = map(item, ctx);
        expect(second).toEqual(first);
        // The source item is never changed in place.
        expect(item).toEqual(before);
        if (first !== null) expect(first.id).toBe(item.id);
      })
    );
  });

  it('draws a user message as a card exactly when its text is an envelope', () => {
    fc.assert(
      fc.property(messageText, teamChat, (text, conversationId) => {
        const item: TranscriptItem = { kind: 'message', id: 'm', seq: 0, role: 'user', text };
        const mapped = map(item, { conversationId, projectId: PROJECT, taskId: 't' });
        if (mapped === null) return;
        // Only a real envelope is ever mapped, and its label line is never shown.
        expect(text.startsWith('[emdash-event kind=')).toBe(true);
        const labelLine = text.split('\n')[0] ?? '';
        if (mapped.kind === 'message') {
          expect(mapped.text).toBe(text.slice(labelLine.length + 1));
        } else {
          expect(mapped.kind).toBe('event-card');
          expect(JSON.stringify(mapped)).not.toContain('[emdash-event kind=');
        }
      })
    );
  });

  it('never maps anything in a chat outside every team', () => {
    fc.assert(
      fc.property(anyItem, fc.string(), fc.string(), (item, conversationId, projectId) => {
        fc.pre(data.membership({ conversationId, projectId }) === undefined);
        expect(map(item, { conversationId, projectId, taskId: 't' })).toBeNull();
      })
    );
  });
});
