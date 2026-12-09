import type { ChatEventCard, ToolNode, TranscriptItem } from '@emdash/chat-ui';
import { CHANNEL_SERVER_NAME, TOOLSETS } from '@emdash/core/runtimes/agent-channel/api';
import { describe, expect, it, vi } from 'vitest';
import {
  composeDigest,
  withEnvelope,
  type EmdashEvent,
} from '@core/primitives/project-agent/api/event-envelope';
import {
  composeFindingNotice,
  composeWorkerPrompt,
  wrapAgentMessage,
} from '@core/primitives/project-agent/api/prompts';
import type { Finding, PlanItem } from '@core/primitives/project-agent/api/types';
import { makeAgent, makeFinding, makeWorker } from '../../api/browser/testing/fixtures';
import { cardActionId } from './card-actions';
import {
  createProjectAgentChatItemMapper,
  createProjectAgentChatTail,
  createProjectAgentDigestExpander,
} from './chat-item-mapper';
import { NOT_READ } from './event-cards';
import type { ChatTeamData, TeamAgent, TeamWorker } from './team-data';
import {
  EMDASH_CARD_TOOLS,
  EMDASH_READ_ONLY_TOOLS,
  EMDASH_SERVER,
  EMDASH_TOOL_NAMES,
} from './tool-cards';

const nonce = () => 'a1b2c3d4';
const PROJECT = 'project-1';

const rule = {
  id: 'rule-1',
  title: 'Run checks before committing',
  body: 'Run format and lint.',
  category: 'pre-commit' as const,
};
const fixer: TeamWorker = {
  ...makeWorker({
    id: 'w-fix',
    title: 'Fix retry logic',
    role: 'implementer',
    tier: 'standard',
    requestedModel: 'sonnet',
    effectiveModel: 'sonnet',
    conversationId: 'conversation-w-fix',
    taskId: 'task-w-fix',
    brief: 'Make the retry test deterministic.',
    rules: [rule],
    status: 'reported',
  }),
  findingCount: 1,
};
const planItem = (id: string, status: PlanItem['status']): PlanItem => ({
  id,
  projectAgentId: 'agent-1',
  title: `Item ${id}`,
  detail: '',
  status,
  position: 0,
  workerIds: [],
  note: null,
  createdAt: 1,
  updatedAt: 1,
});
const agent: TeamAgent = makeAgent({
  workers: [fixer],
  plan: [planItem('a', 'done'), planItem('b', 'in-progress'), planItem('c', 'dropped')],
});
const otherAgent: TeamAgent = makeAgent({
  id: 'agent-2',
  name: 'Docs lead',
  taskId: 'task-agent-2',
  conversationId: 'conversation-agent-2',
});
const finding: Finding = makeFinding({
  id: 'finding-1',
  workerId: 'w-fix',
  summary: 'Stored summary: the test no longer sleeps.',
  outcome: 'needs-decision',
  evidence: [{ claim: 'It used a fixed 50ms sleep', source: 'src/retry.test.ts:41' }],
  openQuestions: ['Should the timeout be configurable?'],
  artifacts: { branch: 'fix/retry', commits: ['abc123'], files: ['src/retry.ts'] },
});

function teamData(options: { findings?: Finding[] | undefined } = {}): ChatTeamData {
  const agents = [agent, otherAgent];
  return {
    membership({ conversationId, projectId }) {
      if (projectId !== PROJECT) return undefined;
      for (const candidate of agents) {
        if (candidate.conversationId === conversationId) return { agent: candidate };
        const worker = candidate.workers.find((w) => w.conversationId === conversationId);
        if (worker) return { agent: candidate, worker };
      }
      return undefined;
    },
    agents: (projectId) => (projectId === PROJECT ? agents : []),
    findings: () => options.findings,
  };
}

const agentChat = { conversationId: agent.conversationId, projectId: PROJECT, taskId: 't' };
const workerChat = { conversationId: fixer.conversationId, projectId: PROJECT, taskId: 't' };
const ordinaryChat = { conversationId: 'conversation-plain', projectId: PROJECT, taskId: 't' };

function prompt(event: Omit<EmdashEvent, 'id'>, body: string, id = 'm1'): TranscriptItem {
  return {
    kind: 'message',
    id,
    seq: 0,
    role: 'user',
    promptId: 'prompt-1',
    text: withEnvelope({ ...event, id: 'event-1' }, body),
  };
}

function expectCard(item: TranscriptItem | null): ChatEventCard {
  expect(item?.kind).toBe('event-card');
  return item as ChatEventCard;
}

