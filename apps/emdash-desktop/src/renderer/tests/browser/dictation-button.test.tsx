import { ChatComposer, PromptEditorModel } from '@emdash/ui/react/components';
import '@emdash/ui/style.css';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { ChatAnnotationsStore } from '@core/features/conversations/browser/acp/chat-annotations';
import {
  ChatAnnotationTray,
  ChatSelectionAnnotator,
} from '@core/features/conversations/browser/acp/chat-annotations-ui';
import type { DictationStatus } from '@core/features/dictation/api/contract';
import { MIC_KEY_CODE } from '@core/features/dictation/api/mic-key';
import { SAMPLE_RATE } from '@core/features/dictation/browser/audio';
import { DictationButton } from '@core/features/dictation/browser/dictation-button';
import { dictationStore, LIVE_INTERVAL_MS } from '@core/features/dictation/browser/dictation-store';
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
  setMicKey: vi.fn(),
}));
const status = vi.hoisted(() => ({
  current: undefined as DictationStatus | undefined,
}));
const openModal = vi.hoisted(() => vi.fn());
const startCapture = vi.hoisted(() => vi.fn());
const playMicTone = vi.hoisted(() => vi.fn());

vi.mock('@core/features/dictation/browser/client', () => ({
  getDictationClient: async () => client,
}));
vi.mock('@core/features/dictation/browser/use-dictation-status', () => ({
  useDictationStatus: () => status.current,
}));
vi.mock('@core/manifests/browser/modal-api', () => ({ openModal }));
vi.mock('@core/features/dictation/browser/capture', () => ({ startCapture }));
vi.mock('@core/features/dictation/browser/mic-tones', () => ({ playMicTone }));

const ready: DictationStatus = { helper: 'found', model: { kind: 'ready' } };
let tracks: Array<{ stop: ReturnType<typeof vi.fn> }>;
let getUserMedia: ReturnType<typeof vi.fn>;

type FakeCapture = {
  onSamples: (samples: Float32Array) => void;
  onEnded: () => void;
  stop: ReturnType<typeof vi.fn>;
};
const captures: FakeCapture[] = [];

async function fakeCapture(_stream: unknown, callbacks: Omit<FakeCapture, 'stop'>) {
  const capture = { ...callbacks, stop: vi.fn() };
  captures.push(capture);
  return capture;
}

let container: HTMLDivElement;
let root: Root;
let model: PromptEditorModel;
const target = {
  prompt: () => 'Oura',
  open: (onEnd: () => void) => model.openLiveText(onEnd),
};

/** Seconds of speech arriving at the current microphone. */
function say(seconds = 1) {
  captures.at(-1)!.onSamples(new Float32Array(seconds * SAMPLE_RATE).fill(0.1));
}

const heard = (...texts: string[]) => ({
  success: true,
  data: { segments: texts.map((text, i) => ({ text, end: i + 1 })) },
});
const failed = {
  success: false,
  error: { kind: 'transcribe-failed', message: 'whisper-server answered 500.' },
};

beforeEach(() => {
  status.current = ready;
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
  });
  captures.length = 0;
  startCapture.mockReset().mockImplementation(fakeCapture);
  model = new PromptEditorModel();
  client.transcribe.mockReset().mockResolvedValue(heard(' hello', ' there'));
  client.downloadModel.mockReset().mockResolvedValue({ success: true, data: {} });
  client.check
    .mockReset()
    .mockImplementation(async () => ({ success: true, data: status.current }));
  client.setMicKey.mockReset().mockResolvedValue({ success: true, data: {} });
  openModal.mockReset().mockResolvedValue({ success: true, data: undefined });
  tracks = [{ stop: vi.fn() }];
  getUserMedia = vi.fn(async () => ({ getTracks: () => tracks }));
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia },
  });
  dictationStore.resetForTests();
  playMicTone.mockReset();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  model.dispose();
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
  await pass(0);
}

