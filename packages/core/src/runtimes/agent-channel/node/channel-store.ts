import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeSync,
} from 'node:fs';
import { dirname } from 'node:path';
import type { Logger } from '@emdash/shared/logger';
import { z } from 'zod';
import {
  channelCallSchema,
  channelSessionStateSchema,
  toolsetIdSchema,
  type ChannelCall,
  type ChannelSessionState,
  type ToolsetId,
} from '../api';

export type StoredRegistration = {
  conversationId: string;
  toolset: ToolsetId;
  displayName: string;
  /** SHA-256 hashes of every token still valid for the conversation. Never the tokens. */
  tokenHashes: string[];
  state: ChannelSessionState;
};

const stateSchema = z.object({
  version: z.literal(1),
  port: z.number().int().positive().nullable(),
  nextSeq: z.number().int().nonnegative(),
  registrations: z.array(
    z.object({
      conversationId: z.string(),
      toolset: toolsetIdSchema,
      displayName: z.string(),
      tokenHashes: z.array(z.string()),
      state: channelSessionStateSchema,
    })
  ),
  calls: z.array(channelCallSchema),
});

type ChannelState = z.infer<typeof stateSchema>;

function emptyState(): ChannelState {
  return { version: 1, port: null, nextSeq: 1, registrations: [], calls: [] };
}

/**
 * The channel's durable state: its port, its registrations (token hashes only) and the queue
 * of acknowledged calls the coordinator has not settled yet.
 *
 * Every mutation is written through a temporary file that is fsynced and renamed over the
 * state file before the mutation returns, so an acknowledged call is on disk before the agent
 * is told it was accepted.
 */
export class ChannelStore {
  private constructor(
    private readonly file: string,
    private state: ChannelState,
    private readonly logger: Logger
  ) {}

  static open(file: string, logger: Logger): ChannelStore {
    return new ChannelStore(file, readState(file, logger), logger);
  }

  get port(): number | null {
    return this.state.port;
  }

  setPort(port: number): void {
    if (this.state.port === port) return;
    this.state.port = port;
    this.persist();
  }

  registrations(): readonly StoredRegistration[] {
    return this.state.registrations;
  }

  registration(conversationId: string): StoredRegistration | undefined {
    return this.state.registrations.find((entry) => entry.conversationId === conversationId);
  }

  putRegistration(registration: StoredRegistration): void {
    const index = this.state.registrations.findIndex(
      (entry) => entry.conversationId === registration.conversationId
    );
    if (index >= 0) this.state.registrations[index] = registration;
    else this.state.registrations.push(registration);
    this.persist();
  }

  removeRegistration(conversationId: string): boolean {
    const before = this.state.registrations.length;
    this.state.registrations = this.state.registrations.filter(
      (entry) => entry.conversationId !== conversationId
    );
    if (this.state.registrations.length === before) return false;
    this.persist();
    return true;
  }

  markAllChannelLost(): void {
    const settled = this.state.registrations.every(
      (entry) => entry.state === 'channel-lost' && entry.tokenHashes.length === 0
    );
    if (settled) return;
    // The tokens go too. No session that holds one can reach the new port, and whoever took
    // the old port may have been sent them by sessions that are still running.
    this.state.registrations = this.state.registrations.map((entry) => ({
      ...entry,
      state: 'channel-lost',
      tokenHashes: [],
    }));
    this.persist();
  }

  calls(): readonly ChannelCall[] {
    return this.state.calls;
  }

  /** Hands out the next sequence number. It becomes durable with the next persisted call. */
  allocateSeq(): number {
    const seq = this.state.nextSeq;
    this.state.nextSeq += 1;
    return seq;
  }

  appendCall(call: ChannelCall): void {
    this.state.calls.push(call);
    try {
      this.persist();
    } catch (error) {
      this.state.calls = this.state.calls.filter((entry) => entry.callId !== call.callId);
      throw error;
    }
  }

  removeCall(callId: string): boolean {
    const before = this.state.calls.length;
    this.state.calls = this.state.calls.filter((entry) => entry.callId !== callId);
    if (this.state.calls.length === before) return false;
    this.persist();
    return true;
  }

  private persist(): void {
    mkdirSync(dirname(this.file), { recursive: true });
    const temporary = `${this.file}.tmp-${process.pid}`;
    const descriptor = openSync(temporary, 'w', 0o600);
    try {
      writeSync(descriptor, JSON.stringify(this.state));
      fsyncSync(descriptor);
    } catch (error) {
      closeSync(descriptor);
      rmSync(temporary, { force: true });
      throw error;
    }
    closeSync(descriptor);
    try {
      renameSync(temporary, this.file);
    } catch (error) {
      rmSync(temporary, { force: true });
      this.logger.error('AgentChannel: failed to replace the state file', {
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  }
}

function readState(file: string, logger: Logger): ChannelState {
  let raw: string;
  try {
    raw = readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return emptyState();
    throw error;
  }
  try {
    const parsed = stateSchema.parse(JSON.parse(raw));
    const highestSeq = parsed.calls.reduce((highest, call) => Math.max(highest, call.seq), 0);
    return { ...parsed, nextSeq: Math.max(parsed.nextSeq, highestSeq + 1) };
  } catch (error) {
    // Never overwrite a file we could not understand: it may hold undelivered reports.
    const aside = `${file}.corrupt-${Date.now()}`;
    logger.warn('AgentChannel: state file is unreadable; setting it aside and starting empty', {
      aside,
      error: error instanceof Error ? error.message : String(error),
    });
    renameSync(file, aside);
    return emptyState();
  }
}
