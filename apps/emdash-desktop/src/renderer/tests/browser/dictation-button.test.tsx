import '@emdash/ui/style.css';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { DictationStatus } from '@core/features/dictation/api/contract';
import { DictationButton } from '@core/features/dictation/browser/dictation-button';
import { dictationStore } from '@core/features/dictation/browser/dictation-store';
import { COMMAND_CATALOG } from '@core/manifests/shared/command-catalog';
import { detectPlatformContext } from '@core/primitives/keybindings/api';
import { KeybindingService } from '@core/primitives/keybindings/browser/keybinding-service';
import { scopes } from '@core/primitives/view-scopes/browser';
import '@renderer/index.css';
import { KeybindingDispatcher } from '@renderer/lib/keybindings/keybinding-dispatcher';

const client = vi.hoisted(() => ({
  check: vi.fn(),
  transcribe: vi.fn(),
  downloadModel: vi.fn(),
}));
const status = vi.hoisted(() => ({
  current: undefined as DictationStatus | undefined,
}));
const audio = vi.hoisted(() => ({ seconds: 2, rms: 0.2 }));
const openModal = vi.hoisted(() => vi.fn());

vi.mock('@core/features/dictation/browser/client', () => ({
  getDictationClient: async () => client,
}));
vi.mock('@core/features/dictation/browser/use-dictation-status', () => ({
  useDictationStatus: () => status.current,
}));
vi.mock('@core/manifests/browser/modal-api', () => ({ openModal }));
vi.mock('@core/features/dictation/browser/audio', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@core/features/dictation/browser/audio')>()),
  toWav16kMono: async () => ({
    wav: new Uint8Array([7, 8, 9]),
    seconds: audio.seconds,
    rms: audio.rms,
  }),
}));

const ready: DictationStatus = { helper: 'found', model: { kind: 'ready' } };
const wavBase64 = btoa(String.fromCharCode(7, 8, 9));

let tracks: Array<{ stop: ReturnType<typeof vi.fn> }>;
let getUserMedia: ReturnType<typeof vi.fn>;

let recorders: FakeMediaRecorder[];

class FakeMediaRecorder {
  state = 'inactive';
  mimeType = 'audio/webm';
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  constructor(readonly stream: unknown) {
    recorders.push(this);
  }
  start() {
    this.state = 'recording';
  }
  stop() {
    this.state = 'inactive';
    this.ondataavailable?.({ data: new Blob(['audio']) });
    this.onstop?.();
  }
}

let container: HTMLDivElement;
let root: Root;
const inserted: string[] = [];
const target = { prompt: () => 'Oura', insert: (text: string) => inserted.push(text) };

beforeEach(() => {
  status.current = ready;
  audio.seconds = 2;
  audio.rms = 0.2;
  inserted.length = 0;
  client.transcribe
    .mockReset()
    .mockResolvedValue({ success: true, data: { segments: [{ text: ' hello there', end: 2 }] } });
  client.downloadModel.mockReset().mockResolvedValue({ success: true, data: {} });
  client.check
    .mockReset()
    .mockImplementation(async () => ({ success: true, data: status.current }));
  recorders = [];
  openModal.mockReset().mockResolvedValue({ success: true, data: undefined });
  tracks = [{ stop: vi.fn() }];
  getUserMedia = vi.fn(async () => ({ getTracks: () => tracks }));
  vi.stubGlobal('MediaRecorder', FakeMediaRecorder);
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia },
  });
  dictationStore.resetForTests();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function render(element: React.ReactElement) {
  act(() => root.render(element));
}

function button(name: string): HTMLButtonElement {
  // Popovers render in a portal outside the container.
  const found = document.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);
  if (!found) throw new Error(`no button "${name}" in: ${container.innerHTML}`);
  return found;
}

async function click(name: string) {
  await act(async () => {
    button(name).click();
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

it('records on click, shows the elapsed time, and inserts the text on the second click', async () => {
  render(<DictationButton conversationId="c1" target={target} />);
  await click('Dictate (⌘⇧Space)');
  expect(getUserMedia).toHaveBeenCalledOnce();
  expect(button('Stop dictation')).toBeTruthy();
  expect(container.textContent).toContain('0:00');
  await click('Stop dictation');
  expect(client.transcribe).toHaveBeenCalledWith({ wavBase64, prompt: 'Oura' });
  expect(inserted).toEqual(['hello there']);
  expect(tracks[0]!.stop).toHaveBeenCalled();
  expect(button('Dictate (⌘⇧Space)')).toBeTruthy();
});

it('counts the elapsed time while recording', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'Date'] });
  render(<DictationButton conversationId="c1" target={target} />);
  await act(async () => {
    button('Dictate (⌘⇧Space)').click();
    await Promise.resolve();
    await Promise.resolve();
  });
  await act(async () => {
    vi.advanceTimersByTime(3_000);
  });
  expect(container.textContent).toContain('0:03');
});

