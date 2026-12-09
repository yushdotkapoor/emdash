import { joinAbsolute, type HostAbsolutePath } from '@emdash/core/primitives/path/api';
import {
  transcriptTurnSchema,
  type ToolNode,
  type TranscriptItem,
  type TranscriptTurn,
} from '@emdash/core/runtimes/acp/api/client';
import { err, ok, type Result } from '@emdash/shared';
import type { Logger } from '@emdash/shared/logger';
import { z } from 'zod';
import {
  providerSwitchHooks,
  type ProviderSwitchContext,
  type ProviderSwitchResult,
} from '@core/features/conversations/api/node/provider-switch';
import type {
  Conversation,
  CreateConversationParams,
} from '@core/primitives/conversations/api/conversations';
import { nativePathFromHost } from '@core/primitives/desktop-runtime/api/paths';
import type {
  ConversationsAcpStartInput,
  ConversationsHostRuntimesClient,
} from '../api/runtime-adapter';

/** The providers a chat can move between. */
export const SWITCHABLE_PROVIDERS = ['claude', 'codex'] as const;
export type SwitchableProvider = (typeof SWITCHABLE_PROVIDERS)[number];

const PROVIDER_NAMES: Record<SwitchableProvider, string> = { claude: 'Claude', codex: 'Codex' };

export function isSwitchableProvider(provider: string | null): provider is SwitchableProvider {
  return (SWITCHABLE_PROVIDERS as readonly (string | null)[]).includes(provider);
}

export function providerName(provider: string): string {
  return isSwitchableProvider(provider) ? PROVIDER_NAMES[provider] : provider;
}

/** Tool output past this many characters is left out of a handoff, per block. */
export const HANDOFF_OUTPUT_LIMIT = 4000;

const exportedTranscriptSchema = z.object({
  meta: z.object({ exportedAt: z.string() }).partial().optional(),
  committed: z.array(transcriptTurnSchema),
  active: transcriptTurnSchema.nullable().optional(),
});

/**
 * A readable Markdown copy of an exported ACP transcript, for the agent that takes the chat
 * over: messages whole, tool calls with their output cut, reasoning left out.
 */
export function handoffMarkdown(
  exportedTranscript: string,
  info: { fromProvider: string; title: string }
): Result<string, { message: string }> {
  let parsed: z.infer<typeof exportedTranscriptSchema>;
  try {
    const result = exportedTranscriptSchema.safeParse(JSON.parse(exportedTranscript));
    if (!result.success) return err({ message: 'The chat history has an unexpected shape.' });
    parsed = result.data;
  } catch {
    return err({ message: 'The chat history could not be read.' });
  }

  const lines = [
    `# Chat handoff: ${info.title}`,
    '',
    `This is the history of a ${providerName(info.fromProvider)} chat, copied when the user ` +
      `moved the chat to another provider${parsed.meta?.exportedAt ? ` (${parsed.meta.exportedAt})` : ''}.`,
    `Tool output is cut at ${HANDOFF_OUTPUT_LIMIT.toLocaleString('en-US')} characters per block. ` +
      'Reasoning is left out.',
  ];
  const turns = [...parsed.committed, ...(parsed.active ? [parsed.active] : [])];
  if (turns.length === 0) lines.push('', 'The chat had no messages yet.');
  turns.forEach((turn, index) => {
    const inProgress = turn === parsed.active;
    lines.push(
      '',
      `## Turn ${index + 1}${turn.initiator === 'agent' ? ' (started by the agent)' : ''}`
    );
    for (const item of sortBySeq(turn.items)) lines.push(...itemLines(item));
    const ending = turnEnding(turn, inProgress);
    if (ending) lines.push('', `_${ending}_`);
  });
  return ok(`${lines.join('\n')}\n`);
}

/** The first prompt of the chat that takes over. */
export function handoffPrompt(path: string, fromProvider: string): string {
  return (
    `This chat continues a ${providerName(fromProvider)} chat that the user moved to you. ` +
    `Its history is in ${path}. Read that file first, then carry on where it left off. ` +
    'If the last request was not finished, finish it. Otherwise, wait for the next request.'
  );
}

function sortBySeq<T extends { seq: number }>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => a.seq - b.seq);
}

function turnEnding(turn: TranscriptTurn, inProgress: boolean): string | null {
  if (inProgress) return 'This turn was still running when the chat was moved.';
  const outcome = turn.outcome;
  if (!outcome || outcome.kind === 'done') return null;
  const reason = outcome.reason ? ` (${outcome.reason})` : '';
  if (outcome.kind === 'cancelled') return 'The user stopped this turn.';
  if (outcome.kind === 'error') return `This turn failed${reason}.`;
  return `This turn was interrupted${reason}.`;
}

