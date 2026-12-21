import type { AnyMessage } from '@agentclientprotocol/sdk';
import { withoutHiddenContext, type EnrichHook } from '@emdash/core/runtimes/acp/api';

type PiAcpUpdate = {
  sessionUpdate?: string;
  toolCallId?: string;
  title?: string | null;
  kind?: string | null;
  status?: string | null;
  content?: unknown;
  rawInput?: unknown;
  _meta?: {
    terminal_output?: { data?: unknown };
    piAcp?: { notify?: { level?: unknown } };
  } | null;
};
type PiAcpMessage = {
  method?: string;
  params?: { sessionId?: string; update?: PiAcpUpdate };
  result?: { sessionId?: string; _meta?: { piAcp?: { startupInfo?: unknown } } | null } | null;
};

/** pi never reports more command output than this, plus a short notice about what it cut. */
const PI_OUTPUT_MAX_LINES = 2000 + 10;
const PI_OUTPUT_MAX_BYTES = 50 * 1024 + 1024;

/**
 * pi-acp sends what pi's report added since the last one. Once pi drops the start of a long
 * output the report no longer continues the last one, and pi-acp sends it whole, unmarked; it
 * shows because both together exceed what pi reports.
 */
function appendOutput(shown: string, data: string): string {
  const joined = shown + data;
  const tooLong =
    Buffer.byteLength(joined) > PI_OUTPUT_MAX_BYTES ||
    joined.split('\n').length > PI_OUTPUT_MAX_LINES;
  return tooLong ? data : joined;
}

/**
 * The change a `write` or `edit` call in replayed history made, from its arguments: pi-acp
 * sends a diff only while the call runs. One diff per file, so several edits are joined.
 */
function replayedDiff(rawInput: unknown): object[] | undefined {
  const { path, content, edits } = (rawInput ?? {}) as {
    path?: unknown;
    content?: unknown;
    edits?: Array<{ oldText?: unknown; newText?: unknown }>;
  };
  if (typeof path !== 'string') return undefined;
  if (typeof content === 'string') return [{ type: 'diff', path, oldText: null, newText: content }];
  if (!Array.isArray(edits)) return undefined;
  const join = (side: 'oldText' | 'newText') => edits.map((edit) => edit?.[side] ?? '').join('\n');
  return [{ type: 'diff', path, oldText: join('oldText'), newText: join('newText') }];
}

function hasDiff(content: unknown): boolean {
  return Array.isArray(content) && content.some((block) => block?.type === 'diff');
}

/**
 * Rewrites one connection's messages from pi-acp, which targets Zed, into plain ACP:
 * - command output, sent as `_meta.terminal_output` deltas for a terminal the client draws,
 *   becomes the tool call's text content;
 * - updates of a file edit say that they are one, so that only its diff is shown, or the failed
 *   call; an edit in replayed history gets its diff back;
 * - hidden context, which Pi stores as part of the user's message, is cut from replayed messages
 *   and from the title Pi makes of the first one;
 * - the startup banner (Pi's version, skills and extensions) is dropped: it would open an
 *   agent turn in every new chat.
 */
export function createPiAcpRewriter(): (message: AnyMessage) => AnyMessage | null {
  const outputs = new Map<string, string>();
  const editTitles = new Map<string, string>();
  const banners = new Map<string, string>();

  return (message) => {
    const { method, params, result } = message as PiAcpMessage;

    const banner = result?._meta?.piAcp?.startupInfo;
    if (result?.sessionId && typeof banner === 'string') banners.set(result.sessionId, banner);

    const update = params?.update;
    if (method !== 'session/update' || !params?.sessionId || !update) return message;

    if (update.sessionUpdate === 'agent_message_chunk') {
      const text = (update.content as { text?: unknown } | undefined)?.text;
      if (text === undefined || text !== banners.get(params.sessionId)) return message;
      banners.delete(params.sessionId);
      return null;
    }

    if (update.sessionUpdate === 'user_message_chunk') {
      const content = update.content as { text?: unknown } | undefined;
      if (typeof content?.text === 'string') content.text = withoutHiddenContext(content.text);
      return message;
    }
    if (update.sessionUpdate === 'session_info_update') {
      // The title is cut at 80 characters, perhaps inside the marker.
      if (update.title) update.title = update.title.replace(/\s*<emdash-hid.*$/s, '');
      return message;
    }

    const key = JSON.stringify([params.sessionId, update.toolCallId]);
    if (update.sessionUpdate === 'tool_call') {
      outputs.delete(key);
      if (update.kind !== 'edit') return message;
      editTitles.set(key, update.title ?? 'edit');
      if (update.status === 'completed') update.content ??= replayedDiff(update.rawInput);
      return message;
    }
    if (update.sessionUpdate !== 'tool_call_update') return message;

    const editTitle = editTitles.get(key);
    if (editTitle !== undefined) {
      if (update.status === 'failed') update.title = editTitle;
      else {
        update.kind = 'edit';
        // Content without a diff would clear the one shown.
        if (!hasDiff(update.content)) delete update.content;
      }
    }

    const data = update._meta?.terminal_output?.data;
    if (typeof data === 'string') {
      const text = appendOutput(outputs.get(key) ?? '', data);
      outputs.set(key, text);
      update.content = [{ type: 'content', content: { type: 'text', text } }];
    }
    if (update.status === 'completed' || update.status === 'failed') {
      outputs.delete(key);
      editTitles.delete(key);
    }
    return message;
  };
}

/** What an extension reports through `ctx.ui.notify`, or fails with, is not part of Pi's reply. */
export const enrichPiUpdate: EnrichHook = (event, raw) => {
  const notify = (raw as PiAcpUpdate)._meta?.piAcp?.notify;
  if (event.kind !== 'message' || !notify) return event;
  return {
    kind: 'notification',
    title: notify.level === 'error' ? 'Pi error' : 'Pi',
    text: event.text.trim(),
  };
};

/** pi-acp answers `session/load` for a session neither it nor pi has saved with this error. */
export function isPiSessionNotFound(error: unknown, sessionId: string): boolean {
  const { code, data } = (error ?? {}) as { code?: unknown; data?: unknown };
  return code === -32602 && data === `Unknown sessionId: ${sessionId}`;
}
