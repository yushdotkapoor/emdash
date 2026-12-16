import { spawn } from 'node:child_process';
import { err, ok, type Result } from '@emdash/shared';
import type { Logger } from '@emdash/shared/logger';
import { cell, peek, type Cell } from '@emdash/wire/state';
import type { DictationError, DictationSegment, DictationStatus } from '../api/contract';
import { downloadModel, hasModel, modelPath, WHISPER_MODEL, type ModelSpec } from './model-file';
import { createWhisperHelper, findFreePort, type WhisperHelper } from './whisper-helper';

const IDLE_MS = 15 * 60_000;
const READY_TIMEOUT_MS = 60_000;

export type DictationService = {
  status: Cell<DictationStatus>;
  refresh(): Promise<void>;
  /** Looks for the helper and the model again and returns the fresh status. */
  check(): Promise<DictationStatus>;
  downloadModel(): Promise<Result<void, DictationError>>;
  transcribe(
    wavBase64: string,
    prompt: string
  ): Promise<Result<DictationSegment[], DictationError>>;
  dispose(): Promise<void>;
};

export type DictationServiceDeps = {
  modelDir: string;
  findBinary: () => Promise<string | null>;
  fetch: typeof fetch;
  logger: Logger;
  createHelper?: (binary: string, modelPath: string) => WhisperHelper;
  /** The model to use; tests pass a small one. */
  model?: ModelSpec;
};

function helperMissingMessage(): string {
  return process.platform === 'darwin'
    ? 'Voice input needs whisper.cpp. Install it with `brew install whisper-cpp`.'
    : "Voice input needs whisper.cpp's `whisper-server` on your PATH.";
}

/**
 * Voice input on this computer: the model file, the `whisper-server` helper, and a status
 * the chats read to know what is missing.
 */
export function createDictationService(deps: DictationServiceDeps): DictationService {
  const model = deps.model ?? WHISPER_MODEL;
  const status = cell<DictationStatus>({ helper: 'missing', model: { kind: 'missing' } });
  const createHelper =
    deps.createHelper ??
    ((binary, path) =>
      createWhisperHelper({
        binary,
        modelPath: path,
        spawn: (command, args) => spawn(command, args, { stdio: ['ignore', 'ignore', 'pipe'] }),
        fetch: deps.fetch,
        freePort: findFreePort,
        idleMs: IDLE_MS,
        readyTimeoutMs: READY_TIMEOUT_MS,
        logger: deps.logger,
      }));
  let helper: { binary: string; instance: WhisperHelper } | undefined;
  let download: Promise<Result<void, DictationError>> | undefined;

  async function refresh(): Promise<void> {
    const found = (await deps.findBinary()) !== null;
    const ready = await hasModel(deps.modelDir, model);
    status.update((previous) => ({
      helper: found ? 'found' : 'missing',
      model:
        previous.model.kind === 'downloading'
          ? previous.model
          : ready
            ? { kind: 'ready' }
            : { kind: 'missing' },
    }));
  }

  void refresh();

  return {
    status,
    refresh,
    async check() {
      await refresh();
      return peek(status);
    },
    downloadModel() {
      download ??= (async () => {
        status.update((previous) => ({
          ...previous,
          model: { kind: 'downloading', received: 0, total: model.size },
        }));
        const result = await downloadModel({
          dir: deps.modelDir,
          fetch: deps.fetch,
          model,
          onProgress: (received, total) =>
            status.update((previous) => ({
              ...previous,
              model: { kind: 'downloading', received, total },
            })),
        });
        status.update((previous) => ({
          ...previous,
          model: result.success ? { kind: 'ready' } : { kind: 'missing' },
        }));
        if (!result.success) {
          deps.logger.warn('Dictation: model download failed', { error: result.error.message });
          return result;
        }
        return ok<void>(undefined);
      })().finally(() => {
        download = undefined;
      });
      return download;
    },
    async transcribe(wavBase64, prompt) {
      await refresh();
      const binary = await deps.findBinary();
      if (!binary) return err({ kind: 'helper-missing', message: helperMissingMessage() });
      if (peek(status).model.kind !== 'ready') {
        return err({ kind: 'model-missing', message: 'The voice model is not downloaded yet.' });
      }
      if (helper?.binary !== binary) {
        await helper?.instance.dispose();
        helper = { binary, instance: createHelper(binary, modelPath(deps.modelDir, model)) };
      }
      const wav = new Uint8Array(Buffer.from(wavBase64, 'base64'));
      return await helper.instance.transcribe(wav, prompt);
    },
    async dispose() {
      await helper?.instance.dispose();
      helper = undefined;
    },
  };
}