const map = createProjectAgentChatItemMapper(teamData({ findings: [finding] }));
const mapWithoutFindings = createProjectAgentChatItemMapper(teamData());

describe('envelopes', () => {
  const reportBody = composeFindingNotice(fixer, finding, nonce, { planItemId: 'a' });

  it('worker-report: draws the stored finding when the ids resolve', () => {
    const card = expectCard(
      map(
        prompt({ kind: 'worker-report', workerId: 'w-fix', findingId: 'finding-1' }, reportBody),
        agentChat
      )
    );
    expect(card).toEqual({
      kind: 'event-card',
      id: 'm1',
      tone: 'warning',
      icon: 'report',
      title: 'Worker reported: Fix retry logic',
      subtitle: 'Needs decision · Implementer · Standard · sonnet',
      body: 'Stored summary: the test no longer sleeps.',
      details: [
        { label: 'Evidence', text: '- It used a fixed 50ms sleep (source: src/retry.test.ts:41)' },
        { label: 'Open questions', text: '- Should the timeout be configurable?' },
        {
          label: 'Artifacts',
          text: 'branch: fix/retry\ncommits: abc123\nfiles: src/retry.ts',
        },
      ],
      actions: [{ id: cardActionId.openWorker('w-fix'), label: 'Open worker' }],
    });
  });

  it.each([
    ['done', 'success'],
    ['blocked', 'warning'],
    ['needs-decision', 'warning'],
    ['failed', 'danger'],
  ] as const)('worker-report: outcome %s is tone %s', (outcome, tone) => {
    const stored = { ...finding, outcome };
    const mapper = createProjectAgentChatItemMapper(teamData({ findings: [stored] }));
    const card = expectCard(
      mapper(
        prompt(
          { kind: 'worker-report', workerId: 'w-fix', findingId: 'finding-1' },
          composeFindingNotice(fixer, stored, nonce)
        ),
        agentChat
      )
    );
    expect(card.tone).toBe(tone);
  });

  it('worker-report: reads the prompt until the finding arrives, under the same id', () => {
    const item = prompt(
      { kind: 'worker-report', workerId: 'w-fix', findingId: 'finding-1' },
      composeFindingNotice(fixer, { ...finding, summary: 'Prompt summary.\nSecond line.' }, nonce, {
        planItemId: 'a',
      })
    );
    const early = expectCard(mapWithoutFindings(item, agentChat));
    expect(early.id).toBe('m1');
    expect(early.title).toBe('Worker reported: Fix retry logic');
    expect(early.tone).toBe('warning');
    expect(early.body).toBe('Prompt summary.\nSecond line.');
    expect(early.details).toEqual([
      { label: 'Evidence', text: '- It used a fixed 50ms sleep (source: src/retry.test.ts:41)' },
      { label: 'Open questions', text: '- Should the timeout be configurable?' },
      {
        label: 'Artifacts',
        text: '- branch: fix/retry\n- commits: abc123\n- files: src/retry.ts',
      },
    ]);
    // No fence line and no line meant for the agent only reaches the card.
    const text = JSON.stringify(early);
    expect(text).not.toContain('a1b2c3d4');
    expect(text).not.toContain('Decide the next step');
    expect(text).not.toContain('plan_update');

    const late = expectCard(map(item, agentChat));
    expect(late.id).toBe(early.id);
    expect(late.body).toBe('Stored summary: the test no longer sleeps.');
  });

  it('worker-report: an unknown worker gets a card from the prompt and no button', () => {
    const card = expectCard(
      map(
        prompt({ kind: 'worker-report', workerId: 'w-gone', findingId: 'finding-9' }, reportBody),
        agentChat
      )
    );
    expect(card.title).toBe('Worker reported');
    expect(card.subtitle).toBe('Needs decision');
    expect(card.body).toBe('Stored summary: the test no longer sleeps.');
    expect(card.actions).toBeUndefined();
  });

  it('worker-report: says when the report was captured, not sent', () => {
    const captured = { ...finding, source: 'captured' as const };
    const mapper = createProjectAgentChatItemMapper(teamData({ findings: [captured] }));
    const card = expectCard(
      mapper(
        prompt(
          { kind: 'worker-report', workerId: 'w-fix', findingId: 'finding-1' },
          composeFindingNotice(fixer, captured, nonce)
        ),
        agentChat
      )
    );
    expect(card.details?.[0]).toEqual({
      label: 'Unverified',
      text: 'The worker ended its turn without reporting. This is its last message, captured by emdash.',
    });
  });

  it("worker-failed: a danger card that opens the worker and keeps the notice's own reason", () => {
    // The worker has failed again since, for another reason: this card is about "boom".
    const failed = { ...fixer, status: 'failed' as const, statusReason: 'The session crashed.' };
    const data = teamData();
    const mapper = createProjectAgentChatItemMapper({
      ...data,
      membership: (ctx) => {
        const found = data.membership(ctx);
        return found ? { ...found, agent: { ...found.agent, workers: [failed] } } : found;
      },
    });
    const card = expectCard(
      mapper(
        prompt(
          { kind: 'worker-failed', workerId: 'w-fix' },
          'emdash notice: your worker "Fix retry logic" (id w-fix, implementer) failed: boom Its transcript and worktree are kept. Decide whether to replace it or tell the user.'
        ),
        agentChat
      )
    );
    expect(card).toMatchObject({
      tone: 'danger',
      icon: 'issue',
      title: 'Worker failed: Fix retry logic',
      subtitle: 'Implementer · Standard · sonnet',
      body: 'boom',
      actions: [{ id: cardActionId.openWorker('w-fix'), label: 'Open worker' }],
    });
  });

  it("worker-failed: uses the worker's current reason only when the notice names none", () => {
    const failed = { ...fixer, status: 'failed' as const, statusReason: 'The session crashed.' };
    const data = teamData();
    const mapper = createProjectAgentChatItemMapper({
      ...data,
      membership: (ctx) => {
        const found = data.membership(ctx);
        return found ? { ...found, agent: { ...found.agent, workers: [failed] } } : found;
      },
    });
    const body = (text: string) =>
      expectCard(mapper(prompt({ kind: 'worker-failed', workerId: 'w-fix' }, text), agentChat))
        .body;
    expect(body('emdash notice: your worker stopped working.')).toBe('The session crashed.');
    expect(
      body(
        'emdash notice: your worker "Fix retry logic" (id w-fix, implementer) failed:  Its transcript and worktree are kept. Decide whether to replace it or tell the user.'
      )
    ).toBe('The session crashed.');
    // A reason that itself contains the marker is kept whole.
    expect(
      body(
        'emdash notice: your worker "Fix retry logic" (id w-fix, implementer) failed: spawn (pid 4) failed: ENOENT Its transcript and worktree are kept. Decide whether to replace it or tell the user.'
      )
    ).toBe('spawn (pid 4) failed: ENOENT');
  });

  it('worker-failed: falls back to the notice text for an unknown worker', () => {
    const card = expectCard(
      map(
        prompt(
          { kind: 'worker-failed', workerId: 'w-gone' },
          'emdash notice: your worker failed: boom'
        ),
        agentChat
      )
    );
    expect(card).toMatchObject({
      tone: 'danger',
      title: 'Worker failed',
      body: 'your worker failed: boom',
    });
    expect(card.actions).toBeUndefined();
  });

  it('delivery-problem: a danger card with what was refused', () => {
    const card = expectCard(
      map(
        prompt(
          { kind: 'delivery-problem' },
          'emdash notice: Your message was not delivered (unknown-recipient): no such worker'
        ),
        agentChat
      )
    );
    expect(card).toMatchObject({
      tone: 'danger',
      icon: 'issue',
      title: 'Not delivered',
      body: 'Your message was not delivered (unknown-recipient): no such worker',
    });
    expect(card.actions).toBeUndefined();
  });

  it.each([
    ['worker-stopped', { workerId: 'w-fix' }, 'Worker stopped: Fix retry logic'],
    ['worker-stopped', {}, 'Workers stopped'],
    ['team-change', {}, 'Workers changed'],
  ] as const)('%s %j: a warning card that opens the tasks', (kind, ids, title) => {
    const card = expectCard(
      map(prompt({ kind, ...ids }, 'emdash notice: something about the team changed.'), agentChat)
    );
    expect(card).toMatchObject({
      tone: 'warning',
      icon: 'worker',
      title,
      body: 'something about the team changed.',
      actions: [{ id: cardActionId.openTeam('agent-1'), label: 'Open tasks' }],
    });
  });

  // The two notices emdash sends with this kind, as `composeReconcileNotice` writes them
  // (node/orchestrator/reconcile.ts). The title is read from their shared wording.
  it.each([
    'emdash notice: emdash was restarted. These workers of yours are no longer running:',
    'emdash notice: emdash reconnected to the host. These workers of yours are no longer running:',
  ])('team-change: says the workers stopped for "%s"', (lead) => {
    const text = [
      lead,
      '- "Fix retry logic" (id w-fix, implementer): stopped, emdash was restarted',
      'Their transcripts and worktrees are kept. Decide whether to replace them, message them to resume, or tell the user.',
    ].join('\n');
    const card = expectCard(map(prompt({ kind: 'team-change' }, text), agentChat));
    expect(card).toMatchObject({
      tone: 'warning',
      icon: 'worker',
      title: 'Workers stopped',
      actions: [{ id: cardActionId.openTeam('agent-1'), label: 'Open tasks' }],
    });
    expect(card.body).toContain('"Fix retry logic"');
  });

  it('agent-message: names the sender from the team and opens it', () => {
    const body = [
      wrapAgentMessage(
        { fromName: 'Someone else', fromRole: 'boss', body: 'Review is done.\nGo ahead.' },
        nonce
      ),
      '(Message id msg-1. Answer with send_message and inReplyTo set to this id.)',
    ].join('\n');
    const fromWorker = expectCard(
      map(
        prompt({ kind: 'agent-message', fromAgentId: 'w-fix', messageId: 'msg-1' }, body),
        agentChat
      )
    );
    expect(fromWorker).toEqual({
      kind: 'event-card',
      id: 'm1',
      tone: 'info',
      icon: 'message',
      title: 'Message from Fix retry logic',
      subtitle: 'Implementer',
      body: 'Review is done.\nGo ahead.',
      actions: [{ id: cardActionId.openWorker('w-fix'), label: 'Open sender' }],
    });

    const fromManager = expectCard(
      map(
        prompt({ kind: 'agent-message', fromAgentId: 'agent-1', messageId: 'msg-1' }, body),
        workerChat
      )
    );
    expect(fromManager).toMatchObject({
      title: 'Message from Release manager',
      subtitle: 'Project Agent',
      actions: [{ id: cardActionId.openAgent('agent-1'), label: 'Open sender' }],
    });

    const fromPeerAgent = expectCard(
      map(
        prompt({ kind: 'agent-message', fromAgentId: 'agent-2', messageId: 'msg-1' }, body),
        agentChat
      )
    );
    expect(fromPeerAgent.title).toBe('Message from Docs lead');
  });

  it('agent-message: an unknown sender is named as the prompt names it, without a button', () => {
    const body = wrapAgentMessage(
      { fromName: 'Old worker', fromRole: 'reviewer', body: 'Hello.' },
      nonce
    );
    const card = expectCard(
      map(
        prompt({ kind: 'agent-message', fromAgentId: 'w-gone', messageId: 'msg-1' }, body),
        agentChat
      )
    );
    expect(card.title).toBe('Message from Old worker (reviewer)');
    expect(card.subtitle).toBeUndefined();
    expect(card.body).toBe('Hello.');
    expect(card.actions).toBeUndefined();
  });

  it('reminder and notice: a neutral card with the text', () => {
    const reminder = expectCard(
      map(
        prompt({ kind: 'reminder', workerId: 'w-fix' }, 'Call report_findings before you stop.'),
        workerChat
      )
    );
    expect(reminder).toEqual({
      kind: 'event-card',
      id: 'm1',
      tone: 'neutral',
      title: 'Reminder from emdash',
      body: 'Call report_findings before you stop.',
    });

    const noticeBody = [
      'emdash notice: your worker "Fix retry logic" (id w-fix, implementer) asks for an independent review.',
      'Its note:',
      wrapAgentMessage(
        { fromName: 'Fix retry logic', fromRole: 'implementer', body: 'Ready.' },
        nonce
      ),
    ].join('\n');
    const notice = expectCard(
      map(prompt({ kind: 'notice', workerId: 'w-fix' }, noticeBody), agentChat)
    );
    expect(notice).toEqual({
      kind: 'event-card',
      id: 'm1',
      tone: 'neutral',
      title: 'Notice from emdash',
      body: 'your worker "Fix retry logic" (id w-fix, implementer) asks for an independent review.\nIts note:\nReady.',
      actions: [{ id: cardActionId.openWorker('w-fix'), label: 'Open worker' }],
    });
    // In the worker's own chat there is nowhere else to go.
    const own = expectCard(
      map(prompt({ kind: 'notice', workerId: 'w-fix' }, noticeBody), workerChat)
    );
    expect(own.actions).toBeUndefined();
  });

  it('brief in a worker chat: the stored brief and the rules handed over', () => {
    const text = composeWorkerPrompt(
      {
        role: 'implementer',
        projectAgentName: 'Release manager',
        title: 'Fix retry logic',
        brief: 'Prompt brief text.',
        rules: [rule],
      },
      nonce
    );
    const card = expectCard(map(prompt({ kind: 'brief', workerId: 'w-fix' }, text), workerChat));
    expect(card).toEqual({
      kind: 'event-card',
      id: 'm1',
      tone: 'info',
      icon: 'worker',
      title: 'Brief from Release manager',
      subtitle: 'Implementer · Standard · sonnet',
      body: 'Make the retry test deterministic.',
      details: [
        {
          label: 'Rules handed over',
          text: 'Run checks before committing\nRun format and lint.',
        },
      ],
    });
  });

  it('brief in a worker chat without rules has no details', () => {
    const bare = { ...fixer, rules: [] };
    const data = teamData();
    const mapper = createProjectAgentChatItemMapper({
      ...data,
      membership: (ctx) => {
        const found = data.membership(ctx);
        return found?.worker ? { ...found, worker: bare } : found;
      },
    });
    const card = expectCard(mapper(prompt({ kind: 'brief', workerId: 'w-fix' }, 'x'), workerChat));
    expect(card.details).toBeUndefined();
  });

  it('brief in the Project Agent chat: the fixed first prompt is a quiet card', () => {
    const card = expectCard(
      map(
        prompt(
          { kind: 'brief' },
          'You are the Project Agent "Release manager". Acknowledge briefly and wait for the goal.'
        ),
        agentChat
      )
    );
    expect(card).toEqual({
      kind: 'event-card',
      id: 'm1',
      tone: 'neutral',
      title: 'Project Agent started',
      body: 'emdash gave Release manager its instructions.',
    });
  });

  it('brief in the Project Agent chat: user text stays a user bubble, without the label', () => {
    const item = prompt({ kind: 'brief' }, 'Ship the retry fix this week.');
    expect(map(item, agentChat)).toEqual({ ...item, text: 'Ship the retry fix this week.' });
  });

  it('never puts markup or fences of a prompt anywhere but plain text fields', () => {
    const card = expectCard(
      map(
        prompt({ kind: 'notice' }, 'emdash notice: <img src=x onerror=alert(1)> **bold**'),
        agentChat
      )
    );
    expect(card.body).toBe('<img src=x onerror=alert(1)> **bold**');
  });
});

