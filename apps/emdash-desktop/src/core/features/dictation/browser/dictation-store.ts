import { makeAutoObservable, observable, runInAction } from 'mobx';
import { openModal } from '@core/manifests/browser/modal-api';
import { getMementoClient, type MementoHandle } from '@core/primitives/mementos/browser';
import { appSubject } from '@core/primitives/subjects/api';
import type { DictationStatus } from '../api/contract';
import { dictationWordsMemento, type DictationWordsState } from '../contributions/mementos';
import { toBase64, toWav16kMono } from './audio';
import { getDictationClient } from './client';

export const MAX_RECORDING_MS = 300_000;
const MIN_SECONDS = 0.5;
const SILENCE_RMS = 0.01;

export type DictationTarget = { prompt: () => string; insert: (text: string) => void };

export type DictationState =
  | { kind: 'idle' }
  | { kind: 'preparing'; conversationId: string }
  | { kind: 'recording'; conversationId: string; startedAt: number }
  | { kind: 'transcribing'; conversationId: string }
  | { kind: 'error'; conversationId: string; message: string; canRetry: boolean };

function isMac(): boolean {
  return navigator.userAgent.includes('Mac');
}

function helperMissingMessage(): string {
  return isMac()
    ? 'Voice input needs whisper.cpp. Install it with `brew install whisper-cpp`.'
    : "Voice input needs whisper.cpp's `whisper-server` on your PATH.";
}

function microphoneMessage(error: unknown): string {
  if (error instanceof DOMException && error.name === 'NotAllowedError') {
    return isMac()
      ? "Emdash can't use the microphone. Allow it in System Settings › Privacy & Security › Microphone."
      : "Emdash can't use the microphone.";
  }
  return `The microphone could not start: ${error instanceof Error ? error.message : String(error)}`;
}

/**
 * One dictation at a time across the app: recording, turning the audio into text on this
 * computer, and handing the text to the chat that asked. The user's own word list lives
 * in the `dictation.words` memento.
 */
class DictationStore {
  state: DictationState = { kind: 'idle' };
  now = Date.now();
  private recorder: MediaRecorder | undefined = undefined;
  private stream: MediaStream | undefined = undefined;
  private chunks: Blob[] = [];
  private target: DictationTarget | undefined = undefined;
  private lastWav: Uint8Array | undefined = undefined;
  private ticker: ReturnType<typeof setInterval> | undefined = undefined;
  private autoStop: ReturnType<typeof setTimeout> | undefined = undefined;
  /** Settles when the recorder has stopped and its audio has been handled. */
  private done: Promise<void> | undefined = undefined;
  /** Bumped by every start and by cancel, so work for an older press is dropped. */
  private generation = 0;
  private handle: MementoHandle<DictationWordsState> | undefined = undefined;
  private memory: DictationWordsState = dictationWordsMemento.default;

  constructor() {
    makeAutoObservable<
      DictationStore,
      | 'recorder'
      | 'stream'
      | 'chunks'
      | 'target'
      | 'lastWav'
      | 'ticker'
      | 'autoStop'
      | 'done'
      | 'generation'
      | 'handle'
      | 'memory'
    >(this, {
      recorder: false,
      stream: false,
      chunks: false,
      target: false,
      lastWav: false,
      ticker: false,
      autoStop: false,
      done: false,
      generation: false,
      handle: observable.ref,
      memory: observable.ref,
    });
  }

  get elapsedMs(): number {
    return this.state.kind === 'recording' ? Math.max(0, this.now - this.state.startedAt) : 0;
  }

  get words(): string[] {
    this.attach();
    return (this.handle?.value ?? this.memory).words;
  }

  setWords(words: string[]): void {
    const change = (current: DictationWordsState) => ({ ...current, words });
    this.attach();
    if (this.handle) this.handle.update(change);
    else this.memory = change(this.memory);
  }

  /** Another chat is recording or transcribing. */
  busyElsewhere(conversationId: string): boolean {
    const state = this.state;
    return (
      state.kind !== 'idle' && state.kind !== 'error' && state.conversationId !== conversationId
    );
  }

