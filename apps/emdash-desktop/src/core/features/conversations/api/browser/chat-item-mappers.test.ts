import type { ChatEventCard, TranscriptItem } from '@emdash/chat-ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { chatEventActions, chatItemMappers, type ChatItemMapper } from './chat-item-mappers';

const ctx = { conversationId: 'c1', projectId: 'p1', taskId: 't1' };
const message: TranscriptItem = { kind: 'message', id: 'm1', seq: 0, role: 'user', text: 'hello' };
const card = (title: string): ChatEventCard => ({
  kind: 'event-card',
  id: 'm1',
  tone: 'neutral',
  title,
});

const undo: Array<() => void> = [];
afterEach(() => {
  for (const off of undo.splice(0)) off();
});

describe('chatItemMappers', () => {
  it('returns the item itself when no mapper is registered', () => {
    expect(chatItemMappers.map(message, ctx)).toBe(message);
  });

  it('returns the item itself when every mapper answers null', () => {
    undo.push(chatItemMappers.register(() => null));
    expect(chatItemMappers.map(message, ctx)).toBe(message);
  });

  it('uses the first mapper that answers, in registration order', () => {
    const second = vi.fn<ChatItemMapper>(() => card('second'));
    undo.push(chatItemMappers.register(() => null));
    undo.push(chatItemMappers.register(() => card('first')));
    undo.push(chatItemMappers.register(second));
    expect(chatItemMappers.map(message, ctx)).toEqual(card('first'));
    expect(second).not.toHaveBeenCalled();
  });

  it('hands the mapper the item and the conversation it belongs to', () => {
    const mapper = vi.fn<ChatItemMapper>(() => null);
    undo.push(chatItemMappers.register(mapper));
    chatItemMappers.map(message, ctx);
    expect(mapper).toHaveBeenCalledWith(message, ctx);
  });

  it('stops using a mapper once its undo ran', () => {
    const off = chatItemMappers.register(() => card('gone'));
    off();
    expect(chatItemMappers.map(message, ctx)).toBe(message);
  });

  it('tells listeners which chats to map again', () => {
    const listener = vi.fn();
    undo.push(chatItemMappers.onInvalidate(listener));
    chatItemMappers.invalidate({ projectId: 'p1' });
    chatItemMappers.invalidate();
    expect(listener.mock.calls).toEqual([[{ projectId: 'p1' }], [{}]]);
  });
});

describe('chatEventActions', () => {
  const arg = { itemId: 'm1', actionId: 'open', conversationId: 'c1' };

  it('answers false when nothing handles the action', () => {
    expect(chatEventActions.run(arg)).toBe(false);
  });

  it('stops at the first handler that handles the action', () => {
    const first = vi.fn(() => false);
    const second = vi.fn(() => true);
    const third = vi.fn(() => true);
    undo.push(chatEventActions.register(first));
    undo.push(chatEventActions.register(second));
    undo.push(chatEventActions.register(third));
    expect(chatEventActions.run(arg)).toBe(true);
    expect(first).toHaveBeenCalledWith(arg);
    expect(second).toHaveBeenCalledWith(arg);
    expect(third).not.toHaveBeenCalled();
  });

  it('keeps going when a handler throws', () => {
    undo.push(
      chatEventActions.register(() => {
        throw new Error('broken handler');
      })
    );
    undo.push(chatEventActions.register(() => true));
    expect(chatEventActions.run(arg)).toBe(true);
  });
});

describe('expanders, tails and prompts the app sent', () => {
  it('expands with the first expander that answers, and answers null with none', () => {
    expect(chatItemMappers.expand(message, ctx)).toBeNull();
    undo.push(chatItemMappers.registerExpander(() => null));
    undo.push(chatItemMappers.registerExpander(() => [card('one'), card('two')]));
    expect(chatItemMappers.expand(message, ctx)).toEqual([card('one'), card('two')]);
  });

  it('joins the tail items of every provider, in registration order', () => {
    expect(chatItemMappers.tail(ctx)).toEqual([]);
    undo.push(chatItemMappers.registerTail(() => [card('first')]));
    undo.push(chatItemMappers.registerTail(() => [card('second')]));
    expect(chatItemMappers.tail(ctx)).toEqual([card('first'), card('second')]);
  });

  it('takes a prompt drawn as something else to be one the app sent', () => {
    expect(chatItemMappers.isHostPrompt('[event] hi', ctx)).toBe(false);
    undo.push(
      chatItemMappers.register((item) =>
        item.kind === 'message' && item.text.startsWith('[event]') ? card('event') : null
      )
    );
    undo.push(
      chatItemMappers.registerExpander((item) =>
        item.kind === 'message' && item.text.startsWith('[digest]') ? [card('a')] : null
      )
    );
    expect(chatItemMappers.isHostPrompt('[event] hi', ctx)).toBe(true);
    expect(chatItemMappers.isHostPrompt('[digest] hi', ctx)).toBe(true);
    expect(chatItemMappers.isHostPrompt('typed by the user', ctx)).toBe(false);
  });
});