it('cancels on Escape without transcribing', async () => {
  render(<DictationButton conversationId="c1" target={target} />);
  await click('Dictate (⌘⇧Space)');
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  });
  expect(client.transcribe).not.toHaveBeenCalled();
  expect(tracks[0]!.stop).toHaveBeenCalled();
  expect(button('Dictate (⌘⇧Space)')).toBeTruthy();
});

it('stops the microphone when the chat goes away while recording', async () => {
  render(<DictationButton conversationId="c1" target={target} />);
  await click('Dictate (⌘⇧Space)');
  act(() => root.render(<div />));
  expect(tracks[0]!.stop).toHaveBeenCalled();
  expect(client.transcribe).not.toHaveBeenCalled();
  expect(dictationStore.state.kind).toBe('idle');
});

it('disables other chats while one records', async () => {
  render(
    <>
      <div id="one">
        <DictationButton conversationId="c1" target={target} />
      </div>
      <div id="two">
        <DictationButton conversationId="c2" target={target} />
      </div>
    </>
  );
  await act(async () => {
    container.querySelector<HTMLButtonElement>('#one button[aria-label^="Dictate"]')!.click();
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(
    container.querySelector<HTMLButtonElement>('#two button[aria-label^="Dictate"]')!.disabled
  ).toBe(true);
});

it('says how to install whisper.cpp when the helper is missing', async () => {
  status.current = { helper: 'missing', model: { kind: 'ready' } };
  render(<DictationButton conversationId="c1" target={target} />);
  await click('Dictate (⌘⇧Space)');
  expect(getUserMedia).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain('whisper.cpp');
});

it('asks before downloading a missing model, then records', async () => {
  status.current = { helper: 'found', model: { kind: 'missing' } };
  render(<DictationButton conversationId="c1" target={target} />);
  await click('Dictate (⌘⇧Space)');
  expect(openModal).toHaveBeenCalledWith(
    'confirmActionModal',
    expect.objectContaining({ title: 'Download the voice model?', confirmLabel: 'Download' })
  );
  expect(client.downloadModel).toHaveBeenCalledOnce();
  expect(getUserMedia).toHaveBeenCalledOnce();
});

it('inserts nothing for a recording that is too short', async () => {
  audio.seconds = 0.3;
  render(<DictationButton conversationId="c1" target={target} />);
  await click('Dictate (⌘⇧Space)');
  await click('Stop dictation');
  expect(client.transcribe).not.toHaveBeenCalled();
  expect(inserted).toEqual([]);
});

it('keeps the recording when transcription fails and sends it again on Try again', async () => {
  client.transcribe.mockResolvedValueOnce({
    success: false,
    error: { kind: 'transcribe-failed', message: 'whisper-server answered 500.' },
  });
  render(<DictationButton conversationId="c1" target={target} />);
  await click('Dictate (⌘⇧Space)');
  await click('Stop dictation');
  expect(document.body.textContent).toContain('whisper-server answered 500.');
  await click('Try again');
  expect(client.transcribe).toHaveBeenCalledTimes(2);
  expect(client.transcribe).toHaveBeenLastCalledWith({ wavBase64, prompt: 'Oura' });
  expect(inserted).toEqual(['hello there']);
});

it('points to System Settings when the microphone is denied', async () => {
  getUserMedia.mockRejectedValueOnce(new DOMException('denied', 'NotAllowedError'));
  render(<DictationButton conversationId="c1" target={target} />);
  await click('Dictate (⌘⇧Space)');
  expect(document.body.textContent).toContain('microphone');
});

it('toggles with Cmd/Ctrl+Shift+Space while the composer has focus', async () => {
  const platform = detectPlatformContext();
  const detach = new KeybindingDispatcher(
    new KeybindingService(COMMAND_CATALOG.defs, platform),
    scopes,
    platform
  ).attach(window);
  try {
    render(
      <div>
        <div
          data-testid="prompt-editor"
          tabIndex={0}
          contentEditable
          suppressContentEditableWarning
        />
        <DictationButton conversationId="c1" target={target} />
      </div>
    );
    const editor = container.querySelector<HTMLElement>('[data-testid="prompt-editor"]')!;
    const press = async () => {
      await act(async () => {
        editor.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: ' ',
            code: 'Space',
            shiftKey: true,
            metaKey: platform.os === 'mac',
            ctrlKey: platform.os !== 'mac',
            bubbles: true,
            cancelable: true,
          })
        );
      });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    };
    await act(async () => {
      editor.focus();
    });
    await press();
    expect(dictationStore.state.kind).toBe('recording');
    await press();
    expect(client.transcribe).toHaveBeenCalledOnce();
    expect(inserted).toEqual(['hello there']);
  } finally {
    detach();
  }
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

it('opens the microphone once when the mic is pressed twice while it opens', async () => {
  const media = deferred<{ getTracks: () => typeof tracks }>();
  getUserMedia.mockImplementation(() => media.promise);
  render(<DictationButton conversationId="c1" target={target} />);
  await act(async () => {
    button('Dictate (⌘⇧Space)').click();
    button('Dictate (⌘⇧Space)').click();
  });
  media.resolve({ getTracks: () => tracks });
  await flush();
  expect(getUserMedia).toHaveBeenCalledOnce();
  expect(dictationStore.state.kind).toBe('recording');
});

it('does not open the microphone for a chat that went away during the download', async () => {
  status.current = { helper: 'found', model: { kind: 'missing' } };
  const download = deferred<{ success: true; data: object }>();
  client.downloadModel.mockImplementation(() => download.promise);
  render(<DictationButton conversationId="c1" target={target} />);
  await click('Dictate (⌘⇧Space)');
  render(<div />);
  download.resolve({ success: true, data: {} });
  await flush();
  expect(getUserMedia).not.toHaveBeenCalled();
  expect(dictationStore.state.kind).toBe('idle');
});

it('stops a microphone that opens after its chat went away', async () => {
  const media = deferred<{ getTracks: () => typeof tracks }>();
  getUserMedia.mockImplementation(() => media.promise);
  render(<DictationButton conversationId="c1" target={target} />);
  await click('Dictate (⌘⇧Space)');
  render(<div />);
  media.resolve({ getTracks: () => tracks });
  await flush();
  expect(tracks[0]!.stop).toHaveBeenCalled();
  expect(recorders).toHaveLength(0);
  expect(dictationStore.state.kind).toBe('idle');
});

it('looks for whisper-server again when it was missing', async () => {
  status.current = { helper: 'missing', model: { kind: 'ready' } };
  client.check.mockResolvedValue({ success: true, data: ready });
  render(<DictationButton conversationId="c1" target={target} />);
  await click('Dictate (⌘⇧Space)');
  expect(client.check).toHaveBeenCalledOnce();
  expect(getUserMedia).toHaveBeenCalledOnce();
  expect(button('Stop dictation')).toBeTruthy();
});

it('sends Try again to the chat as it is now after leaving and coming back', async () => {
  client.transcribe.mockResolvedValueOnce({
    success: false,
    error: { kind: 'transcribe-failed', message: 'whisper-server answered 500.' },
  });
  render(<DictationButton conversationId="c1" target={target} />);
  await click('Dictate (⌘⇧Space)');
  await click('Stop dictation');
  render(<div />);
  const again: string[] = [];
  render(
    <DictationButton
      conversationId="c1"
      target={{ prompt: () => 'Oura', insert: (text) => again.push(text) }}
    />
  );
  await click('Try again');
  expect(again).toEqual(['hello there']);
  expect(inserted).toEqual([]);
});

it('transcribes what it has when the recorder stops by itself', async () => {
  render(<DictationButton conversationId="c1" target={target} />);
  await click('Dictate (⌘⇧Space)');
  await act(async () => {
    recorders[0]!.stop();
  });
  await flush();
  expect(client.transcribe).toHaveBeenCalledOnce();
  expect(inserted).toEqual(['hello there']);
  expect(tracks[0]!.stop).toHaveBeenCalled();
  expect(button('Dictate (⌘⇧Space)')).toBeTruthy();
});

it('shows the error and frees the mics when the download call throws', async () => {
  status.current = { helper: 'found', model: { kind: 'missing' } };
  client.downloadModel.mockRejectedValue(new Error('connection lost'));
  render(<DictationButton conversationId="c1" target={target} />);
  await click('Dictate (⌘⇧Space)');
  expect(document.body.textContent).toContain('connection lost');
  expect(dictationStore.state.kind).toBe('error');
});