/** Lets time go by; a live pass runs after each LIVE_INTERVAL_MS. */
async function pass(ms = LIVE_INTERVAL_MS) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function press(key: string) {
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key }));
  });
}

it('shows the words while recording and finishes them on the second click', async () => {
  render(<DictationButton conversationId="c1" target={target} />);
  await click('Dictate (⌘⇧Space)');
  expect(getUserMedia).toHaveBeenCalledOnce();
  expect(button('Stop dictation')).toBeTruthy();
  expect(container.textContent).toContain('0:00');

  client.transcribe.mockResolvedValue(heard(' Look at the office'));
  say();
  await pass();
  expect(model.getText()).toBe('Look at the office');
  client.transcribe.mockResolvedValue(heard(' Look at the archive', ' and'));
  say();
  await pass();
  expect(model.getText()).toBe('Look at the archive and');
  expect(dictationStore.state.kind).toBe('recording');

  client.transcribe.mockResolvedValue(heard(' Look at the archive', ' and the store.'));
  say();
  await click('Stop dictation');
  expect(model.getText()).toBe('Look at the archive and the store. ');
  expect(client.transcribe).toHaveBeenLastCalledWith({
    wavBase64: expect.any(String),
    prompt: 'Oura',
  });
  expect(tracks[0]!.stop).toHaveBeenCalled();
  expect(captures[0]!.stop).toHaveBeenCalled();
  expect(button('Dictate (⌘⇧Space)')).toBeTruthy();
});

it('runs no pass while nothing is said', async () => {
  render(<DictationButton conversationId="c1" target={target} />);
  await click('Dictate (⌘⇧Space)');
  await pass();
  await pass();
  await click('Stop dictation');
  expect(client.transcribe).not.toHaveBeenCalled();
  expect(model.getText()).toBe('');
});

it('counts the elapsed time while recording', async () => {
  render(<DictationButton conversationId="c1" target={target} />);
  await click('Dictate (⌘⇧Space)');
  await pass(3_000);
  expect(container.textContent).toContain('0:03');
});

it('removes the words on Escape, also those still on their way', async () => {
  model.setText('keep this');
  render(<DictationButton conversationId="c1" target={target} />);
  await click('Dictate (⌘⇧Space)');
  say();
  await pass();
  expect(model.getText()).toContain('hello there');
  const late = deferred<ReturnType<typeof heard>>();
  client.transcribe.mockImplementation(() => late.promise);
  say();
  await pass();
  await press('Escape');
  expect(model.getText()).toBe('keep this');
  expect(tracks[0]!.stop).toHaveBeenCalled();
  expect(button('Dictate (⌘⇧Space)')).toBeTruthy();
  late.resolve(heard(' late words'));
  await pass();
  expect(model.getText()).toBe('keep this');
});

it('stops the microphone when the composer is sent, and nothing arrives after that', async () => {
  render(<DictationButton conversationId="c1" target={target} />);
  await click('Dictate (⌘⇧Space)');
  say();
  await pass();
  const late = deferred<ReturnType<typeof heard>>();
  client.transcribe.mockImplementation(() => late.promise);
  say();
  await pass();
  await act(async () => model.clear());
  expect(tracks[0]!.stop).toHaveBeenCalled();
  expect(dictationStore.state.kind).toBe('idle');
  late.resolve(heard(' late words'));
  await pass();
  expect(model.getText()).toBe('');
});

/** The composer and its mic, for tests with real clicks and keys. */
function composer(beside?: React.ReactNode) {
  render(
    <div style={{ padding: 200 }}>
      <ChatComposer
        model={model}
        isWorking={false}
        canSubmit
        onSubmit={() => {}}
        queryMentions={async () => [{ id: 'f1', label: 'audio.ts', kind: 'file' }]}
        configurationControls={<DictationButton conversationId="c1" target={target} />}
      />
      {beside}
    </div>
  );
  return container.querySelector<HTMLElement>('[data-testid="prompt-editor"]')!;
}

async function real(action: () => Promise<void>) {
  await act(action);
  await pass(0);
}

