import type { ChatEventCard, ToolNode, TranscriptItem } from '@emdash/chat-ui';
import { describe, expect, it } from 'vitest';
import type { PlanItem, ToolCallRecord } from '@core/primitives/project-agent/api/types';
import { makeAgent, makeWorker } from '../../api/browser/testing/fixtures';
import { cardActionId } from './card-actions';
import { createProjectAgentChatItemMapper } from './chat-item-mapper';
import type { ChatTeamData, TeamAgent, TeamWorker } from './team-data';

// The cards of emdash tool calls that have a record of what the call was about. The cards
// of calls without one are covered in chat-item-mapper.test.ts.

const PROJECT = 'project-1';
const BRIEF = [
  'Make the retry test deterministic.',
  '',
  'It sleeps for a fixed 50ms today.',
  'Replace the sleep with a fake clock.',
  'Then run the suite twenty times.',
  'Report what you changed.',
].join('\n');

const fixer: TeamWorker = makeWorker({
  id: 'w-fix',
  title: 'Fix retry logic',
  role: 'implementer',
  tier: 'standard',
  requestedModel: 'sonnet',
  effectiveModel: 'sonnet',
  conversationId: 'conversation-w-fix',
  brief: BRIEF,
});
const planItem = (id: string, status: PlanItem['status'], title = `Item ${id}`): PlanItem => ({
  id,
  projectAgentId: 'agent-1',
  title,
  detail: '',
  status,
  position: 0,
  workerIds: [],
  note: null,
  createdAt: 1,
  updatedAt: 1,
});
const PLAN = [planItem('a', 'done'), planItem('b', 'in-review', 'Write the fix')];

function record(patch: Partial<ToolCallRecord> = {}): ToolCallRecord {
  return {
    toolUseId: 'toolu_1',
    conversationId: 'conversation-agent-1',
    projectAgentId: 'agent-1',
    tool: 'spawn_worker',
    ok: true,
    workerId: 'w-fix',
    planItemId: null,
    label: 'Fix retry logic',
    planStatus: null,
    itemCount: null,
    errorCode: null,
    errorMessage: null,
    createdAt: 10,
    ...patch,
  };
}

const stranger: TeamWorker = makeWorker({
  id: 'w-docs',
  projectAgentId: 'agent-2',
  title: 'Rewrite the README',
  conversationId: 'conversation-w-docs',
});

function setup(
  toolCalls: ToolCallRecord[],
  options: { otherToolCalls?: ToolCallRecord[]; workers?: TeamWorker[] } = {}
) {
  const agent: TeamAgent = makeAgent({
    workers: options.workers ?? [fixer],
    plan: PLAN,
    toolCalls,
  });
  const other: TeamAgent = makeAgent({
    id: 'agent-2',
    name: 'Docs lead',
    taskId: 'task-agent-2',
    conversationId: 'conversation-agent-2',
    workers: [stranger],
    toolCalls: options.otherToolCalls ?? [],
  });
  const agents = [agent, other];
  const data: ChatTeamData = {
    membership({ conversationId, projectId }) {
      if (projectId !== PROJECT) return undefined;
      for (const candidate of agents) {
        if (candidate.conversationId === conversationId) return { agent: candidate };
        const worker = candidate.workers.find((w) => w.conversationId === conversationId);
        if (worker) return { agent: candidate, worker };
      }
      return undefined;
    },
    agents: () => agents,
    findings: () => undefined,
  };
  const mapper = createProjectAgentChatItemMapper(data);
  return (
    item: TranscriptItem,
    conversationId = agent.conversationId,
    turnOutcome?: 'done' | 'cancelled' | 'error' | 'interrupted'
  ) =>
    mapper(item, {
      conversationId,
      projectId: PROJECT,
      taskId: 't',
      ...(turnOutcome ? { turnOutcome } : {}),
    });
}

function call(tool: string, status: ToolNode['status'] = 'done', toolCallId = 'toolu_1'): ToolNode {
  return {
    kind: 'mcp-tool-call',
    id: 'tool-1',
    seq: 3,
    toolCallId,
    title: tool,
    tool,
    server: 'emdash',
    status,
  };
}

