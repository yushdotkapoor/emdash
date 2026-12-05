# Project Agent: event cards, emdash commands and the plan

Follow-up to `docs/superpowers/specs/2026-12-04-project-agent-design/README.md`, from the
user's first look at the running feature.

## Why

- In a Project Agent's chat it is unclear who is speaking. Notices emdash sends to the agent
  (a worker reported, a worker failed, a message from another agent) arrive as prompts, so
  they are drawn in the same bubble as the user's own messages.
- The worker report shown in chat does not look interactive although it is, and worker
  creation, issues and tool calls all look the same.
- `/usage` does nothing: slash commands come only from what the provider adapter exposes.
- A Project Agent manages long jobs split into sub-tasks, and nothing shows which sub-tasks
  exist, their status, or which worker has each.

## Goals

1. One reusable event card in the chat transcript, with a coloured border per kind and
   visible actions.
2. The user's own messages are the only thing drawn in the user bubble.
3. Emdash-side slash commands, starting with `/usage`.
4. A plan per Project Agent: sub-tasks with status and assigned worker, owned and updated by
   the agent, shown live to the user.

Non-goals: the user editing the plan in the panel (they ask the agent in chat); a kanban
with drag and drop; changing how ordinary task chats look beyond the shared card and
tool-call collapsing; Codex-specific work.

## Approaches considered

- **Cards as a new transcript row kind in `@emdash/chat-ui` (chosen).** The card is a real
  row, so it scrolls, virtualises and restores like every other row, and any chat can use it.
  Costs a new row definition with measured layout.
- Cards as an overlay or a side list outside the transcript. Cheap, but loses position in the
  conversation, which is the point of the request.
- Not sending notices as prompts at all. The agent must still be told, so the prompt stays;
  only its presentation changes.

## Design

### 1. Event envelope

Every prompt emdash itself sends (notices, wrapped agent messages, reminders) starts with one
machine-readable line, written by a single helper in
`primitives/project-agent/api/prompts.ts`:

`[emdash-event kind=<kind> id=<event id> worker=<worker id>? finding=<finding id>? plan-item=<id>?]`

Kinds: `worker-report`, `worker-failed`, `worker-stopped`, `team-change` (reconcile and
restart notices), `agent-message`, `delivery-problem`, `reminder`, `notice` (anything else).
The rest of the prompt is unchanged, so the agent reads what it reads today. A parser in the
same file returns `{ kind, ids, body }` or null. The envelope is presentation only: nothing
grants authority from it, and a user who types one merely gets a card.

### 2. Event card row (`@emdash/chat-ui`)

New transcript item `kind: 'event-card'`:

```ts
type ChatEventCard = {
  kind: 'event-card';
  id: string;
  tone: 'info' | 'success' | 'warning' | 'danger' | 'neutral';
  icon?: 'worker' | 'report' | 'issue' | 'message' | 'plan' | 'usage';
  title: string;
  subtitle?: string;          // one line, e.g. role, tier and model
  body?: string;              // plain text, shown collapsed to three lines
  details?: { label: string; text: string }[];   // expandable section
  actions?: { id: string; label: string }[];     // buttons
};
```

- Border: a 1 px card border plus a 3 px left border in the tone colour, from theme tokens.
- Collapsed by default when `details` exist; a chevron and the whole header toggle it, with
  the same disclosure state store the thinking and file-op rows use.
- Buttons call a new host callback `ChatCommands.onEventAction({ itemId, actionId })`.
- All text is literal prose, never markdown or HTML (same rule as the notification row).
- Storybook story and contract tests like the other rows.

### 3. Mapping in the desktop

In the conversations slice's ACP chat store, where transcript items are built for the view:

