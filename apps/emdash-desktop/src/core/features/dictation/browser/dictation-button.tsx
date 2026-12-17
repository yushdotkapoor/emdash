import { Button, Popover } from '@emdash/ui/react/primitives';
import { ListPlus, Loader2, Mic, Square } from 'lucide-react';
import { observer } from 'mobx-react-lite';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { enabled, type ViewScopeImpl } from '@core/primitives/view-scopes/api';
import { useViewScope } from '@core/primitives/view-scopes/react/use-view-scope';
import { dictationScope } from '../contributions/scopes';
import { CommentBoxLiveText, focusedCommentBox } from './comment-box';
import { dictationStore, type DictationTarget } from './dictation-store';
import { registerMic, syncMicKey } from './mic-key';
import { useDictationStatus } from './use-dictation-status';

const SHORTCUT =
  typeof navigator !== 'undefined' && navigator.userAgent.includes('Mac')
    ? '⌘⇧Space'
    : 'Ctrl+Shift+Space';

const OPEN_POPUP = ['dialog', 'alertdialog', 'menu', 'listbox']
  .flatMap((role) => [`[data-open][role="${role}"]`, `[data-open] [role="${role}"]`])
  .join();

/** Whether Escape is for something else: an open popup, or a field the words do not go to. */
function escapeIsTaken(target: EventTarget | null): boolean {
  if (document.querySelector(OPEN_POPUP)) return true;
  if (!(target instanceof Element)) return false;
  const field = target.closest('input, textarea, [contenteditable="true"]');
  return field !== null && !field.matches('[data-testid="prompt-editor"], [data-dictating]');
}

function formatElapsed(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/** The mic in a chat's composer: click to talk; the words appear at the cursor until the next click. */
export const DictationButton = observer(function DictationButton({
  conversationId,
  target,
}: {
  conversationId: string;
  target: DictationTarget;
}) {
  const status = useDictationStatus();
  const micRef = useRef<HTMLButtonElement>(null);
  const state = dictationStore.state;
  const mine = state.kind !== 'idle' && state.conversationId === conversationId;
  const recording = mine && state.kind === 'recording';
  const working = mine && (state.kind === 'preparing' || state.kind === 'transcribing');
  const error = mine && state.kind === 'error' ? state : undefined;
  const downloading = status?.model.kind === 'downloading' ? status.model : undefined;

  const toggle = () => {
    // The words go where the cursor is: an annotation being written, or else the composer.
    const box = focusedCommentBox();
    const open: DictationTarget['open'] = (onEnd) =>
      box?.isConnected ? new CommentBoxLiveText(box, onEnd) : target.open(onEnd);
    void dictationStore.toggle(conversationId, { ...target, open }, status);
  };
  const toggleRef = useRef(toggle);
  useLayoutEffect(() => {
    toggleRef.current = toggle;
  });
  const { attachRef } = useViewScope(dictationScope({ conversationId }), {
    'dictation.toggle': () => ({ availability: () => enabled, execute: toggle }),
  } satisfies ViewScopeImpl<typeof dictationScope>);
  // The shortcut works while focus is in this chat's composer: the nearest ancestor of the
  // mic that holds the prompt editor. The mic key works from anywhere but a terminal.
  useLayoutEffect(() => {
    let node = micRef.current?.parentElement ?? null;
    while (node && !node.querySelector('[data-testid="prompt-editor"]')) node = node.parentElement;
    attachRef(node);
    const unregister =
      node instanceof HTMLElement
        ? registerMic({ conversationId, composer: node, toggle: () => toggleRef.current() })
        : undefined;
    return () => {
      unregister?.();
      attachRef(null);
    };
  }, [attachRef, conversationId]);

  useEffect(() => {
    if (!recording) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || escapeIsTaken(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      dictationStore.cancel();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [recording]);

  // A recording keeps the mic key wherever the focus is, so a press can stop it.
  useEffect(() => syncMicKey(), [recording]);

  useEffect(() => () => dictationStore.leave(conversationId), [conversationId]);

  const label = recording ? 'Stop dictation' : `Dictate (${SHORTCUT})`;
  return (
    <div className="flex items-center gap-0.5">
      <Button
        ref={micRef}
        variant="ghost"
        size="xs"
        aria-label={label}
        title={label}
        disabled={dictationStore.busyElsewhere(conversationId) || working}
        // The keyboard stays in the composer, so the user can type on or press Enter.
        onMouseDown={(event) => event.preventDefault()}
        onClick={toggle}
        className={recording ? 'text-red-500' : undefined}
      >
        {recording ? (
          <Square size={12} fill="currentColor" />
        ) : working ? (
          <Loader2 size={14} className="animate-spin" />
        ) : (
          <Mic size={14} />
        )}
        {recording && (
          <span className="text-xs tabular-nums">{formatElapsed(dictationStore.elapsedMs)}</span>
        )}
      </Button>
      {mine && state.kind === 'transcribing' && (
        <span className="text-xs text-foreground-muted">Transcribing…</span>
      )}
      {downloading && (
        <span className="text-xs text-foreground-muted">
          Downloading voice model…{' '}
          {Math.floor((downloading.received * 100) / Math.max(1, downloading.total))}%
        </span>
      )}
      <WordsButton />
      <Popover.Root
        open={error !== undefined}
        onOpenChange={(open) => !open && dictationStore.dismiss()}
      >
        <Popover.Content anchor={micRef} side="top" align="start" style={{ width: '18rem' }}>
          <div role="alert" className="flex flex-col gap-2 text-xs">
            <p>{error?.message}</p>
            <div className="flex justify-end gap-1">
              {error?.canRetry && (
                <Button
                  size="xs"
                  aria-label="Try again"
                  onClick={() => void dictationStore.retry()}
                >
                  Try again
                </Button>
              )}
              <Button size="xs" variant="ghost" onClick={() => dictationStore.dismiss()}>
                Dismiss
              </Button>
            </div>
          </div>
        </Popover.Content>
      </Popover.Root>
    </div>
  );
});

/** The user's own words for voice input, one per line, saved when the popover closes. */
const WordsButton = observer(function WordsButton() {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <Popover.Root
      open={draft !== null}
      onOpenChange={(open) => {
        if (open) {
          setDraft(dictationStore.words.join('\n'));
          return;
        }
        if (draft !== null) {
          dictationStore.setWords(
            draft
              .split('\n')
              .map((word) => word.trim())
              .filter(Boolean)
          );
        }
        setDraft(null);
      }}
    >
      <Popover.Trigger
        render={
          <Button variant="ghost" size="xs" aria-label="Words to expect" title="Words to expect" />
        }
      >
        <ListPlus size={14} />
      </Popover.Trigger>
      <Popover.Content side="top" align="start" style={{ width: '18rem' }}>
        <label className="flex flex-col gap-1 text-xs">
          <span>Words voice input should expect, one per line</span>
          <textarea
            className="min-h-32 rounded-md border border-border bg-background p-2 text-sm"
            value={draft ?? ''}
            onChange={(event) => setDraft(event.target.value)}
          />
        </label>
      </Popover.Content>
    </Popover.Root>
  );
});
