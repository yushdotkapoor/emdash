import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { noopLogger } from '@emdash/shared/logger';
import { describe, expect, it } from 'vitest';
import { createWhisperHelper, type WhisperHelperDeps } from './whisper-helper';

type FakeChild = EventEmitter & { killed: boolean; kill(): boolean; stderr: EventEmitter };

function harness(options: { healthy?: boolean; inference?: () => Promise<Response> } = {}) {
  const spawned: Array<{ command: string; args: string[]; child: FakeChild }> = [];
  const forms: FormData[] = [];
  const spawn = (command: string, args: string[]) => {
    const child = Object.assign(new EventEmitter(), {
      killed: false,
      stderr: new EventEmitter(),
      kill() {
        child.killed = true;
        child.emit('exit', null, 'SIGTERM');
        return true;
      },
    }) as FakeChild;
    spawned.push({ command, args, child });
    return child as unknown as ChildProcess;
  };
  const fetch = (async (url: string, init?: RequestInit) => {
    if (url.endsWith('/health')) {
      return new Response('', { status: options.healthy === false ? 503 : 200 });
    }
    forms.push(init?.body as FormData);
    return options.inference
      ? await options.inference()
      : Response.json({ text: ' ask not', segments: [{ text: ' ask not', start: 0, end: 1.5 }] });
  }) as unknown as typeof globalThis.fetch;
  const deps: WhisperHelperDeps = {
    binary: '/opt/homebrew/bin/whisper-server',
    modelPath: '/data/models/whisper/model.bin',
    spawn,
    fetch,
    freePort: async () => 41234,
    idleMs: 60_000,
    readyTimeoutMs: 2_000,
    logger: noopLogger,
  };
  return { spawned, forms, deps };
}

const wav = new Uint8Array([1, 2, 3]);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('createWhisperHelper', () => {
  it('starts once with the exact arguments and posts the fields', async () => {
    const { spawned, forms, deps } = harness();
    const helper = createWhisperHelper(deps);
    const result = await helper.transcribe(wav, 'Oura, Emdash');
    expect(result).toEqual({ success: true, data: [{ text: ' ask not', end: 1.5 }] });
    expect(spawned.map(({ command, args }) => [command, args])).toEqual([
      [
        '/opt/homebrew/bin/whisper-server',
        [
          '-m',
          '/data/models/whisper/model.bin',
          '--host',
          '127.0.0.1',
          '--port',
          '41234',
          '-l',
          'en',
        ],
      ],
    ]);
    const form = forms[0]!;
    expect(form.get('file')).toBeInstanceOf(Blob);
    expect(form.get('prompt')).toBe('Oura, Emdash');
    expect(form.get('language')).toBe('en');
    expect(form.get('temperature')).toBe('0');
    expect(form.get('response_format')).toBe('verbose_json');
    // Without this the server detects the language again, which adds a second pass.
    expect(form.get('no_language_probabilities')).toBe('true');
    await helper.dispose();
  });

  it('gives the segments as the server wrote them, with their own spaces', async () => {
    const { deps } = harness({
      inference: async () =>
        Response.json({
          segments: [
            { id: 0, text: ' because the app was restart', start: 15.7, end: 19.19 },
            { id: 1, text: 'ed, it should not', start: 19.19, end: 21.12 },
          ],
        }),
    });
    const helper = createWhisperHelper(deps);
    expect(await helper.transcribe(wav, '')).toEqual({
      success: true,
      data: [
        { text: ' because the app was restart', end: 19.19 },
        { text: 'ed, it should not', end: 21.12 },
      ],
    });
    await helper.dispose();
  });

  it.each([{ text: 'no segments' }, { segments: [{ text: 'no end' }] }])(
    'reports an answer it cannot read: %j',
    async (body) => {
      const { deps } = harness({ inference: async () => Response.json(body) });
      const helper = createWhisperHelper(deps);
      const result = await helper.transcribe(wav, '');
      expect(result.success).toBe(false);
      if (!result.success) expect(result.error.kind).toBe('transcribe-failed');
      await helper.dispose();
    }
  );

  it('survives more than one error event from the process', async () => {
    const { spawned, deps } = harness();
    const helper = createWhisperHelper(deps);
    await helper.transcribe(wav, '');
    const child = spawned[0]!.child;
    expect(() => {
      child.emit('error', new Error('kill failed'));
      child.emit('error', new Error('kill failed again'));
    }).not.toThrow();
    await helper.dispose();
  });

  it('reuses the running helper', async () => {
    const { spawned, deps } = harness();
    const helper = createWhisperHelper(deps);
    await helper.transcribe(wav, '');
    await helper.transcribe(wav, '');
    expect(spawned).toHaveLength(1);
    await helper.dispose();
  });

  it('starts again after the process exits', async () => {
    const { spawned, deps } = harness();
    const helper = createWhisperHelper(deps);
    await helper.transcribe(wav, '');
    spawned[0]!.child.emit('exit', 1, null);
    const result = await helper.transcribe(wav, '');
    expect(result.success).toBe(true);
    expect(spawned).toHaveLength(2);
    await helper.dispose();
  });

  it('stops after the idle time', async () => {
    const { spawned, deps } = harness();
    const helper = createWhisperHelper({ ...deps, idleMs: 30 });
    await helper.transcribe(wav, '');
    expect(spawned[0]!.child.killed).toBe(false);
    await sleep(80);
    expect(spawned[0]!.child.killed).toBe(true);
  });

  it('gives up when it never becomes ready', async () => {
    const { spawned, deps } = harness({ healthy: false });
    const helper = createWhisperHelper({ ...deps, readyTimeoutMs: 300 });
    const result = await helper.transcribe(wav, '');
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.kind).toBe('helper-failed');
    expect(spawned[0]!.child.killed).toBe(true);
  });

  it('reports a failed inference and keeps the helper', async () => {
    const { spawned, deps } = harness({
      inference: async () => new Response('boom', { status: 500 }),
    });
    const helper = createWhisperHelper(deps);
    const result = await helper.transcribe(wav, '');
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.kind).toBe('transcribe-failed');
    expect(spawned[0]!.child.killed).toBe(false);
    await helper.dispose();
    expect(spawned[0]!.child.killed).toBe(true);
  });

  it('runs one request at a time', async () => {
    const order: string[] = [];
    let release: () => void = () => {};
    let calls = 0;
    const { deps } = harness({
      inference: async () => {
        const call = ++calls;
        order.push(`start ${call}`);
        if (call === 1) await new Promise<void>((resolve) => (release = resolve));
        order.push(`end ${call}`);
        return Response.json({ segments: [{ text: `text ${call}`, end: 1 }] });
      },
    });
    const helper = createWhisperHelper(deps);
    const first = helper.transcribe(wav, '');
    const second = helper.transcribe(wav, '');
    await sleep(20);
    expect(order).toEqual(['start 1']);
    release();
    expect(await first).toEqual({ success: true, data: [{ text: 'text 1', end: 1 }] });
    expect(await second).toEqual({ success: true, data: [{ text: 'text 2', end: 1 }] });
    expect(order).toEqual(['start 1', 'end 1', 'start 2', 'end 2']);
    await helper.dispose();
  });
});