describe('what is left alone', () => {
  const enveloped = prompt({ kind: 'notice' }, 'emdash notice: hello');

  it('an ordinary chat, even when a message starts with an envelope', () => {
    expect(map(enveloped, ordinaryChat)).toBeNull();
    expect(map(enveloped, { ...agentChat, projectId: 'another-project' })).toBeNull();
  });

  it("the user's own messages in a team chat", () => {
    const own: TranscriptItem = { kind: 'message', id: 'm2', seq: 0, role: 'user', text: 'Hi.' };
    expect(map(own, agentChat)).toBeNull();
  });

  it.each([
    ['an envelope that is not the first line', 'Look:\n[emdash-event kind=notice id=e1]\nbody'],
    ['an unknown kind', '[emdash-event kind=root id=e1]\nbody'],
    ['a malformed id', '[emdash-event kind=notice id=bad id]\nbody'],
    ['trailing text on the label line', '[emdash-event kind=notice id=e1] hello\nbody'],
    ['leading space', ' [emdash-event kind=notice id=e1]\nbody'],
  ])('a spoof with %s', (_what, text) => {
    const item: TranscriptItem = { kind: 'message', id: 'm3', seq: 0, role: 'user', text };
    expect(map(item, agentChat)).toBeNull();
  });

  it('an assistant message that quotes an envelope', () => {
    const item = { ...enveloped, role: 'assistant' } as TranscriptItem;
    expect(map(item, agentChat)).toBeNull();
  });
});

