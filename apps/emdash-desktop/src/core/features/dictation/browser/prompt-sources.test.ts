import { describe, expect, it } from 'vitest';
import { dictationPromptSources } from './prompt-sources';

const team = {
  agents: [
    {
      conversationId: 'agent-chat',
      plan: [
        { title: 'Wire format', status: 'in-progress' },
        { title: 'Old thing', status: 'done' },
      ],
      workers: [{ title: 'Check the design', conversationId: 'worker-chat' }],
    },
  ],
};

const turns = [
  { items: [{ kind: 'read-tool-call', locations: [{ path: '/repo/src/old.ts' }] }] },
  { items: [{ kind: 'message' }, { kind: 'modify-file-tool-call', path: '/repo/src/new.ts' }] },
];

describe('dictationPromptSources', () => {
  it('takes open plan items and workers of the team the chat belongs to, files newest first', () => {
    expect(
      dictationPromptSources({
        conversationId: 'worker-chat',
        userWords: ['Oura'],
        projectName: 'Emdash',
        taskName: 'Ring upload',
        team,
        turns,
      })
    ).toEqual({
      userWords: ['Oura'],
      projectName: 'Emdash',
      taskName: 'Ring upload',
      planItems: ['Wire format'],
      workers: ['Check the design'],
      files: ['new.ts', 'old.ts'],
    });
  });

  it('has no team words in a chat outside any team', () => {
    const sources = dictationPromptSources({
      conversationId: 'other-chat',
      userWords: [],
      team,
      turns: [],
    });
    expect(sources.planItems).toEqual([]);
    expect(sources.workers).toEqual([]);
  });
});
