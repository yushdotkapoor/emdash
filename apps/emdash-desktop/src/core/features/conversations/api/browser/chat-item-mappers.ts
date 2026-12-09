import type { TranscriptItem } from '@emdash/chat-ui';

/** The structured chat an item is shown in. */
export type ChatItemMapperContext = {
  conversationId: string;
  projectId: string;
  taskId: string;
  /**
   * How the turn the item is in was settled, when that is known: absent for the turn still
   * running and for replayed history without an explicit end. The runtime marks every tool
   * call still running as done when it commits a turn, so in a turn that did not end
   * normally a "done" tool call may never have completed.
   */
  turnOutcome?: 'done' | 'cancelled' | 'error' | 'interrupted';
};

/** Told that a chat is about to show items, so a mapper can start loading what it reads. */
export type ChatItemPrewarm = (
  chat: Pick<ChatItemMapperContext, 'conversationId' | 'projectId' | 'taskId'>
) => void;

/**
 * Turns one transcript item into what the chat should draw for it, for example a prompt
 * emdash sent into an event card. Returns null to leave the item as it is.
 *
 * A mapper runs for every item of every chat on every live update, so it must be cheap and
 * decide quickly that an item is not its concern. For the same item and the same data it
 * must answer with an equal item that keeps the source item's `id`.
 */
export type ChatItemMapper = (
  item: TranscriptItem,
  ctx: ChatItemMapperContext
) => TranscriptItem | null;

/**
 * Turns one transcript item into several, for a prompt that carries several things, such as
 * a digest of events drawn as one card each. Returns null to leave the item to the mappers.
 * The same rules as for a mapper hold; each item's id must be made from the source item's.
 */
export type ChatItemExpander = (
  item: TranscriptItem,
  ctx: ChatItemMapperContext
) => TranscriptItem[] | null;

/**
 * Items a slice shows at the end of a chat's running turn without their being part of the
 * transcript, such as news the agent has not read yet. Each must be an event card marked
 * `ephemeral`, with an id no transcript item has. Called on every live update: keep it cheap.
 */
export type ChatTailProvider = (ctx: ChatItemMapperContext) => TranscriptItem[];

/** Which chats to map again; an empty scope means all of them. */
export type ChatItemInvalidation = { projectId?: string; conversationId?: string };

const mappers = new Set<ChatItemMapper>();
const expanders = new Set<ChatItemExpander>();
const tails = new Set<ChatTailProvider>();
const prewarms = new Set<ChatItemPrewarm>();
const invalidationListeners = new Set<(scope: ChatItemInvalidation) => void>();

/**
 * Mappers other slices contribute to the chat transcript. A slice registers from its browser
 * contributions, so the conversations slice never imports the feature.
 */
export const chatItemMappers = {
  /** Registers a mapper behind the ones already registered. Returns the undo. */
  register(mapper: ChatItemMapper): () => void {
    mappers.add(mapper);
    return () => {
      mappers.delete(mapper);
    };
  },

  /** Registers a prewarm, called once when a chat's mapping is created. Returns the undo. */
  registerPrewarm(prewarm: ChatItemPrewarm): () => void {
    prewarms.add(prewarm);
    return () => {
      prewarms.delete(prewarm);
    };
  },

  /** Lets the registered slices start loading the data their mappers read for `chat`. */
  prewarm(chat: Pick<ChatItemMapperContext, 'conversationId' | 'projectId' | 'taskId'>): void {
    for (const prewarm of [...prewarms]) prewarm(chat);
  },

  /**
   * The item to draw: the answer of the first mapper that gives one, in registration order.
   * With no answer the item itself is returned, by identity.
   */
  map(item: TranscriptItem, ctx: ChatItemMapperContext): TranscriptItem {
    for (const mapper of mappers) {
      const mapped = mapper(item, ctx);
      if (mapped !== null) return mapped;
    }
    return item;
  },

  /** Registers an expander behind the ones already registered. Returns the undo. */
  registerExpander(expander: ChatItemExpander): () => void {
    expanders.add(expander);
    return () => {
      expanders.delete(expander);
    };
  },

  /** The items to draw in place of the item, from the first expander that answers; else null. */
  expand(item: TranscriptItem, ctx: ChatItemMapperContext): TranscriptItem[] | null {
    for (const expander of expanders) {
      const expanded = expander(item, ctx);
      if (expanded !== null) return expanded;
    }
    return null;
  },

  /**
   * True when a prompt with this text is drawn as something other than a message of the
   * user's, which makes it a prompt the app sent and not one the user typed.
   */
  isHostPrompt(
    text: string,
    ctx: Pick<ChatItemMapperContext, 'conversationId' | 'projectId' | 'taskId'>
  ): boolean {
    if (mappers.size === 0 && expanders.size === 0) return false;
    const probe: TranscriptItem = { kind: 'message', id: 'probe', seq: 0, role: 'user', text };
    return this.expand(probe, ctx) !== null || this.map(probe, ctx) !== probe;
  },

  /** Registers a provider of tail items. Returns the undo. */
  registerTail(provider: ChatTailProvider): () => void {
    tails.add(provider);
    return () => {
      tails.delete(provider);
    };
  },

  /** The tail items of a chat, in registration order. */
  tail(ctx: ChatItemMapperContext): TranscriptItem[] {
    if (tails.size === 0) return [];
    const items: TranscriptItem[] = [];
    for (const provider of tails) items.push(...provider(ctx));
    return items;
  },

  /**
   * Says that data a mapper reads has changed, so open chats in `scope` map their items
   * again. A chat whose items map to what it already shows changes nothing.
   */
  invalidate(scope: ChatItemInvalidation = {}): void {
    for (const listener of [...invalidationListeners]) listener(scope);
  },

  /** Used by the chat store to map again. Returns the undo. */
  onInvalidate(listener: (scope: ChatItemInvalidation) => void): () => void {
    invalidationListeners.add(listener);
    return () => {
      invalidationListeners.delete(listener);
    };
  },
};

/** A click on a button of an event card, with the chat it happened in. */
export type ChatEventActionArg = { itemId: string; actionId: string; conversationId: string };

/** Returns true when the action was this handler's to run. */
export type ChatEventActionHandler = (arg: ChatEventActionArg) => boolean;

const actionHandlers = new Set<ChatEventActionHandler>();

/** Handlers for the buttons of event cards, contributed by the slice that made the card. */
export const chatEventActions = {
  /** Registers a handler behind the ones already registered. Returns the undo. */
  register(handler: ChatEventActionHandler): () => void {
    actionHandlers.add(handler);
    return () => {
      actionHandlers.delete(handler);
    };
  },

  /**
   * Offers the action to each handler in registration order until one takes it. A handler
   * that throws is skipped: a card button must never break the chat.
   */
  run(arg: ChatEventActionArg): boolean {
    for (const handler of [...actionHandlers]) {
      try {
        if (handler(arg)) return true;
      } catch {
        // Another slice's handler failed; the click is simply not handled by it.
      }
    }
    return false;
  },
};
