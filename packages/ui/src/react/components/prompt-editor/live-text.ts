import type { Editor } from '@tiptap/core';
import { Slice } from '@tiptap/pm/model';
import { TextSelection, type Transaction } from '@tiptap/pm/state';

/** Text that arrives bit by bit, such as dictation, and is corrected in place. */
export interface LiveText {
  /**
   * Shows `text` instead of what the last call showed. False when the user has changed that
   * text since: it is theirs now, nothing was shown, and the next call goes on after it.
   */
  set(text: string): boolean;
  /** Keeps the text, with a space after it, as one undo step. */
  finish(): void;
  /** Takes the text out and brings back the selection it replaced. */
  discard(): void;
}

export class LiveTextRange implements LiveText {
  private from: number;
  private to: number;
  /** The selection the live text replaces. */
  private original: Slice;
  private shown = '';
  /** The selection has been replaced. */
  private placed = false;
  private taken = false;
  private applying = false;
  private open = true;

  constructor(
    private readonly editor: Editor,
    private readonly onEnd: () => void
  ) {
    const { doc, selection } = editor.state;
    this.from = selection.from;
    this.to = selection.to;
    this.original = doc.slice(this.from, this.to);
    editor.on('transaction', this.follow);
  }

  set(text: string): boolean {
    if (!this.open) return true;
    if (this.taken) {
      this.taken = false;
      return false;
    }
    const next = text && this.lead() + text;
    if (next === this.shown) return true;
    // Only what differs is replaced, so a caret in the settled part stays where it is.
    let same = 0;
    while (same < next.length && next[same] === this.shown[same]) same++;
    const { tr, selection } = this.editor.state;
    const start = this.from + same;
    if (same < next.length) tr.insertText(next.slice(same), start, this.to);
    else tr.delete(start, this.to);
    if (selection.head === this.to) tr.scrollIntoView();
    this.apply(tr.setMeta('addToHistory', false));
    this.placed = true;
    this.shown = next;
    this.to = this.from + next.length;
    return true;
  }

  finish(): void {
    if (!this.close() || !this.placed) return;
    const { selection } = this.editor.state;
    const { from, to, shown } = this;
    // Undo must lead back to before the dictation, so it is taken out and put in as one step.
    this.restore();
    if (!shown) return;
    const tr = this.editor.state.tr.insertText(`${shown} `, from, from + this.original.size);
    if (selection instanceof TextSelection) {
      const after = (position: number) => (position < to ? position : position + 1);
      tr.setSelection(TextSelection.create(tr.doc, after(selection.anchor), after(selection.head)));
    }
    if (selection.head === to) tr.scrollIntoView();
    this.apply(tr);
  }

  discard(): void {
    if (this.close() && this.placed) this.restore();
  }

  /** The model replaced or dropped the whole content: the text is gone or no longer live. */
  end(): void {
    if (this.close()) this.onEnd();
  }

  private close(): boolean {
    const wasOpen = this.open;
    this.open = false;
    this.editor.off('transaction', this.follow);
    return wasOpen;
  }

  private restore(): void {
    const { tr } = this.editor.state;
    this.apply(tr.replace(this.from, this.to, this.original).setMeta('addToHistory', false));
  }

  private lead(): string {
    if (this.shown) return this.shown.startsWith(' ') ? ' ' : '';
    const $from = this.editor.state.doc.resolve(this.from);
    const before = $from.parent.textBetween(0, $from.parentOffset, '\n', (node) =>
      node.type.name === 'hardBreak' ? '\n' : '@'
    );
    return /\S$/.test(before) ? ' ' : '';
  }

  private apply(tr: Transaction): void {
    this.applying = true;
    try {
      this.editor.view.dispatch(tr);
    } finally {
      this.applying = false;
    }
  }

  /** Keeps the range in place through the user's edits, and notices those inside it. */
  private readonly follow = (event: {
    transaction: Transaction;
    appendedTransactions: Transaction[];
  }): void => {
    if (this.applying) return;
    for (const { mapping } of [event.transaction, ...event.appendedTransactions]) {
      for (const map of mapping.maps) {
        let touched = false;
        map.forEach((start, end) => {
          if (end > this.from && start <= this.to) touched = true;
        });
        if (touched) {
          // What is there now is the user's. New text goes after it.
          this.taken ||= this.shown !== '';
          this.shown = '';
          this.placed = false;
          this.original = Slice.empty;
          this.from = this.to = map.map(this.to, 1);
        } else {
          this.from = map.map(this.from, 1);
          this.to = Math.max(this.from, map.map(this.to, -1));
        }
      }
    }
  };
}