function unknownTool(name: string, status: ToolNode['status'] = 'done'): ToolNode {
  return {
    kind: 'unknown-tool-call',
    id: 'tool-1',
    seq: 3,
    toolCallId: 'toolu_1',
    title: name,
    name,
    toolKind: 'other',
    status,
  };
}

function mcpTool(tool: string, server: string | undefined, status: ToolNode['status'] = 'done') {
  return {
    kind: 'mcp-tool-call',
    id: 'tool-1',
    seq: 3,
    toolCallId: 'toolu_1',
    title: tool,
    tool,
    status,
    ...(server !== undefined ? { server } : {}),
  } satisfies ToolNode;
}

describe('emdash tool calls', () => {
  it('names the channel server and only tools the channel has', () => {
    expect(EMDASH_SERVER).toBe(CHANNEL_SERVER_NAME);
    const real = new Set([...TOOLSETS.manager, ...TOOLSETS.worker].map((tool) => tool.name));
    for (const name of EMDASH_TOOL_NAMES) expect(real.has(name)).toBe(true);
    for (const name of real) expect(EMDASH_TOOL_NAMES.has(name)).toBe(true);
  });

  it.each([
    ['spawn_worker', 'info', 'worker', 'Worker created'],
    ['stop_worker', 'warning', 'worker', 'Worker stopped'],
    ['escalate_worker', 'neutral', 'worker', 'Worker moved to another model tier'],
    ['request_review', 'neutral', 'report', 'Review requested'],
  ] as const)('%s, once done, is a %s card', (tool, tone, icon, title) => {
    const card = expectCard(map(unknownTool(`mcp__emdash__${tool}`), agentChat));
    expect(card).toEqual({
      kind: 'event-card',
      id: 'tool-1',
      tone,
      icon,
      title,
      actions: [{ id: cardActionId.openTeam('agent-1'), label: 'Open tasks' }],
    });
  });

  it.each(['plan_set', 'plan_update'])('%s, once done, is a plan card', (tool) => {
    const card = expectCard(map(unknownTool(`mcp__emdash__${tool}`), agentChat));
    expect(card).toEqual({
      kind: 'event-card',
      id: 'tool-1',
      tone: 'info',
      icon: 'plan',
      title: 'Tasks updated',
      subtitle: 'Now 1 of 2 done',
      actions: [{ id: cardActionId.openPlan('agent-1'), label: 'Open tasks' }],
    });
  });

  it('is matched by server and tool name in every shape a provider reports', () => {
    expect(map(mcpTool('spawn_worker', 'emdash'), agentChat)?.kind).toBe('event-card');
    expect(map(mcpTool('mcp__emdash__spawn_worker', undefined), agentChat)?.kind).toBe(
      'event-card'
    );
    expect(map(unknownTool('mcp__emdash__spawn_worker'), agentChat)?.kind).toBe('event-card');
  });

  // What claude-agent-acp really sends as the title of an MCP call, seen in the app on
  // 2026-12-06: an `unknown-tool-call` named "emdash: spawn_worker", with no server apart.
  it('is matched when the provider titles the call "<server>: <tool>"', () => {
    expect(map(unknownTool('emdash: spawn_worker'), agentChat)).toMatchObject({
      kind: 'event-card',
      id: 'tool-1',
      title: 'Worker created',
    });
    expect(map(mcpTool('emdash: spawn_worker', undefined), agentChat)?.kind).toBe('event-card');
    for (const tool of EMDASH_CARD_TOOLS) {
      expect(map(unknownTool(`emdash: ${tool}`), agentChat)?.kind, tool).toBe('event-card');
      expect(map(unknownTool(`emdash: ${tool}`, 'running'), agentChat), tool).toBeNull();
    }
    expect(map(unknownTool('emdash: get_plan'), agentChat)).toMatchObject({
      kind: 'unknown-tool-call',
      name: 'emdash',
      toolKind: 'Read the tasks',
    });
    expect(expectCard(map(unknownTool('emdash: spawn_worker', 'error'), agentChat)).title).toBe(
      'Creating a worker did not run'
    );
  });

  it.each([
    ['another server with the same tool', mcpTool('spawn_worker', 'fake')],
    ['a server whose name only contains emdash', mcpTool('spawn_worker', 'emdash2')],
    ['a look-alike prefix', unknownTool('mcp__fake__emdash__spawn_worker')],
    ['a tool whose name only starts like one', unknownTool('mcp__emdash__spawn_worker_now')],
    ['a tool the channel does not have', unknownTool('mcp__emdash__delete_everything')],
    ['free text naming the tool', unknownTool('run mcp__emdash__spawn_worker please')],
    ['the bare tool name with no server', mcpTool('spawn_worker', undefined)],
    ['another server in the titled form', unknownTool('fake: spawn_worker')],
    ['a titled look-alike prefix', unknownTool('fake: emdash: spawn_worker')],
    ['a titled name that only starts like a tool', unknownTool('emdash: spawn_worker now')],
    ['a titled tool the channel does not have', unknownTool('emdash: delete_everything')],
    ['the titled form without its space', unknownTool('emdash:spawn_worker')],
    ['the titled form under another server', mcpTool('emdash: spawn_worker', 'fake')],
    ['the prefixed name under another server', mcpTool('mcp__emdash__spawn_worker', 'fake')],
  ])('leaves %s alone', (_what, item) => {
    expect(map(item, agentChat)).toBeNull();
    expect(map({ ...item, status: 'error' } as ToolNode, agentChat)).toBeNull();
  });

  it('stays an ordinary tool row while running', () => {
    for (const tool of EMDASH_CARD_TOOLS) {
      expect(map(unknownTool(`mcp__emdash__${tool}`, 'running'), agentChat)).toBeNull();
    }
  });

  it.each([...EMDASH_TOOL_NAMES])('%s, when it failed, is a danger card', (tool) => {
    const card = expectCard(map(unknownTool(`mcp__emdash__${tool}`, 'error'), agentChat));
    expect(card).toMatchObject({ id: 'tool-1', tone: 'danger', icon: 'issue' });
    // No record of an answer: the card claims nothing about what emdash did.
    expect(card.title.endsWith('did not run')).toBe(true);
    expect(card.body).toBeUndefined();
    expect(card.actions).toBeUndefined();
  });

  it.each([...EMDASH_READ_ONLY_TOOLS])('%s stays a tool row, with a short summary', (tool) => {
    const source = unknownTool(`mcp__emdash__${tool}`);
    const row = map(source, agentChat);
    expect(row).toMatchObject({ kind: 'unknown-tool-call', id: 'tool-1', name: 'emdash' });
    const summary = (row as { inputSummary?: string }).inputSummary;
    expect(summary && summary.length <= 40).toBe(true);
    // chat-ui shows `toolKind` as the summary of this kind of row.
    expect((row as { toolKind?: string }).toolKind).toBe(summary);

    const viaMcp = map(mcpTool(tool, 'emdash'), agentChat);
    expect(viaMcp).toMatchObject({ kind: 'mcp-tool-call', inputSummary: summary });
    // A summary the provider gave is kept.
    expect(map({ ...mcpTool(tool, 'emdash'), inputSummary: 'given' }, agentChat)).toBeNull();
  });

  it('leaves the other emdash tools as rows when they succeed', () => {
    for (const tool of ['send_message', 'report_findings', 'propose_rule_change']) {
      expect(map(unknownTool(`mcp__emdash__${tool}`), agentChat)).toBeNull();
    }
  });

  it('is left alone in an ordinary chat', () => {
    expect(map(unknownTool('mcp__emdash__spawn_worker'), ordinaryChat)).toBeNull();
    expect(map(unknownTool('mcp__emdash__get_plan'), ordinaryChat)).toBeNull();
  });

  it('a plan card says nothing about progress when there is no plan', () => {
    const card = expectCard(
      map(unknownTool('mcp__emdash__plan_set'), {
        conversationId: otherAgent.conversationId,
        projectId: PROJECT,
        taskId: 't',
      })
    );
    expect(card.subtitle).toBeUndefined();
  });
});

