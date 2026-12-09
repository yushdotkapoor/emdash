import { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { page } from 'vitest/browser';
import { ChatAnnotationsStore } from './chat-annotations';
import { ChatAnnotationTray, ChatSelectionAnnotator } from './chat-annotations-ui';

afterEach(() => window.getSelection()?.removeAllRanges());

function Harness({ store, onSend }: { store: ChatAnnotationsStore; onSend: () => void }) {
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  return (
    <div ref={setRoot}>
      <div data-chat-scroll>
        <p data-testid="agent">The agent proposes a cache and a queue.</p>
        <div data-user-card>
          <p data-testid="user">Ship it on Friday.</p>
        </div>
        <div ref={setSlot}>
          <p data-testid="composer">draft text in the composer</p>
          <ChatAnnotationTray annotations={store} canSend onSend={onSend} />
        </div>
      </div>
      <ChatSelectionAnnotator root={root} exclude={slot} annotations={store} />
    </div>
  );
}

function select(testId: string) {
  const node = page.getByTestId(testId).element();
  const range = document.createRange();
  range.selectNodeContents(node);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
}

it('comments on selected text, lists the draft, edits it and sends', async () => {
  const store = new ChatAnnotationsStore();
  const onSend = vi.fn();
  await render(<Harness store={store} onSend={onSend} />);

  select('agent');
  await page.getByRole('button', { name: 'Comment' }).click();
  await page.getByLabelText('Your comment').fill('Why a queue?');
  await page.getByRole('button', { name: 'Add' }).click();

  expect(store.annotations).toMatchObject([
    { quote: 'The agent proposes a cache and a queue.', author: 'agent', comment: 'Why a queue?' },
  ]);
  await expect.element(page.getByText('1 annotation')).toBeInTheDocument();

  // What the user said can be annotated too, and is marked as theirs.
  select('user');
  await page.getByRole('button', { name: 'Comment' }).click();
  await page.getByRole('button', { name: 'Add' }).click();
  expect(store.annotations[1]).toMatchObject({ quote: 'Ship it on Friday.', author: 'user' });

  // A drafted comment stays editable until it is sent.
  await page.getByLabelText('Comment', { exact: true }).nth(1).fill('I meant Monday');
  expect(store.annotations[1]?.comment).toBe('I meant Monday');

  await page.getByRole('button', { name: 'Remove annotation' }).first().click();
  expect(store.count).toBe(1);

  await page.getByRole('button', { name: 'Send' }).click();
  expect(onSend).toHaveBeenCalledTimes(1);
});

it('keeps the comment button while the chat scrolls under the selection', async () => {
  const store = new ChatAnnotationsStore();
  await render(<Harness store={store} onSend={() => {}} />);
  select('agent');
  await expect.element(page.getByRole('button', { name: 'Comment' })).toBeInTheDocument();
  // A chat the agent is writing in scrolls by itself, many times a second.
  const scroller = page.getByTestId('agent').element().parentElement;
  for (let i = 0; i < 5; i++) {
    scroller?.dispatchEvent(new Event('scroll'));
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  await expect.element(page.getByRole('button', { name: 'Comment' })).toBeInTheDocument();
});

it('offers no comment for text selected in the composer', async () => {
  const store = new ChatAnnotationsStore();
  await render(<Harness store={store} onSend={() => {}} />);
  select('composer');
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(page.getByRole('button', { name: 'Comment' }).query()).toBeNull();
});

it('cancels with Escape and keeps nothing', async () => {
  const store = new ChatAnnotationsStore();
  await render(<Harness store={store} onSend={() => {}} />);
  select('agent');
  await page.getByRole('button', { name: 'Comment' }).click();
  const field = page.getByLabelText('Your comment');
  await field.fill('never mind');
  (field.element() as HTMLElement).dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
  );
  await expect.poll(() => page.getByLabelText('Your comment').query()).toBeNull();
  expect(store.count).toBe(0);
});
