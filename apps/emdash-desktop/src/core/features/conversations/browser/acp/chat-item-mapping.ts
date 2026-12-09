import type {
  ChatHistoryPage,
  ChatState,
  ChatTranscriptSnapshot,
  ChatTranscriptTurn,
  ToolNode,
  TranscriptItem,
} from '@emdash/chat-ui';
import type { HistoryPage, SessionState } from '@emdash/core/runtimes/acp/api/client';
import {
  chatItemMappers,
  type ChatItemInvalidation,
  type ChatItemMapperContext,
} from '@core/features/conversations/api/browser/chat-item-mappers';
import type { LiveValueSource } from './acp-live-session';

/**
 * The one place the desktop passes transcript items through `chatItemMappers` on their way
 * to chat-ui: history pages, the live active turn, and both again when a mapper's data
 * changes.
 *
 * Mapping keeps chat-ui's rows stable. A turn in which nothing is mapped is handed on as
 * the same object, a mapped item keeps the id of its source item, and mapping again
 * replaces history only when some turn really maps to something different.
 */

type ToolGroup = Extract<ToolNode, { kind: 'tool-group' }>;

function isToolNode(item: TranscriptItem): item is ToolNode {
  return item.kind === 'tool-group' || 'toolCallId' in item;
}

function phrase(count: number, verb: string, singular: string, plural: string): string {
  return count === 1 ? `${verb} a ${singular}` : `${verb} ${count} ${plural}`;
}

/** The label the runtime gives a run of tool calls, for the runs a split leaves behind. */
function toolRunLabel(children: readonly ToolNode[]): string {
  let commands = 0;
  let files = 0;
  let searches = 0;
  let tools = 0;
  for (const child of children) {
    if (child.kind === 'execute-tool-call') commands += 1;
    else if (child.kind === 'read-tool-call') files += 1;
    else if (child.kind === 'search-tool-call') searches += 1;
    else tools += 1;
  }
  const parts: string[] = [];
  if (commands) parts.push(phrase(commands, 'ran', 'command', 'commands'));
  if (files) parts.push(phrase(files, 'read', 'file', 'files'));
  if (searches) parts.push(phrase(searches, 'ran', 'search', 'searches'));
  if (tools) parts.push(phrase(tools, 'used', 'tool', 'tools'));
  const text = parts.join(', ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function toolRun(run: ToolNode[]): ToolNode | undefined {
  const [first] = run;
  if (!first) return undefined;
  if (run.length === 1) return first;
  return {
    kind: 'tool-group',
    // The runtime's own id scheme, so the leading run keeps the id of the group it came from.
    id: `${first.id}:group`,
    seq: first.seq,
    label: toolRunLabel(run),
    groupKind: run.every((child) => child.kind === 'read-tool-call') ? 'read-batch' : 'tool-run',
    status: run.some((child) => child.status === 'running')
      ? 'running'
      : run.some((child) => child.status === 'error')
        ? 'error'
        : 'done',
    children: run,
  };
}

/**
 * Maps the calls folded into a tool group. A child that stays a tool call stays in the
 * group; a child that became something else (a card) cannot live inside one, so the group
 * is split around it. Returns null when no child is mapped.
 */
function mapToolGroup(group: ToolGroup, ctx: ChatItemMapperContext): TranscriptItem[] | null {
  let mapped: TranscriptItem[] | null = null;
  for (let i = 0; i < group.children.length; i++) {
    const child = group.children[i] as ToolNode;
    const next = chatItemMappers.map(child, ctx);
    if (next === child) continue;
    mapped ??= group.children.slice();
    mapped[i] = next;
  }
  if (!mapped) return null;
  if (mapped.every(isToolNode)) return [{ ...group, children: mapped }];

  const result: TranscriptItem[] = [];
  let run: ToolNode[] = [];
  const flush = () => {
    const node = toolRun(run);
    if (node) result.push(node);
    run = [];
  };
  for (const item of mapped) {
    if (isToolNode(item)) {
      run.push(item);
    } else {
      flush();
      result.push(item);
    }
  }
  flush();
  return result;
}

/** A turn with every item passed through the mappers; the same object when none applies. */
export function mapTurnItems(
  turn: ChatTranscriptTurn,
  chat: ChatItemMapperContext
): ChatTranscriptTurn {
  const ctx: ChatItemMapperContext = turn.outcome
    ? { ...chat, turnOutcome: turn.outcome.kind }
    : chat;
  let items: TranscriptItem[] | null = null;
  for (let i = 0; i < turn.items.length; i++) {
    const item = turn.items[i] as TranscriptItem;
    const mapped =
      item.kind === 'tool-group'
        ? mapToolGroup(item, ctx)
        : (chatItemMappers.expand(item, ctx) ?? chatItemMappers.map(item, ctx));
    if (mapped === null || mapped === item) {
      items?.push(item);
      continue;
    }
    items ??= turn.items.slice(0, i);
    if (Array.isArray(mapped)) items.push(...mapped);
    else items.push(mapped);
  }
  return items ? { ...turn, items } : turn;
}

function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  return keysA.every(
    (key) =>
      Object.hasOwn(b, key) &&
      sameJson((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key])
  );
}

