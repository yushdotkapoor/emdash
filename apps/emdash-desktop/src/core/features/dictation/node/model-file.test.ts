import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { downloadModel, hasModel, modelPath, type ModelSpec } from './model-file';

const bytes = new TextEncoder().encode('pretend this is a whisper model');
const model: ModelSpec = {
  file: 'model.bin',
  url: 'https://example.test/model.bin',
  size: bytes.length,
  sha256: createHash('sha256').update(bytes).digest('hex'),
};

function streamOf(chunks: Uint8Array[], failAfter?: number): ReadableStream<Uint8Array> {
  let index = 0;
  return new ReadableStream({
    pull(controller) {
      if (failAfter !== undefined && index === failAfter) {
        controller.error(new Error('connection reset'));
        return;
      }
      const chunk = chunks[index++];
      if (chunk) controller.enqueue(chunk);
      else controller.close();
    },
  });
}

function fakeFetch(response: () => Response): typeof fetch {
  return (async () => response()) as unknown as typeof fetch;
}

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dictation-model-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('downloadModel', () => {
  it('writes the model and reports progress up to the total', async () => {
    const progress: Array<[number, number]> = [];
    const result = await downloadModel({
      dir,
      model,
      fetch: fakeFetch(() => new Response(streamOf([bytes.slice(0, 10), bytes.slice(10)]))),
      onProgress: (received, total) => progress.push([received, total]),
    });
    expect(result).toEqual({ success: true, data: modelPath(dir, model) });
    expect(new Uint8Array(await readFile(modelPath(dir, model)))).toEqual(bytes);
    expect(progress.at(-1)).toEqual([model.size, model.size]);
    expect(existsSync(`${modelPath(dir, model)}.part`)).toBe(false);
    expect(await hasModel(dir, model)).toBe(true);
  });

  it('rejects a wrong hash', async () => {
    const result = await downloadModel({
      dir,
      model: { ...model, sha256: '0'.repeat(64) },
      fetch: fakeFetch(() => new Response(streamOf([bytes]))),
      onProgress: () => {},
    });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.kind).toBe('checksum-mismatch');
    expect(existsSync(modelPath(dir, model))).toBe(false);
    expect(existsSync(`${modelPath(dir, model)}.part`)).toBe(false);
  });

  it('fails cleanly on a 404', async () => {
    const result = await downloadModel({
      dir,
      model,
      fetch: fakeFetch(() => new Response('missing', { status: 404 })),
      onProgress: () => {},
    });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.kind).toBe('download-failed');
    expect(existsSync(`${modelPath(dir, model)}.part`)).toBe(false);
  });

  it('fails cleanly on a broken stream', async () => {
    const result = await downloadModel({
      dir,
      model,
      fetch: fakeFetch(() => new Response(streamOf([bytes.slice(0, 10), bytes.slice(10)], 1))),
      onProgress: () => {},
    });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.kind).toBe('download-failed');
    expect(existsSync(`${modelPath(dir, model)}.part`)).toBe(false);
    expect(existsSync(modelPath(dir, model))).toBe(false);
  });
});

describe('hasModel', () => {
  it('is false for a file of the wrong size', async () => {
    await writeFile(modelPath(dir, model), 'short');
    expect(await hasModel(dir, model)).toBe(false);
  });

  it('is false when there is no file', async () => {
    expect(await hasModel(dir, model)).toBe(false);
  });
});
