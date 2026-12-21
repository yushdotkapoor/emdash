import { z } from 'zod';
import { toolsetIdSchema, type ToolDelivery } from './tools';

/** Name of the tool-server entry the channel hands out; also its MCP server name. */
export const CHANNEL_SERVER_NAME = 'emdash';

/** How long a `wait` call is held for the coordinator before the agent is told it is offline. */
export const WAIT_TIMEOUT_MS = 120_000;

/** Acknowledged calls held per conversation before further ones are rejected with `queue-full`. */
export const MAX_QUEUED_CALLS_PER_CONVERSATION = 1000;

export const COORDINATOR_OFFLINE_MESSAGE =
  'coordinator-offline: the Project Agent coordinator is not reachable; retry later';

/**
 * Where Claude Code's MCP client puts the id of the tool use in the `params._meta` of the
 * `tools/call` request it sends for it. `claude-agent-acp` reports the same id to the ACP
 * client as the tool call's `toolCallId` (observed with adapter 0.114.0, Claude Code 2.1.337).
 * Emdash's Pi extension sends Pi's call id the same way.
 */
export const TOOL_USE_ID_META_KEY = 'claudecode/toolUseId';

/** `|` joins the two ids Pi keeps for a call of an OpenAI model. */
const TOOL_USE_ID_PATTERN = /^[A-Za-z0-9_|-]{1,128}$/;

/**
 * The tool-use id in a value a caller supplied, or undefined when it is not shaped like
 * one. The id is written by the calling CLI, so it is untrusted text: it may label a call
 * for display and must never decide who the caller is or what it may do.
 */
export function parseToolUseId(value: unknown): string | undefined {
  return typeof value === 'string' && TOOL_USE_ID_PATTERN.test(value) ? value : undefined;
}

export type ChannelCall = {
  callId: string;
  seq: number;
  conversationId: string;
  tool: string;
  input: unknown;
  delivery: ToolDelivery;
  receivedAt: number;
  /** The caller's own id of this tool use, when it sent a well-formed one. Display only. */
  toolUseId?: string;
};

export const channelCallSchema = z.object({
  callId: z.string(),
  seq: z.number().int(),
  conversationId: z.string(),
  tool: z.string(),
  input: z.unknown(),
  delivery: z.enum(['acknowledge', 'wait']),
  receivedAt: z.number(),
  toolUseId: z.string().regex(TOOL_USE_ID_PATTERN).optional(),
});

export type InjectedServer = {
  name: typeof CHANNEL_SERVER_NAME;
  url: string;
  headers: { name: string; value: string }[];
  trusted: true;
};

export const injectedServerSchema = z.object({
  name: z.literal(CHANNEL_SERVER_NAME),
  url: z.string(),
  headers: z.array(z.object({ name: z.string(), value: z.string() })),
  trusted: z.literal(true),
});

export const channelDescriptionSchema = z.object({
  version: z.literal(1),
  toolsets: z.array(toolsetIdSchema),
  /**
   * The providers whose sessions on this host get the channel's tools. Absent from a daemon
   * that predates Pi workers: only Claude and Codex do there.
   */
  providers: z.array(z.string()).optional(),
});
export type ChannelDescription = z.infer<typeof channelDescriptionSchema>;

export const registerSessionInputSchema = z.object({
  conversationId: z.string().min(1),
  toolset: toolsetIdSchema,
  displayName: z.string(),
});
export type RegisterSessionInput = z.infer<typeof registerSessionInputSchema>;

export const registerSessionResultSchema = z.object({ server: injectedServerSchema });

export const unregisterSessionInputSchema = z.object({ conversationId: z.string().min(1) });

export const respondOutcomeSchema = z.union([
  z.object({ ok: z.literal(true), result: z.unknown() }),
  z.object({ ok: z.literal(false), code: z.string(), message: z.string() }),
]);
export type RespondOutcome =
  | { ok: true; result: unknown }
  | { ok: false; code: string; message: string };

export const respondInputSchema = z.object({ callId: z.string(), outcome: respondOutcomeSchema });

export const channelSessionStateSchema = z.enum(['ok', 'channel-lost']);
export type ChannelSessionState = z.infer<typeof channelSessionStateSchema>;

export const channelSessionSchema = z.object({
  conversationId: z.string(),
  state: channelSessionStateSchema,
});
export type ChannelSession = z.infer<typeof channelSessionSchema>;

export const agentChannelErrorSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('channel-unavailable'), message: z.string() }),
]);
export type AgentChannelError = z.infer<typeof agentChannelErrorSchema>;
