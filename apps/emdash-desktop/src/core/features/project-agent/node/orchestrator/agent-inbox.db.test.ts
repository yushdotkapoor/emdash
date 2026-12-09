import { err, ok } from '@emdash/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseDigest, parseEnvelope } from '@core/primitives/project-agent/api/event-envelope';
import { insertAgent } from '../repo/agents-repo';
import { listInbox, type StoredInboxEvent } from '../repo/inbox-repo';
import {
  agentFixture,
  openTempProjectAgentStore,
  type TempProjectAgentStore,
} from '../store/test-support';
import { createAgentInbox, INBOX_BATCH_MAX, takeBatch, type AgentInbox } from './agent-inbox';

const agent = agentFixture();

describe('a Project Agent inbox', () => {
  let store: TempProjectAgentStore;
  let inbox: AgentInbox;
  let prompts: string[];
  let warnings: string[];
  let reachable: boolean;
  let ids: number;

  function create(settleMs = 60_000): AgentInbox {
    return createAgentInbox({
      db: store.db,
      now: () => 5_000,
      newId: () => `id-${(ids += 1)}`,
      logger: { warn: () => {} },
      pokeTeam: () => {},
      addWarning: (_projectId, text) => warnings.push(text),
      send: async (_agent, text) => {
        if (!reachable) return err({ message: 'offline' });
        prompts.push(text);
        return ok<void>(undefined);
      },
      settleMs,
    });
  }

  beforeEach(() => {
    store = openTempProjectAgentStore();
    insertAgent(store.db, agent);
    prompts = [];
    warnings = [];
    reachable = true;
    ids = 0;
    inbox = create();
  });

  afterEach(() => {
    inbox.dispose();
    store.cleanup();
    vi.useRealTimers();
  });

  const waiting = () => listInbox(store.db, agent.id).map((event) => event.body);

  it('hands an event to a free agent at once, as a prompt of its own', async () => {
    await inbox.post(agent, { kind: 'worker-report', workerId: 'w1', findingId: 'f1' }, 'Done.');
    expect(prompts).toHaveLength(1);
    expect(parseEnvelope(prompts[0] ?? '')).toMatchObject({
      event: { kind: 'worker-report', workerId: 'w1', findingId: 'f1' },
      body: 'Done.',
    });
    expect(waiting()).toEqual([]);
  });

  it('holds what arrives while the agent is busy and hands it all over when its turn ends', async () => {
    inbox.onSession(agent.id, { busy: true, seq: 1 });
    await inbox.post(agent, { kind: 'worker-report', workerId: 'w1' }, 'Report one.');
    await inbox.post(agent, { kind: 'agent-message', fromAgentId: 'w2' }, 'A question.');
    await inbox.post(agent, { kind: 'notice' }, 'A worker stopped.');
    expect(prompts).toEqual([]);
    expect(waiting()).toEqual(['Report one.', 'A question.', 'A worker stopped.']);

    inbox.onSession(agent.id, { busy: false, seq: 2 });
    await inbox.pump(agent.id);
    expect(prompts).toHaveLength(1);
    const digest = parseEnvelope(prompts[0] ?? '');
    expect(digest?.event.kind).toBe('digest');
    const sections = parseDigest(digest?.event.id ?? '', digest?.body ?? '');
    expect(sections.map((section) => [section.event.kind, section.body])).toEqual([
      ['worker-report', 'Report one.'],
      ['agent-message', 'A question.'],
      ['notice', 'A worker stopped.'],
    ]);
    expect(sections[0]?.event.workerId).toBe('w1');
    expect(waiting()).toEqual([]);
  });

  it('holds further events after a hand-over until that turn was seen', async () => {
    inbox.onSession(agent.id, { busy: false, seq: 1 });
    await inbox.post(agent, { kind: 'notice' }, 'First.');
    expect(prompts).toHaveLength(1);

    // The session has not shown the turn yet: what arrives now waits, also on a stale state.
    await inbox.post(agent, { kind: 'notice' }, 'Second.');
    inbox.onSession(agent.id, { busy: false, seq: 1 });
    await inbox.pump(agent.id);
    expect(prompts).toHaveLength(1);
    expect(waiting()).toEqual(['Second.']);

    inbox.onSession(agent.id, { busy: true, seq: 1 });
    await inbox.post(agent, { kind: 'notice' }, 'Third.');
    inbox.onSession(agent.id, { busy: false, seq: 2 });
    await inbox.pump(agent.id);
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain('Second.');
    expect(prompts[1]).toContain('Third.');
  });

  it('takes a turn that ran too fast to be seen as over when the session moved on', async () => {
    inbox.onSession(agent.id, { busy: false, seq: 1 });
    await inbox.post(agent, { kind: 'notice' }, 'First.');
    await inbox.post(agent, { kind: 'notice' }, 'Second.');
    expect(prompts).toHaveLength(1);
    inbox.onSession(agent.id, { busy: false, seq: 2 });
    await inbox.pump(agent.id);
    expect(prompts).toHaveLength(2);
  });

  it('does not wait forever on a session that never shows the turn', async () => {
    vi.useFakeTimers();
    inbox.dispose();
    inbox = create(1_000);
    inbox.onSession(agent.id, { busy: false, seq: 1 });
    await inbox.post(agent, { kind: 'notice' }, 'First.');
    await inbox.post(agent, { kind: 'notice' }, 'Second.');
    expect(prompts).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_100);
    await inbox.pump(agent.id);
    expect(prompts).toHaveLength(2);
  });

  it('keeps events it could not hand over, warns once, and hands them over on a retry', async () => {
    reachable = false;
    await inbox.post(agent, { kind: 'notice' }, 'First.');
    await inbox.post(agent, { kind: 'notice' }, 'Second.');
    expect(waiting()).toEqual(['First.', 'Second.']);
    expect(warnings).toHaveLength(1);

    reachable = true;
    await inbox.retry(new Set([agent.projectId]));
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain('First.');
    expect(prompts[0]).toContain('Second.');
    expect(waiting()).toEqual([]);
  });

  it('survives a restart: what waited is still there for the next hand-over', async () => {
    inbox.onSession(agent.id, { busy: true, seq: 1 });
    await inbox.post(agent, { kind: 'worker-report', workerId: 'w1' }, 'Kept.');
    inbox.dispose();
    store.reopen();
    inbox = create();
    await inbox.pump(agent.id);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain('Kept.');
  });

  it('hands over at most a batch at a time, oldest first', () => {
    const events: StoredInboxEvent[] = Array.from({ length: INBOX_BATCH_MAX + 5 }, (_, index) => ({
      id: `e${index}`,
      projectId: 'p1',
      projectAgentId: agent.id,
      label: { kind: 'notice' },
      body: `event ${index}`,
      createdAt: index,
    }));
    const batch = takeBatch(events);
    expect(batch).toHaveLength(INBOX_BATCH_MAX);
    expect(batch[0]?.id).toBe('e0');
    // One event longer than a whole prompt still goes, alone.
    const long = { ...events[0], body: 'x'.repeat(200_000) } as StoredInboxEvent;
    expect(takeBatch([long, ...events.slice(1)])).toEqual([long]);
  });
});
