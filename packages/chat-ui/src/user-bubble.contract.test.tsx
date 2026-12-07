import { DEFAULT_THEME } from '@core/theme';
import { expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { createChatContext } from '@/chat-context';
import { createChatView } from '@/chat-view';
import type { TranscriptTurn } from '@/model';
import { createChatState } from '@/state/chat-state';

const LONG =
  'Please look at the retry logic in the upload worker and tell me why a request that times ' +
  'out twice is never retried a third time, then write a failing test before changing anything. ' +
  'Keep the change small and do not touch the queue.';

function turn(seq: number, id: string, text: string): TranscriptTurn {
  return {
    id: `turn-${id}`,
    seq,
    initiator: 'user',
    items: [
      { kind: 'message', id, seq: 0, role: 'user', text },
      { kind: 'message', id: `${id}-reply`, seq: 1, role: 'assistant', text: 'Understood.' },
    ],
  };
}

it('draws a user message as a right-aligned bubble that shows all of its text', async () => {
  await page.viewport(900, 800);
  const ctx = createChatContext({ theme: DEFAULT_THEME });
  const state = createChatState(ctx);
  state.transcript.history.seed([
    turn(1, 'short', 'Say hello'),
    turn(2, 'long', LONG),
    turn(3, 'code', 'Run this:\n\n```sh\npnpm run test\n```'),
  ]);
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;top:0;left:0;width:860px;height:780px;background:#fff;';
  document.body.appendChild(host);
  const view = createChatView({ context: ctx, state, parent: host });
  await new Promise((resolve) => setTimeout(resolve, 500));

  const column = host.querySelector('[data-chat-width-probe]')!.getBoundingClientRect();
  const card = (id: string) => host.querySelector(`[data-user-card="${id}"]`) as HTMLElement;
  const max = Math.round(column.width * 0.8);

  for (const id of ['short', 'long', 'code']) {
    const rect = card(id).getBoundingClientRect();
    expect(Math.abs(rect.right - column.right), `${id} right edge`).toBeLessThan(1);
    // Every piece of text lies inside the bubble: nothing is clipped.
    for (const el of card(id).querySelectorAll('span, code')) {
      const r = el.getBoundingClientRect();
      if (r.width === 0) continue;
      expect(r.right, `${id} text right`).toBeLessThanOrEqual(rect.right + 0.5);
      expect(r.left, `${id} text left`).toBeGreaterThanOrEqual(rect.left - 0.5);
    }
  }
  const short = card('short').getBoundingClientRect();
  expect(short.width).toBeGreaterThan(60);
  expect(short.width).toBeLessThan(200);
  // A wrapped message hugs its widest line, which is at or just under the limit.
  const long = card('long').getBoundingClientRect().width;
  expect(long).toBeLessThanOrEqual(max + 0.5);
  expect(long).toBeGreaterThan(max - 80);
  expect(Math.abs(card('code').getBoundingClientRect().width - max)).toBeLessThan(1);

  view.dispose();
  ctx.dispose();
  state.dispose();
  document.body.removeChild(host);
});