function card(item: TranscriptItem | null): ChatEventCard {
  expect(item?.kind).toBe('event-card');
  return item as ChatEventCard;
}

const OPEN_WORKER = [{ id: cardActionId.openWorker('w-fix'), label: 'Open worker' }];
const OPEN_TEAM = [{ id: cardActionId.openTeam('agent-1'), label: 'Open tasks' }];
const OPEN_PLAN = [{ id: cardActionId.openPlan('agent-1'), label: 'Open tasks' }];

describe('an emdash tool call with a record', () => {
  it('spawn_worker names the worker, its role, tier and model, and opens it', () => {
    const map = setup([record()]);
    expect(card(map(call('spawn_worker')))).toEqual({
      kind: 'event-card',
      id: 'tool-1',
      tone: 'info',
      icon: 'worker',
      title: 'Worker created: Fix retry logic',
      subtitle: 'Implementer · Standard · sonnet',
      body: [
        'Make the retry test deterministic.',
        'It sleeps for a fixed 50ms today.',
        'Replace the sleep with a fake clock.',
        'Then run the suite twenty times.…',
      ].join('\n'),
      actions: OPEN_WORKER,
    });
  });

  it('spawn_worker shows a short brief whole and bounds a long line', () => {
    const short = setup([record()], { workers: [{ ...fixer, brief: 'Fix it.' }] });
    expect(card(short(call('spawn_worker'))).body).toBe('Fix it.');
    const long = setup([record()], { workers: [{ ...fixer, brief: 'x'.repeat(5_000) }] });
    const body = card(long(call('spawn_worker'))).body ?? '';
    expect(body.length).toBeLessThanOrEqual(400);
    expect(body.endsWith('…')).toBe(true);
  });

  it('spawn_worker names the plan item the worker was created for', () => {
    const map = setup([record({ planItemId: 'b' })]);
    expect(card(map(call('spawn_worker'))).subtitle).toBe(
      'Implementer · Standard · sonnet · Task: Write the fix'
    );
    // An item that is gone from the plan is not named.
    const gone = setup([record({ planItemId: 'zz' })]);
    expect(card(gone(call('spawn_worker'))).subtitle).toBe('Implementer · Standard · sonnet');
  });

  it.each([
    ['stop_worker', 'warning', 'Worker stopped: Fix retry logic'],
    ['escalate_worker', 'neutral', 'Worker’s model or effort changed: Fix retry logic'],
  ] as const)('%s names the worker and opens it', (tool, tone, title) => {
    const map = setup([record({ tool })]);
    expect(card(map(call(tool)))).toEqual({
      kind: 'event-card',
      id: 'tool-1',
      tone,
      icon: 'worker',
      title,
      subtitle: 'Implementer · Standard · sonnet',
      actions: OPEN_WORKER,
    });
  });

  it("request_review names the worker; in the worker's own chat the button opens the team", () => {
    const own = record({ tool: 'request_review', conversationId: fixer.conversationId });
    const map = setup([own]);
    expect(card(map(call('request_review'), fixer.conversationId))).toEqual({
      kind: 'event-card',
      id: 'tool-1',
      tone: 'neutral',
      icon: 'report',
      title: 'Review requested: Fix retry logic',
      subtitle: 'Implementer · Standard · sonnet',
      actions: OPEN_TEAM,
    });
  });

  it('keeps the title a worker had when the worker has left the team', () => {
    const map = setup([record()], { workers: [] });
    expect(card(map(call('spawn_worker')))).toEqual({
      kind: 'event-card',
      id: 'tool-1',
      tone: 'info',
      icon: 'worker',
      title: 'Worker created: Fix retry logic',
      actions: OPEN_TEAM,
    });
  });

  it('plan_update names the item and the status it was given', () => {
    const map = setup([
      record({
        tool: 'plan_update',
        workerId: null,
        planItemId: 'b',
        label: 'An older title',
        planStatus: 'in-review',
      }),
    ]);
    expect(card(map(call('plan_update')))).toEqual({
      kind: 'event-card',
      id: 'tool-1',
      tone: 'info',
      icon: 'plan',
      title: 'Task updated: Write the fix',
      subtitle: 'Set to In review · Now 1 of 2 done',
      actions: OPEN_PLAN,
    });
  });

  it('plan_update of an item that is gone keeps the title it had, and says no status it did not set', () => {
    const map = setup([
      record({ tool: 'plan_update', workerId: null, planItemId: 'zz', label: 'An older title' }),
    ]);
    expect(card(map(call('plan_update')))).toMatchObject({
      title: 'Task updated: An older title',
      subtitle: 'Now 1 of 2 done',
    });
  });

  it('plan_set says how many items the plan was given', () => {
    const map = setup([record({ tool: 'plan_set', workerId: null, label: null, itemCount: 3 })]);
    expect(card(map(call('plan_set')))).toMatchObject({
      title: 'Tasks updated',
      subtitle: '3 items · Now 1 of 2 done',
      actions: OPEN_PLAN,
    });
    const one = setup([record({ tool: 'plan_set', workerId: null, label: null, itemCount: 1 })]);
    expect(card(one(call('plan_set'))).subtitle).toBe('1 item · Now 1 of 2 done');
  });

  it('a failed call shows the code and message it was answered with', () => {
    const map = setup([
      record({
        tool: 'spawn_worker',
        ok: false,
        workerId: null,
        label: null,
        errorCode: 'unknown-rule',
        errorMessage: 'There is no rule <b>r9</b>. Call list_rules for the ids.',
      }),
    ]);
    expect(card(map(call('spawn_worker', 'error')))).toEqual({
      kind: 'event-card',
      id: 'tool-1',
      tone: 'danger',
      icon: 'issue',
      title: 'Creating a worker failed',
      subtitle: 'unknown-rule',
      // Literal text: the card's fields are plain-text fields.
      body: 'There is no rule <b>r9</b>. Call list_rules for the ids.',
    });
  });

  it('a failed call about a worker names it and opens it', () => {
    const map = setup([
      record({
        tool: 'escalate_worker',
        ok: false,
        errorCode: 'worker-not-running',
        errorMessage: 'That worker is stopped.',
      }),
    ]);
    expect(card(map(call('escalate_worker', 'error')))).toMatchObject({
      tone: 'danger',
      title: 'Changing a worker’s model or effort failed: Fix retry logic',
      subtitle: 'worker-not-running',
      body: 'That worker is stopped.',
      actions: OPEN_WORKER,
    });
  });

  it('a failed read-only call shows its error too', () => {
    const map = setup([
      record({
        tool: 'get_findings',
        ok: false,
        workerId: null,
        label: null,
        errorCode: 'unknown-worker',
        errorMessage: 'You have no worker w9.',
      }),
    ]);
    expect(card(map(call('get_findings', 'error')))).toMatchObject({
      title: 'Reading findings failed',
      subtitle: 'unknown-worker',
      body: 'You have no worker w9.',
    });
  });
});

