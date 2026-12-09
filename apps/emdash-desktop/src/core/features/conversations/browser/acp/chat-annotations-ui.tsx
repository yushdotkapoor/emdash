import { Button, Textarea } from '@emdash/ui/react/primitives';
import { MessageSquarePlus, X } from 'lucide-react';
import { observer } from 'mobx-react-lite';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  normalizeQuote,
  type AnnotationAuthor,
  type ChatAnnotationsStore,
} from './chat-annotations';

type Picked = { quote: string; author: AnnotationAuthor; x: number; y: number };

const CARD_WIDTH = 320;

/** The selection inside the transcript, or null when there is none worth a comment. */
function pickSelection(root: HTMLElement, exclude: HTMLElement | null): Picked | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  const container = range.commonAncestorContainer;
  const element = container instanceof Element ? container : container.parentElement;
  if (!element || !root.contains(element)) return null;
  // Only what was said: not the composer, the annotation list, or other controls around it.
  if (!element.closest('[data-chat-scroll]')) return null;
  if (exclude?.contains(element)) return null;
  if (element.closest('textarea, input, [contenteditable="true"]')) return null;
  const quote = normalizeQuote(selection.toString());
  if (quote === '') return null;
  const rects = range.getClientRects();
  const last = rects[rects.length - 1] ?? range.getBoundingClientRect();
  const start = range.startContainer;
  const startElement = start instanceof Element ? start : start.parentElement;
  return {
    quote,
    author: startElement?.closest('[data-user-card]') ? 'user' : 'agent',
    x: last.right,
    y: last.bottom,
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

/**
 * Lets the user comment on any passage of the chat. Selecting text in the transcript shows
 * a "Comment" button at the end of the selection; it opens a small card to write the
 * comment in, and the annotation joins the conversation's draft list above the composer.
 */
export function ChatSelectionAnnotator({
  root,
  exclude,
  annotations,
}: {
  root: HTMLElement | null;
  /** The composer's slot: text selected in there is not part of the conversation. */
  exclude: HTMLElement | null;
  annotations: ChatAnnotationsStore;
}) {
  const [picked, setPicked] = useState<Picked | null>(null);
  const [editing, setEditing] = useState(false);
  const [comment, setComment] = useState('');
  const editingRef = useRef(false);
  editingRef.current = editing;

  useEffect(() => {
    if (!root) return;
    const read = () => {
      // Writing the comment moves the focus, which collapses the selection: keep the card.
      if (editingRef.current) return;
      setPicked(pickSelection(root, exclude));
    };
    // After the event, so the selection has settled.
    const later = () => window.setTimeout(read, 0);
    const onSelectionChange = () => {
      if (editingRef.current) return;
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed) setPicked(null);
    };
    // A live chat scrolls on its own as the agent writes, so a scroll must not dismiss the
    // button: it follows the selection instead, and goes only when the selection does.
    let frame = 0;
    const onScroll = () => {
      if (editingRef.current || frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        read();
      });
    };
    document.addEventListener('mouseup', later);
    document.addEventListener('keyup', later);
    document.addEventListener('selectionchange', onSelectionChange);
    root.addEventListener('scroll', onScroll, true);
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      document.removeEventListener('mouseup', later);
      document.removeEventListener('keyup', later);
      document.removeEventListener('selectionchange', onSelectionChange);
      root.removeEventListener('scroll', onScroll, true);
    };
  }, [root, exclude]);

  const close = () => {
    setEditing(false);
    setPicked(null);
    setComment('');
  };

  const add = () => {
    if (!picked) return;
    annotations.add(picked.quote, picked.author, comment.trim());
    window.getSelection()?.removeAllRanges();
    close();
  };

  if (!picked) return null;

  if (!editing) {
    return createPortal(
      <div
        data-chat-annotate
        className="fixed z-50"
        style={{
          left: clamp(picked.x + 6, 8, window.innerWidth - 120),
          top: clamp(picked.y + 6, 8, window.innerHeight - 40),
        }}
      >
        <Button
          variant="secondary"
          size="sm"
          className="shadow-md"
          // Keeps the selection while the button is pressed.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => setEditing(true)}
        >
          <MessageSquarePlus aria-hidden className="size-3.5" />
          Comment
        </Button>
      </div>,
      document.body
    );
  }

  return createPortal(
    <div
      data-chat-annotate
      role="dialog"
      aria-label="Comment on the selected text"
      className="fixed z-50 flex flex-col gap-2 rounded-lg border border-border bg-background p-2 shadow-lg"
      style={{
        width: CARD_WIDTH,
        left: clamp(picked.x - CARD_WIDTH / 2, 8, window.innerWidth - CARD_WIDTH - 8),
        top: clamp(picked.y + 6, 8, window.innerHeight - 190),
      }}
    >
      <p className="line-clamp-3 border-l-2 border-border pl-2 text-xs text-foreground-muted">
        {picked.quote}
      </p>
      <Textarea
        autoFocus
        size="sm"
        rows={3}
        aria-label="Your comment"
        placeholder="Your comment (Enter to add)"
        value={comment}
        onChange={(event) => setComment(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            close();
          } else if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            add();
          }
        }}
      />
      <div className="flex justify-end gap-1.5">
        <Button variant="ghost" size="sm" onClick={close}>
          Cancel
        </Button>
        <Button variant="primary" size="sm" onClick={add}>
          Add
        </Button>
      </div>
    </div>,
    document.body
  );
}

/**
 * The drafted annotations of a conversation, above its composer: each one's quote with its
 * comment, which can be edited or removed, and one button that sends them all, together
 * with whatever is typed in the composer.
 */
export const ChatAnnotationTray = observer(function ChatAnnotationTray({
  annotations,
  canSend,
  onSend,
}: {
  annotations: ChatAnnotationsStore;
  canSend: boolean;
  onSend: () => void;
}) {
  if (annotations.count === 0) return null;
  return (
    <section
      aria-label="Annotations"
      data-chat-annotations
      className="mx-3 mb-1.5 flex flex-col gap-1.5 rounded-lg border border-border bg-background p-2"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-foreground-muted">
          {annotations.count === 1 ? '1 annotation' : `${annotations.count} annotations`}
        </span>
        <div className="flex items-center gap-1.5">
          <Button variant="ghost" size="sm" onClick={() => annotations.clear()}>
            Discard
          </Button>
          <Button variant="primary" size="sm" disabled={!canSend} onClick={onSend}>
            Send
          </Button>
        </div>
      </div>
      <ul className="flex max-h-56 flex-col gap-2 overflow-y-auto">
        {annotations.annotations.map((annotation) => (
          <li key={annotation.id} className="flex items-start gap-2">
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <p
                className="line-clamp-2 border-l-2 border-border pl-2 text-xs text-foreground-muted"
                title={annotation.quote}
              >
                <span className="font-medium">
                  {annotation.author === 'user' ? 'You' : 'Agent'}:{' '}
                </span>
                {annotation.quote}
              </p>
              <Textarea
                size="sm"
                rows={1}
                className="min-h-0 resize-none"
                aria-label="Comment"
                placeholder="Add a comment"
                value={annotation.comment}
                onChange={(event) => annotations.setComment(annotation.id, event.target.value)}
              />
            </div>
            <button
              type="button"
              aria-label="Remove annotation"
              className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-sm text-foreground-passive hover:bg-background-quaternary hover:text-foreground"
              onClick={() => annotations.remove(annotation.id)}
            >
              <X aria-hidden className="size-3.5" />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
});
