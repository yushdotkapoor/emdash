import type { HistoryPage, TranscriptTurn } from '@emdash/core/runtimes/acp/api/client';
import { describe, expect, it } from 'vitest';
import { numberEarlierTurns, withEarlierTurns } from './earlier-turns';

const turn = (id: string, seq: number): TranscriptTurn => ({
  id,
  seq,
  initiator: 'user',
  items: [],
  outcome: { kind: 'done' },
});
const page = (fromSeq: number | null, turns: TranscriptTurn[]): HistoryPage => ({
  kind: 'available',
  turns,
  nextCursor: fromSeq,
  position: { generation: 'g', historyRevision: 1, lastCommittedTurnSeq: 1 },
  coverage: { fromSeq, beforeSeq: null },
});

describe('earlier turns', () => {
  const earlier = numberEarlierTurns([turn('a', 7), turn('b', 0), turn('switch', 0)]);

  it('numbers them below the chat own turns, in order', () => {
    expect(earlier.map((t) => [t.id, t.seq])).toEqual([
      ['a', -3],
      ['b', -2],
      ['switch', -1],
    ]);
  });

  it('puts them in front of the page that starts the history, and only that one', () => {
    const first = withEarlierTurns(page(null, [turn('own', 0)]), earlier);
    expect(first.kind === 'available' && first.turns.map((t) => t.id)).toEqual([
      'a',
      'b',
      'switch',
      'own',
    ]);
    const later = page(100, [turn('own-100', 100)]);
    expect(withEarlierTurns(later, earlier)).toBe(later);
    const unavailable: HistoryPage = { kind: 'unavailable' };
    expect(withEarlierTurns(unavailable, earlier)).toBe(unavailable);
  });
});
