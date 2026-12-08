import { describe, expect, it } from 'vitest';
import {
  ANNOTATION_QUOTE_MAX,
  ChatAnnotationsStore,
  chatAnnotationsFor,
  formatAnnotatedPrompt,
  normalizeQuote,
} from './chat-annotations';

describe('formatAnnotatedPrompt', () => {
  it('leaves the message alone when nothing is annotated', () => {
    expect(formatAnnotatedPrompt([], '  hello ')).toBe('  hello ');
  });

  it('quotes each passage, says whose it is, and puts the typed text last', () => {
    const prompt = formatAnnotatedPrompt(
      [
        { id: '1', quote: 'Use a cache\n\nand a queue', author: 'agent', comment: 'Why a queue?' },
        { id: '2', quote: 'ship on Friday', author: 'user', comment: ' I meant Monday ' },
      ],
      'Please redo the plan.'
    );
    expect(prompt).toBe(
      [
        'You wrote:',
        '> Use a cache',
        '>',
        '> and a queue',
        '',
        'Why a queue?',
        '',
        'I wrote:',
        '> ship on Friday',
        '',
        'I meant Monday',
        '',
        'Please redo the plan.',
      ].join('\n')
    );
  });

  it('sends a passage without a comment as a bare quote, and needs no typed text', () => {
    expect(
      formatAnnotatedPrompt([{ id: '1', quote: 'this part', author: 'agent', comment: '' }], '  ')
    ).toBe('You wrote:\n> this part');
  });
});

describe('ChatAnnotationsStore', () => {
  it('adds, edits, removes and hands over its annotations', () => {
    const store = new ChatAnnotationsStore();
    expect(store.add('   ', 'agent', 'nothing selected')).toBeNull();
    const first = store.add('  one  ', 'agent', 'a');
    const second = store.add('two', 'user', '');
    expect(store.annotations.map((entry) => entry.quote)).toEqual(['one', 'two']);
    store.setComment(second?.id ?? '', 'b');
    store.remove(first?.id ?? '');
    expect(store.take()).toMatchObject([{ quote: 'two', author: 'user', comment: 'b' }]);
    expect(store.count).toBe(0);
  });

  it('keeps one draft per conversation', () => {
    chatAnnotationsFor('conv-a').add('x', 'agent', '');
    expect(chatAnnotationsFor('conv-a').count).toBe(1);
    expect(chatAnnotationsFor('conv-b').count).toBe(0);
    chatAnnotationsFor('conv-a').clear();
  });
});

describe('normalizeQuote', () => {
  it('cuts a very long selection and marks the cut', () => {
    const quote = normalizeQuote('x'.repeat(ANNOTATION_QUOTE_MAX + 50));
    expect(quote).toHaveLength(ANNOTATION_QUOTE_MAX + 1);
    expect(quote.endsWith('…')).toBe(true);
  });
});
