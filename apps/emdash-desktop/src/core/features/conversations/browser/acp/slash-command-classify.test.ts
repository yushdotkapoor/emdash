import { describe, expect, it } from 'vitest';
import { classifySubmittedText, type SlashClassification } from './slash-command-classify';

const known = { local: ['usage', 'team'], provider: ['compact', 'review', 'mcp:tool', 'usage'] };

const cases: Array<[text: string, expected: SlashClassification]> = [
  // Local commands: exactly `/<name>`, optionally followed by whitespace.
  ['/usage', { kind: 'local', name: 'usage' }],
  ['/usage ', { kind: 'local', name: 'usage' }],
  ['/usage \n\t', { kind: 'local', name: 'usage' }],
  ['  /team', { kind: 'local', name: 'team' }],
  // A local name wins over the provider's command of the same name.
  ['/usage', { kind: 'local', name: 'usage' }],
  // A local name with arguments is not the local command; the provider has `/usage` too.
  ['/usage today', { kind: 'provider', name: 'usage' }],
  // ...and when only emdash knows the name, the text is sent as written.
  ['/team status', { kind: 'plain' }],
  // Provider commands, with or without arguments.
  ['/compact', { kind: 'provider', name: 'compact' }],
  ['/review the last commit', { kind: 'provider', name: 'review' }],
  ['/mcp:tool arg', { kind: 'provider', name: 'mcp:tool' }],
  // Unknown commands.
  ['/nope', { kind: 'unknown', word: 'nope' }],
  // With anything after the word it is a sentence, not a mistyped command.
  ['/nope with arguments', { kind: 'plain' }],
  ['/login page crashes on submit', { kind: 'plain' }],
  ['/api returns 500', { kind: 'plain' }],
  ['/my-cmd_2:x', { kind: 'unknown', word: 'my-cmd_2:x' }],
  // The provider has `/usage`, and its names match whatever the case.
  ['/Usage', { kind: 'provider', name: 'Usage' }],
  ['/Nope', { kind: 'unknown', word: 'Nope' }],
  ['/nope\nsecond line', { kind: 'plain' }],
  // The provider's names match whatever the case.
  ['/Review this', { kind: 'provider', name: 'Review' }],
  ['/COMPACT', { kind: 'provider', name: 'COMPACT' }],
  // Paths and other text that merely starts with a slash are ordinary messages.
  ['/Users/me/file.ts is broken', { kind: 'plain' }],
  ['/tmp/x', { kind: 'plain' }],
  ['/usage/extra', { kind: 'plain' }],
  ['/nope/', { kind: 'plain' }],
  ['/', { kind: 'plain' }],
  ['//comment', { kind: 'plain' }],
  ['/ usage', { kind: 'plain' }],
  ['/file.ts', { kind: 'plain' }],
  ['/what?', { kind: 'plain' }],
  ['/café', { kind: 'plain' }],
  // Plain text.
  ['', { kind: 'plain' }],
  ['hello', { kind: 'plain' }],
  ['run /usage for me', { kind: 'plain' }],
  ['a/b', { kind: 'plain' }],
];

describe('classifySubmittedText', () => {
  it.each(cases)('%j', (text, expected) => {
    expect(classifySubmittedText(text, known)).toEqual(expected);
  });

  it('sends as today while the provider has not reported its commands', () => {
    const unreported = { local: ['usage'], provider: null };
    expect(classifySubmittedText('/nope', unreported)).toEqual({ kind: 'plain' });
    expect(classifySubmittedText('/compact now', unreported)).toEqual({ kind: 'plain' });
    expect(classifySubmittedText('/tmp/x', unreported)).toEqual({ kind: 'plain' });
  });

  it('still runs a local command while the provider has not reported its commands', () => {
    expect(classifySubmittedText('/usage', { local: ['usage'], provider: null })).toEqual({
      kind: 'local',
      name: 'usage',
    });
  });

  it('treats every slash word as unknown when nothing is defined', () => {
    expect(classifySubmittedText('/usage', { local: [], provider: [] })).toEqual({
      kind: 'unknown',
      word: 'usage',
    });
  });

  it('does not match names inherited from Object.prototype', () => {
    expect(classifySubmittedText('/constructor', { local: [], provider: ['x'] })).toEqual({
      kind: 'unknown',
      word: 'constructor',
    });
  });
});
