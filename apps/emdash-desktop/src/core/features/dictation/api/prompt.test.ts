import { describe, expect, it } from 'vitest';
import { buildDictationPrompt, MAX_PROMPT_CHARS } from './prompt';

const empty = { userWords: [], planItems: [], workers: [], files: [] };

describe('buildDictationPrompt', () => {
  it('puts the most important words last, where Whisper keeps them', () => {
    expect(
      buildDictationPrompt({
        userWords: ['Oura'],
        projectName: 'Emdash',
        taskName: 'Ring upload',
        planItems: ['Wire format'],
        workers: ['Check the design'],
        files: ['ring-sync.ts'],
      })
    ).toBe('ring-sync.ts, Check the design, Wire format, Ring upload, Emdash, Oura');
  });

  it('drops the least important whole entries to stay within 600 characters', () => {
    const files = Array.from({ length: 200 }, (_, i) => `file-${i}.ts`);
    const prompt = buildDictationPrompt({ ...empty, userWords: ['Oura'], files });
    expect(MAX_PROMPT_CHARS).toBe(600);
    expect(prompt.length).toBeLessThanOrEqual(600);
    expect(prompt.endsWith('file-0.ts, Oura')).toBe(true);
    expect(files).toContain(prompt.split(', ')[0]);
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
