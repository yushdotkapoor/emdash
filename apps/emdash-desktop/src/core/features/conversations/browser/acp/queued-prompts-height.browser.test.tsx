import '@emdash/ui/style.css';
import { ChatComposer } from '@emdash/ui/react/components';
import { expect, it } from 'vitest';
import { render } from 'vitest-browser-react';
import { page } from 'vitest/browser';

it('keeps a queue of 35 prompts short enough to leave the conversation in view', async () => {
  await render(
    <div style={{ width: 700 }}>
      <ChatComposer
        onSubmit={() => {}}
        onEditQueuedPrompt={() => {}}
        onReorderQueuedPrompts={() => {}}
        onSendQueuedPromptNow={() => {}}
        onDeleteQueuedPrompt={() => {}}
        queuedPrompts={Array.from({ length: 35 }, (_, index) => ({
          id: `p${index}`,
          text: `queued prompt number ${index + 1}`,
        }))}
      />
    </div>
  );
  const header = page.getByRole('button', { name: /Queued prompts \(35\)/ });
  await expect.element(header).toBeInTheDocument();
  const band = header.element().parentElement as HTMLElement;
  const list = band.lastElementChild as HTMLElement;
  // Thirty-five rows would be over a thousand pixels tall; the list scrolls instead.
  expect(list.scrollHeight).toBeGreaterThan(1000);
  expect(list.clientHeight).toBeLessThan(170);
  expect(band.getBoundingClientRect().height).toBeLessThan(220);

  await header.click();
  expect(band.getBoundingClientRect().height).toBeLessThan(50);
});