describe('the Project Agents setting', () => {
  it('maps nothing and reads no team while the setting is off', () => {
    const data = teamData({ findings: [finding] });
    const membership = vi.fn(data.membership);
    const findings = vi.fn(data.findings);
    let enabled = false;
    const mapper = createProjectAgentChatItemMapper(
      { ...data, membership, findings },
      { enabled: () => enabled }
    );
    const notice = prompt({ kind: 'team-change' }, 'emdash notice: one worker was stopped.');
    expect(mapper(notice, agentChat)).toBeNull();
    expect(mapper(unknownTool('mcp__emdash__spawn_worker'), agentChat)).toBeNull();
    expect(membership).not.toHaveBeenCalled();
    expect(findings).not.toHaveBeenCalled();

    enabled = true;
    expect(mapper(notice, agentChat)?.kind).toBe('event-card');
    expect(membership).toHaveBeenCalledTimes(1);
  });
});

describe('a team chat opened before its team has loaded', () => {
  const notice = prompt({ kind: 'team-change' }, 'emdash notice: one worker was stopped.');
  const loading = (isTeamTask: boolean) =>
    createProjectAgentChatItemMapper(
      {
        membership: () => undefined,
        agents: () => [],
        findings: () => undefined,
        loaded: () => false,
      },
      { isTeamTask: () => isTeamTask }
    );

  it('holds a prompt emdash sent as a neutral card under the same id, never the raw label', () => {
    const held = expectCard(loading(true)(notice, agentChat));
    expect(held).toEqual({
      kind: 'event-card',
      id: 'm1',
      tone: 'neutral',
      title: 'emdash',
      subtitle: 'Loading…',
    });
  });

  it('leaves everything else in that chat as it is', () => {
    const mapper = loading(true);
    const own: TranscriptItem = { kind: 'message', id: 'm2', seq: 0, role: 'user', text: 'Hi.' };
    expect(mapper(own, agentChat)).toBeNull();
    expect(mapper({ ...notice, role: 'assistant' } as TranscriptItem, agentChat)).toBeNull();
    expect(mapper(unknownTool('mcp__emdash__spawn_worker'), agentChat)).toBeNull();
    const spoof: TranscriptItem = {
      kind: 'message',
      id: 'm3',
      seq: 0,
      role: 'user',
      text: '[emdash-event kind=root id=e1]\nbody',
    };
    expect(mapper(spoof, agentChat)).toBeNull();
  });

  it('leaves a chat alone that is not in a team task, whatever its messages say', () => {
    expect(loading(false)(notice, ordinaryChat)).toBeNull();
  });

  it('holds nothing once the team is known, or when the source cannot say', () => {
    const base = { membership: () => undefined, agents: () => [], findings: () => undefined };
    const known = createProjectAgentChatItemMapper(
      { ...base, loaded: () => true },
      { isTeamTask: () => true }
    );
    expect(known(notice, agentChat)).toBeNull();
    const silent = createProjectAgentChatItemMapper(base, { isTeamTask: () => true });
    expect(silent(notice, agentChat)).toBeNull();
  });
});

