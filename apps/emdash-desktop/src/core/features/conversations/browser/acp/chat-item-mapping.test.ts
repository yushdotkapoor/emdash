import type {
  ChatEventCard,
  ChatState,
  ChatTranscriptTurn,
  ToolNode,
  TranscriptItem,
} from '@emdash/chat-ui';
import type { HistoryPage, SessionState } from '@emdash/core/runtimes/acp/api/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  chatItemMappers,
  type ChatItemMapper,
} from '@core/features/conversations/api/browser/chat-item-mappers';
import { createChatItemMapping, mapTurnItems } from './chat-item-mapping';

const ctx = { conversationId: 'c1', projectId: 'p1', taskId: 't1' };

const undo: Array<() => void> = [];
afterEach(() => {
  for (const off of undo.splice(0)) off();
});

function user(id: string, text: string, promptId?: string): TranscriptItem {
  return { kind: 'message', id, seq: 0, role: 'user', text, ...(promptId ? { promptId } : {}) };
}

function tool(id: string, name: string, seq: number, status: ToolNode['status'] = 'done') {
  return {
    kind: 'unknown-tool-call',
    id,
    seq,
    toolCallId: `call-${id}`,
    title: name,
    name,
    toolKind: 'other',
    status,
  } satisfies ToolNode;
}

function group(children: ToolNode[]): ToolNode {
  const [first] = children;
  if (!first) throw new Error('a group needs children');
  return {
    kind: 'tool-group',
    id: `${first.id}:group`,
    seq: first.seq,
    label: 'Used tools',
    groupKind: 'tool-run',
    status: 'done',
    children,
  };
}

function turn(id: string, seq: number, items: TranscriptItem[]): ChatTranscriptTurn {
  return { id, seq, initiator: 'user', items };
}

function cardFor(item: TranscriptItem, title = 'card'): ChatEventCard {
  return { kind: 'event-card', id: item.id, tone: 'neutral', title };
}

/** Maps every item whose id is in `ids` to a card titled by `title()`. */
function cardMapper(ids: string[], title: () => string = () => 'card'): ChatItemMapper {
  return (item) => (ids.includes(item.id) ? cardFor(item, title()) : null);
}

describe('mapTurnItems', () => {
  it('returns the same turn object when no item is mapped', () => {
    const source = turn('t', 0, [user('m1', 'hello'), tool('a', 'x', 1)]);
    expect(mapTurnItems(source, ctx)).toBe(source);
    undo.push(chatItemMappers.register(() => null));
    expect(mapTurnItems(source, ctx)).toBe(source);
  });

  it('replaces only the mapped items and keeps the others by identity', () => {
    const kept = tool('a', 'x', 1);
    const source = turn('t', 0, [user('m1', 'hello'), kept]);
    undo.push(chatItemMappers.register(cardMapper(['m1'])));
    const mapped = mapTurnItems(source, ctx);
    expect(mapped).not.toBe(source);
    expect(mapped.items[0]).toEqual(cardFor(source.items[0] as TranscriptItem));
    expect(mapped.items[1]).toBe(kept);
    expect({ ...mapped, items: [] }).toEqual({ ...source, items: [] });
  });

  it('keeps a tool group whole when its children are only adjusted', () => {
    const source = turn('t', 0, [group([tool('a', 'x', 1), tool('b', 'y', 2)])]);
    undo.push(
      chatItemMappers.register((item) =>
        item.id === 'b' ? ({ ...item, inputSummary: 'short' } as TranscriptItem) : null
      )
    );
    const [mapped] = mapTurnItems(source, ctx).items;
    expect(mapped).toMatchObject({ kind: 'tool-group', id: 'a:group', label: 'Used tools' });
    expect((mapped as { children: ToolNode[] }).children).toEqual([
      tool('a', 'x', 1),
      { ...tool('b', 'y', 2), inputSummary: 'short' },
    ]);
  });

  it('splits a tool group around a child that became a card', () => {
    const children = [
      tool('a', 'x', 1),
      tool('b', 'y', 2),
      tool('c', 'spawn', 3),
      tool('d', 'z', 4),
    ];
    const source = turn('t', 0, [group(children)]);
    undo.push(chatItemMappers.register(cardMapper(['c'])));
    const items = mapTurnItems(source, ctx).items;
    expect(items.map((item) => `${item.kind}:${item.id}`)).toEqual([
      'tool-group:a:group',
      'event-card:c',
      'unknown-tool-call:d',
    ]);
    expect(items[0]).toMatchObject({
      label: 'Used 2 tools',
      seq: 1,
      status: 'done',
      groupKind: 'tool-run',
    });
    expect((items[0] as { children: ToolNode[] }).children).toEqual([children[0], children[1]]);
    // The lone tool left behind stands on its own, by identity.
    expect(items[2]).toBe(children[3]);
  });

  it('gives the same ids every time it maps the same turn', () => {
    const source = turn('t', 0, [
      user('m1', 'hello'),
      group([tool('a', 'x', 1), tool('c', 'spawn', 2), tool('d', 'z', 3), tool('e', 'z', 4)]),
    ]);
    undo.push(chatItemMappers.register(cardMapper(['m1', 'c'])));
    const first = mapTurnItems(source, ctx);
    const second = mapTurnItems(source, ctx);
    expect(second).toEqual(first);
    const ids = first.items.map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(['m1', 'a', 'c', 'd:group']);
  });
});

