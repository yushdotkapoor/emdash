import type { Editor } from '@tiptap/core';
import { closeHistory } from '@tiptap/pm/history';
import { Slice, type Node } from '@tiptap/pm/model';
import { Selection, TextSelection, type Transaction } from '@tiptap/pm/state';

/** For this long after an edit the user is still typing, and new words leave their caret alone. */
const TYPING_MS = 1_500;
/** What can follow a word without a space: nothing, a space or a closing mark. */
const NEEDS_NO_SPACE = /^(?:$|[\s.,;:!?…)\]}'"’”])/;

const leafText = (node: Node) => (node.type.name === 'hardBreak' ? '\n' : '@');

/** Text that arrives bit by bit, such as dictation, and is corrected in place. */
export interface LiveText {
  /**
   * Shows `text` instead of what the last call showed. False when the user has changed that
   * text since: it is theirs now, nothing was shown, and the next call goes on after it.
   */
  set(text: string): boolean;
  /** Keeps the text, ready for the next word. One undo takes it out if nothing else was edited. */
  finish(): void;
  /** Takes the text out and brings back the selection it replaced. Undo brings the text back. */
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
  /** The caret waits before the text, because the user is typing there. */
  private held = false;
  private editedAt = 0;
  /** The last undo step is this text's, so the next change belongs to it. */
  private ownsUndoStep = false;
  private applying = false;
  private open = true;

  constructor(
    private readonly editor: Editor,
    private readonly onEnd: () => void
  ) {
    const { doc, selection } = editor.state;
    // Select all starts outside the first paragraph, where no text can go.
    const { from, to } = TextSelection.between(selection.$from, selection.$to);
    this.from = from;
    this.to = to;
    this.original = doc.slice(from, to);
    editor.on('transaction', this.follow);
  }

  set(text: string): boolean {
    if (!this.open) return true;
    if (this.taken) {
      this.taken = false;
      return false;
    }
    const next = text && this.lead() + text + this.trail();
    if (next === this.shown) return true;
    // Only what differs is replaced, so a caret in the settled part stays where it is.
    let same = 0;
    while (same < next.length && next[same] === this.shown[same]) same++;
    const { tr, selection } = this.editor.state;
    const start = this.from + same;
    if (same < next.length) tr.insertText(next.slice(same), start, this.to);
    else tr.delete(start, this.to);
    const end = this.from + next.length;
    if (
      selection.empty &&
      selection.head === this.from &&
      (this.held || (!this.shown && !this.original.size))
    ) {
      this.held = Date.now() - this.editedAt < TYPING_MS;
      tr.setSelection(TextSelection.create(tr.doc, this.held ? this.from : end));
    } else if (
      !this.placed &&
      this.original.size > 0 &&
      selection.from <= this.from &&
      selection.to >= this.to
    ) {
      tr.setSelection(TextSelection.create(tr.doc, end));
    }
    if (tr.selection.head === end) tr.scrollIntoView();
    this.apply(tr, !this.ownsUndoStep);
    this.ownsUndoStep = true;
    this.placed = true;
    this.shown = next;
    this.to = end;
    return true;
  }

  finish(): void {
    if (!this.close() || !this.placed) return;
    if (!this.shown) return this.restore(false);
    const { tr, selection } = this.editor.state;
    const $to = tr.doc.resolve(this.to);
    if ($to.parentOffset === $to.parent.content.size) tr.insertText(' ', this.to);
    const end = tr.mapping.map(this.to);
    if (this.held && selection.empty && selection.head === this.from) {
      tr.setSelection(TextSelection.create(tr.doc, end));
    }
    if (tr.selection.head === end) tr.scrollIntoView();
    this.apply(tr, false);
  }

  discard(): void {
    if (this.close() && this.placed) this.restore(true);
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

  private restore(asUndoStep: boolean): void {
    const { tr } = this.editor.state;
    this.apply(tr.replace(this.from, this.to, this.original), asUndoStep);
  }

  private lead(): string {
    if (this.shown) return this.shown.startsWith(' ') ? ' ' : '';
    const $from = this.editor.state.doc.resolve(this.from);
    const before = $from.parent.textBetween(0, $from.parentOffset, '\n', leafText);
    return /\S$/.test(before) ? ' ' : '';
  }

  private trail(): string {
    const { parent, parentOffset } = this.editor.state.doc.resolve(this.to);
    const after = parent.textBetween(parentOffset, parent.content.size, '\n', leafText);
    return NEEDS_NO_SPACE.test(after) ? '' : ' ';
  }

  private apply(tr: Transaction, asUndoStep: boolean): void {
    if (asUndoStep) closeHistory(tr);
    // This is how the history plugin knows a change that belongs to the step before it.
    else tr.setMeta('appendedTransaction', tr);
    // Long ago, so what the user types next is an undo step of its own.
    tr.setTime(1);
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
    const transactions = [event.transaction, ...event.appendedTransactions];
    if (transactions.some((transaction) => transaction.docChanged)) {
      this.editedAt = Date.now();
      this.ownsUndoStep = false;
    } else if (event.transaction.selectionSet) {
      this.held = false;
    }
    let handedOver = false;
    for (const { mapping } of transactions) {
      for (const map of mapping.maps) {
        let touched = false;
        map.forEach((start, end) => {
          if (end > this.from && start <= this.to) touched = true;
        });
        if (touched) {
          // What is there now is the user's. New text goes after it.
          handedOver = true;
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
    if (handedOver) {
      // An edit of everything leaves the position after the paragraph, where no text can go.
      const $position = this.editor.state.doc.resolve(this.to);
      this.from = this.to = Selection.near($position, -1).from;
    }
  };
}
