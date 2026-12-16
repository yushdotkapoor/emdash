import { MIC_KEY_CODE } from '../api/mic-key';
import { dictationStore } from './dictation-store';

type Mic = { conversationId: string; composer: HTMLElement; toggle: () => void };

/** The mics on the page, the chat used last at the end. */
const mics = new Set<Mic>();

function reachable({ composer }: Mic): boolean {
  // A dialog makes everything behind it inert or hidden from assistive technology.
  return (
    composer.checkVisibility({ visibilityProperty: true }) &&
    !composer.closest('[inert], [aria-hidden="true"]')
  );
}

/** The mic of the running recording, or else of the chat on screen that was used last. */
function pick(): Mic | undefined {
  const state = dictationStore.state;
  const newestFirst = [...mics].reverse();
  return state.kind === 'recording'
    ? newestFirst.find((mic) => mic.conversationId === state.conversationId)
    : newestFirst.find(reachable);
}

function onKeyDown(event: KeyboardEvent): void {
  if (event.code !== MIC_KEY_CODE) return;
  event.preventDefault();
  event.stopPropagation();
  if (!event.repeat) pick()?.toggle();
}

/** Lets the mic key toggle this chat's dictation, wherever the focus is in the window. */
export function registerMic(mic: Mic): () => void {
  const used = () => {
    mics.delete(mic);
    mics.add(mic);
  };
  if (mics.size === 0) window.addEventListener('keydown', onKeyDown, true);
  mics.add(mic);
  mic.composer.addEventListener('focusin', used);
  return () => {
    mic.composer.removeEventListener('focusin', used);
    mics.delete(mic);
    if (mics.size === 0) window.removeEventListener('keydown', onKeyDown, true);
  };
}
