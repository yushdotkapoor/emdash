import type { LiveText } from '@emdash/ui/react/components';

/** Where the user comments on a passage: the card at the selection, and the drafted annotations. */
const COMMENT_BOX = '[data-chat-annotate] textarea, [data-chat-annotations] textarea';
// Both as in the composer's live text.
const TYPING_MS = 1_500;
const NEEDS_NO_SPACE = /^(?:$|[\s.,;:!?…)\]}'"’”])/;

/** The annotation's text box that has the cursor. */
export function focusedCommentBox(): HTMLTextAreaElement | undefined {
  const focused = document.activeElement;
  return focused instanceof HTMLTextAreaElement && focused.matches(COMMENT_BOX)
    ? focused
    : undefined;
}

/** What the composer's live text does, in a plain text box: see `LiveText`. */
export class CommentBoxLiveText implements LiveText {
  private value: string;
  private from: number;
  private to: number;
  /** The selection the live text replaces. */
  private original: string;
  private shown = '';
  private taken = false;
  /** The caret waits before the text, because the user is typing there. */
  private held = false;
  private editedAt = 0;
  private applying = false;
  private open = true;
  private readonly removal = new MutationObserver(() => {
    if (!this.box.isConnected && this.close()) this.onEnd();
  });

  constructor(
    private readonly box: HTMLTextAreaElement,
    /** Runs when the box goes away, such as when its comment is added. */
    private readonly onEnd: () => void
  ) {
    this.value = box.value;
    this.from = box.selectionStart;
    this.to = box.selectionEnd;
    this.original = this.value.slice(this.from, this.to);
    box.dataset.dictating = '';
    box.addEventListener('input', this.follow);
    this.removal.observe(document.body, { childList: true, subtree: true });
  }

  set(text: string): boolean {
    if (!this.open) return true;
    if (this.taken) {
      this.taken = false;
      return false;
    }
    const before = /\S$/.test(this.value.slice(0, this.from)) ? ' ' : '';
    const after = NEEDS_NO_SPACE.test(this.value.slice(this.to)) ? '' : ' ';
    const next = text && before + text + after;
    if (next !== this.shown) this.replace(next);
    this.shown = next;
    return true;
  }

  finish(): void {
    if (!this.close()) return;
    if (!this.shown) this.replace(this.original);
    else if (this.to === this.value.length) this.replace(`${this.shown} `);
  }

  discard(): void {
    if (this.close()) this.replace(this.original);
  }

  private close(): boolean {
    const wasOpen = this.open;
    this.open = false;
    this.removal.disconnect();
    this.box.removeEventListener('input', this.follow);
    delete this.box.dataset.dictating;
    return wasOpen;
  }

  private replace(text: string): void {
    const { box, from, to } = this;
    if (this.value.slice(from, to) === text) return;
    const { selectionStart, selectionEnd } = box;
    const end = from + text.length;
    const along =
      (selectionEnd === to && (selectionStart === to || selectionStart === from)) ||
      (this.held && selectionStart === from && selectionEnd === from);
    this.held = along && Date.now() - this.editedAt < TYPING_MS;
    const moved = (at: number) => (at <= from ? at : at >= to ? at + end - to : Math.min(at, end));
    box.setRangeText(text, from, to);
    if (along) box.setSelectionRange(this.held ? from : end, this.held ? from : end);
    else box.setSelectionRange(moved(selectionStart), moved(selectionEnd));
    this.to = end;
    this.value = box.value;
    this.applying = true;
    try {
      // React keeps the comment, and learns of it as it does of a key press.
      box.dispatchEvent(new Event('input', { bubbles: true }));
    } finally {
      this.applying = false;
    }
  }

  /** Keeps the range in place through the user's edits, and notices those inside it. */
  private readonly follow = (): void => {
    if (this.applying) return;
    const before = this.value;
    const now = this.box.value;
    this.value = now;
    let start = 0;
    while (start < before.length && start < now.length && before[start] === now[start]) start++;
    let end = before.length;
    const moved = now.length - before.length;
    while (end > start && end + moved > start && before[end - 1] === now[end + moved - 1]) end--;
    this.editedAt = Date.now();
    if (end <= this.from) {
      this.from += moved;
      this.to += moved;
    } else if (start <= this.to) {
      // What is there now is the user's. New text goes after it.
      this.taken ||= this.shown !== '';
      this.shown = this.original = '';
      this.from = this.to = Math.max(this.to, end) + moved;
    }
  };
}
