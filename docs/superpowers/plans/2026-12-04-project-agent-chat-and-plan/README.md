# Project Agent chat cards, emdash commands and plan: implementation plan

**Spec:** `docs/superpowers/specs/2026-12-04-project-agent-chat-and-plan-design/README.md`
(read it first; it and the first spec's constraints apply).

## Global constraints

- Branch `feat/project-agent`. Never push, publish, open a PR or run release commands.
- New code in new files where possible; every line added to an upstream file is a hook that
  must be added to `seams.test.ts` and the hook table in
  `agents/integrations/project-agent/README.md`.
- No change to the app database (`apps/emdash-desktop/drizzle/`). The plan lives in the
  slice's own store; generate its migration with the slice's generate script, never by hand.
- Text written by a model or carried in a prompt renders as literal text, never markdown/HTML.
- Tests first, watched failing, for every behaviour. Commit per task, Conventional Commits.
- Do not touch `src/core/services/ssh/**`.

## Pinned interfaces (all groups code against these exactly)

**Envelope** (`apps/emdash-desktop/src/core/primitives/project-agent/api/event-envelope.ts`):

```ts
export type EmdashEventKind =
  | 'worker-report' | 'worker-failed' | 'worker-stopped' | 'team-change'
  | 'agent-message' | 'delivery-problem' | 'reminder' | 'brief' | 'notice';
export type EmdashEvent = {
  kind: EmdashEventKind;
  id: string;                 // unique per event
  workerId?: string; findingId?: string; planItemId?: string;
  fromAgentId?: string; messageId?: string;
};
export function withEnvelope(event: EmdashEvent, body: string): string;
// first line: [emdash-event kind=worker-report id=... worker=... finding=... plan-item=... from=... message=...]
export function parseEnvelope(text: string): { event: EmdashEvent; body: string } | null;
```

Ids in the envelope match `[A-Za-z0-9_-]{1,64}`; anything else makes `parseEnvelope` return null.

**Card item** (`packages/chat-ui/src/model.ts`), exactly the `ChatEventCard` type in the spec,
added to the `TranscriptItem` union, plus
`ChatCommands.onEventAction?: (arg: { itemId: string; actionId: string }) => void`.

**Plan** (`primitives/project-agent/api/types.ts`):

```ts
export type PlanItemStatus = 'planned' | 'in-progress' | 'in-review' | 'done' | 'blocked' | 'dropped';
export type PlanItem = {
  id: string; projectAgentId: string; title: string; detail: string;
  status: PlanItemStatus; position: number; workerIds: string[]; note: string | null;
  createdAt: number; updatedAt: number;
};
```

Team view: each entry of `TeamView.agents` gains `plan: PlanItem[]` (ordered by `position`).
Tools (manager toolset, delivery `wait`): `plan_set { items: { id?: string; title: string;
detail?: string }[] }` returning `{ items: PlanItem[] }`; `plan_update { itemId, status?,
title?, detail?, note?, position? }` returning `{ item: PlanItem }`; `get_plan {}` returning
`{ items: PlanItem[] }`. `spawn_worker` and `send_message` gain optional `planItemId`.
Limits: 200 items per agent, title 200 chars, detail 4,000, note 2,000.

**Mapper registry** (`conversations/api/browser/chat-item-mappers.ts`):

```ts
export type ChatItemMapper = (item: TranscriptItem, ctx: { conversationId: string; projectId: string; taskId: string }) => TranscriptItem | null; // null = leave as is
export const chatItemMappers: { register(mapper: ChatItemMapper): () => void; map(item, ctx): TranscriptItem };
export type ChatEventActionHandler = (arg: { itemId: string; actionId: string; conversationId: string }) => boolean;
export const chatEventActions: { register(handler): () => void; run(arg): boolean };
```

**Local slash commands** (`conversations/api/browser/local-slash-commands.ts`):

```ts
export type LocalSlashCommand = { name: string; description: string;
  available(ctx: { conversationId: string; taskId: string; projectId: string; providerId: string }): boolean;
  run(ctx: same): void | Promise<void> };
export const localSlashCommands: { register(command): () => void; list(ctx): LocalSlashCommand[] };
```

## Groups

| Group | Work | Starts |
| --- | --- | --- |
| G1 | Event card row in `@emdash/chat-ui`: model type, unit definition with measured layout, styles from theme tokens, collapse via the shared disclosure state, action buttons, Storybook story, contract tests | now |
| G2 | Backend: envelope helper and parser; every orchestrator-sent prompt goes through `withEnvelope`; plan store migration, repo, tools in the channel and handlers, authorisation and limits, `planItemId` on spawn and message, manager brief text, team view `plan` | now |
| G3 | Local slash commands: registry, merge into the composer menu under "Emdash", unknown-command hint, `/usage` (opens the existing Usage settings page) | now |
| G4 | Desktop mapping and plan UI: mapper and action registries wired into the ACP chat store and view; project-agent mapper for envelopes and emdash tool calls; `/team` and `/plan` commands; Plan section in the Team panel; sidebar progress count | after G1 and G2 merge |
| G5 | Independent adversarial review of the whole follow-up | after G4 |