function itemLines(item: TranscriptItem): string[] {
  switch (item.kind) {
    case 'message': {
      const who = item.role === 'user' ? 'User' : 'Assistant';
      const lines = ['', `**${who}:**`, '', item.text];
      if (item.attachments?.length) {
        lines.push('', `(Attached, not copied: ${item.attachments.map((a) => a.name).join(', ')})`);
      }
      return lines;
    }
    case 'notification':
      return ['', `> **${item.title}:** ${item.text}`];
    case 'thinking':
      return [];
    case 'subagent-session': {
      const name = item.title ?? item.description ?? 'a subagent';
      const state = item.outcome ?? item.state;
      return ['', `- Subagent: ${name} (${state})`];
    }
    default:
      return ['', ...toolLines(item, 0)];
  }
}

function toolLines(node: ToolNode, depth: number): string[] {
  const indent = '  '.repeat(depth);
  const status =
    node.status === 'error' ? ' (failed)' : node.status === 'running' ? ' (still running)' : '';
  if (node.kind === 'tool-group') {
    return [
      `${indent}- ${node.label}${status}`,
      ...sortBySeq(node.children).flatMap((child) => toolLines(child, depth + 1)),
    ];
  }
  const lines = [`${indent}- Tool: ${node.title}${status}`];
  const detail = (label: string, value: string | undefined) => {
    if (value) lines.push(`${indent}  ${label}: ${value}`);
  };
  const block = (text: string | undefined) => {
    if (text) lines.push(...fenced(cut(text), `${indent}  `));
  };
  switch (node.kind) {
    case 'execute-tool-call':
      detail('Command', node.command);
      block(node.outputText);
      break;
    case 'read-tool-call':
      detail('Files', node.locations?.map((l) => l.path).join(', '));
      break;
    case 'create-file-tool-call':
      detail('File', node.path);
      block(node.content);
      break;
    case 'modify-file-tool-call':
      detail('File', node.path);
      block(`--- before\n${node.oldText}\n+++ after\n${node.newText}`);
      break;
    case 'delete-file-tool-call':
      detail('File', node.path);
      break;
    case 'search-tool-call':
      detail('Query', node.query);
      if (node.matchCount !== undefined) detail('Matches', String(node.matchCount));
      break;
    case 'mcp-tool-call':
      detail('Tool', node.server ? `${node.server}/${node.tool}` : node.tool);
      detail('Input', node.inputSummary);
      break;
    case 'web-fetch-tool-call':
      detail('URL', node.url);
      break;
    case 'spawn-subagent-tool-call':
      detail('Subagent', node.name);
      detail('Outcome', node.outcome);
      break;
    case 'create-plan-tool-call':
      break;
    case 'unknown-tool-call':
      detail('Name', node.name);
      detail('Input', node.inputSummary);
      break;
  }
  if (node.children?.length) {
    lines.push(...sortBySeq(node.children).flatMap((child) => toolLines(child, depth + 1)));
  }
  return lines;
}

function cut(text: string): string {
  if (text.length <= HANDOFF_OUTPUT_LIMIT) return text;
  const rest = text.length - HANDOFF_OUTPUT_LIMIT;
  return `${text.slice(0, HANDOFF_OUTPUT_LIMIT)}\n… (${rest.toLocaleString('en-US')} more characters cut)`;
}

/** A fence longer than any backtick run inside, so the block cannot end early. */
function fenced(text: string, indent: string): string[] {
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map((match) => match[0].length));
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return [
    `${indent}${fence}`,
    ...text.split('\n').map((line) => `${indent}${line}`),
    `${indent}${fence}`,
  ];
}

export type SwitchableConversation = {
  conversationId: string;
  projectId: string;
  taskId: string;
  provider: string | null;
  type: 'acp' | 'pty';
  title: string;
  options: Record<string, string | boolean>;
};

export type SwitchProviderDeps = {
  conversation(conversationId: string): Promise<SwitchableConversation | null>;
  /** The host client of the chat's task. */
  client(
    conversationId: string
  ): Promise<Result<ConversationsHostRuntimesClient, { message: string }>>;
  startInput(conversationId: string): Promise<ConversationsAcpStartInput>;
  createConversation(
    params: CreateConversationParams
  ): Promise<Result<Conversation, { message: string }>>;
  newId(): string;
  now(): Date;
  logger: Logger;
};

/**
 * Continues a chat on another provider: its history goes to a Markdown file on the host, a
 * new chat in the same task is told to read it first, and the old chat's session ends. The
 * old chat stays, so the user can still read it.
 */
