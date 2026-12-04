import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { listFindings } from '../repo/findings-repo';
import { startE2e } from './e2e-support';

type Step =
  | { kind: 'report'; worker: 0 | 1 }
  | { kind: 'detach' }
  | { kind: 'attach' }
  | { kind: 'restart-channel' };

const step: fc.Arbitrary<Step> = fc.oneof(
  {
    weight: 5,
    arbitrary: fc.record({
      kind: fc.constant('report' as const),
      worker: fc.constantFrom(0 as const, 1 as const),
    }),
  },
  { weight: 2, arbitrary: fc.constant({ kind: 'detach' as const }) },
  { weight: 2, arbitrary: fc.constant({ kind: 'attach' as const }) },
  { weight: 1, arbitrary: fc.constant({ kind: 'restart-channel' as const }) }
);

/**
 * Law (spec 5.13): whatever the desktop's connection and the channel process do while
 * workers report, after a final attach the store holds exactly the reports made, each once,
 * in each worker's order.
 */
describe('reports under disconnects and channel restarts', () => {
  it('stores every report once, in per-worker order', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(step, { minLength: 1, maxLength: 12 }), async (steps) => {
        const e2e = await startE2e();
        try {
          await e2e.attach();
          const manager = await e2e.createAgent();
          const workers = [
            await e2e.spawn(manager, { role: 'investigator', title: 'First' }),
            await e2e.spawn(manager, { role: 'investigator', title: 'Second' }),
          ] as const;
          // Each worker's session holds its tool-server entry from its start.
          for (const worker of workers) await e2e.agentOf(worker.conversationId, worker.taskId);
          const made: [string[], string[]] = [[], []];
          let reports = 0;

          for (const current of steps) {
            if (current.kind === 'detach') {
              e2e.detach();
            } else if (current.kind === 'attach') {
              await e2e.attach();
            } else if (current.kind === 'restart-channel') {
              await e2e.restartChannel();
            } else {
              reports += 1;
              const summary = `Report ${reports}`;
              const worker = workers[current.worker];
              // Acknowledged at once by the channel, whether or not the desktop is there.
              await expect(
                e2e.call(worker, 'report_findings', { summary, outcome: 'done', evidence: [] })
              ).resolves.toBeDefined();
              made[current.worker].push(summary);
            }
          }

          await e2e.attach();
          const stored = () =>
            workers.map((worker) =>
              listFindings(e2e.host.store.db, worker.id).map((finding) => finding.summary)
            );
          await e2e.waitFor(() => stored().flat().length >= reports);
          // A second attach of the same queue applies nothing twice.
          await e2e.attach();
          expect(stored()).toEqual(made);
          expect(e2e.channel().pending()).toEqual([]);
          for (const worker of workers) {
            expect(e2e.worker(worker.id).status).not.toBe('failed');
          }
        } finally {
          await e2e.dispose();
        }
      }),
      { numRuns: 15 }
    );
  }, 120_000);
});
