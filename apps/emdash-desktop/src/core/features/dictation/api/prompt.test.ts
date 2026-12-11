import { describe, expect, it } from 'vitest';
import { buildDictationPrompt, MAX_PROMPT_CHARS } from './prompt';

const empty = { userWords: [], planItems: [], workers: [], files: [] };

describe('buildDictationPrompt', () => {
  it('keeps the order', () => {
    expect(
      buildDictationPrompt({
        userWords: ['Oura'],
        projectName: 'Emdash',
        taskName: 'Ring upload',
        planItems: ['Wire format'],
        workers: ['Check the design'],
        files: ['ring-sync.ts'],
      })
    ).toBe('Oura, Emdash, Ring upload, Wire format, Check the design, ring-sync.ts');
  });

  it('cuts whole entries from the end to stay within 600 characters', () => {
    const files = Array.from({ length: 200 }, (_, i) => `file-${i}.ts`);
    const prompt = buildDictationPrompt({ ...empty, userWords: ['Oura'], files });
    expect(MAX_PROMPT_CHARS).toBe(600);
    expect(prompt.length).toBeLessThanOrEqual(600);
    expect(prompt.startsWith('Oura, file-0.ts')).toBe(true);
    expect(files).toContain(prompt.split(', ').at(-1));
  });

  it('trims, dedupes case-insensitively and drops blank or over-40-character entries', () => {
    expect(
      buildDictationPrompt({
        ...empty,
        userWords: [' Oura ', 'oura', '', 'x'.repeat(41)],
        projectName: 'OURA',
      })
    ).toBe('Oura');
  });

  it('is empty when there is nothing to hint', () => {
    expect(buildDictationPrompt(empty)).toBe('');
  });
});
