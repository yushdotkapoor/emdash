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

/** A turn the switch cut off is kept as interrupted, so it reads as unfinished. */
const MOVED_WHILE_RUNNING = { kind: 'interrupted', reason: 'replaced' } as const;

/**
 * The turns of an exported ACP transcript, the running one last. Each id gets the chat's id
 * in front, so turns copied from several chats never share an id.
 */
export function exportedTurns(
  exportedTranscript: string,
  conversationId: string
): Result<TranscriptTurn[], { message: string }> {
  let parsed: z.infer<typeof exportedTranscriptSchema>;
  try {
    const result = exportedTranscriptSchema.safeParse(JSON.parse(exportedTranscript));
    if (!result.success) return err({ message: 'The chat history has an unexpected shape.' });
    parsed = result.data;
  } catch {
    return err({ message: 'The chat history could not be read.' });
  }
  const turns = [
    ...parsed.committed,
    ...(parsed.active ? [{ ...parsed.active, outcome: MOVED_WHILE_RUNNING }] : []),
  ];
  return ok(turns.map((turn) => prefixIds(turn, `${conversationId}:`)));
}

function prefixIds<T>(value: T, prefix: string): T {
  if (Array.isArray(value)) return value.map((entry: unknown) => prefixIds(entry, prefix)) as T;
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      key,
      key === 'id' && typeof entry === 'string' ? `${prefix}${entry}` : prefixIds(entry, prefix),
    ])
  ) as T;
}

/** The marker between the turns of one provider and the next. */
export function switchNotice(
  newConversationId: string,
  fromProvider: string,
  toProvider: string
): TranscriptTurn {
  return {
    id: `${newConversationId}:switch`,
    seq: 0,
    initiator: 'agent',
    outcome: { kind: 'done' },
    items: [
      {
        kind: 'notification',
        id: `${newConversationId}:switch:notice`,
        seq: 0,
        title: `Continued on ${providerName(toProvider)}`,
        text: `The turns above ran on ${providerName(fromProvider)}.`,
      },
    ],
  };
}

/**
 * A readable Markdown copy of a chat's turns, for the agent that takes the chat over:
 * messages whole, tool calls with their output cut, reasoning left out.
 */
export function handoffMarkdown(
  turns: readonly TranscriptTurn[],
  info: { fromProvider: string; title: string; copiedAt: Date }
): string {
  const lines = [
    `# Chat handoff: ${info.title}`,
    '',
    `This is the history of a ${providerName(info.fromProvider)} chat, copied when the user ` +
      `moved the chat to another provider (${info.copiedAt.toISOString()}).`,
    `Tool output is cut at ${HANDOFF_OUTPUT_LIMIT.toLocaleString('en-US')} characters per block. ` +
      'Reasoning is left out.',
  ];
  if (turns.length === 0) lines.push('', 'The chat had no messages yet.');
  turns.forEach((turn, index) => {
    lines.push(
      '',
      `## Turn ${index + 1}${turn.initiator === 'agent' ? ' (started by the agent)' : ''}`
    );
    for (const item of sortBySeq(turn.items)) lines.push(...itemLines(item));
    const ending = turnEnding(turn);
    if (ending) lines.push('', `_${ending}_`);
  });
  return `${lines.join('\n')}\n`;
}

/** What the user is shown as the first prompt of the chat that takes over. */
export const CONTINUE_TEXT = 'Continue where we left off.';

/** The hidden instruction that goes with it. */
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

function turnEnding(turn: TranscriptTurn): string | null {
  const outcome = turn.outcome;
  if (!outcome || outcome.kind === 'done') return null;
  if (outcome.kind === 'interrupted' && outcome.reason === 'replaced') {
    return 'This turn was still running when the chat was moved.';
  }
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
  /** Deletes the old chat once its turns live on in the new one. */
  removeConversation(conversation: SwitchableConversation): Promise<void>;
  newId(): string;
  now(): Date;
  logger: Logger;
};

/**
 * Continues a chat on another provider. Its turns are copied to the host: as JSON, which the
 * new chat shows above its own turns, and as Markdown, which the new agent is told (out of
 * the user's sight) to read first. The new chat takes the old one's place: the old session
 * ends and the old chat is deleted.
 */
