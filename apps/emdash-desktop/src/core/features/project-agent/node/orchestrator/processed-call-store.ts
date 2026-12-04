import type { RespondOutcome } from '@emdash/core/runtimes/agent-channel/api';
import {
  getProcessedCall,
  isCallProcessed,
  markCallProcessed,
  pruneProcessedCalls,
} from '../repo/processed-calls-repo';
import type { ProjectAgentDb } from '../store/open-store';
import type { ProcessedCallStore } from './channel-link';

/** Records of applied calls older than this are forgotten; the channel never holds one so long. */
export const PROCESSED_CALL_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

/** The slice store as the channel link's record of applied calls. */
export function createProcessedCallStore(
  db: ProjectAgentDb,
  now: () => number
): ProcessedCallStore & { prune(): number } {
  return {
    getProcessed(callId) {
      const record = getProcessedCall(db, callId);
      return record ? { outcome: record.outcome } : null;
    },
    markProcessed(callId: string, outcome: RespondOutcome, writes?: () => void): boolean {
      // better-sqlite3 transactions are synchronous and connection-wide: the handler's
      // writes and the record commit together or not at all.
      return db.transaction(() => {
        if (isCallProcessed(db, callId)) return false;
        writes?.();
        markCallProcessed(db, callId, now(), outcome);
        return true;
      });
    },
    prune: () => pruneProcessedCalls(db, now() - PROCESSED_CALL_RETENTION_MS),
  };
}
