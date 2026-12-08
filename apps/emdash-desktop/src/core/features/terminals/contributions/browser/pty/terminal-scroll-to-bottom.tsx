import { Button } from '@emdash/ui/react/primitives';
import type { Terminal } from '@xterm/xterm';
import { ArrowDown } from 'lucide-react';
import { useEffect, useState } from 'react';

/** Rows above the newest line before the button appears: a nudge of the wheel does not count. */
export const FAR_FROM_BOTTOM_ROWS = 5;

/** True when the terminal's viewport sits well above its newest line. */
export function isFarFromBottom(terminal: Terminal): boolean {
  const buffer = terminal.buffer.active;
  return buffer.baseY - buffer.viewportY > FAR_FROM_BOTTOM_ROWS;
}

/**
 * A round arrow in the terminal's bottom right corner, shown while the view is scrolled well
 * up into the scrollback. Clicking it returns to the newest output.
 */
export function TerminalScrollToBottom({ terminal }: { terminal: Terminal }) {
  const [far, setFar] = useState(() => isFarFromBottom(terminal));

  useEffect(() => {
    const update = () => setFar(isFarFromBottom(terminal));
    update();
    const disposables = [
      terminal.onScroll(update),
      terminal.onWriteParsed(update),
      terminal.onResize(update),
    ];
    return () => {
      for (const disposable of disposables) disposable.dispose();
    };
  }, [terminal]);

  if (!far) return null;
  return (
    <Button
      variant="secondary"
      icon
      aria-label="Scroll to bottom"
      className="absolute right-4 bottom-3 z-10 rounded-full shadow-md"
      // Keeps keyboard focus in the terminal.
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => {
        terminal.scrollToBottom();
        terminal.focus();
      }}
    >
      <ArrowDown />
    </Button>
  );
}