type Pending = { id: string; text: string } | null;

function fakeChatState(initial: ChatTranscriptTurn[] = []) {
  let turns: readonly ChatTranscriptTurn[] = initial;
  let pending: Pending = null;
  const replace = vi.fn((next: readonly ChatTranscriptTurn[]) => {
    turns = next;
  });
  const chatState = {
    transcript: { history: { get: () => turns, replace } },
    session: {
      state: {
        get pendingPrompt() {
          return pending;
        },
      },
      setPendingPrompt(next: Pending) {
        pending = next;
      },
    },
  } as unknown as ChatState;
  return {
    chatState,
    replace,
    turns: () => turns,
    seed(next: readonly ChatTranscriptTurn[]) {
      turns = next;
    },
    pending: () => pending,
    setPending(next: Pending) {
      pending = next;
    },
  };
}

function page(turns: ChatTranscriptTurn[]): HistoryPage {
  return {
    kind: 'available',
    turns,
    nextCursor: null,
    coverage: { fromSeq: null, beforeSeq: null },
    position: { generation: 'g', historyRevision: 1, lastCommittedTurnSeq: null },
  } as unknown as HistoryPage;
}

function sessionSource(initial: SessionState) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => value,
    subscribe(cb: () => void) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    set(next: SessionState) {
      value = next;
      for (const cb of listeners) cb();
    },
    listeners,
  };
}

function sessionState(activeTurn: ChatTranscriptTurn | null): SessionState {
  return {
    pendingPermissions: [],
    transcript: { generation: 'g', historyRevision: 1, lastCommittedTurnSeq: null, activeTurn },
  } as unknown as SessionState;
}

