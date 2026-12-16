import { ok, type Result } from '@emdash/shared';
import type { DictationSegment } from '../api/contract';
import { encodeWav, SAMPLE_RATE } from './audio';

/** A captured block below this loudness (RMS) is quiet. */
const QUIET_RMS = 0.005;
/** Longer quiet is cut out, all but this much at each side: Whisper invents words for it. */
const KEPT_QUIET_AFTER = 0.75 * SAMPLE_RATE;
/** A word can start too softly to count as sound. */
const KEPT_QUIET_BEFORE = 0.25 * SAMPLE_RATE;
/** Audio is sent once half a second of it is at least this loud. */
const SPEECH_RMS = 0.01;
const HALF_SECOND = SAMPLE_RATE / 2;
/** The mic can hear the start tone in this first bit. Whisper makes a word of a lone tone. */
const START_TONE = 0.4 * SAMPLE_RATE;
/** Open audio past this length is settled, which keeps a pass within Whisper's 30 s window. */
const SETTLE_AFTER = 20 * SAMPLE_RATE;
/** The latest audio stays open: later words still change how it is heard. */
const KEPT_OPEN = 5 * SAMPLE_RATE;
const SENTENCE_END = /[.?!]["')\]]*$/;

export type LiveTranscriptDeps = {
  transcribe: (wav: Uint8Array) => Promise<Result<DictationSegment[], { message: string }>>;
  /** Shows the whole text; false when the user took over what was shown (see `LiveText.set`). */
  show: (text: string) => boolean;
};

const length = (blocks: Float32Array[]) => blocks.reduce((sum, block) => sum + block.length, 0);

function rms(samples: Float32Array): number {
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  return Math.sqrt(sum / samples.length);
}

function hasSpeech(samples: Float32Array, orShorter: boolean): boolean {
  if (orShorter && samples.length < HALF_SECOND) return rms(samples) >= SPEECH_RMS;
  for (let at = 0; at + HALF_SECOND <= samples.length; at += HALF_SECOND / 2) {
    if (rms(samples.subarray(at, at + HALF_SECOND)) >= SPEECH_RMS) return true;
  }
  return false;
}

/**
 * The text of a recording that is still going on. Each update transcribes the open audio
 * again, so its last words are corrected as more is heard. In a long recording the finished
 * sentences are settled: their text stays and their audio is dropped.
 */
export class LiveTranscript {
  private blocks: Float32Array[] = [];
  private quiet = 0;
  /** The newest quiet that is not kept yet; it is when sound follows. */
  private held: Float32Array[] = [];
  private settled = '';
  /** How much of the open audio the shown text covers. */
  private covered = 0;
  /** How much of the open audio can hold the start tone; that part is no sign of speech. */
  private tone = START_TONE;
  /** The user took over the text before the open audio. */
  private continues = false;
  private closed = false;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: LiveTranscriptDeps) {}

  add(samples: Float32Array): void {
    if (rms(samples) >= QUIET_RMS) {
      this.blocks.push(...this.held, samples);
      this.held = [];
      this.quiet = 0;
    } else if (this.quiet < KEPT_QUIET_AFTER) {
      this.blocks.push(samples);
      this.quiet += samples.length;
    } else {
      this.held.push(samples);
      if (length(this.held) > KEPT_QUIET_BEFORE) this.held.shift();
    }
  }

  /**
   * Transcribes what was added since the last update. After a failure the next one covers it.
   * The last update also takes a short word that was left over when the user changed the text.
   */
  update(last = false): Promise<Result<void, { message: string }>> {
    const next = this.queue.then(() => this.pass(last));
    this.queue = next.catch(() => undefined);
    return next;
  }

  close(): void {
    this.closed = true;
  }

  private async pass(last: boolean): Promise<Result<void, { message: string }>> {
    const samples = this.open();
    const orShorter = last && this.continues;
    if (this.closed || samples.length === this.covered) return ok<void>(undefined);
    if (!hasSpeech(samples.subarray(this.tone), orShorter)) return ok<void>(undefined);
    const result = await this.deps.transcribe(encodeWav(samples, SAMPLE_RATE));
    if (this.closed) return ok<void>(undefined);
    if (!result.success) return result;
    const text = this.settled + result.data.map((segment) => segment.text).join('');
    if (!this.deps.show(text.replace(/\s+/g, ' ').trim())) {
      // The shown text is the user's now; go on with the audio it did not cover.
      this.settled = '';
      this.continues = true;
      this.drop(this.covered);
      return await this.pass(last);
    }
    this.covered = samples.length;
    if (samples.length > SETTLE_AFTER) this.settle(result.data);
    return ok<void>(undefined);
  }

  private settle(segments: DictationSegment[]): void {
    const old = segments.filter(({ end }) => end * SAMPLE_RATE <= this.covered - KEPT_OPEN);
    const sentence = old.map(({ text }) => SENTENCE_END.test(text.trim())).lastIndexOf(true);
    const done = sentence < 0 ? old : old.slice(0, sentence + 1);
    if (done.length === 0) return;
    this.settled += done.map((segment) => segment.text).join('');
    this.drop(Math.round(done.at(-1)!.end * SAMPLE_RATE));
  }

  private open(): Float32Array {
    const all = new Float32Array(length(this.blocks));
    let at = 0;
    for (const block of this.blocks) {
      all.set(block, at);
      at += block.length;
    }
    this.blocks = [all];
    return all;
  }

  private drop(samples: number): void {
    this.blocks = [this.open().slice(samples)];
    this.covered -= samples;
    this.tone = Math.max(0, this.tone - samples);
  }
}