export type MappedSessionState = Omit<SessionState, 'transcript'> & {
  transcript: ChatTranscriptSnapshot | null;
};

export type ChatItemMapping = {
  /** A history page ready for `transcript.applyPage`. */
  page(page: HistoryPage): ChatHistoryPage;
  /** The live session state with its active turn mapped, for `connectSession`. */
  source(source: LiveValueSource<SessionState>): LiveValueSource<MappedSessionState>;
  dispose(): void;
};

export function createChatItemMapping(
  target: ChatItemMapperContext & { chatState: ChatState }
): ChatItemMapping {
  const ctx: ChatItemMapperContext = {
    conversationId: target.conversationId,
    projectId: target.projectId,
    taskId: target.taskId,
  };
  const { chatState } = target;
  // Before the first page arrives: a mapper's data is usually there by the time it is read.
  chatItemMappers.prewarm(ctx);
  // The runtime's turn behind each mapped turn handed to chat-ui, to map it again later.
  const sources = new WeakMap<ChatTranscriptTurn, ChatTranscriptTurn>();
  const refreshers = new Set<() => void>();

  /**
   * chat-ui drops the optimistic bubble of a prompt when it sees the prompt's message. A
   * message drawn as something else would leave that bubble behind forever.
   */
  const settlePendingPrompt = (source: ChatTranscriptTurn, mapped: ChatTranscriptTurn): void => {
    const pending = chatState.session.state.pendingPrompt;
    if (!pending) return;
    const carries = (item: TranscriptItem) =>
      item.kind === 'message' && item.promptId === pending.id;
    if (source.items.some(carries) && !mapped.items.some(carries)) {
      chatState.session.setPendingPrompt(null);
    }
  };

  const mapTurn = (source: ChatTranscriptTurn): ChatTranscriptTurn => {
    const mapped = mapTurnItems(source, ctx);
    if (mapped === source) return source;
    sources.set(mapped, source);
    settlePendingPrompt(source, mapped);
    return mapped;
  };

  const remapHistory = (): void => {
    const current = chatState.transcript.history.get();
    let changed = false;
    const next = current.map((turn) => {
      const mapped = mapTurn(sources.get(turn) ?? turn);
      if (mapped === turn || sameJson(mapped.items, turn.items)) return turn;
      changed = true;
      return mapped;
    });
    if (changed) chatState.transcript.history.replace(next);
  };

  const applies = (scope: ChatItemInvalidation): boolean =>
    (scope.projectId === undefined || scope.projectId === ctx.projectId) &&
    (scope.conversationId === undefined || scope.conversationId === ctx.conversationId);

  const stopListening = chatItemMappers.onInvalidate((scope) => {
    if (!applies(scope)) return;
    remapHistory();
    for (const refresh of [...refreshers]) refresh();
  });

  return {
    page(page) {
      if (page.kind !== 'available') return page;
      let turns: ChatTranscriptTurn[] | null = null;
      for (let i = 0; i < page.turns.length; i++) {
        const turn = page.turns[i] as ChatTranscriptTurn;
        const mapped = mapTurn(turn);
        if (mapped === turn) continue;
        turns ??= page.turns.slice();
        turns[i] = mapped;
      }
      return turns ? { ...page, turns } : page;
    },

    source(source) {
      const NONE = Symbol('none');
      let raw: SessionState | typeof NONE = NONE;
      let mapped: MappedSessionState | undefined;
      const listeners = new Set<() => void>();
      const refresh = () => {
        raw = NONE;
        for (const listener of [...listeners]) listener();
      };
      return {
        getSnapshot() {
          const snapshot = source.getSnapshot();
          if (snapshot === raw && mapped) return mapped;
          raw = snapshot;
          const active = snapshot?.transcript?.activeTurn;
          let turn = active ? mapTurn(active) : active;
          if (turn) {
            // What a slice shows at the end of the running turn; chat-ui drops these cards
            // when the turn stops being the active one.
            const tail = chatItemMappers.tail(ctx);
            if (tail.length > 0) turn = { ...turn, items: [...turn.items, ...tail] };
          }
          mapped =
            !snapshot?.transcript || turn === active
              ? snapshot
              : { ...snapshot, transcript: { ...snapshot.transcript, activeTurn: turn ?? null } };
          return mapped;
        },
        subscribe(listener) {
          listeners.add(listener);
          refreshers.add(refresh);
          const unsubscribe = source.subscribe(listener);
          return () => {
            listeners.delete(listener);
            if (listeners.size === 0) refreshers.delete(refresh);
            unsubscribe();
          };
        },
      };
    },

    dispose() {
      stopListening();
      refreshers.clear();
    },
  };
}