- A **user message whose text parses as an envelope** becomes an event card instead of a
  user bubble. Card content comes from trusted state where an id resolves (the team live
  model, `listFindings`), falling back to the prompt body:

  | Envelope kind | Tone | Card |
  | --- | --- | --- |
  | `worker-report` | success, warning for `blocked` / `needs-decision`, danger for `failed` | worker title, outcome, summary; details: evidence, open questions, artifacts; actions: Open worker |
  | `worker-failed`, `delivery-problem` | danger | what failed and why; action: Open worker |
  | `worker-stopped`, `team-change` | warning | the notice text; action: Open team |
  | `agent-message` | info | sender, body; action: Open sender |
  | `reminder`, `notice` | neutral | the notice text |

- An **emdash tool call** (`spawn_worker`, `stop_worker`, `escalate_worker`, plan tools)
  becomes a card once it completes: "Worker created: <title>", subtitle role, tier and
  model, body the brief's first lines, action Open worker. While running it stays an
  ordinary tool row. A failed call becomes a danger card with the error.
- **Other tool calls**: adjacent tool rows already fold into one collapsible group; emdash's
  read-only tools (`get_findings`, `list_rules`, `list_workers`, `get_plan`) join that group
  with a short summary line rather than each standing alone.
- The mapping is contributed by the project-agent slice through a small registry in the
  conversations slice (`chat-item-mappers`), so the conversations slice does not import the
  feature. Ordinary chats run no mapper.
- Worker chats get the same treatment for the brief (card "Brief from <agent>", details: the
  rules handed over) and for messages from the Project Agent.

### 4. Emdash slash commands

A registry of local commands in the conversations slice, merged into the composer's slash
menu under a section "Emdash", ahead of the provider's commands. A local command runs in the
renderer and sends nothing to the agent.

- `/usage` opens the existing Usage page (Settings → Usage) for the conversation's provider.
- `/team` and `/plan` open the Team panel (Project Agent chats only).

Typing a command the provider does not offer and emdash does not define shows an inline
"Unknown command" hint instead of sending it as text.

### 5. The plan

Owned by the Project Agent; the user reads it.

- **Store** (the slice's own database, new migration): `plan_items` with `id`,
  `projectAgentId`, `title`, `detail`, `status` (`planned`, `in-progress`, `in-review`,
  `done`, `blocked`, `dropped`), `position`, `workerIds` (assigned workers), `note` (latest
  status note), `createdAt`, `updatedAt`. Removed with the agent's data.
- **Tools** (manager toolset, wait type, bounded inputs): `plan_set` (replace or create the
  list: titles and details, keeps ids of items whose title is unchanged), `plan_update`
  (`itemId`, any of status, title, detail, note, position), `get_plan`. `spawn_worker` and
  `send_message` to a worker take an optional `planItemId`; a spawn with one assigns the
  worker and moves a `planned` item to `in-progress`. Nothing else changes status
  automatically; a worker's report notice names its plan item so the agent updates it.
- **Brief**: the manager brief tells the agent to plan first for any job with more than one
  step, keep the plan current, and one item per unit of work a worker could own.
- **View**: the team live model gains `plan` per agent. The Team panel gets a "Plan" section
  above the workers: items in order with a status pill, assigned worker chips (click opens
  the worker), the note, and a progress line ("3 of 7 done"). The sidebar row of the agent
  shows the same progress as a small count. Empty state: "No plan yet. Ask the Project Agent
  to break the work down."
- A plan change shows in chat as the completed tool card ("Plan updated: 2 items done").

## Testing

Contract tests for the card row (layout, collapse, actions, literal text); parser round-trip
and spoof tests for the envelope; mapper tests per kind with and without resolvable ids;
slash command tests (local commands never reach the agent); plan service, tools and
authorisation tests (only the owning agent, bounded sizes), a property test that any
sequence of plan calls keeps positions unique and ordered; Team panel browser tests; the
seam test extended for the new hooks.

## Calls made here, open to correction

- The user does not edit the plan in the panel.
- `/usage` opens the existing Usage page rather than drawing usage inline.
- Card content prefers stored data over prompt text.
- Existing transcripts without envelopes keep rendering as they do now.
