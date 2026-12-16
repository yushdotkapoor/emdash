import type { ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { err, ok, type Result } from '@emdash/shared';
import type { Logger } from '@emdash/shared/logger';
import { z } from 'zod';
import {
  dictationSegmentSchema,
  type DictationError,
  type DictationSegment,
} from '../api/contract';

export type WhisperHelperDeps = {
  binary: string;
  modelPath: string;
  spawn: (command: string, args: string[]) => ChildProcess;
  fetch: typeof fetch;
  freePort: () => Promise<number>;
  idleMs: number;
  readyTimeoutMs: number;
  logger: Logger;
};

export type WhisperHelper = {
  transcribe(wav: Uint8Array, prompt: string): Promise<Result<DictationSegment[], DictationError>>;
  dispose(): Promise<void>;
};

const HEALTH_POLL_MS = 250;

const answerSchema = z.object({ segments: z.array(dictationSegmentSchema) });

/** A port free on 127.0.0.1 right now. */
export function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

function failure(kind: DictationError['kind'], message: string) {
  return err<DictationError>({ kind, message });
}

/**
 * Runs `whisper-server` on 127.0.0.1, started on the first request and kept loaded until it
 * has been idle for `idleMs`. Requests run one at a time; a helper that exited is started
 * again by the next request.
 */
export function createWhisperHelper(deps: WhisperHelperDeps): WhisperHelper {
  let running: { child: ChildProcess; port: number } | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let queue: Promise<unknown> = Promise.resolve();
  let stderrTail = '';

  function stop(): void {
    clearTimeout(idleTimer);
    const current = running;
    running = null;
    current?.child.kill();
  }

  async function start(): Promise<Result<number, DictationError>> {
    if (running) return ok(running.port);
    const port = await deps.freePort();
    const args = ['-m', deps.modelPath, '--host', '127.0.0.1', '--port', String(port), '-l', 'en'];
    const child = deps.spawn(deps.binary, args);
    const current = { child, port };
    running = current;
    stderrTail = '';
    child.stderr?.on('data', (chunk: unknown) => {
      stderrTail = (stderrTail + String(chunk)).slice(-2_000);
    });
    const forget = () => {
      if (running === current) running = null;
    };
    child.once('exit', forget);
    // `on`: a second error event (a failed kill, say) with no listener would crash main.
    child.on('error', forget);

    const deadline = Date.now() + deps.readyTimeoutMs;
    while (Date.now() < deadline) {
      if (running !== current) {
        deps.logger.warn('Dictation: whisper-server exited while starting', { stderr: stderrTail });
        return failure('helper-failed', 'whisper-server stopped while starting.');
      }
      try {
        if ((await deps.fetch(`http://127.0.0.1:${port}/health`)).ok) return ok(port);
      } catch {
        // Not listening yet.
      }
      await new Promise((resolve) => setTimeout(resolve, HEALTH_POLL_MS));
    }
    stop();
    deps.logger.warn('Dictation: whisper-server did not become ready', { stderr: stderrTail });
    return failure(
      'helper-failed',
      `whisper-server did not start within ${Math.round(deps.readyTimeoutMs / 1000)} s.`
    );
  }

  async function run(
    wav: Uint8Array,
    prompt: string
  ): Promise<Result<DictationSegment[], DictationError>> {
    clearTimeout(idleTimer);
    const started = await start();
    if (!started.success) return started;
    try {
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(wav)], { type: 'audio/wav' }), 'speech.wav');
      form.append('prompt', prompt);
      form.append('language', 'en');
      form.append('temperature', '0');
      form.append('response_format', 'verbose_json');
      // Language probabilities cost a second pass over the audio.
      form.append('no_language_probabilities', 'true');
      const response = await deps.fetch(`http://127.0.0.1:${started.data}/inference`, {
        method: 'POST',
        body: form,
      });
      if (!response.ok) {
        return failure('transcribe-failed', `whisper-server answered ${response.status}.`);
      }
      const answer = answerSchema.safeParse(await response.json());
      if (!answer.success) return failure('transcribe-failed', 'whisper-server gave no text.');
      return ok(answer.data.segments);
    } catch (error) {
      return failure('transcribe-failed', error instanceof Error ? error.message : String(error));
    } finally {
      if (running) idleTimer = setTimeout(stop, deps.idleMs);
    }
  }

  return {
    transcribe(wav, prompt) {
      const next = queue.then(() => run(wav, prompt));
      queue = next.catch(() => undefined);
      return next;
    },
    async dispose() {
      stop();
    },
  };
}
