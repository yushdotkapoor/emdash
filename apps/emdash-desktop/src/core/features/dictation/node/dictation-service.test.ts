import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ok } from '@emdash/shared';
import { noopLogger } from '@emdash/shared/logger';
import { peek } from '@emdash/wire/state';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DictationStatus } from '../api/contract';
import { createDictationService } from './dictation-service';
import type { ModelSpec } from './model-file';
import type { WhisperHelper } from './whisper-helper';

const bytes = new TextEncoder().encode('model bytes');
const model: ModelSpec = {
  file: 'model.bin',
  url: 'https://example.test/model.bin',
  size: bytes.length,
  sha256: createHash('sha256').update(bytes).digest('hex'),
};

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dictation-service-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function setup(options: { binary?: string | null } = {}) {
  const binary = { current: options.binary === undefined ? '/bin/whisper-server' : options.binary };
  let fetches = 0;
  const calls: Array<{ wav: Uint8Array; prompt: string; binary: string; modelPath: string }> = [];
  let disposed = 0;
  const service = createDictationService({
    modelDir: dir,
    model,
    findBinary: async () => binary.current,
    fetch: (async () => {
      fetches++;
      return new Response(bytes);
    }) as unknown as typeof fetch,
    logger: noopLogger,
    createHelper: (binary, modelPath): WhisperHelper => ({
      transcribe: async (wav, prompt) => {
        calls.push({ wav, prompt, binary, modelPath });
        return ok([{ text: ' hello there', end: 1 }]);
      },
      dispose: async () => {
        disposed++;
      },
    }),
  });
  return { service, binary, calls, fetches: () => fetches, disposed: () => disposed };
}

const wavBase64 = Buffer.from([1, 2, 3]).toString('base64');

describe('createDictationService', () => {
  it('reports a missing helper', async () => {
    const { service } = setup({ binary: null });
    const result = await service.transcribe(wavBase64, '');
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.kind).toBe('helper-missing');
    expect(peek(service.status).helper).toBe('missing');
  });

  it('finds a helper installed after the app started', async () => {
    const { service, binary } = setup({ binary: null });
    expect((await service.check()).helper).toBe('missing');
    binary.current = '/opt/homebrew/bin/whisper-server';
    expect((await service.check()).helper).toBe('found');
  });

  it('reports a missing model', async () => {
    const { service } = setup();
    const result = await service.transcribe(wavBase64, '');
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.kind).toBe('model-missing');
    expect(peek(service.status)).toEqual({ helper: 'found', model: { kind: 'missing' } });
  });

  it('shows progress while downloading, then ready', async () => {
    const { service } = setup();
    const seen: DictationStatus['model'][] = [];
    const download = service.downloadModel();
    seen.push(peek(service.status).model);
    expect(await download).toEqual({ success: true, data: undefined });
    seen.push(peek(service.status).model);
    expect(seen[0]?.kind).toBe('downloading');
    expect(seen[1]).toEqual({ kind: 'ready' });
  });

  it('joins a download that is already running', async () => {
    const { service, fetches } = setup();
    await Promise.all([service.downloadModel(), service.downloadModel()]);
    expect(fetches()).toBe(1);
  });

  it('decodes the audio and hands the bytes and prompt to the helper', async () => {
    const { service, calls } = setup();
    await service.downloadModel();
    expect(await service.transcribe(wavBase64, 'Oura')).toEqual({
      success: true,
      data: [{ text: ' hello there', end: 1 }],
    });
    expect(calls).toEqual([
      {
        wav: new Uint8Array([1, 2, 3]),
        prompt: 'Oura',
        binary: '/bin/whisper-server',
        modelPath: join(dir, 'model.bin'),
      },
    ]);
  });

  it('dispose disposes the helper', async () => {
    const { service, disposed } = setup();
    await service.downloadModel();
    await service.transcribe(wavBase64, '');
    await service.dispose();
    expect(disposed()).toBe(1);
  });
});