  async toggle(
    conversationId: string,
    target: DictationTarget,
    status: DictationStatus | undefined
  ): Promise<void> {
    const state = this.state;
    if (state.kind === 'recording') {
      if (state.conversationId === conversationId) await this.stop();
      return;
    }
    if (state.kind === 'preparing' || state.kind === 'transcribing') return;
    const generation = ++this.generation;
    const live = () => generation === this.generation;
    this.target = target;
    this.state = { kind: 'preparing', conversationId };
    try {
      let current = status;
      if (current?.helper !== 'found' || current.model.kind !== 'ready') {
        // whisper-server may have been installed, or the model fetched, since the status came.
        const checked = await (await getDictationClient()).check({});
        if (!live()) return;
        if (checked.success) current = checked.data;
      }
      if (current?.helper === 'missing') {
        this.fail(conversationId, helperMissingMessage(), false);
        return;
      }
      if (current?.model.kind === 'downloading') {
        runInAction(() => (this.state = { kind: 'idle' }));
        return;
      }
      if (current?.model.kind === 'missing') {
        const outcome = await openModal('confirmActionModal', {
          title: 'Download the voice model?',
          description: '874 MB, downloaded once from Hugging Face. Your voice stays on this Mac.',
          confirmLabel: 'Download',
          variant: 'default',
        });
        if (!live()) return;
        if (!outcome.success) {
          runInAction(() => (this.state = { kind: 'idle' }));
          return;
        }
        const downloaded = await (await getDictationClient()).downloadModel({});
        if (!live()) return;
        if (!downloaded.success) {
          this.fail(conversationId, downloaded.error.message, false);
          return;
        }
      }
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
        });
      } catch (error) {
        if (live()) this.fail(conversationId, microphoneMessage(error), false);
        return;
      }
      if (!live()) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      this.record(conversationId, generation, stream);
    } catch (error) {
      if (live()) {
        this.fail(conversationId, error instanceof Error ? error.message : String(error), false);
      }
    }
  }

  cancel(): void {
    this.generation++;
    const recorder = this.recorder;
    this.release();
    // Its onstop sees the new generation and drops the audio.
    if (recorder && recorder.state !== 'inactive') recorder.stop();
    this.target = undefined;
    this.state = { kind: 'idle' };
  }

  /** Sends the kept recording again, to `target` when given (the chat as it is now). */
  async retry(target?: DictationTarget): Promise<void> {
    const state = this.state;
    if (state.kind !== 'error' || !this.lastWav) return;
    if (target) this.target = target;
    await this.transcribe(state.conversationId, this.lastWav);
  }

  dismiss(): void {
    if (this.state.kind === 'error') this.state = { kind: 'idle' };
  }

  resetForTests(): void {
    this.cancel();
    this.lastWav = undefined;
    this.handle = undefined;
    this.memory = dictationWordsMemento.default;
  }

  private attach(): void {
    if (this.handle) return;
    try {
      this.handle = getMementoClient().subject(appSubject({})).handle(dictationWordsMemento);
    } catch {
      // The memento client is not initialised yet; keep the in-memory list.
    }
  }

  private fail(conversationId: string, message: string, canRetry: boolean): void {
    runInAction(() => (this.state = { kind: 'error', conversationId, message, canRetry }));
  }

  private record(conversationId: string, generation: number, stream: MediaStream): void {
    const recorder = new MediaRecorder(stream);
    this.chunks = [];
    recorder.ondataavailable = (event) => {
      if (event.data.size > 0) this.chunks.push(event.data);
    };
    // Set before start: the recorder also stops by itself, when the input device goes away.
    this.done = new Promise<void>((resolve) => {
      recorder.onstop = () => resolve(this.finish(conversationId, generation, recorder));
    });
    this.stream = stream;
    this.recorder = recorder;
    recorder.start();
    this.now = Date.now();
    this.state = { kind: 'recording', conversationId, startedAt: this.now };
    this.ticker = setInterval(() => runInAction(() => (this.now = Date.now())), 250);
    this.autoStop = setTimeout(() => void this.stop(), MAX_RECORDING_MS);
  }

  private async stop(): Promise<void> {
    const recorder = this.recorder;
    if (this.state.kind !== 'recording' || !recorder) return;
    if (recorder.state !== 'inactive') recorder.stop();
    await this.done;
  }

  private async finish(
    conversationId: string,
    generation: number,
    recorder: MediaRecorder
  ): Promise<void> {
    if (generation !== this.generation) return;
    const blob = new Blob(this.chunks, { type: recorder.mimeType });
    this.release();
    runInAction(() => (this.state = { kind: 'transcribing', conversationId }));
    let audio: Awaited<ReturnType<typeof toWav16kMono>>;
    try {
      audio = await toWav16kMono(blob);
    } catch (error) {
      if (generation === this.generation) {
        this.fail(conversationId, `The recording could not be read: ${String(error)}`, false);
      }
      return;
    }
    if (generation !== this.generation) return;
    if (audio.seconds < MIN_SECONDS || audio.rms < SILENCE_RMS) {
      runInAction(() => (this.state = { kind: 'idle' }));
      return;
    }
    await this.transcribe(conversationId, audio.wav);
  }

  private async transcribe(conversationId: string, wav: Uint8Array): Promise<void> {
    const generation = this.generation;
    const target = this.target;
    this.lastWav = wav;
    runInAction(() => (this.state = { kind: 'transcribing', conversationId }));
    try {
      const client = await getDictationClient();
      const result = await client.transcribe({
        wavBase64: toBase64(wav),
        prompt: target?.prompt() ?? '',
      });
      if (generation !== this.generation) return;
      if (!result.success) {
        this.fail(conversationId, result.error.message, true);
        return;
      }
      this.lastWav = undefined;
      runInAction(() => (this.state = { kind: 'idle' }));
      const text = result.data.segments.map((segment) => segment.text).join('');
      if (text.trim()) target?.insert(text.replace(/\s+/g, ' ').trim());
    } catch (error) {
      if (generation === this.generation) {
        this.fail(conversationId, error instanceof Error ? error.message : String(error), true);
      }
    }
  }

  private release(): void {
    clearInterval(this.ticker);
    clearTimeout(this.autoStop);
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = undefined;
    this.recorder = undefined;
  }
}

export const dictationStore = new DictationStore();
