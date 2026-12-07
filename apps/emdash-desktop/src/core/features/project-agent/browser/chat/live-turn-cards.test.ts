import type { ToolNode, TranscriptItem } from '@emdash/chat-ui';
import { describe, expect, it } from 'vitest';
import type { PlanItem, ToolCallRecord } from '@core/primitives/project-agent/api/types';
import { makeAgent, makeWorker } from '../../api/browser/testing/fixtures';
import { cardActionId } from './card-actions';
import { createProjectAgentChatItemMapper } from './chat-item-mapper';
import type { ChatTeamData, TeamAgent, TeamWorker } from './team-data';

/**
 * The cards of emdash tool calls in a turn that is still running: the mapper is asked with
 * no `turnOutcome`, as the chat asks it for the live turn. The tool items have the shape
 * claude-agent-acp really sends, read from the app on 2026-12-06: an `unknown-tool-call`
 * named "emdash: spawn_worker" whose `toolCallId` is the provider's tool-use id.
 *
 * The same through the chat store and chat-ui, with the team view arriving late, is in
 * conversations/browser/acp/chat-event-cards.browser.test.tsx.
 */

const PROJECT = 'project-1';
const CHAT = { conversationId: 'conversation-agent-1', projectId: PROJECT, taskId: 'task-agent-1' };

const worker: TeamWorker = makeWorker({
  id: 'w-fix',
  title: 'Fix retry logic',
  role: 'implementer',
  tier: 'standard',
  requestedModel: 'sonnet',
  effectiveModel: 'sonnet',
  conversationId: 'conversation-w-fix',
  brief: 'Make the retry test deterministic.\nReplace the sleep with a fake clock.',
});

const planItem: PlanItem = {
  id: 'item-1',
  projectAgentId: 'agent-1',
  title: 'Write the fix',
  detail: '',
  status: 'in-review',
  position: 0,
  workerIds: [],
  note: null,
  createdAt: 1,
  updatedAt: 1,
};

function record(tool: string, toolUseId: string, patch: Partial<ToolCallRecord> = {}) {
  return {
    toolUseId,
    conversationId: CHAT.conversationId,
    projectAgentId: 'agent-1',
    tool,
    ok: true,
    workerId: null,
    planItemId: null,
    label: null,
    planStatus: null,
    itemCount: null,
    errorCode: null,
    errorMessage: null,
    createdAt: 10,
    ...patch,
  } satisfies ToolCallRecord;
}

function emdashCall(tool: string, toolUseId: string, seq: number, status: ToolNode['status']) {
  return {
    kind: 'unknown-tool-call',
    id: `${CHAT.conversationId}:turn:4:tool:${toolUseId}`,
    seq,
    toolCallId: toolUseId,
    title: `emdash: ${tool}`,
    name: `emdash: ${tool}`,
    toolKind: 'other',
    status,
  } satisfies ToolNode;
}

/** The chat of a Project Agent, live, with a team whose view the test changes. */
function setup() {
  let agent: TeamAgent = makeAgent({ workers: [], plan: [], toolCalls: [] });
  const data: ChatTeamData = {
    membership: ({ conversationId, projectId }) =>
      projectId === PROJECT && conversationId === agent.conversationId ? { agent } : undefined,
    agents: () => [agent],
    findings: () => undefined,
  };
  const mapper = createProjectAgentChatItemMapper(data);
  return {
    /** A new team view arrives. */
    team(patch: Partial<TeamAgent>): void {
      agent = { ...agent, ...patch };
    },
    /** What is drawn for an item of the turn that is still running; null leaves it as it is. */
    drawn: (item: TranscriptItem) => mapper(item, CHAT),
  };
}

const OPEN_WORKER = [{ id: cardActionId.openWorker('w-fix'), label: 'Open worker' }];
const SPAWNED = {
  workers: [worker],
  toolCalls: [
    record('spawn_worker', 'toolu_spawn', { workerId: 'w-fix', label: 'Fix retry logic' }),
  ],
};

