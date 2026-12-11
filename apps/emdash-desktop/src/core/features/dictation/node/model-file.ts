import { createHash } from 'node:crypto';
import { mkdir, open, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { err, ok, type Result } from '@emdash/shared';
import type { DictationError } from '../api/contract';

export type ModelSpec = { file: string; url: string; size: number; sha256: string };

/** Whisper large-v3-turbo, 8-bit: close to the full model's accuracy at half its size. */
export const WHISPER_MODEL: ModelSpec = {
  file: 'ggml-large-v3-turbo-q8_0.bin',
  url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q8_0.bin',
  size: 874_188_075,
  sha256: '317eb69c11673c9de1e1f0d459b253999804ec71ac4c23c17ecf5fbe24e259a1',
};

export function modelPath(dir: string, model: ModelSpec = WHISPER_MODEL): string {
  return join(dir, model.file);
}

/** The hash is checked when the download ends; at later starts the size has to match. */
export async function hasModel(dir: string, model: ModelSpec = WHISPER_MODEL): Promise<boolean> {
  try {
    return (await stat(modelPath(dir, model))).size === model.size;
  } catch {
    return false;
  }
}

/**
 * Downloads the model next to its final path as `.part`, hashing while it streams, and moves
 * it into place only when the hash matches. Every failure removes the `.part` file.
 */
export async function downloadModel(options: {
  dir: string;
  fetch: typeof fetch;
  onProgress: (received: number, total: number) => void;
  model?: ModelSpec;
}): Promise<Result<string, DictationError>> {
  const model = options.model ?? WHISPER_MODEL;
  const target = modelPath(options.dir, model);
  const part = `${target}.part`;
  const failed = async (kind: DictationError['kind'], message: string) => {
    await rm(part, { force: true });
    return err<DictationError>({ kind, message });
  };
  try {
    await mkdir(options.dir, { recursive: true });
    const response = await options.fetch(model.url);
    if (!response.ok || !response.body) {
      return await failed('download-failed', `The download answered ${response.status}.`);
    }
    const hash = createHash('sha256');
    const file = await open(part, 'w');
    let received = 0;
    let percent = -1;
    try {
      const reader = response.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        hash.update(value);
        await file.write(value);
        received += value.length;
        // About a hundred updates for the whole download, not one per chunk.
        const now = Math.floor((received * 100) / model.size);
        if (now !== percent) {
          percent = now;
          options.onProgress(received, model.size);
        }
      }
    } finally {
      await file.close();
    }
    if (hash.digest('hex') !== model.sha256) {
      return await failed('checksum-mismatch', 'The downloaded voice model is damaged.');
    }
    await rename(part, target);
    return ok(target);
  } catch (error) {
    return await failed('download-failed', error instanceof Error ? error.message : String(error));
  }
}
