import { ok } from '@emdash/shared';
import type { LiveText } from '@emdash/ui/react/components';
import { makeAutoObservable, observable, runInAction } from 'mobx';
import { openModal } from '@core/manifests/browser/modal-api';
import { getMementoClient, type MementoHandle } from '@core/primitives/mementos/browser';
import { appSubject } from '@core/primitives/subjects/api';
import type { DictationStatus } from '../api/contract';
import { dictationWordsMemento, type DictationWordsState } from '../contributions/mementos';
import { toBase64 } from './audio';
import { startCapture, type Capture } from './capture';
import { getDictationClient } from './client';
import { LiveTranscript } from './live-transcript';
import { playMicTone } from './mic-tones';

export const MAX_RECORDING_MS = 300_000;
/** From the start of one live pass to the start of the next. */
export const LIVE_INTERVAL_MS = 1_000;

export type DictationTarget = {
  prompt: () => string;
  /** Opens the text at the composer's cursor; `onEnd` runs when the composer drops it. */
  open: (onEnd: () => void) => LiveText;
};

/** One recording and the text it is becoming. Kept after a failed last pass, for a retry. */
type Session = { conversationId: string; transcript: LiveTranscript; text: LiveText };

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
 * computer, and showing the text in the composer that asked while the user speaks. The
 * user's own word list lives in the `dictation.words` memento.
 */
class DictationStore {
  state: DictationState = { kind: 'idle' };
  now = Date.now();
  private stream: MediaStream | undefined = undefined;
  private capture: Capture | undefined = undefined;
  private session: Session | undefined = undefined;
  private livePass: ReturnType<typeof setTimeout> | undefined = undefined;
  private ticker: ReturnType<typeof setInterval> | undefined = undefined;
  private autoStop: ReturnType<typeof setTimeout> | undefined = undefined;
  /** Bumped by every start and by cancel, so work for an older press is dropped. */
  private generation = 0;
  private handle: MementoHandle<DictationWordsState> | undefined = undefined;
  private memory: DictationWordsState = dictationWordsMemento.default;

  constructor() {
    makeAutoObservable<
      DictationStore,
      | 'stream'
      | 'capture'
      | 'session'
      | 'livePass'
      | 'ticker'
      | 'autoStop'
      | 'generation'
      | 'handle'
      | 'memory'
    >(this, {
      stream: false,
      capture: false,
      session: false,
      livePass: false,
      ticker: false,
      autoStop: false,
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
    this.dismiss();
    const generation = ++this.generation;
    const live = () => generation === this.generation;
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
      this.stream = stream;
      const prompt = target.prompt();
      const transcript = new LiveTranscript({
        transcribe: async (wav) => {
          const client = await getDictationClient();
          const result = await client.transcribe({ wavBase64: toBase64(wav), prompt });
          return result.success ? ok(result.data.segments) : result;
        },
        show: (text) => this.session?.text.set(text) ?? true,
      });
      let capture: Capture;
      try {
        capture = await startCapture(stream, {
          onSamples: (samples) => transcript.add(samples),
          // The input device went away.
          onEnded: () => void this.stop(),
        });
      } catch (error) {
        if (live()) {
          this.release();
          this.fail(conversationId, microphoneMessage(error), false);
        }
        return;
      }
      if (!live()) {
        capture.stop();
        return;
      }
      this.capture = capture;
      this.record({ conversationId, transcript, text: target.open(() => this.cancel()) });
    } catch (error) {
      if (live()) {
        this.release();
        this.fail(conversationId, error instanceof Error ? error.message : String(error), false);
      }
    }
  }

  /** Drops the recording and takes its text out of the composer. */
  cancel(): void {
    this.generation++;
    this.release();
    this.close()?.text.discard();
    this.state = { kind: 'idle' };
  }

  /** The chat went off screen: its microphone stops and the text is finished in its draft. */
  leave(conversationId: string): void {
    const state = this.state;
    if (state.kind === 'idle' || state.conversationId !== conversationId) return;
    if (state.kind === 'preparing') this.cancel();
    else if (state.kind === 'recording') void this.stop();
  }

  /** Transcribes the rest of a recording whose last pass failed. */
  async retry(): Promise<void> {
    if (this.state.kind === 'error' && this.session) await this.finish(this.session);
  }

  /** Closes the error; the text that was already shown stays. */
  dismiss(): void {
    if (this.state.kind !== 'error') return;
    this.close()?.text.finish();
    this.state = { kind: 'idle' };
  }

  resetForTests(): void {
    this.cancel();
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

  private record(session: Session): void {
    this.session = session;
    this.now = Date.now();
    this.state = {
      kind: 'recording',
      conversationId: session.conversationId,
      startedAt: this.now,
    };
    this.ticker = setInterval(() => runInAction(() => (this.now = Date.now())), 250);
    this.autoStop = setTimeout(() => void this.stop(), MAX_RECORDING_MS);
    this.scheduleLivePass(session, LIVE_INTERVAL_MS);
    playMicTone('on');
  }

  private scheduleLivePass(session: Session, delayMs: number): void {
    this.livePass = setTimeout(() => void this.runLivePass(session), delayMs);
  }

  private async runLivePass(session: Session): Promise<void> {
    const startedAt = Date.now();
    // After a failure the last pass covers everything, and reports it if it fails too.
    if ((await this.update(session)) !== undefined) return;
    if (this.session !== session || this.state.kind !== 'recording') return;
    this.scheduleLivePass(session, Math.max(0, startedAt + LIVE_INTERVAL_MS - Date.now()));
  }

  /** Gives the error message when the pass failed. */
  private async update(session: Session, last = false): Promise<string | undefined> {
    try {
      const result = await session.transcript.update(last);
      return result.success ? undefined : result.error.message;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }

  private async stop(): Promise<void> {
    if (this.state.kind !== 'recording' || !this.session) return;
    this.release();
    await this.finish(this.session);
  }

  private async finish(session: Session): Promise<void> {
    runInAction(
      () => (this.state = { kind: 'transcribing', conversationId: session.conversationId })
    );
    const failure = await this.update(session, true);
    if (this.session !== session) return;
    if (failure !== undefined) {
      this.fail(session.conversationId, failure, true);
      return;
    }
    this.close()?.text.finish();
    runInAction(() => (this.state = { kind: 'idle' }));
  }

  /** Ends the session: nothing more is shown for it. */
  private close(): Session | undefined {
    const session = this.session;
    this.session = undefined;
    session?.transcript.close();
    return session;
  }

  private release(): void {
    clearInterval(this.ticker);
    clearTimeout(this.autoStop);
    clearTimeout(this.livePass);
    this.capture?.stop();
    this.capture = undefined;
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = undefined;
    // Every way a recording ends comes through here, with the mic closed by now.
    if (this.state.kind === 'recording') playMicTone('off');
  }
}

export const dictationStore = new DictationStore();