it('leaves the keyboard in the composer when the mic is clicked', async () => {
  const editor = composer();
  await act(async () => editor.focus());
  await real(() => userEvent.click(button('Dictate (⌘⇧Space)')));
  say();
  await real(() => userEvent.click(button('Stop dictation')));
  expect(document.activeElement).toBe(editor);
  await real(() => userEvent.keyboard('you'));
  expect(model.getText()).toBe('hello there you');
});

it('leaves Escape to a popover that is open', async () => {
  const editor = composer();
  await act(async () => editor.focus());
  await real(() => userEvent.click(button('Dictate (⌘⇧Space)')));
  say();
  await pass();
  await real(() => userEvent.click(button('Words to expect')));
  await pass(300);
  const popover = document.querySelector('textarea')!.closest('[role="dialog"]')!;
  expect(popover.hasAttribute('data-open')).toBe(true);
  await real(() => userEvent.keyboard('{Escape}'));
  await pass(300);
  expect(popover.hasAttribute('data-open')).toBe(false);
  expect(model.getText()).toBe('hello there');
  expect(dictationStore.state.kind).toBe('recording');
  await act(async () => editor.focus());
  await real(() => userEvent.keyboard('{Escape}'));
  expect(model.getText()).toBe('');
  expect(dictationStore.state.kind).toBe('idle');
});

it('leaves Escape to the file menu of the composer', async () => {
  const editor = composer();
  await act(async () => editor.focus());
  await real(() => userEvent.click(button('Dictate (⌘⇧Space)')));
  say();
  await pass();
  await real(() => userEvent.keyboard(' @a'));
  await pass(300);
  expect(document.querySelector('[role="listbox"]')).toBeTruthy();
  await real(() => userEvent.keyboard('{Escape}'));
  await pass(300);
  expect(document.querySelector('[role="listbox"]')).toBeNull();
  expect(model.getText()).toContain('hello there @a');
  expect(dictationStore.state.kind).toBe('recording');
});

it('leaves Escape to another field the user is typing in', async () => {
  composer(<input aria-label="other" />);
  await real(() => userEvent.click(button('Dictate (⌘⇧Space)')));
  say();
  await pass();
  await real(() => userEvent.click(document.querySelector('input')!));
  await real(() => userEvent.keyboard('{Escape}'));
  expect(model.getText()).toBe('hello there');
  expect(dictationStore.state.kind).toBe('recording');
});

it('hears a short last word after the user changed the text', async () => {
  const { editor } = model.attach(document.createElement('div'));
  render(<DictationButton conversationId="c1" target={target} />);
  await click('Dictate (⌘⇧Space)');
  say();
  await pass();
  await act(async () => {
    editor.commands.insertContentAt(1, 'O');
    editor.commands.insertContentAt({ from: 2, to: 3 }, 'H');
  });
  client.transcribe.mockResolvedValue(heard(' please'));
  say(0.4);
  await click('Stop dictation');
  expect(model.getText()).toBe('OHello there please ');
});

it('goes on after text the user corrected while recording', async () => {
  const { editor } = model.attach(document.createElement('div'));
  render(<DictationButton conversationId="c1" target={target} />);
  await click('Dictate (⌘⇧Space)');
  client.transcribe.mockResolvedValue(heard(' Hello Ura'));
  say();
  await pass();
  await act(async () => {
    editor.commands.insertContentAt({ from: 7, to: 10 }, 'Oura');
  });
  client.transcribe
    .mockResolvedValueOnce(heard(' Hello Ura and'))
    .mockResolvedValue(heard(' and Emdash'));
  say();
  await click('Stop dictation');
  expect(model.getText()).toBe('Hello Oura and Emdash ');
});

