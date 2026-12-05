// Laws of the submit-time slash classification:
// 1. Text whose first non-whitespace character is not `/` is always plain, whatever commands
//    exist, so an ordinary message can never be swallowed or blocked.
// 2. Text whose first token has a second `/` (a path) is always plain.
// 3. A message is only ever classified local for a name in the local list, and only when
//    nothing but whitespace follows the name.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { classifySubmittedText } from './slash-command-classify';

const word = fc
  .array(fc.constantFrom('a', 'Z', '7', '-', '_', ':', 'usage', 'plan'), {
    minLength: 1,
    maxLength: 4,
  })
  .map((parts) => parts.join(''));
const names = fc.array(word, { maxLength: 5 });
const known = fc.record({
  local: names,
  provider: fc.option(names, { nil: null }),
});
// Biased toward the separators that matter here: slashes, whitespace and command words.
const fragment = fc.oneof(
  fc.constantFrom('/', ' ', '\n', '\t', '/usage', 'usage', '/tmp/x', '.', '?'),
  word,
  fc.string({ maxLength: 6 })
);
const text = fc.array(fragment, { maxLength: 6 }).map((parts) => parts.join(''));

describe('classifySubmittedText properties', () => {
  it('text that does not start with a slash is always plain', () => {
    fc.assert(
      fc.property(text, known, (value, commands) => {
        fc.pre(!value.trimStart().startsWith('/'));
        expect(classifySubmittedText(value, commands)).toEqual({ kind: 'plain' });
      })
    );
  });

  it('a first token with a second slash is always plain', () => {
    fc.assert(
      fc.property(word, word, text, known, (head, tail, rest, commands) => {
        const value = `/${head}/${tail} ${rest}`;
        expect(classifySubmittedText(value, commands)).toEqual({ kind: 'plain' });
      })
    );
  });

  it('local means a listed name followed only by whitespace', () => {
    fc.assert(
      fc.property(text, known, (value, commands) => {
        const result = classifySubmittedText(value, commands);
        if (result.kind !== 'local') return;
        expect(commands.local).toContain(result.name);
        expect(value.trim()).toBe(`/${result.name}`);
      })
    );
  });
});
