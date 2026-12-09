import { LOCAL_HOST_REF } from '@emdash/core/primitives/host/api';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { Worker } from '@core/primitives/project-agent/api/types';
import { listForTeam, listUndelivered } from '../repo/messages-repo';
import { getWorker } from '../repo/workers-repo';
import { ProjectAgentOrchestrator } from './orchestrator';
import { callTool, callToolOk, createFakeHost } from './test-support';

type Step =
  | {
      kind: 'send';
      from: 'manager' | 'first' | 'second';
      to: 'manager' | 'first' | 'second';
    }
  | { kind: 'offline' }
  | { kind: 'online' };

const party = fc.constantFrom('manager', 'first', 'second') as fc.Arbitrary<
  'manager' | 'first' | 'second'
>;
const step: fc.Arbitrary<Step> = fc.oneof(
  {
    weight: 5,
    arbitrary: fc.record({
      kind: fc.constant('send' as const),
      from: party,
      to: party,
    }),
  },
  { weight: 1, arbitrary: fc.constant({ kind: 'offline' as const }) },
  { weight: 1, arbitrary: fc.constant({ kind: 'online' as const }) }
);

describe('message delivery under offline and online flips', () => {
  it('delivers every stored message once, in send order per pair', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(step, { minLength: 1, maxLength: 14 }), async (steps) => {
        const host = createFakeHost();
        const orchestrator = new ProjectAgentOrchestrator(host.deps);
        orchestrator.start();
        try {
          await orchestrator.attachHost(LOCAL_HOST_REF);
          const created = await orchestrator.createProjectAgent({
            projectId: 'p1',
            name: 'Manager',
            provider: 'claude',
            mode: 'auto',
          });
          if (!created.success) throw new Error(created.error.message);
          const agent = created.data;
          const spawn = async (title: string): Promise<Worker> => {
            const result = await callToolOk<{ workerId: string }>(
              host,
              agent.conversationId,
              'spawn_worker',
              {
                role: 'investigator',
                title,
                brief: 'Look.',
                tier: 'standard',
                tierReason: 'Because.',
                ruleIds: [],
              }
            );
            return getWorker(host.store.db, result.workerId) as Worker;
          };
          const first = await spawn('First');
          const second = await spawn('Second');
          const conversation = {
            manager: agent.conversationId,
            first: first.conversationId,
            second: second.conversationId,
          };
          const address = {
            manager: 'project-agent',
            first: first.id,
            second: second.id,
          };

          let counter = 0;
          const sent: Array<{ from: string; to: string; body: string }> = [];
          for (const current of steps) {
            if (current.kind === 'offline') {
              // The sessions cannot be reached: prompts fail until the host is back.
              host.acp.failPrompts = true;
            } else if (current.kind === 'online') {
              host.acp.failPrompts = false;
              await orchestrator.attachHost(LOCAL_HOST_REF);
              await orchestrator.settled();
            } else if (current.from !== current.to) {
              // Stay under the loop guard: this property is about delivery, not limits.
              host.advance(61_000);
              const body = `body-${(counter += 1)}`;
              const outcome = await callTool(host, conversation[current.from], 'send_message', {
                to: address[current.to],
                body,
              });
              expect(outcome.ok).toBe(true);
              sent.push({ from: current.from, to: current.to, body });
              // The host may drop right after the message was stored.
              await orchestrator.settled();
            }
          }
          host.state.online = true;
          host.acp.failPrompts = false;
          await orchestrator.attachHost(LOCAL_HOST_REF);
          await orchestrator.settled();

          expect(listUndelivered(host.store.db)).toEqual([]);
          expect(listForTeam(host.store.db, agent.id, 500)).toHaveLength(sent.length);
          for (const to of ['manager', 'first', 'second'] as const) {
            const expected = sent.filter((message) => message.to === to);
            const delivered = host.acp.prompts
              .filter((prompt) => prompt.conversationId === conversation[to])
              // Messages that waited together reach a Project Agent in one prompt.
              .flatMap((prompt) => prompt.text.match(/body-\d+/g) ?? []);
            // Each stored message reached its recipient exactly once.
            expect([...delivered].sort()).toEqual(expected.map((message) => message.body).sort());
            for (const from of ['manager', 'first', 'second'] as const) {
              const pair = expected
                .filter((message) => message.from === from)
                .map((message) => message.body);
              expect(delivered.filter((body) => pair.includes(body))).toEqual(pair);
            }
          }
        } finally {
          await orchestrator.dispose();
          await host.dispose();
        }
      }),
      { numRuns: 25 }
    );
  }, 120_000);
});
