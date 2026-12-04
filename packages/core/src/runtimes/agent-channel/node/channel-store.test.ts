import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { createStubLogger } from '@emdash/shared/testing';
import { afterEach, describe, expect, it } from 'vitest';
import type { ChannelCall } from '../api';
import { ChannelStore } from './channel-store';
import { tempStateFile } from './channel-test-support';

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const dispose of cleanup.splice(0)) dispose();
});

function stateFile(): string {
  const temp = tempStateFile();
  cleanup.push(temp.cleanup);
  return temp.file;
}

function open(file: string) {
  const log = createStubLogger();
  return { store: ChannelStore.open(file, log.logger), calls: log.calls };
}

function call(store: ChannelStore, overrides: Partial<ChannelCall> = {}): ChannelCall {
  return {
    callId: `call-${Math.random().toString(36).slice(2)}`,
    seq: store.allocateSeq(),
    conversationId: 'conv-1',
    tool: 'report_findings',
    input: { summary: 's' },
    delivery: 'acknowledge',
    receivedAt: 1,
    ...overrides,
  };
}

describe('ChannelStore', () => {
  it('starts empty when the file does not exist and writes nothing until asked', () => {
    const file = stateFile();
    const { store } = open(file);
    expect(store.port).toBeNull();
    expect(store.registrations()).toEqual([]);
    expect(store.calls()).toEqual([]);
    expect(existsSync(file)).toBe(false);
  });

  it('persists the port, registrations and calls and reloads them', () => {
    const file = stateFile();
    const { store } = open(file);
    store.setPort(41234);
    store.putRegistration({
      conversationId: 'conv-1',
      toolset: 'worker',
      displayName: 'Fix retry',
      tokenHashes: ['aa'],
      state: 'ok',
    });
    const first = call(store);
    const second = call(store);
    store.appendCall(first);
    store.appendCall(second);

    const reopened = open(file).store;
    expect(reopened.port).toBe(41234);
    expect(reopened.registrations()).toEqual([
      {
        conversationId: 'conv-1',
        toolset: 'worker',
        displayName: 'Fix retry',
        tokenHashes: ['aa'],
        state: 'ok',
      },
    ]);
    expect(reopened.calls()).toEqual([first, second]);
  });

  it('never reuses a sequence number of a persisted call after reopening', () => {
    const file = stateFile();
    const { store } = open(file);
    const persisted = call(store);
    store.appendCall(persisted);
    store.allocateSeq();
    store.allocateSeq();

    const reopened = open(file).store;
    expect(reopened.allocateSeq()).toBeGreaterThan(persisted.seq);
  });

  it('removes a call once and reports whether it existed', () => {
    const file = stateFile();
    const { store } = open(file);
    const queued = call(store);
    store.appendCall(queued);

    expect(store.removeCall(queued.callId)).toBe(true);
    expect(store.removeCall(queued.callId)).toBe(false);
    expect(open(file).store.calls()).toEqual([]);
  });

  it('marks every registration channel-lost', () => {
    const file = stateFile();
    const { store } = open(file);
    for (const conversationId of ['a', 'b']) {
      store.putRegistration({
        conversationId,
        toolset: 'worker',
        displayName: conversationId,
        tokenHashes: [],
        state: 'ok',
      });
    }
    store.markAllChannelLost();
    expect(
      open(file)
        .store.registrations()
        .map((entry) => entry.state)
    ).toEqual(['channel-lost', 'channel-lost']);
  });

  it('replaces the file atomically and leaves no temporary file behind', () => {
    const file = stateFile();
    const { store } = open(file);
    for (let index = 0; index < 5; index += 1) store.appendCall(call(store));

    expect(readdirSync(dirname(file))).toEqual(['agent-channel.json']);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ version: 1 });
  });

  it('keeps the file private to the owner', () => {
    const file = stateFile();
    const { store } = open(file);
    store.setPort(1);
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it('sets an unreadable file aside instead of overwriting it, and starts empty', () => {
    const file = stateFile();
    writeFileSync(file, '{ not json');
    const { store, calls } = open(file);

    expect(store.calls()).toEqual([]);
    expect(calls.some((entry) => entry.level === 'warn')).toBe(true);
    const siblings = readdirSync(dirname(file));
    expect(siblings.some((name) => name.startsWith('agent-channel.json.corrupt-'))).toBe(true);
    store.setPort(2);
    expect(open(file).store.port).toBe(2);
  });
});
