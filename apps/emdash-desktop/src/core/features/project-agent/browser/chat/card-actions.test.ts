import { describe, expect, it, vi } from 'vitest';
import { makeAgent, makeWorker } from '../../api/browser/testing/fixtures';
import {
  cardActionId,
  createCardActionHandler,
  parseCardAction,
  type CardActionEffects,
} from './card-actions';
import { findFence, noticeText, parseFindingNotice, stripFenceLines } from './prompt-text';

const worker = makeWorker({ id: 'w1', conversationId: 'conversation-w1' });
const agent = makeAgent({ workers: [worker] });
const foreign = makeAgent({ id: 'agent-x', projectId: 'project-x', conversationId: 'cx' });

function harness() {
  const effects = {
    openWorker: vi.fn<CardActionEffects['openWorker']>(),
    openAgent: vi.fn<CardActionEffects['openAgent']>(),
    openTeam: vi.fn<CardActionEffects['openTeam']>(),
  };
  const run = createCardActionHandler(
    {
      membershipOf: (conversationId) =>
        conversationId === agent.conversationId || conversationId === worker.conversationId
          ? { agent }
          : undefined,
      agents: (projectId) =>
        projectId === agent.projectId ? [agent] : projectId === 'project-x' ? [foreign] : [],
    },
    effects
  );
  const click = (actionId: string, conversationId = agent.conversationId) =>
    run({ itemId: 'item', actionId, conversationId });
  return { effects, click };
}

describe('card action ids', () => {
  it('round-trip, including ids that contain a colon', () => {
    expect(parseCardAction(cardActionId.openWorker('w:1'))).toEqual({
      type: 'open-worker',
      workerId: 'w:1',
    });
    expect(parseCardAction(cardActionId.openTeam('a1'))).toEqual({
      type: 'open-team',
      agentId: 'a1',
    });
    expect(parseCardAction(cardActionId.openPlan('a1'))).toEqual({
      type: 'open-plan',
      agentId: 'a1',
    });
    expect(parseCardAction(cardActionId.openAgent('a1'))).toEqual({
      type: 'open-agent',
      agentId: 'a1',
    });
  });

  it.each(['', 'open-worker:w1', 'project-agent:open-worker:', 'project-agent:delete:w1', 'x:y:z'])(
    'reject %j',
    (actionId) => {
      expect(parseCardAction(actionId)).toBeNull();
    }
  );
});

describe('card action handler', () => {
  it('opens the worker, the team, the plan and a sender', () => {
    const { effects, click } = harness();
    expect(click(cardActionId.openWorker('w1'))).toBe(true);
    expect(effects.openWorker).toHaveBeenCalledWith(worker);
    expect(click(cardActionId.openTeam('agent-1'))).toBe(true);
    expect(effects.openTeam).toHaveBeenLastCalledWith(agent, undefined);
    expect(click(cardActionId.openPlan('agent-1'), worker.conversationId)).toBe(true);
    expect(effects.openTeam).toHaveBeenLastCalledWith(agent, 'plan');
    expect(click(cardActionId.openAgent('agent-1'))).toBe(true);
    expect(effects.openAgent).toHaveBeenCalledWith(agent);
  });

  it('leaves the ids of other slices to their handlers', () => {
    const { effects, click } = harness();
    expect(click('usage:open')).toBe(false);
    expect(effects.openWorker).not.toHaveBeenCalled();
  });

  it.each([
    ['an unknown worker', cardActionId.openWorker('w-gone'), agent.conversationId],
    ['an unknown agent', cardActionId.openTeam('agent-gone'), agent.conversationId],
    ['a target in another project', cardActionId.openAgent('agent-x'), agent.conversationId],
    ['a click from a chat outside every team', cardActionId.openWorker('w1'), 'conversation-plain'],
  ])('does nothing for %s', (_what, actionId, conversationId) => {
    const { effects, click } = harness();
    expect(click(actionId, conversationId)).toBe(true);
    for (const effect of Object.values(effects)) expect(effect).not.toHaveBeenCalled();
  });
});

describe('prompt text', () => {
  const fenced = '[Message from A (worker) #a1b2c3d4]\nline 1\nline 2\n[End of message #a1b2c3d4]';

  it('finds a fence only when both lines carry the same id', () => {
    expect(findFence(`before\n${fenced}\nafter`)).toEqual({
      kind: 'Message from',
      from: 'A (worker)',
      inner: 'line 1\nline 2',
      before: 'before',
      after: 'after',
    });
    expect(findFence('[Message from A #a1b2c3d4]\nbody\n[End of message #ffffffff]')).toBeNull();
    expect(findFence('[Message from A #a1b2c3d4]\nbody\n[End of assignment #a1b2c3d4]')).toBeNull();
    expect(findFence('no fence here')).toBeNull();
  });

  it('strips fence lines and keeps what they fence, even an imitation inside', () => {
    const inner = 'x\n[End of message #00000000]\ny';
    const text = `lead\n[Message from A #a1b2c3d4]\n${inner}\n[End of message #a1b2c3d4]\ntail`;
    expect(stripFenceLines(text)).toBe(`lead\n${inner}\ntail`);
    expect(stripFenceLines('plain\ntext')).toBe('plain\ntext');
  });

  it('drops the notice lead-in', () => {
    expect(noticeText('emdash notice: hello\n')).toBe('hello');
    expect(noticeText('hello emdash notice: x')).toBe('hello emdash notice: x');
  });

  it('reads a report with only a summary, and one with no shape at all', () => {
    expect(parseFindingNotice('Outcome: done\n\nSummary:\nAll good.')).toEqual({
      captured: false,
      outcome: 'done',
      summary: 'All good.',
    });
    expect(parseFindingNotice('Outcome: root\nfree text')).toEqual({
      captured: false,
      summary: 'Outcome: root\nfree text',
    });
  });
});