describe('an emdash tool call in a turn that is still running', () => {
  it('spawn_worker is drawn as the worker card as soon as the call completes', () => {
    const chat = setup();
    const running = emdashCall('spawn_worker', 'toolu_spawn', 1, 'running');
    expect(chat.drawn(running)).toBeNull();

    // The orchestrator answered: the record and the worker are in the team view.
    chat.team(SPAWNED);
    expect(chat.drawn(running)).toBeNull();
    expect(chat.drawn({ ...running, status: 'done' })).toEqual({
      kind: 'event-card',
      id: running.id,
      tone: 'info',
      icon: 'worker',
      title: 'Worker created: Fix retry logic',
      subtitle: 'Implementer · Standard · sonnet',
      body: 'Make the retry test deterministic.\nReplace the sleep with a fake clock.',
      actions: OPEN_WORKER,
    });
  });

  it('is a plain card first when the record arrives a moment later, then the full one under the same id', () => {
    const chat = setup();
    const done = emdashCall('spawn_worker', 'toolu_spawn', 1, 'done');

    const plain = chat.drawn(done);
    expect(plain).toEqual({
      kind: 'event-card',
      id: done.id,
      tone: 'info',
      icon: 'worker',
      title: 'Worker created',
      actions: [{ id: cardActionId.openTeam('agent-1'), label: 'Open tasks' }],
    });

    chat.team(SPAWNED);
    expect(chat.drawn(done)).toMatchObject({
      kind: 'event-card',
      id: done.id,
      title: 'Worker created: Fix retry logic',
      subtitle: 'Implementer · Standard · sonnet',
      actions: OPEN_WORKER,
    });
  });

  it('the read-only calls beside it stay rows, summarised', () => {
    const chat = setup();
    expect(chat.drawn(emdashCall('get_plan', 'toolu_plan', 1, 'done'))).toMatchObject({
      kind: 'unknown-tool-call',
      name: 'emdash',
      toolKind: 'Read the tasks',
    });
    expect(chat.drawn(emdashCall('list_workers', 'toolu_list', 2, 'done'))).toMatchObject({
      kind: 'unknown-tool-call',
      name: 'emdash',
      toolKind: 'Listed the workers',
    });
  });

  it.each([
    [
      'stop_worker',
      { workerId: 'w-fix', label: 'Fix retry logic' },
      'Worker stopped',
      'Worker stopped: Fix retry logic',
    ],
    [
      'escalate_worker',
      { workerId: 'w-fix', label: 'Fix retry logic' },
      'Worker moved to another model tier',
      'Worker moved to another model tier: Fix retry logic',
    ],
    [
      'request_review',
      { workerId: 'w-fix', label: 'Fix retry logic' },
      'Review requested',
      'Review requested: Fix retry logic',
    ],
    ['plan_set', { itemCount: 1 }, 'Tasks updated', 'Tasks updated'],
    [
      'plan_update',
      { planItemId: 'item-1', label: 'Write the fix', planStatus: 'in-review' as const },
      'Tasks updated',
      'Task updated: Write the fix',
    ],
  ])('%s is drawn as its card as soon as the call completes', (tool, patch, plainTitle, title) => {
    const chat = setup();
    const running = emdashCall(tool, 'toolu_1', 1, 'running');
    const done = { ...running, status: 'done' as const };
    expect(chat.drawn(running)).toBeNull();
    // Before the record arrives.
    expect(chat.drawn(done)).toMatchObject({
      kind: 'event-card',
      id: running.id,
      title: plainTitle,
    });

    chat.team({
      workers: [worker],
      plan: [planItem],
      toolCalls: [record(tool, 'toolu_1', patch)],
    });
    expect(chat.drawn(running)).toBeNull();
    expect(chat.drawn(done)).toMatchObject({ kind: 'event-card', id: running.id, title });
  });
});