describe('an emdash tool call whose record cannot be trusted to be its own', () => {
  const GENERIC = {
    kind: 'event-card',
    id: 'tool-1',
    tone: 'info',
    icon: 'worker',
    title: 'Worker created',
    actions: OPEN_TEAM,
  };

  it('falls back when there is no record for its id', () => {
    const map = setup([record({ toolUseId: 'toolu_other' })]);
    expect(map(call('spawn_worker'))).toEqual(GENERIC);
    expect(map(call('spawn_worker', 'done', ''))).toEqual(GENERIC);
  });

  it("never uses another team's record, even with the same tool-use id", () => {
    const theirs = record({
      projectAgentId: 'agent-2',
      conversationId: 'conversation-agent-2',
      workerId: 'w-docs',
      label: 'Rewrite the README',
    });
    const map = setup([], { otherToolCalls: [theirs] });
    expect(map(call('spawn_worker'))).toEqual(GENERIC);
    // And the other team's own chat does show it.
    expect(card(map(call('spawn_worker'), 'conversation-agent-2')).title).toBe(
      'Worker created: Rewrite the README'
    );
  });

  it.each([
    ['another conversation of the same team', { conversationId: 'conversation-w-fix' }],
    ['another Project Agent', { projectAgentId: 'agent-2' }],
    ['another tool', { tool: 'stop_worker' }],
  ])('falls back when the record is of %s', (_what, patch) => {
    const map = setup([record(patch)]);
    expect(map(call('spawn_worker'))).toEqual(GENERIC);
  });

  it('falls back when two records answer to the id', () => {
    const map = setup([record(), record({ label: 'Another worker', workerId: 'w-2' })]);
    expect(map(call('spawn_worker'))).toEqual(GENERIC);
  });

  it('says so when the agent was told a call failed that emdash completed afterwards', () => {
    const map = setup([record()]);
    expect(card(map(call('spawn_worker', 'error')))).toEqual({
      kind: 'event-card',
      id: 'tool-1',
      tone: 'danger',
      icon: 'issue',
      title: 'Creating a worker failed: Fix retry logic',
      body: 'The agent was told this call failed, but emdash completed it afterwards.',
      actions: OPEN_WORKER,
    });
  });

  it('shows the refusal on record even when the row says the call is done', () => {
    const map = setup([
      record({
        ok: false,
        workerId: null,
        label: null,
        errorCode: 'unknown-rule',
        errorMessage: 'There is no rule r9.',
      }),
    ]);
    expect(card(map(call('spawn_worker', 'done')))).toMatchObject({
      tone: 'danger',
      title: 'Creating a worker failed',
      subtitle: 'unknown-rule',
      body: 'There is no rule r9.',
    });
  });

  it('does not open a worker of another team that a record names', () => {
    const map = setup([record({ workerId: 'w-docs', label: 'Fix retry logic' })]);
    expect(card(map(call('spawn_worker')))).toEqual({
      ...GENERIC,
      title: 'Worker created: Fix retry logic',
    });
  });

  it('stays an ordinary row while the call runs', () => {
    const map = setup([record()]);
    expect(map(call('spawn_worker', 'running'))).toBeNull();
  });
});

