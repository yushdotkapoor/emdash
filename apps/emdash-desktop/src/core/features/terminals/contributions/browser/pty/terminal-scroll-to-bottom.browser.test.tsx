import { Terminal } from '@xterm/xterm';
import { afterEach, expect, it } from 'vitest';
import { render } from 'vitest-browser-react';
import { page } from 'vitest/browser';
import { TerminalScrollToBottom } from './terminal-scroll-to-bottom';

let terminal: Terminal | undefined;
afterEach(() => terminal?.dispose());

function write(target: Terminal, text: string): Promise<void> {
  return new Promise((resolve) => target.write(text, resolve));
}

it('appears only when scrolled well above the newest output, and returns there', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  terminal = new Terminal({ rows: 10, cols: 40, scrollback: 500 });
  terminal.open(host);
  await write(terminal, Array.from({ length: 120 }, (_, i) => `line ${i}`).join('\r\n'));

  await render(<TerminalScrollToBottom terminal={terminal} />);
  const button = page.getByRole('button', { name: 'Scroll to bottom' });
  expect(button.query()).toBeNull();

  // A small nudge is not "far".
  terminal.scrollLines(-2);
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(button.query()).toBeNull();

  terminal.scrollLines(-40);
  await expect.element(button).toBeInTheDocument();

  (button.element() as HTMLElement).click();
  await expect.poll(() => button.query()).toBeNull();
  const buffer = terminal.buffer.active;
  expect(buffer.viewportY).toBe(buffer.baseY);
});