it('finishes the text in the draft when the chat goes away while recording', async () => {
  render(<DictationButton conversationId="c1" target={target} />);
  await click('Dictate (⌘⇧Space)');
  client.transcribe.mockResolvedValue(heard(' hello'));
  say();
  await pass();
  client.transcribe.mockResolvedValue(heard(' hello', ' there'));
  say();
  act(() => root.render(<div />));
  expect(tracks[0]!.stop).toHaveBeenCalled();
  await pass(0);
  expect(model.getText()).toBe('hello there ');
  expect(dictationStore.state.kind).toBe('idle');
});

it('stops the microphone when the chat is closed for good', async () => {
  render(<DictationButton conversationId="c1" target={target} />);
  await click('Dictate (⌘⇧Space)');
  say();
  await act(async () => model.dispose());
  expect(tracks[0]!.stop).toHaveBeenCalled();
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
  await pass(0);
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
  render(<DictationButton conversationId="c1" target={target} />);
  await click('Dictate (⌘⇧Space)');
  say(0.3);
  await click('Stop dictation');
  expect(client.transcribe).not.toHaveBeenCalled();
  expect(model.getText()).toBe('');
});

it('keeps the text and the recording when the last pass fails, and redoes it on Try again', async () => {
  render(<DictationButton conversationId="c1" target={target} />);
  await click('Dictate (⌘⇧Space)');
  client.transcribe.mockResolvedValue(heard(' hello'));
  say();
  await pass();
  client.transcribe.mockResolvedValue(failed);
  say();
  await click('Stop dictation');
  expect(document.body.textContent).toContain('whisper-server answered 500.');
  expect(model.getText()).toBe('hello');
  client.transcribe.mockResolvedValue(heard(' hello', ' there'));
  await click('Try again');
  expect(model.getText()).toBe('hello there ');
  expect(dictationStore.state.kind).toBe('idle');
});

it('stops live updates after a failed one, and the last pass covers it all', async () => {
  render(<DictationButton conversationId="c1" target={target} />);
  await click('Dictate (⌘⇧Space)');
  client.transcribe.mockResolvedValue(failed);
  say();
  await pass();
  say();
  await pass();
  expect(client.transcribe).toHaveBeenCalledOnce();
  expect(dictationStore.state.kind).toBe('recording');
  client.transcribe.mockResolvedValue(heard(' hello', ' there'));
  await click('Stop dictation');
  expect(model.getText()).toBe('hello there ');
});

it('keeps the text when the failed recording is dismissed', async () => {
  render(<DictationButton conversationId="c1" target={target} />);
  await click('Dictate (⌘⇧Space)');
  client.transcribe.mockResolvedValue(heard(' hello'));
  say();
  await pass();
  client.transcribe.mockRejectedValue(new Error('connection lost'));
  say();
  await click('Stop dictation');
  expect(document.body.textContent).toContain('connection lost');
  await act(async () => dictationStore.dismiss());
  expect(model.getText()).toBe('hello ');
});