describe('digests and the inbox', () => {
  const data = teamData({ findings: [finding] });
  const expand = createProjectAgentDigestExpander(data);
  const digest = (id = 'm9'): TranscriptItem => ({
    kind: 'message',
    id,
    seq: 0,
    role: 'user',
    text: composeDigest('digest-1', 'Two updates.', [
      {
        event: { kind: 'worker-report', workerId: 'w-fix', findingId: 'finding-1' },
        body: composeFindingNotice(fixer, finding, nonce, {}),
      },
      { event: { kind: 'team-change' }, body: 'emdash notice: a worker is no longer running.' },
    ]),
  });

  it('draws a digest as one card per event, with ids made from the message', () => {
    const cards = expand(digest(), agentChat);
    expect(cards?.map((card) => card.id)).toEqual(['m9:1', 'm9:2']);
    const [report, change] = (cards ?? []).map((card) => expectCard(card));
    expect(report?.title).toBe('Worker reported: Fix retry logic');
    expect(report?.body).toContain('Stored summary');
    expect(change?.title).toBe('Workers stopped');
  });

  it('leaves alone what is not a digest, and a digest outside every team', () => {
    expect(expand(prompt({ kind: 'notice' }, 'One notice.'), agentChat)).toBeNull();
    expect(expand(digest(), ordinaryChat)).toBeNull();
    const typed: TranscriptItem = { kind: 'message', id: 'u1', seq: 0, role: 'user', text: 'hi' };
    expect(expand(typed, agentChat)).toBeNull();
  });

  it("shows what waits in the Project Agent's inbox as cards marked not read yet", () => {
    const waitingAgent: TeamAgent = {
      ...agent,
      inbox: [
        {
          id: 'e1',
          kind: 'worker-report',
          workerId: 'w-fix',
          findingId: 'finding-1',
          body: 'raw notice text',
          createdAt: 1,
        },
        { id: 'e2', kind: 'something-new', body: 'emdash notice: hello', createdAt: 2 },
      ],
    };
    const waiting: ChatTeamData = {
      ...data,
      membership: (chat) =>
        chat.conversationId === waitingAgent.conversationId
          ? { agent: waitingAgent }
          : data.membership(chat),
    };
    const tail = createProjectAgentChatTail(waiting);
    const cards = tail(agentChat).map((card) => expectCard(card));
    expect(cards.map((card) => card.id)).toEqual(['inbox:e1', 'inbox:e2']);
    expect(cards.every((card) => card.ephemeral === true)).toBe(true);
    expect(cards[0]?.title).toBe('Worker reported: Fix retry logic');
    expect(cards[0]?.subtitle?.startsWith(NOT_READ)).toBe(true);
    // A kind this build does not know is still shown, as a plain notice.
    expect(cards[1]?.title).toBe('Notice from emdash');
    expect(cards[1]?.subtitle).toBe(NOT_READ);

    // Only the Project Agent's own chat shows its inbox.
    expect(tail(workerChat)).toEqual([]);
    expect(tail(ordinaryChat)).toEqual([]);
    expect(createProjectAgentChatTail(waiting, { enabled: () => false })(agentChat)).toEqual([]);
  });
});
