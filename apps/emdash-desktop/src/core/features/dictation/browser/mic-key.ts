import { MIC_KEY_CODE } from '../api/mic-key';
import { getDictationClient } from './client';
import { dictationStore } from './dictation-store';

type Mic = { conversationId: string; composer: HTMLElement; toggle: () => void };

/** The mics on the page, the chat used last at the end. */
const mics = new Set<Mic>();

function reachable({ composer }: Mic): boolean {
  // A hidden tab is inert; a dialog makes everything behind it inert or aria-hidden.
  return (
    composer.checkVisibility({ visibilityProperty: true }) &&
    !composer.closest('[inert], [aria-hidden="true"]')
  );
}

/**
 * The mic of the running recording, or else of the chat on screen that was used last. None in a
 * terminal: macOS dictation types there.
 */
function pick(): Mic | undefined {
  const state = dictationStore.state;
  const newestFirst = [...mics].reverse();
  if (state.kind === 'recording') {
    return newestFirst.find((mic) => mic.conversationId === state.conversationId);
  }
  if (document.activeElement?.closest('.xterm')) return undefined;
  return newestFirst.find(reachable);
}

/** What the main process was told last. */
let usable = false;
let syncing: ReturnType<typeof setTimeout> | undefined;

/** Takes the key from macOS while a press would reach a chat, and gives it back otherwise. */
export function syncMicKey(): void {
  // Focus passes through the body on its way to the next element; look once it has arrived.
  clearTimeout(syncing);
  syncing = setTimeout(() => {
    const next = pick() !== undefined;
    if (next === usable) return;
    usable = next;
    void tellMain(next);
  }, 0);
}

async function tellMain(next: boolean): Promise<void> {
  try {
    await (await getDictationClient()).setMicKey({ usable: next });
  } catch {
    // Not told, so tell it again on the next change.
    if (usable === next) usable = !next;
  }
}

/** Tabs and dialogs hide a chat with these attributes, without any event. */
let hiding: MutationObserver | undefined;

function listen(): void {
  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('focusin', syncMicKey);
  window.addEventListener('focusout', syncMicKey);
  hiding = new MutationObserver(syncMicKey);
  hiding.observe(document.body, { subtree: true, attributeFilter: ['inert', 'aria-hidden'] });
}

function unlisten(): void {
  window.removeEventListener('keydown', onKeyDown, true);
  window.removeEventListener('focusin', syncMicKey);
  window.removeEventListener('focusout', syncMicKey);
  hiding?.disconnect();
}

function onKeyDown(event: KeyboardEvent): void {
  if (event.code !== MIC_KEY_CODE) return;
  event.preventDefault();
  event.stopPropagation();
  if (!event.repeat) pick()?.toggle();
}

/** Lets the mic key toggle this chat's dictation from anywhere in the window but a terminal. */
export function registerMic(mic: Mic): () => void {
  const used = () => {
    mics.delete(mic);
    mics.add(mic);
  };
  if (mics.size === 0) listen();
  mics.add(mic);
  syncMicKey();
  mic.composer.addEventListener('focusin', used);
  return () => {
    mic.composer.removeEventListener('focusin', used);
    mics.delete(mic);
    if (mics.size === 0) unlisten();
    syncMicKey();
  };
}