it('reports a microphone that cannot be read and lets go of it', async () => {
  startCapture.mockRejectedValue(new Error('no audio thread'));
  render(<DictationButton conversationId="c1" target={target} />);
  await click('Dictate (⌘⇧Space)');
  expect(document.body.textContent).toContain('no audio thread');
  expect(tracks[0]!.stop).toHaveBeenCalled();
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
    const toggle = async () => {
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
      await pass(0);
    };
    await act(async () => {
      editor.focus();
    });
    await toggle();
    expect(dictationStore.state.kind).toBe('recording');
    say();
    await toggle();
    expect(client.transcribe).toHaveBeenCalledOnce();
    expect(model.getText()).toBe('hello there ');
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

it('opens the microphone once when the mic is pressed twice while it opens', async () => {
  const media = deferred<{ getTracks: () => typeof tracks }>();
  getUserMedia.mockImplementation(() => media.promise);
  render(<DictationButton conversationId="c1" target={target} />);
  await act(async () => {
    button('Dictate (⌘⇧Space)').click();
    button('Dictate (⌘⇧Space)').click();
  });
  media.resolve({ getTracks: () => tracks });
  await pass(0);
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
  await pass(0);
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
  await pass(0);
  expect(tracks[0]!.stop).toHaveBeenCalled();
  expect(captures).toHaveLength(0);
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

it('tries again in the same draft after leaving and coming back', async () => {
  render(<DictationButton conversationId="c1" target={target} />);
  await click('Dictate (⌘⇧Space)');
  say();
  client.transcribe.mockResolvedValueOnce(failed);
  await click('Stop dictation');
  render(<div />);
  render(<DictationButton conversationId="c1" target={{ ...target }} />);
  await click('Try again');
  expect(model.getText()).toBe('hello there ');
});

it('lets go of a microphone whose chat went away while it was being set up', async () => {
  const setup = deferred<void>();
  startCapture.mockImplementation(async (stream: unknown, callbacks: FakeCapture) => {
    await setup.promise;
    return await fakeCapture(stream, callbacks);
  });
  render(<DictationButton conversationId="c1" target={target} />);
  await click('Dictate (⌘⇧Space)');
  render(<div />);
  setup.resolve();
  await pass(0);
  expect(captures[0]!.stop).toHaveBeenCalled();
  expect(tracks[0]!.stop).toHaveBeenCalled();
  expect(dictationStore.state.kind).toBe('idle');
});

it('finishes what it has when the input device goes away', async () => {
  render(<DictationButton conversationId="c1" target={target} />);
  await click('Dictate (⌘⇧Space)');
  say();
  await act(async () => captures[0]!.onEnded());
  await pass(0);
  expect(client.transcribe).toHaveBeenCalledOnce();
  expect(model.getText()).toBe('hello there ');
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

describe('with the cursor in an annotation', () => {
  let annotations: ChatAnnotationsStore;

  function Transcript() {
    const [root, setRoot] = React.useState<HTMLElement | null>(null);
    return (
      <div ref={setRoot}>
        <p data-chat-scroll>A cache and a queue.</p>
        <ChatAnnotationTray annotations={annotations} canSend onSend={() => annotations.take()} />
        <ChatSelectionAnnotator root={root} exclude={null} annotations={annotations} />
      </div>
    );
  }
  /** The text box of the open card, or of the drafted annotation. */
  const box = () => document.querySelector<HTMLTextAreaElement>('textarea[aria-label*="omment"]');
  const held = () => box()!.value;
  const press = (name: string) =>
    real(() => userEvent.click(page.getByRole('button', { name, exact: true })));

  async function dictateInto(typed = '') {
    annotations = new ChatAnnotationsStore();
    composer(<Transcript />);
    window.getSelection()!.selectAllChildren(document.querySelector('[data-chat-scroll]')!);
    await act(async () => void document.dispatchEvent(new MouseEvent('mouseup')));
    await pass(0);
    await press('Comment');
    if (typed) await real(() => userEvent.keyboard(typed));
    await real(() => userEvent.click(button('Dictate (⌘⇧Space)')));
  }

  it('puts the words there, corrects them in place and leaves the composer alone', async () => {
    await dictateInto('See');
    client.transcribe.mockResolvedValue(heard(' look at the office'));
    say();
    await pass();
    expect(held()).toBe('See look at the office');
    client.transcribe.mockResolvedValue(heard(' look at the archive', ' first.'));
    say();
    await real(() => userEvent.click(button('Stop dictation')));
    expect(held()).toBe('See look at the archive first. ');
    expect(model.getText()).toBe('');
    expect(document.activeElement).toBe(box());
    await real(() => userEvent.keyboard('Thanks'));
    expect(held()).toBe('See look at the archive first. Thanks');
  });

  it('starts at the cursor, and replaces what is selected', async () => {
    await dictateInto('fix the bug');
    await click('Stop dictation');
    box()!.setSelectionRange(4, 7);
    await click('Dictate (⌘⇧Space)');
    client.transcribe.mockResolvedValue(heard(' that'));
    say();
    await pass();
    expect(held()).toBe('fix that bug');
    expect([box()!.selectionStart, box()!.selectionEnd]).toEqual([8, 8]);
  });

  it('goes on after words the user changed, and around typing before them', async () => {
    await dictateInto('A');
    say();
    await pass();
    expect(held()).toBe('A hello there');
    box()!.setSelectionRange(0, 0);
    await real(() => userEvent.keyboard('Oh '));
    client.transcribe.mockResolvedValue(heard(' hello', ' where'));
    say();
    await pass();
    expect(held()).toBe('Oh A hello where');
    expect(box()!.selectionStart).toBe(3);
    box()!.setSelectionRange(16, 16);
    await real(() => userEvent.keyboard('?'));
    client.transcribe.mockResolvedValue(heard(' Here.'));
    say();
    await pass();
    say();
    await real(() => userEvent.click(button('Stop dictation')));
    expect(held()).toBe('Oh A hello where? Here. ');
  });

  it('keeps a word whole that the user is typing while new words arrive', async () => {
    await dictateInto();
    await real(() => userEvent.keyboard('wo'));
    say();
    await pass();
    await real(() => userEvent.keyboard('rd'));
    expect(held()).toBe('word hello there');
  });

  it('takes the words out on Escape and keeps the card', async () => {
    await dictateInto('keep this');
    say();
    await pass();
    await real(() => userEvent.keyboard('{Escape}'));
    expect(held()).toBe('keep this');
    expect(dictationStore.state.kind).toBe('idle');
    await real(() => userEvent.keyboard('{Escape}'));
    expect(box()).toBeNull();
  });

  it('stops the microphone when the comment is added, and goes on in the draft', async () => {
    await dictateInto();
    say();
    await pass();
    await press('Add');
    expect(annotations.annotations[0]!.comment).toBe('hello there');
    expect(tracks[0]!.stop).toHaveBeenCalled();
    expect(dictationStore.state.kind).toBe('idle');

    await act(async () => box()!.focus());
    box()!.setSelectionRange(11, 11);
    await click('Dictate (⌘⇧Space)');
    client.transcribe.mockResolvedValue(heard(' and more'));
    say();
    await pass();
    expect(annotations.annotations[0]!.comment).toBe('hello there and more');
    await press('Send');
    expect(dictationStore.state.kind).toBe('idle');
    expect(model.getText()).toBe('');
  });
});

describe('the tones', () => {
  const tones = () => playMicTone.mock.calls.map(([kind]) => kind);

  it('sounds when the mic is listening, and again once it has let go', async () => {
    render(<DictationButton conversationId="c1" target={target} />);
    playMicTone.mockImplementation((kind) => {
      // The tone must not end up in the recording's own last words.
      expect(tracks[0]!.stop).toHaveBeenCalledTimes(kind === 'on' ? 0 : 1);
      expect(captures).toHaveLength(1);
    });
    await click('Dictate (⌘⇧Space)');
    expect(tones()).toEqual(['on']);
    say();
    await click('Stop dictation');
    expect(tones()).toEqual(['on', 'off']);
    expect(dictationStore.state.kind).toBe('idle');
  });

  it('sounds when Escape or a lost input device ends the recording', async () => {
    render(<DictationButton conversationId="c1" target={target} />);
    await click('Dictate (⌘⇧Space)');
    act(() => dictationStore.cancel());
    expect(tones()).toEqual(['on', 'off']);
    await click('Dictate (⌘⇧Space)');
    await act(async () => captures.at(-1)!.onEnded());
    expect(tones()).toEqual(['on', 'off', 'on', 'off']);
  });

  it('stays silent when the mic never started', async () => {
    getUserMedia.mockRejectedValue(new DOMException('denied', 'NotAllowedError'));
    render(<DictationButton conversationId="c1" target={target} />);
    await click('Dictate (⌘⇧Space)');
    expect(dictationStore.state.kind).toBe('error');
    act(() => dictationStore.cancel());
    expect(tones()).toEqual([]);
  });
});

describe('the mic key', () => {
  async function pressMicKey(init: KeyboardEventInit = {}) {
    const event = new KeyboardEvent('keydown', {
      code: MIC_KEY_CODE,
      bubbles: true,
      cancelable: true,
      ...init,
    });
    await act(async () => {
      (document.activeElement ?? document.body).dispatchEvent(event);
    });
    await pass(0);
    return event;
  }

  /** Two chats side by side, each with a composer the mic belongs to. */
  function renderChats(hidden: { c1?: boolean; c2?: boolean } = {}) {
    const chat = (id: 'c1' | 'c2') => (
      <div key={id} style={{ display: hidden[id] ? 'none' : undefined }}>
        <div data-testid="prompt-editor" tabIndex={0} id={id} style={{ height: 20 }} />
        <DictationButton conversationId={id} target={target} />
      </div>
    );
    render(
      <>
        {chat('c1')}
        {chat('c2')}
        <input id="elsewhere" />
        <div className="xterm">
          <textarea id="terminal" />
        </div>
      </>
    );
  }
  const focus = (id: string) => act(() => document.getElementById(id)!.focus());
  const recordingIn = () =>
    dictationStore.state.kind === 'recording' ? dictationStore.state.conversationId : null;

  it('starts and stops the recording, and is not typed', async () => {
    renderChats();
    focus('c1');
    const event = await pressMicKey();
    expect(event.defaultPrevented).toBe(true);
    expect(recordingIn()).toBe('c1');
    await pressMicKey({ repeat: true });
    expect(recordingIn()).toBe('c1');
    await pressMicKey();
    expect(dictationStore.state.kind).toBe('idle');
  });

  it('works from outside the composer, in the chat last used', async () => {
    renderChats();
    focus('c2');
    focus('c1');
    focus('elsewhere');
    await pressMicKey();
    expect(recordingIn()).toBe('c1');
  });

  it('stops the running recording wherever the focus is', async () => {
    renderChats();
    focus('c1');
    await pressMicKey();
    focus('c2');
    await pressMicKey();
    expect(dictationStore.state.kind).toBe('idle');
  });

  it('skips a chat that is not on screen, and one behind a dialog', async () => {
    renderChats();
    focus('c1');
    renderChats({ c1: true });
    await pressMicKey();
    expect(recordingIn()).toBe('c2');
    await pressMicKey();
    container.inert = true;
    await pressMicKey();
    expect(dictationStore.state.kind).toBe('idle');
  });

  /** What the main process was told last: whether Emdash wants the key. */
  const takes = () => client.setMicKey.mock.lastCall?.[0];

  it('is left to macOS in a terminal, and taken again back in the chat', async () => {
    renderChats();
    await pass(0);
    expect(takes()).toEqual({ usable: true });
    focus('terminal');
    await pass(0);
    expect(takes()).toEqual({ usable: false });
    await pressMicKey();
    expect(dictationStore.state.kind).toBe('idle');
    focus('c1');
    await pass(0);
    expect(takes()).toEqual({ usable: true });
    focus('c2');
    await pass(0);
    expect(client.setMicKey).toHaveBeenCalledTimes(3);
  });

  it('is left to macOS when the chat is in a hidden tab or gone', async () => {
    renderChats();
    await pass(0);
    container.inert = true;
    await act(async () => {});
    await pass(0);
    expect(takes()).toEqual({ usable: false });
    container.inert = false;
    await act(async () => {});
    await pass(0);
    expect(takes()).toEqual({ usable: true });
    render(<div />);
    await pass(0);
    expect(takes()).toEqual({ usable: false });
  });

  it('stops a recording that was started with the mouse from a terminal', async () => {
    renderChats();
    focus('terminal');
    await pass(0);
    await click('Dictate (⌘⇧Space)');
    expect(recordingIn()).toBe('c1');
    expect(takes()).toEqual({ usable: true });
    await pressMicKey();
    expect(dictationStore.state.kind).toBe('idle');
    await pass(0);
    expect(takes()).toEqual({ usable: false });
  });
});