describe('createChatItemMapping', () => {
  it('hands back the very page when nothing in it is mapped', () => {
    const fake = fakeChatState();
    const mapping = createChatItemMapping({ ...ctx, chatState: fake.chatState });
    undo.push(() => mapping.dispose());
    const source = page([turn('t1', 0, [user('m1', 'hello')])]);
    expect(mapping.page(source)).toBe(source);
    const unavailable = { kind: 'unavailable' } as unknown as HistoryPage;
    expect(mapping.page(unavailable)).toBe(unavailable);
  });

  it('maps the turns of a history page and leaves untouched turns alone', () => {
    const fake = fakeChatState();
    const mapping = createChatItemMapping({ ...ctx, chatState: fake.chatState });
    undo.push(() => mapping.dispose());
    undo.push(chatItemMappers.register(cardMapper(['m2'])));
    const plain = turn('t1', 0, [user('m1', 'hello')]);
    const source = page([plain, turn('t2', 1, [user('m2', 'notice')])]);
    const mapped = mapping.page(source);
    if (mapped.kind !== 'available') throw new Error('expected an available page');
    expect(mapped.turns[0]).toBe(plain);
    expect(mapped.turns[1]?.items[0]).toMatchObject({ kind: 'event-card', id: 'm2' });
    expect(mapped.position).toBe((source as { position: unknown }).position);
  });

  it('maps the active turn of the live session and memoises per snapshot', () => {
    const fake = fakeChatState();
    const mapping = createChatItemMapping({ ...ctx, chatState: fake.chatState });
    undo.push(() => mapping.dispose());
    const mapper = vi.fn(cardMapper(['m1']));
    undo.push(chatItemMappers.register(mapper));
    const raw = sessionSource(sessionState(turn('t1', 0, [user('m1', 'notice')])));
    const source = mapping.source(raw);

    const first = source.getSnapshot();
    expect(first.transcript?.activeTurn?.items[0]).toMatchObject({ kind: 'event-card', id: 'm1' });
    expect(first.pendingPermissions).toBe(raw.getSnapshot().pendingPermissions);
    expect(source.getSnapshot()).toBe(first);
    expect(mapper).toHaveBeenCalledTimes(1);

    const listener = vi.fn();
    undo.push(source.subscribe(listener));
    raw.set(sessionState(turn('t1', 0, [user('m9', 'plain')])));
    expect(listener).toHaveBeenCalledTimes(1);
    // An unmapped snapshot is passed through as it is.
    expect(source.getSnapshot()).toBe(raw.getSnapshot());
  });

  it('draws an expanded prompt as its items and ends the running turn with the tail', () => {
    const fake = fakeChatState();
    const mapping = createChatItemMapping({ ...ctx, chatState: fake.chatState });
    undo.push(() => mapping.dispose());
    undo.push(
      chatItemMappers.registerExpander((item) =>
        item.id === 'm1'
          ? [cardFor({ ...item, id: 'm1:1' }, 'one'), cardFor({ ...item, id: 'm1:2' }, 'two')]
          : null
      )
    );
    const waiting: ChatEventCard = {
      kind: 'event-card',
      id: 'inbox:e1',
      tone: 'neutral',
      title: 'waiting',
      ephemeral: true,
    };
    undo.push(chatItemMappers.registerTail(() => [waiting]));

    const raw = sessionSource(sessionState(turn('t1', 0, [user('m1', 'digest'), user('m2', 'x')])));
    const live = mapping.source(raw).getSnapshot();
    expect(live.transcript?.activeTurn?.items.map((item) => item.id)).toEqual([
      'm1:1',
      'm1:2',
      'm2',
      'inbox:e1',
    ]);

    // History is expanded too, but what waits is shown only on the running turn.
    const mapped = mapping.page(page([turn('t0', 0, [user('m1', 'digest')])]));
    if (mapped.kind !== 'available') throw new Error('expected an available page');
    expect(mapped.turns[0]?.items.map((item) => item.id)).toEqual(['m1:1', 'm1:2']);

    // With no running turn there is nothing to end with the tail.
    const idle = sessionSource(sessionState(null));
    expect(mapping.source(idle).getSnapshot()).toBe(idle.getSnapshot());
  });

  it('maps history and the active turn again when the mapper data changes', () => {
    const fake = fakeChatState();
    const mapping = createChatItemMapping({ ...ctx, chatState: fake.chatState });
    undo.push(() => mapping.dispose());
    let title = 'loading';
    undo.push(chatItemMappers.register(cardMapper(['m2', 'm3'], () => title)));

    const plain = turn('t1', 0, [user('m1', 'hello')]);
    const mappedPage = mapping.page(page([plain, turn('t2', 1, [user('m2', 'notice')])]));
    if (mappedPage.kind !== 'available') throw new Error('expected an available page');
    fake.seed(mappedPage.turns);
    const raw = sessionSource(sessionState(turn('t3', 2, [user('m3', 'notice')])));
    const source = mapping.source(raw);
    const listener = vi.fn();
    undo.push(source.subscribe(listener));
    expect(source.getSnapshot().transcript?.activeTurn?.items[0]).toMatchObject({
      title: 'loading',
    });

    // Nothing changed: no history write, no row churn.
    chatItemMappers.invalidate({ projectId: 'p1' });
    expect(fake.replace).not.toHaveBeenCalled();

    title = 'loaded';
    chatItemMappers.invalidate({ projectId: 'p1' });
    expect(fake.replace).toHaveBeenCalledTimes(1);
    expect(fake.turns()[0]).toBe(plain);
    expect(fake.turns()[1]?.items[0]).toMatchObject({
      kind: 'event-card',
      id: 'm2',
      title: 'loaded',
    });
    expect(listener).toHaveBeenCalled();
    expect(source.getSnapshot().transcript?.activeTurn?.items[0]).toMatchObject({
      id: 'm3',
      title: 'loaded',
    });

    // A change for another project or chat is not this chat's.
    title = 'elsewhere';
    chatItemMappers.invalidate({ projectId: 'other' });
    chatItemMappers.invalidate({ conversationId: 'other' });
    expect(fake.replace).toHaveBeenCalledTimes(1);
  });

  it('maps a turn back to a plain one when the mapper stops answering', () => {
    const fake = fakeChatState();
    const mapping = createChatItemMapping({ ...ctx, chatState: fake.chatState });
    undo.push(() => mapping.dispose());
    const off = chatItemMappers.register(cardMapper(['m2']));
    const source = turn('t2', 1, [user('m2', 'notice')]);
    const mappedPage = mapping.page(page([source]));
    if (mappedPage.kind !== 'available') throw new Error('expected an available page');
    fake.seed(mappedPage.turns);
    off();
    chatItemMappers.invalidate();
    expect(fake.turns()[0]).toBe(source);
  });

  it('clears the optimistic prompt when its message is drawn as something else', () => {
    const fake = fakeChatState();
    const mapping = createChatItemMapping({ ...ctx, chatState: fake.chatState });
    undo.push(() => mapping.dispose());
    undo.push(chatItemMappers.register(cardMapper(['m2'])));
    fake.setPending({ id: 'prompt-2', text: 'typed' });
    mapping.page(page([turn('t1', 0, [user('m1', 'hello', 'prompt-1')])]));
    expect(fake.pending()).not.toBeNull();
    mapping.page(page([turn('t2', 1, [user('m2', 'typed', 'prompt-2')])]));
    expect(fake.pending()).toBeNull();
  });

  it('stops listening once disposed', () => {
    const fake = fakeChatState();
    const mapping = createChatItemMapping({ ...ctx, chatState: fake.chatState });
    let title = 'a';
    undo.push(chatItemMappers.register(cardMapper(['m2'], () => title)));
    const mappedPage = mapping.page(page([turn('t2', 1, [user('m2', 'notice')])]));
    if (mappedPage.kind !== 'available') throw new Error('expected an available page');
    fake.seed(mappedPage.turns);
    mapping.dispose();
    title = 'b';
    chatItemMappers.invalidate();
    expect(fake.replace).not.toHaveBeenCalled();
  });

  it('lets the registered slices prewarm for the chat when its mapping is created', () => {
    const prewarm = vi.fn();
    undo.push(chatItemMappers.registerPrewarm(prewarm));
    const mapping = createChatItemMapping({ ...ctx, chatState: {} as ChatState });
    undo.push(() => mapping.dispose());
    expect(prewarm).toHaveBeenCalledTimes(1);
    expect(prewarm).toHaveBeenCalledWith(ctx);
  });
});

describe('the turn outcome', () => {
  it('reaches the mappers with each item of a settled turn, also inside a tool group', () => {
    const seen: Array<[string, string | undefined]> = [];
    undo.push(
      chatItemMappers.register((item, context) => {
        seen.push([item.id, context.turnOutcome]);
        return null;
      })
    );
    const items = [user('m1', 'go'), group([tool('a', 'x', 1), tool('b', 'y', 2)])];
    mapTurnItems({ ...turn('t1', 0, items), outcome: { kind: 'cancelled' } }, ctx);
    mapTurnItems({ ...turn('t2', 1, items), outcome: { kind: 'done' } }, ctx);
    mapTurnItems(turn('t3', 2, items), ctx);
    expect(seen).toEqual([
      ['m1', 'cancelled'],
      ['a', 'cancelled'],
      ['b', 'cancelled'],
      ['m1', 'done'],
      ['a', 'done'],
      ['b', 'done'],
      ['m1', undefined],
      ['a', undefined],
      ['b', undefined],
    ]);
  });
});