export async function switchConversationProvider(
  deps: SwitchProviderDeps,
  conversationId: string,
  toProvider: string
): Promise<ProviderSwitchResult> {
  const fail = (message: string) => err({ message });
  const conversation = await deps.conversation(conversationId);
  if (!conversation) return fail('The chat was not found.');
  if (conversation.type !== 'acp') return fail('Only chat-mode chats can change provider.');
  if (!isSwitchableProvider(toProvider)) {
    return fail(`Chats can move only to ${SWITCHABLE_PROVIDERS.map(providerName).join(' or ')}.`);
  }
  const fromProvider = conversation.provider;
  if (!isSwitchableProvider(fromProvider)) {
    return fail(`A ${fromProvider ?? 'chat with no provider'} chat cannot change provider.`);
  }
  if (fromProvider === toProvider)
    return fail(`The chat already runs on ${providerName(toProvider)}.`);

  const client = await deps.client(conversationId);
  if (!client.success) return fail(client.error.message);
  const runtime = client.data;

  // The history is exported from a running session. One that is not running (the app was
  // restarted, or the session ended) is resumed first, which loads its history again.
  const startInput = await deps.startInput(conversationId);
  const attached = await runtime.acp.attach(startInput);
  if (!attached.success) return fail('The chat could not be opened to copy its history.');
  let exported = await runtime.acp.exportAcpTranscript({ conversationId });
  if (!exported.success) {
    if (startInput.sessionId === null)
      return fail('The chat has not started yet: nothing to move.');
    const resumed = await runtime.acp.startSession(
      { ...startInput, mode: 'resume' },
      { timeoutMs: 0 }
    );
    if (!resumed.success) return fail('The chat could not be resumed to copy its history.');
    exported = await runtime.acp.exportAcpTranscript({ conversationId });
  }
  if (!exported.success) return fail('The chat history could not be copied.');
  const markdown = handoffMarkdown(exported.data.transcript, {
    fromProvider,
    title: conversation.title,
  });
  if (!markdown.success) return markdown;

  const written = await writeHandoff(runtime, conversationId, markdown.data, deps.now());
  if (!written.success) return written;

  const ctx: ProviderSwitchContext = {
    conversationId,
    projectId: conversation.projectId,
    taskId: conversation.taskId,
    fromProvider,
    toProvider,
    fromOptions: conversation.options,
  };
  const setup = await providerSwitchHooks.prepare(ctx);
  const newConversationId = deps.newId();
  const created = await deps.createConversation({
    id: newConversationId,
    projectId: conversation.projectId,
    taskId: conversation.taskId,
    provider: toProvider,
    title: conversation.title,
    type: 'acp',
    ...(setup ? { options: setup.options } : {}),
    initialQueue: [
      {
        text: handoffPrompt(written.data, fromProvider),
        ...(setup?.hiddenContext ? { hiddenContext: setup.hiddenContext } : {}),
      },
    ],
  });
  if (!created.success) return fail(`The new chat could not be made: ${created.error.message}`);

  // The old session ends before a slice moves its records, so it cannot act for them after.
  await runtime.acp.terminate({ conversationId }).catch((error: unknown) => {
    deps.logger.warn('Provider switch: the old session did not end', {
      conversationId,
      error: error instanceof Error ? error.message : String(error),
    });
  });
  const started = await providerSwitchHooks.switched({ ...ctx, newConversationId });
  return ok({ conversationId: newConversationId, started });
}

/** Writes the handoff to `~/.emdash/handoffs/` on the chat's host. Returns its native path. */
async function writeHandoff(
  runtime: ConversationsHostRuntimesClient,
  conversationId: string,
  content: string,
  now: Date
): Promise<Result<string, { message: string }>> {
  const failed = (message: string) =>
    err({ message: `The chat history could not be saved: ${message}` });
  const home = await runtime.files.getHomeDir();
  let directory: HostAbsolutePath = home.path;
  for (const segment of ['.emdash', 'handoffs']) {
    const joined = joinAbsolute(directory, segment);
    if (!joined.success) return failed(joined.error.message);
    directory = joined.data;
    const made = await runtime.files.fs.createDirectory({ path: directory });
    if (!made.success && made.error.type !== 'already-exists') return failed(made.error.type);
  }
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  const file = joinAbsolute(directory, `${conversationId}-${stamp}.md`);
  if (!file.success) return failed(file.error.message);
  const created = await runtime.files.fs.createFile({ path: file.data });
  if (!created.success && created.error.type !== 'already-exists') {
    return failed(created.error.type);
  }
  const wrote = await runtime.files.fs.writeFile({
    path: file.data,
    content,
    precondition: { kind: 'overwrite' },
  });
  if (!wrote.success) return failed(wrote.error.type);
  return ok(nativePathFromHost(file.data));
}