export async function switchConversationProvider(
  deps: SwitchProviderDeps,
  conversationId: string,
  toProvider: string,
  model?: string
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
  const own = exportedTurns(exported.data.transcript, conversationId);
  if (!own.success) return own;

  const directory = await handoffsDirectory(runtime);
  if (!directory.success) return directory;
  // A chat that itself continued another one brings that one's turns along.
  const earlier = await readEarlierTurns(runtime, conversationId, directory.data);
  if (!earlier.success) return earlier;
  const newConversationId = deps.newId();
  const turns = [...earlier.data, ...own.data];
  const now = deps.now();
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  const markdown = await writeText(
    runtime,
    directory.data,
    `${conversationId}-${stamp}.md`,
    handoffMarkdown(turns, { fromProvider, title: conversation.title, copiedAt: now })
  );
  if (!markdown.success) return markdown;
  const shown = await writeText(
    runtime,
    directory.data,
    earlierTurnsFile(newConversationId),
    JSON.stringify({
      turns: [...turns, switchNotice(newConversationId, fromProvider, toProvider)],
    })
  );
  if (!shown.success) return shown;

  const ctx: ProviderSwitchContext = {
    conversationId,
    projectId: conversation.projectId,
    taskId: conversation.taskId,
    fromProvider,
    toProvider,
    fromOptions: conversation.options,
  };
  const setup = await providerSwitchHooks.prepare(ctx);
  const options = { ...setup?.options, ...(model ? { model } : {}) };
  const hiddenContext = [
    handoffPrompt(nativePathFromHost(markdown.data), fromProvider),
    setup?.hiddenContext,
  ]
    .filter(Boolean)
    .join('\n\n');
  const created = await deps.createConversation({
    id: newConversationId,
    projectId: conversation.projectId,
    taskId: conversation.taskId,
    provider: toProvider,
    title: conversation.title,
    type: 'acp',
    ...(Object.keys(options).length > 0 ? { options } : {}),
    initialQueue: [{ text: CONTINUE_TEXT, hiddenContext }],
  });
  if (!created.success) return fail(`The new chat could not be made: ${created.error.message}`);

  // The old session ends before a slice moves its records, so it cannot act for them after.
  await runtime.acp.terminate({ conversationId }).catch((error: unknown) => {
    deps.logger.warn('Provider switch: the old session did not end', {
      conversationId,
      error: describe(error),
    });
  });
  const started = await providerSwitchHooks.switched({ ...ctx, newConversationId });
  await deps.removeConversation(conversation).catch((error: unknown) => {
    deps.logger.warn('Provider switch: the old chat was not deleted', {
      conversationId,
      error: describe(error),
    });
  });
  return ok({ conversationId: newConversationId, started });
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const earlierTurnsFileSchema = z.object({ turns: z.array(transcriptTurnSchema) });

/** Holds the turns a chat shows above its own, from the chats it continues. */
function earlierTurnsFile(conversationId: string): string {
  return `${conversationId}.turns.json`;
}

/** Far above any real chat; a cut-off file would lose turns, so it is refused instead. */
const EARLIER_TURNS_MAX_BYTES = 256 * 1024 * 1024;

/**
 * The turns a chat shows above its own: none unless it continues another chat. `directory`
 * is the handoffs directory, when the caller has it already.
 */
export async function readEarlierTurns(
  runtime: ConversationsHostRuntimesClient,
  conversationId: string,
  directory?: HostAbsolutePath
): Promise<Result<TranscriptTurn[], { message: string }>> {
  const failed = (message: string) =>
    err({ message: `The earlier turns of the chat could not be read: ${message}` });
  let base = directory;
  if (!base) {
    const home = await runtime.files.getHomeDir();
    const joined = joinAbsolute(home.path, '.emdash', 'handoffs');
    if (!joined.success) return failed(joined.error.message);
    base = joined.data;
  }
  const file = joinAbsolute(base, earlierTurnsFile(conversationId));
  if (!file.success) return failed(file.error.message);
  const read = await runtime.files.fs.readText({
    path: file.data,
    options: { maxBytes: EARLIER_TURNS_MAX_BYTES },
  });
  if (!read.success) return read.error.type === 'not-found' ? ok([]) : failed(read.error.type);
  if (read.data.truncated) return failed('the file is too large');
  try {
    const parsed = earlierTurnsFileSchema.safeParse(JSON.parse(read.data.content));
    return parsed.success ? ok(parsed.data.turns) : failed('the file has an unexpected shape');
  } catch {
    return failed('the file is not JSON');
  }
}

/** `~/.emdash/handoffs/` on the chat's host, made when missing. */
async function handoffsDirectory(
  runtime: ConversationsHostRuntimesClient
): Promise<Result<HostAbsolutePath, { message: string }>> {
  const home = await runtime.files.getHomeDir();
  let directory: HostAbsolutePath = home.path;
  for (const segment of ['.emdash', 'handoffs']) {
    const joined = joinAbsolute(directory, segment);
    if (!joined.success) return saveFailed(joined.error.message);
    directory = joined.data;
    const made = await runtime.files.fs.createDirectory({ path: directory });
    if (!made.success && made.error.type !== 'already-exists') return saveFailed(made.error.type);
  }
  return ok(directory);
}

function saveFailed(message: string) {
  return err({ message: `The chat history could not be saved: ${message}` });
}

/** Writes a file in the handoffs directory. Returns its host path. */
async function writeText(
  runtime: ConversationsHostRuntimesClient,
  directory: HostAbsolutePath,
  name: string,
  content: string
): Promise<Result<HostAbsolutePath, { message: string }>> {
  const file = joinAbsolute(directory, name);
  if (!file.success) return saveFailed(file.error.message);
  const created = await runtime.files.fs.createFile({ path: file.data });
  if (!created.success && created.error.type !== 'already-exists') {
    return saveFailed(created.error.type);
  }
  const wrote = await runtime.files.fs.writeFile({
    path: file.data,
    content,
    precondition: { kind: 'overwrite' },
  });
  if (!wrote.success) return saveFailed(wrote.error.type);
  return ok(file.data);
}
