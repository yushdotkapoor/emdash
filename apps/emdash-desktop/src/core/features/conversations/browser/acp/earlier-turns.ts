import type { HistoryPage, TranscriptTurn } from '@emdash/core/runtimes/acp/api/client';

/** Numbers the turns of earlier chats below a chat's own turns, which count up from 0. */
export function numberEarlierTurns(turns: readonly TranscriptTurn[]): TranscriptTurn[] {
  return turns.map((turn, index) => ({ ...turn, seq: index - turns.length }));
}

/** A page that starts at the beginning of the history gets the earlier turns in front. */
export function withEarlierTurns(
  page: HistoryPage,
  earlier: readonly TranscriptTurn[]
): HistoryPage {
  if (page.kind !== 'available' || page.coverage.fromSeq !== null || earlier.length === 0) {
    return page;
  }
  return { ...page, turns: [...earlier, ...page.turns] };
}