describe('an emdash tool call emdash has no answer on record for', () => {
  const CARD_TOOLS = [
    'spawn_worker',
    'stop_worker',
    'escalate_worker',
    'request_review',
    'plan_set',
    'plan_update',
  ];

  it.each(['cancelled', 'interrupted', 'error'] as const)(
    'is no success card in a turn that was %s: the runtime marks unfinished calls done',
    (outcome) => {
      const map = setup([]);
      for (const tool of [...CARD_TOOLS, 'get_plan', 'list_workers']) {
        expect(map(call(tool), undefined, outcome), tool).toBeNull();
      }
    }
  );

  it('keeps the plain card in a turn that ended normally or has no outcome yet', () => {
    const map = setup([]);
    expect(card(map(call('spawn_worker'), undefined, 'done')).title).toBe('Worker created');
    expect(card(map(call('spawn_worker'))).title).toBe('Worker created');
  });

  it('is the full card in a cancelled turn when the record says it succeeded', () => {
    const map = setup([record()]);
    expect(card(map(call('spawn_worker'), undefined, 'cancelled')).title).toBe(
      'Worker created: Fix retry logic'
    );
  });

  it.each([undefined, 'done', 'cancelled'] as const)(
    'a failed call says only that it did not run (turn outcome: %s)',
    (outcome) => {
      const map = setup([]);
      // Denied at the permission prompt, say: emdash never saw the call.
      const drawn = card(map(call('spawn_worker', 'error'), undefined, outcome));
      expect(drawn).toEqual({
        kind: 'event-card',
        id: 'tool-1',
        tone: 'danger',
        icon: 'issue',
        title: 'Creating a worker did not run',
      });
      expect(JSON.stringify(drawn)).not.toMatch(/emdash|told/);
    }
  );
});
