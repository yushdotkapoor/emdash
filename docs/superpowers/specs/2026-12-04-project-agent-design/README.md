# Project Agent: design

Status: draft for approval. Date: 2026-12-04.

Paths are relative to the repo root; `app/` means `apps/emdash-desktop/`.

## 1. Intent

Emdash runs many agents side by side, but the user is the only coordinator: they
create each task, write each prompt, read each result and decide the next step.
A **Project Agent** takes that job. The user gives it a goal; it spawns workers,
prompts them, reads their findings, decides what happens next, and reports back
with evidence. The user can open any worker and talk to it, but does not have to.

The model is Amazon Agent Spaces' "project agent": a rules-governed manager that
talks to its workers directly.

## 2. Goals, non-goals, anti-goals

### Goals

1. A Project Agent can spawn workers, each with a role, a brief, a model tier and
   a set of rules, and each visible nested under the Project Agent.
2. A per-project **rule set** (pre-commit steps, required reviews before push,
   anything else) that the user edits in the UI. The Project Agent can propose
   changes; the user accepts or rejects them.
3. Rules reach workers through their prompt. The Project Agent anticipates what
   a worker will do and hands it the rules that apply. (Decided by the user.)
4. Independent review: reviewers are fresh sessions that see the diff and the
   rules but not the implementer's reasoning.
5. Structured findings: every worker reports a summary plus evidence, and the
   Project Agent builds on those reports (investigate, then process, then
   implement, then review).
6. Model choice per worker by tier, with a stated reason, and escalation when a
   worker struggles. Haiku is the Light tier's default, and no other tier's. (Decided by the user
   on 2026-12-08, replacing "Haiku is never used by default", to keep cheap work cheap.)
7. Messaging: worker to worker, worker to Project Agent, Project Agent to
   Project Agent.
8. The chat GUI is the default surface. Project Agents and workers always use it.
9. Tested and robust: unit, database, property, browser and end-to-end
   orchestration tests, none of which need a real provider CLI.
10. **SSH projects are first-class.** Remote projects are the user's primary
    use, so everything above works the same on a remote host as locally, and
    is tested against the Docker remote stack. (Decided by the user.)

### Non-goals for this version

- Decision-making while the app is closed or disconnected. The Project Agent's
  next step needs the desktop. Remote workers keep running without it, and
  their reports are held on the host and delivered on reconnect.
- App-enforced git gates. Nothing blocks a commit or push; see goal 3.
- Workers spawning their own emdash workers (one level of hierarchy only).
- Terminal (PTY) workers.
- Sharing rules through `.emdash.json`. Rules live in the desktop database.
- Providers other than Claude and Codex. Others may work if they support chat
  mode and HTTP tool servers, but only these two are tested.

### Anti-goals

- Workers that hang forever on a permission prompt nobody sees.
- Rules that are paraphrased or dropped on their way to a worker.
- A second, parallel session system. Everything runs on the existing chat (ACP)
  runtime, tasks, worktrees and conversations.
- Agents that message each other in an unbounded loop.

## 3. Constraints found in the codebase

These were verified by reading the code and they shape the design.

- **Chat mode exists but is off by default.** `preferredConversationType`
  defaults to `'pty'` (`app/src/core/features/conversations/contributions/settings.ts`).
- **Every conversation belongs to a task**, and every task to a workspace
  (a worktree or the repository root). There are no task-less conversations.
- **Creating a task or chat conversation starts nothing.** Worktree activation
  (`TaskService.provisionWorkspace`) and `acp.startSession` are triggered by the
  renderer today. Automations are the one headless precedent
  (`packages/core/src/runtimes/automations/node/ports/session-start.ts`).
- **Chat mode has no auto-approve.** The only lever is the provider's own `mode`
  option (Claude: `default`, `acceptEdits`, `auto`, `bypassPermissions`; Codex:
  `read-only`, `workspace-write`, `agent`, `agent-full-access`). A pending
  permission blocks the session indefinitely.
- **Tool servers are per session in the protocol** but emdash only reads them
  from the provider's own config (`SessionMaterializer.resolveSessionMcpServers`).
  There is no per-conversation hook and no emdash-hosted tool server today.
  Both Claude and Codex adapters accept HTTP tool servers.
- **One provider process per provider + cwd + environment.** Anything
  per-conversation placed in `env` forks a separate process, so tokens must
  travel in the per-session tool-server entry, not in env.
- **Sessions idle out after 60 minutes** and their transcript becomes unreadable
  until woken. Output must be captured when a turn ends.
- **Model option values are whatever the live provider reports** (Claude: `sonnet`,
  `opus`, `fable`, `haiku`, full ids). Values the provider does not offer are
  silently reset to its default. The plugin `modelOptions` lists are for the
  terminal path and must not be used.
- **Sharing a workspace is risky.** Archiving a task deactivates its workspace
  on the host, which kills every session under that path unless another task
  provisioned in main memory shares it.
- **The sidebar is a flat virtualized list** (`app/src/core/features/workbench/browser/sidebar/`).
- **Task deletion is a hard delete**; cascades must run in code so sessions are
  stopped and worktrees removed.
- **Runtimes must not depend on other runtimes** (`agents/architecture/core-modules.md`);
  cross-runtime workflows belong to the application host.
- **On an SSH host, sessions run on the remote machine.** The workspace server
  (`apps/workspace-server/`) is an independent daemon that hosts the ACP runtime
  and the provider CLIs. The desktop reaches it over an SSH-forwarded Unix
  socket. A server on the desktop cannot be reached from a remote provider CLI.
- **The daemon cannot call the desktop.** Wire traffic is client to server;
  the server pushes only through live models and event streams, and nothing is
  held for a disconnected client. The one "callback" precedent
  (`creationAdmission`) is answered locally on the daemon, not by the desktop.
- **The daemon is versioned and released separately** (`PROTOCOL_VERSION`,
  currently `13.3.0`, in `packages/core/src/workspace-server/versions/index.ts`).
  New procedures and optional fields are a minor bump, and the desktop must
  check `agreedMinor` before using them. Remote hosts install the daemon from a
  release channel pointer; `EMDASH_WORKSPACE_SERVER_ARTIFACTS_URL` overrides the
  source for development builds.
- **Remote sessions outlive the desktop.** Quitting the app does not stop them.

## 4. Approaches considered

1. **A real agent session with emdash-provided tools (chosen by the user).** The
   Project Agent is a chat conversation with a manager brief. Emdash gives it
   tools to spawn, message and read. Workers get a smaller tool set. Emdash owns
   hierarchy, routing and rules. Works across providers; every worker is a full
   conversation the user can open.
2. **A fixed pipeline engine.** The app runs coded stages and the model fills in
   prompts. Predictable, but cannot anticipate or re-plan.
3. **The provider's built-in subagents.** Cheapest, but workers are not
   independent: no own worktree, one provider, no cross-agent messaging, no
   takeover.

Option 1 was picked because the value asked for is judgment (anticipating rules,
choosing models, deciding the next step), which option 2 cannot give, combined
with independent, inspectable workers, which option 3 cannot give.

## 5. Design

### 5.1 Shape

```mermaid
flowchart LR
  subgraph Desktop
    User --> UI[Chat, sidebar, Team panel, Rules editor]
    Orch[Orchestrator service in main] --> DB[(App DB: agents, workers, rules, messages, findings)]
    Orch --> LiveModel[Team live model] --> UI
  end
  subgraph Host [Host: this machine, or the remote workspace server]
    Channel[Agent channel runtime: loopback tool server + durable queue]
    ACP[ACP runtime] --> PA[Project Agent session]
    ACP --> W1[Worker session]
    PA -->|tool calls| Channel
    W1 -->|report findings, message| Channel
  end
  Orch <-->|Wire: pending calls, respond, register sessions| Channel
  Orch -->|Wire: create, start, prompt, observe| ACP
```

Two pieces:

- A new desktop slice, `app/src/core/features/project-agent/`, with schemas in
  `app/src/core/primitives/project-agent/api/`. The orchestrator is a slice
  service in the desktop main process, attached per host the way
  `AcpAgentStatusBridge` is (`app/src/main/core/acp/agent-status-bridge.ts`,
  registered in `app/src/main/bootstrap/boot/phases/gateway.ts`). It reaches
  every host through the `RuntimeBroker`, so one code path serves local and SSH
  projects.
- A new host-scoped runtime, `packages/core/src/runtimes/agent-channel/`, run as
  a worker on the desktop for local projects and on the workspace server for
  SSH projects. It is the only part that sits next to the provider CLIs. It
  depends on no other runtime; the desktop composes it with ACP.

### 5.2 What a Project Agent and a worker are, concretely

- **Project Agent** = a task of a new type `'project-agent'` on the project's
  repository root (`workspace: repository-instance`, `git: none`), with one chat
  conversation. A project may have several.
- **Implementer worker** = its own task of a new type `'agent-worker'` with a new
  worktree, and one chat conversation.
- **Investigator worker** = an extra chat conversation on the Project Agent's own
  task (repository root). Read-only by brief and by permission mode.
- **Reviewer worker** = an extra chat conversation on the implementer's task, so
  it sees that worktree. Read-only by brief and by permission mode. It is created
  fresh, with a brief built only from the diff range, the original goal and the
  rules. It never receives the implementer's transcript.

Reviewers and investigators are conversations rather than separate tasks because
separate tasks sharing a worktree can have their sessions killed by a sibling's
archive (constraint above).

The parent/child relationship lives in the slice's own tables, not in a new
column on `tasks`. `tasks.type` gains two values so existing lists can filter.

### 5.3 Data model (the slice's own database)

The tables live in a **standalone SQLite store owned by the slice**
(`userData/project-agent.db`) with its own Drizzle migrations folder and its own
`db:generate` target, not in the app database. The app database's numbered
migrations change upstream constantly, and a fork-only migration there would
collide with every new upstream migration (see 5.17). The editor's
crash-recovery store is the precedent for a standalone desktop store. `tasks.type`
is free text, so the two new task types need no app-database migration.

Consequences: there are no foreign keys into the app database. Rows carry
`project_id`, `task_id` and `conversation_id` as plain ids; project deletion is
handled in code through the existing project-delete hook, and a startup sweep
removes rows whose project no longer exists.

JSON columns use the versioned-schema helpers. Column lists are indicative; the
builder finalises them.

| Table | Purpose | Key columns |
|---|---|---|
| `project_agents` | One row per Project Agent | `id`, `project_id`, `task_id`, `conversation_id`, `name`, `provider`, `status`, timestamps |
| `project_agent_workers` | One row per worker | `id`, `project_agent_id`, `task_id`, `conversation_id`, `owns_task`, `role` (`investigator`, `implementer`, `reviewer`, `custom`), `title`, `brief`, `tier`, `tier_reason`, `provider`, `requested_model`, `effective_model`, `rules_snapshot` (the exact rule texts handed over), `target_worker_id` (reviewers), `status`, timestamps |
| `project_agent_rules` | The per-project rule set | `id`, `project_id`, `title`, `body`, `category` (`pre-commit`, `review-before-push`, `general`), `applies_to_roles`, `applies_when` (free-text hint), `enabled`, `position`, `origin` (`user`, `agent`), `revision` |
| `project_agent_rule_proposals` | Changes proposed by a Project Agent | `id`, `project_id`, `project_agent_id`, `kind` (`add`, `edit`, `remove`), `rule_id`, `payload`, `rationale`, `status` (`pending`, `accepted`, `rejected`) |
| `project_agent_settings` | Per-project configuration | `project_id` (PK), `config`: tier mapping per provider, worker autonomy, max concurrent workers, default provider |
| `project_agent_messages` | Agent-to-agent message log | `id`, `project_id`, `from_ref`, `to_ref`, `body`, `in_reply_to`, `created_at`, `delivered_at` |
| `project_agent_findings` | Structured worker reports | `id`, `worker_id`, `summary`, `outcome` (`done`, `blocked`, `failed`, `needs-decision`), `evidence` (list of claim + source), `open_questions`, `artifacts` (branch, commits, files), `source` (`reported`, `captured`), `created_at` |

Worker status: `spawning`, `running`, `awaiting-input`, `reported`, `failed`,
`stopped`. Transitions are a small explicit state machine with property tests.

The store gets its own migration test. The app database, its fixtures and
`migration-identities.json` are not touched.

### 5.4 The agent channel

The agent channel is the host-scoped runtime `agent-channel`. On whichever host
the sessions run, it serves a loopback HTTP tool server (MCP, streamable HTTP)
built with `@modelcontextprotocol/sdk` (already in the lockfile via
`packages/plugins`; adding it to `packages/core` is the only dependency change).
It follows the `TuiHookServer` pattern: bind `127.0.0.1` on an ephemeral port.

The channel knows nothing about projects, rules or workers. It authenticates a
caller, validates the tool input, and relays the call to the desktop. All
decisions are the orchestrator's.

- **Wire contract** (desktop is the client, as for every runtime):
  - `registerSession({ conversationId, toolset, displayName })` returns the
    tool-server entry (URL plus an authorization header) for that conversation.
  - `unregisterSession({ conversationId })`.
  - `pendingCalls`: a live model of tool calls awaiting an answer. It is a live
    model, not an event stream, because events are not held for a disconnected
    client.
  - `respond({ callId, result | error })`.
- **Two kinds of tool call.**
  - *Deliver-and-acknowledge* (`report_findings`, `send_message`): the channel
    writes the call to a durable queue on the host and answers the agent at
    once. The desktop drains the queue whenever it is connected. A remote worker
    that finishes while the laptop is asleep loses nothing.
  - *Request-and-wait* (`spawn_worker`, `list_rules`, `get_findings` and the
    rest): the call waits for `respond`. If the desktop does not answer within a
    bounded time, the agent gets a typed "coordinator offline, retry later"
    error.
- **Identity.** Each registered conversation gets its own random bearer token.
  The desktop maps the conversation to `{ projectId, projectAgentId, workerId | null }`
  and picks its `toolset`; the channel only knows conversation and toolset.
  Tokens are compared in constant time and never logged.
- **Surviving a channel restart.** A running session's tool-server entry is
  fixed when the session starts. The channel therefore persists its
  registrations (token hashes only, never the tokens) and its port, and rebinds
  the same port on restart. If it cannot, the affected conversations are
  reported as channel-lost and the orchestrator marks those workers `failed`.
- **Injection.** `acpStartInputSchema` (`packages/core/src/runtimes/acp/api/schemas.ts`)
  gains an optional `mcpServers` field. `SessionMaterializer.resolveSessionMcpServers`
  merges it with the provider's own servers. The desktop fills it in
  `resolveConversationRuntimeTarget`
  (`app/src/core/features/conversations/node/wire-controller.ts`) through a small
  registration point exported from the conversations slice's `api/node`, so the
  conversations slice does not import the project-agent slice. It is re-supplied
  on every attach; ACP never persists it in session intents.
- **Protocol.** The new runtime and the new optional field are additive.
  `PROTOCOL_VERSION` is **not** bumped in the fork: upstream bumps it often, and
  a fork-only "13.4" would mean something different from upstream's 13.4. The
  feature is detected by capability instead. See 5.16.
- **Tools for the Project Agent:** `spawn_worker`, `list_workers`,
  `get_findings`, `send_message`, `read_messages`, `stop_worker`,
  `escalate_worker`, `list_rules`, `propose_rule_change`, `list_project_agents`.
- **Tools for a worker:** `report_findings`, `send_message` (to its Project Agent
  or a named peer on the same team), `read_messages`, `list_peers`,
  `request_review`.

All tool inputs are validated with zod. Every tool returns a structured result or
a typed error the model can act on.

### 5.5 Spawning a worker

`spawn_worker({ role, title, brief, tier, tierReason, ruleIds, provider?, targetWorkerId?, baseRef? })`:

1. Validate: concurrency limit, role-specific requirements (a reviewer needs
   `targetWorkerId`), rule ids exist and are enabled.
2. Resolve the rules: every enabled rule whose `applies_to_roles` includes the
   role, plus the `ruleIds` the Project Agent chose. Snapshot their text.
3. Resolve the model: tier, then the per-provider mapping, then check against
   the advisory catalog (`ProviderSettingsService`).
4. Create the session's home:
   - implementer: a task of type `'agent-worker'` with a new worktree, composing
     the exported `prepareCreateTask` / `commitCreateTask` / `finalizeCreateTask`
     steps (the automations adoption path is the precedent). Branch names come
     from `resolveTaskBranchName` / `resolveBranchPrefix` called in main.
   - investigator or reviewer: `createConversation` on the existing task.
5. Provision the workspace in main (`taskService.provisionWorkspace`), which also
   keeps the task "in memory" and so protects shared workspaces.
6. Compose the prompt (below) and start the session headlessly:
   `acp.attach`, then `acp.startSession({ mode: 'fresh', options, initialQueue, mcpServers, env })`.
   Unlike the automations path, `env` is included.
7. Insert the worker row, update the team live model, return
   `{ workerId, effectiveModel }` to the Project Agent.

The call returns once the session is started, not when the worker finishes.

**Prompt composition is done by the app, not by the Project Agent.** The worker's
first prompt is a fixed template: role preamble, the Project Agent's brief, the
rule texts verbatim under a "Rules you must follow" heading, and the reporting
protocol (call `report_findings` with evidence before ending). The Project Agent
chooses which rules; it never retypes them. This is what keeps rules from being
paraphrased or lost.

### 5.6 Observing workers and collecting findings

The orchestrator subscribes to each live worker's `session` state
(`remote` + `observe` on `acpApiContract.session`).

- **Turn finished** = `!isGenerating && queuedPrompts.length === 0 && pendingPermissions.length === 0`.
- A worker has many turns and may file many findings; each `report_findings`
  call stores one. A worker in `reported` goes back to `running` when a new turn
  starts.
- **Only assigned turns owe a report.** The orchestrator records the `promptId`
  of every prompt it sends as an assignment: the initial brief, a message from
  the Project Agent, an escalation. A turn started by one of those owes a
  report. Turns started by the user typing in the worker's chat, or by a peer
  worker's message, owe nothing: no reminder is sent and the Project Agent is
  not woken, unless the worker chooses to call `report_findings`.
- When an assigned turn ends with a report, the finding is stored with
  `source: reported` and the worker becomes `reported`.
- When it ends without one, the orchestrator sends one reminder prompt. If the
  next turn still has no report, it reads the last assistant message with
  `loadHistory` and stores it as `source: captured`.
- Whenever a finding is stored, the Project Agent is sent a prompt: "Worker X
  reported", with the summary, outcome and evidence. That is what wakes it to
  decide the next step.
- `lastTurnErrored` or a closed session marks the worker `failed` and the Project
  Agent is told, with whatever output exists. A worker that already `reported` is
  left as it is (revised 2026-12-09): its work is done, and an idle session ending
  on an app quit is no failure. A message from its Project Agent starts it again.
- The lists put a finished worker away once its task item is closed, or when it has
  none. A failed or stopped worker is also put away once a newer worker took its
  open item over (added 2026-12-09).

Findings are captured at turn end because idle sessions become unreadable.

### 5.7 Messaging

`send_message({ to, body, inReplyTo? })` stores the message, then delivers it as
a prompt to the recipient through `acp.sendPrompt` (after `attach`, since a
suspended recipient must be woken). If the recipient is mid-turn the existing
prompt queue holds it. Delivered text is wrapped and labelled:
`[Message from <name> (<role>)] ...`, so the recipient can tell it from user
input.

Addressing rules: a worker may message its own Project Agent and peers under it.
A Project Agent may message its workers and any other Project Agent in the app
(found with `list_project_agents`).

Loop guard: a per-pair rate limit and a per-team message budget per hour. When
either trips, the send fails with a typed error and the team shows a warning.
Limits are constants the builder picks, with tests.

### 5.8 Permissions and autonomy

A per-project **worker autonomy** setting maps to provider modes:

| Setting | All worker roles |
|---|---|
| Supervised | Claude `default`, Codex `read-only`: the worker asks before acting |
| Balanced (default, pending the user's confirmation) | Claude `auto` (Claude decides which actions are safe), Codex `agent` (its default; the adapter does not offer `workspace-write`) |
| Autonomous | Claude `bypassPermissions`, Codex `agent-full-access` |

The mode is always set explicitly, which also avoids Claude's plugin default that
rewrites `auto` to `default`.

Investigators and reviewers are read-only **by brief, not by mode**: they must be
able to run tests and linters, which a read-only mode would block or turn into a
prompt per command. Their brief forbids editing, committing and pushing.

**Emdash's own tools never prompt.** Providers ask before calling tool-server
tools in most modes, which would stall every `report_findings` or `spawn_worker`.
This must hold while the desktop is disconnected, or a remote worker could not
even file its report, so it is decided on the host: a tool-server entry injected
through `acpStartInput.mcpServers` may be marked `trusted`, and the ACP runtime
resolves a permission request with the allow-once option when, and only when,
its tool call targets a trusted injected server. Every other permission is left
alone. The match is on the server identity the app injected, not on a tool name
a model could imitate. This changes a documented invariant
(`agents/architecture/acp-runtime.md`: the broker never chooses an option), so
that document is updated, the change is called out as high-risk, and it gets
its own tests, including that a look-alike tool from another server is not
auto-resolved. The first build step of phase 2 is a spike against the real
Claude and Codex adapters to confirm how each reports these requests; if a
provider offers a native way to pre-allow one server, that is used instead.

For any other pending permission, the orchestrator marks the worker
`awaiting-input`, the status rolls up to the Project Agent's sidebar row, and the
user answers in that worker's chat as today. The Project Agent never answers
permission prompts on a worker's behalf.

The Project Agent's own session uses the mode the user picks when creating it, and the
Standard tier's model.

### 5.9 Model tiers

| Tier | Used for | Claude default | Codex default |
|---|---|---|---|
| Light | reading, lookups, narrow investigation, re-checking a small change | `haiku` | provider default until the user maps it |
| Standard | deep investigation, implementation, reviews | `opus` | provider default until the user maps it |
| Max | the hardest work | `fable` | provider default until the user maps it |

- The mapping is per project and per provider, editable in the settings UI from
  the provider's reported model list.
- Haiku is the default of the Light tier only.
- The Project Agent's own session runs on the Standard tier's model, not the provider default.
  The user can switch it from the chat.
- A rule can constrain tiers in plain language (for example "reviewers run on
  Standard or above"); the Project Agent's brief tells it to honour such rules.
- `tier_reason` is required on every spawn and shown on the worker.
- After the session starts, the orchestrator compares the session's reported
  model with the requested one. A mismatch (the provider reset an unknown value)
  is recorded as `effective_model` and shown as a warning.
- `escalate_worker({ workerId, tier, reason })` changes the model on the live
  session with `acp.setOption` and sends a follow-up prompt.

### 5.10 Rules

- **Rules are project-specific.** Each project has its own rule set. There is
  no global or shared rule list; changing one project's rules never affects
  another. (Decided by the user.)
- A rule is a title, a body in plain language, a category, the roles it always
  applies to, an optional "applies when" hint, and an enabled flag.
- New projects are seeded with three editable rules: a pre-commit rule (run the
  project's format, lint, typecheck and tests before committing), a
  review-before-push rule (an independent adversarial review by a fresh reviewer
  must pass before pushing), and an evidence rule (every claim in a report cites
  a file, command or output).
- Selection has two parts: rules whose roles match are always attached by the
  app; the Project Agent adds any others it anticipates the worker needs, using
  the "applies when" hints. The handed-over set is snapshotted on the worker row.
- `propose_rule_change` creates a pending proposal. The user accepts or rejects
  it in the rules editor; accepting applies it with `origin: agent`.
- Edits use an optimistic revision check so the UI and a proposal cannot
  silently overwrite each other.

### 5.11 How a goal ends: review, push and integration

- An implementer commits on its own branch in its own worktree. When it is ready
  it calls `request_review`. The Project Agent spawns a reviewer on that task,
  with the diff taken against the branch's base ref.
- The reviewer's finding goes to the Project Agent, which sends the verdict to
  the implementer: fix and request review again, or go ahead.
- After a passing review the implementer pushes its own branch. Whether it also
  opens a pull request is decided by the project's rules; the seeded
  review-before-push rule says to push the branch and not open a pull request
  unless a rule or the user asks.
- The Project Agent never merges, and has no integration tools. Several
  implementers produce several branches. `baseRef` on `spawn_worker` lets the
  Project Agent start one worker from another worker's branch when work must
  stack.
- The goal ends with the Project Agent's report to the user: what was done,
  which branches exist, review outcomes, and the evidence. Merging is the
  user's.

### 5.12 The Project Agent's own brief

A fixed manager brief is sent as hidden context with the user's first message.
It tells the Project Agent to: delegate rather than do the work itself; start
with investigation when facts are missing; read findings before deciding; hand
each worker the rules it will need; pick the lowest tier that fits and say why;
require an independent review before any push; and report to the user with the
evidence its workers gathered. The brief is a versioned constant in the slice,
with a snapshot test.

### 5.13 Lifecycle and recovery

- **Restart, local host.** Local sessions die when the app quits. On startup the
  orchestrator loads non-terminal local workers and marks them `stopped` with
  reason `app-restart`. When the user reopens a Project Agent, it is told which
  workers were interrupted and can resume them (`sendPrompt` wakes the saved
  session) or respawn. Nothing auto-resumes on boot.
- **Reconnect, SSH host.** Remote sessions keep running while the desktop is
  closed, asleep or offline. Whenever a host attaches (app start, SSH
  reconnect), the orchestrator reconciles: it re-registers sessions with the
  channel, drains the queued reports and messages in order, reads each worker's
  session state, and brings rows up to date. Workers are never marked stopped
  just because the desktop was away. The Project Agent then receives the
  backlog as normal "worker reported" prompts. Draining is idempotent: each
  queued call has an id and is applied at most once.
- **Host offline.** While a project's host is unreachable, its Project Agents
  and workers show as disconnected, and spawn, stop and message actions fail
  with a typed error.
- **Stop.** `stop_worker` cancels the turn and terminates the session; the
  worktree and transcript stay.
- **Archive or delete a Project Agent.** The existing `TaskService` hooks fire
  in the background after the fact, so they cannot order a cascade. Instead the
  slice owns a blocking operation: stop all workers, archive or delete the
  worker-owned tasks through the normal operations (which remove worktrees),
  then the Project Agent's task. `TaskService.archiveTask`, `deleteTask` and
  `deleteTasks` route tasks of type `'project-agent'` to it through one small
  registered handler, so the tasks slice does not import this slice. It is
  best-effort: a worker that fails to stop or a worktree that cannot be removed
  does not abort the rest, and leftovers are reported the way
  `WORKTREE_NOT_REMOVED` is today. In a bulk delete, workers that belong to a
  selected Project Agent are handled by its cascade, not separately. The delete
  confirmation states how many workers and worktrees will go. No database-level
  cascade between tasks.
- **Deleting a worker task directly** marks the worker row `stopped` and tells
  the Project Agent.
- **Provider process crash** closes every session on that process; each affected
  worker becomes `failed` and the Project Agent is told.

### 5.14 User interface

```
▾ my-project
    ◆ Release manager            ● working   (Project Agent)
        ├ Investigate flaky test   ✓ reported   Light
        ├ Fix retry logic          ● working    Standard
        └ Review: fix retry logic  ◌ queued     Standard
    ○ some ordinary task
```

- **Chat by default.** `preferredConversationType` default becomes `'acp'`,
  unconditionally and independent of the Project Agents setting, because the
  user asked for the GUI as the default surface. Providers without chat support
  keep using the terminal, which the existing `agentSupportsAcp` check already
  does. A stored explicit choice is kept; the builder verifies the settings
  store distinguishes "chose terminal" from "never set", and if it cannot,
  unset users simply move to chat.
- **Create.** A "New Project Agent" action in the project view and command
  palette opens a modal: name, provider, permission mode.
- **Sidebar.** New row kinds for a Project Agent and its workers. Workers are
  indented under their Project Agent, are not draggable out of it, are ordered by
  creation, and are excluded from the top level, the pinned strip and the
  project task list's default filter. The Project Agent row is collapsible
  (persisted in a new sidebar memento version) and shows a rolled-up status with
  priority awaiting-input, then working, then error, then completed. Clicking a
  worker opens its task and focuses its conversation tab.
- **Team panel.** In a Project Agent's task view, a "Team" tab beside
  Conversations / Changes / Files lists workers with role, tier and reason,
  rules handed over, status and findings (summary, outcome, evidence list), plus
  the message log.
- **Worker banner.** A worker's chat shows a one-line header: its Project Agent,
  role, tier and model (with the mismatch warning when present), and the number
  of rules, expandable to the rule texts.
- **Rules editor.** A "Project Agent" section in the project's Settings tab:
  the rule list (add, edit, delete, reorder, enable switch), pending proposals
  with accept and reject, the tier mapping per provider, worker autonomy and
  the concurrency limit. It is modelled on the Prompt Library screen
  (`app/src/core/features/library/browser/prompts/prompt-library-view.tsx`) and
  uses only `@emdash/ui` components.
- In the Project Agent's transcript, its tool calls render with the existing
  generic tool-call row. A dedicated "worker" row is a later improvement.

### 5.15 Gating

One app setting, "Project Agents", default on. When off, the create action, the
sidebar rows, the Team tab and the settings section are hidden and the agent
channel does not start.

### 5.16 Remote hosts: versions and delivery

- **Feature detection by capability.** After connecting to a host the desktop
  calls the channel's `describe` procedure. A daemon without the runtime (any
  official build, at any protocol minor) answers "unknown procedure", and the
  desktop treats that host as not supporting Project Agents: creating one there
  is disabled with a message to update the workspace server. Nothing else about
  that host changes. `agreedMinor` is not used for this.
- **Where the daemon comes from.** Remote hosts download the daemon themselves
  from the desktop's `installBaseUrl`, which defaults to upstream's
  `https://releases.emdash.sh/workspace-server`
  (`app/src/core/services/hosts/node/settings.ts`). A fork build of the desktop
  therefore installs the official daemon today.
- **Fork-hosted daemon.** The fork publishes its own daemon to its public
  GitHub Releases and its desktop's default `installBaseUrl` points there. The
  existing "update workspace server" flow then works unchanged: it reads the
  pointer, offers an update when the version is newer, and the host downloads
  and installs it. A new script, `apps/workspace-server/scripts/publish-fork.ts`,
  packages the targets, creates the release, uploads the archive, checksum and
  `install.sh`, and moves the pointer. It runs only when the user runs it.
  - To verify first: that the installer's paths (`<base>/<version>/<file>` and
    `<base>/channels/stable/protocol-<major>.json`) map onto GitHub release tags
    named `<version>` and `channels/stable`. Fallback: an orphan branch served
    through `raw.githubusercontent.com`, which matches the layout exactly but
    has a 100 MB per-file limit.
  - To verify: whether a stored `installBaseUrl` setting overrides the new
    default on machines that already have one, and reset it if so.
- **Build target.** The user's SSH hosts are Linux x86-64, so the publish
  script builds `linux-x64` by default. This machine is an Apple silicon Mac
  with Docker Desktop and Buildx installed and running, so the build runs
  locally under emulation through the existing `pnpm run package --target
  linux-x64 --verify`. If the emulated build proves too slow or unreliable, the
  fallback is a manually triggered GitHub Actions workflow on the fork (Actions
  is enabled there); it is not added unless needed.
- **Fork version numbers.** Updates are offered only for strictly newer
  versions, and prerelease versions sort below their release. The fork's
  artifact version is the next upstream patch with a fork prerelease, for
  example upstream `0.1.18` gives `0.1.19-fork.1`, `0.1.19-fork.2`, and after
  upstream reaches `0.1.19` the fork moves to `0.1.20-fork.1`. This is always
  above the official version it was built from and above every earlier fork
  build. The publish script computes it.
- **Worker registration.** The new runtime is registered in both
  `app/src/main/gateway/desktop-workers.ts` and
  `apps/workspace-server/src/gateway/workspace-workers.ts` as an **optional**
  worker, like LSP and provider usage: it starts on first use and is excluded
  from required readiness, so a fault in it cannot stop a host from coming up.
  It is added to the worker manifest and packaging and mounted under
  `workspaceWireContract`.
- **Shared hosts.** On a multi-user remote machine other local users can reach
  a loopback port. The bearer token is the protection; no tool is reachable
  without it.

### 5.17 Staying in sync with upstream

The fork regularly merges `generalaction/emdash` `main`, and upstream moves fast
(frequent app-database migrations and protocol bumps). The feature is shaped so
those merges stay cheap.

- **New code lives in new files.** The desktop slice, the primitives, the
  `agent-channel` runtime and the publish script are all new directories that
  upstream does not touch.
- **No fork-only edits to numbered sequences.** No app-database migration and
  no `PROTOCOL_VERSION` bump (5.3, 5.4).
- **Shared files get small, isolated hooks.** The unavoidable edits to upstream
  files are each a few lines calling into the slice: the two worker graphs, the
  ACP start input and materializer, the ACP permission path, the conversation
  runtime target, the three manifests, the task-service route for Project Agent
  tasks, the sidebar row model, the task-view tab list, the project settings
  panel, the chat-default setting and `installBaseUrl`. These are listed in one
  place, `agents/integrations/project-agent.md`, with the reason for each, so a
  merge conflict in any of them is quick to resolve.
- **A sync check.** One command, `pnpm run test:project-agent`, runs the
  feature's node, database and channel tests plus a seam test asserting each
  hook above is still wired. It is the check to run after every upstream merge.
- **Order after an upstream merge:** merge, run the sync check, build the app,
  then publish the daemon with the publish script. The user's
  `~/.local/bin/emdash-update` script lives outside the repo; the plan ends
  with the exact lines to add to it, and does not edit it.
- **Upstream protocol major bumps** need nothing special: the publish script
  reads the major from the code and writes that major's pointer.
- **If upstream later ships something equivalent,** the capability probe keeps
  working against either daemon, and the fork-only pieces can be retired one
  seam at a time.

### 5.18 Switching a chat to another provider (added 2026-12-08)

Why: to carry on when Claude hits its usage limit, and to have work checked by a
different provider's model. Decided by the user: the history moves as a transcript
file, the app asks before it switches (never automatic), and reviews go to the other
provider by default.

- **Choosing the provider (revised 2026-12-09).** The chat's model picker lists the
  other provider's models (Claude and Codex) under the chat's own. Picking one asks
  "Continue on Codex?" and nothing moves before the user confirms. The user rejected
  one-way "Continue on X" buttons in menus, so there are none.
- **Same place, same turns.** The app attaches the old session, exports its transcript and
  writes it to `~/.emdash/handoffs/` on the chat's host (outside every repository, so it is
  never committed; written through the host's file API, so remote hosts need no new
  workspace server): as `<new conversation id>.turns.json`, which the new chat shows above
  its own turns in the normal chat view followed by a "Continued on Codex" notice, and as
  readable Markdown, `<old conversation id>-<time>.md`, for the new agent. A chat that
  itself continued another one carries those earlier turns along. The new chat (same task,
  same title, the picked model) opens in the old one's place, and the old chat is deleted.
  Its first prompt shows only "Continue where we left off."; the instruction to read the
  Markdown first goes as hidden context. Tool output is cut at 4,000 characters per call in
  the Markdown (builder's call); messages are kept whole, and the agent can rerun a tool.
- **Team chats move their record.** A worker or Project Agent keeps its id; its
  conversation and provider change, and messages, inbox and reports follow. A worker gets
  its autonomy's mode and its tier's model on the new provider; a Project Agent gets the
  mode of the same autonomy level and the picked model, and its hidden brief is sent again
  with the first prompt. The app starts the new session itself for a Project Agent and for
  a worker still at work, since nobody may have the chat open; a worker that already
  reported or stopped stays so until its Project Agent messages it. Moving a Project
  Agent's chat offers a checked "Also move its N workers at work" box (workers first).
- **Asked, not automatic.** When a chat's last turn ends with the provider's limit message
  ("You've hit your … limit · resets …"), a banner above the chat says so and its "Choose a
  model" button opens the model picker. Codex's "try again in …" wording is read the same
  way.
- **Codex models come from the host's Codex CLI.** codex-acp runs the `codex` found on the
  host. An old CLI offers old models and may not answer at all (seen with 0.142.5 on
  2026-12-09); upgrading the CLI is the fix.
- **Cross-provider reviews** (project setting, on by default): a reviewer starts on a
  provider other than its implementer's. If that provider cannot start on the host, the
  reviewer runs on the implementer's provider and the Project Agent is told.
- Not covered: automatic switching, terminal (PTY) chats, providers other than Claude and
  Codex.

### 5.19 Voice input in chat (added 2026-12-11)

Why: macOS dictation mishears the user, misses context and misspells project words
(names, plan items, file names), which makes talking to the Project Agent frustrating.
Decided by the user: recognition stays on the Mac and costs nothing (no paid cloud
service), and the user took the recommended approach below.

- **Approaches.** (1) Picked: Emdash runs whisper.cpp's `whisper-server` as a helper with
  Whisper large-v3-turbo, kept loaded on the GPU (Metal), and gives each recording the
  project's words as a hint. (2) Whisper inside the chat window on WebGPU (transformers.js):
  no helper, but a large new dependency, slower, and hint support is unclear. (3) Parakeet
  v3 through sherpa-onnx: fastest and best on clean English, but a native module and no
  word hints, which are the fix for the spelling problem. Dropped: Apple's SpeechAnalyzer
  (about Whisper-small accuracy, no better than today) and cloud models (paid).
- **Where.** A mic button in the composer of every ACP chat; the Project Agent's chat is one
  of them (my call: same composer, no reason to limit it). Click to start, click again to
  stop, Esc cancels. A toggle command gives it a shortcut (keys: builder's call). While
  recording, the button shows it and the elapsed time; then "Transcribing…". The text is
  inserted at the cursor and never sent by itself, so the user can fix it first.
- **The project's words.** Each recording goes with a prompt listing words to expect, in
  this order: the user's own list, the project name and this chat's task name, in a team's
  chats the open plan items then the worker titles, and last the file names this chat's
  recent tool calls touched, newest first (my call: read from the chat already on screen,
  so SSH projects need no host call). Whisper reads only about 224 tokens of prompt, so the
  list is cut from the end to fit. Whisper keeps the last tokens of a longer prompt, so the
  prompt is written in reverse order and the user's own list ends it (found in review).
- **The user's own list** is one list for the whole app (my call), edited from a "Words…"
  item next to the mic button and stored the way the fork keeps its other UI state (a
  memento), so no upstream settings schema changes.
- **The helper.** It runs on the computer running Emdash, in the main process, also for
  SSH projects: audio never leaves the machine. `whisper-server` is found on PATH (Homebrew
  `whisper-cpp`, already installed here); when it is missing, the button says how to
  install it. It starts on first use, bound to `127.0.0.1` on a free port, spawned with an
  argument list and no shell; it stays loaded and stops after 15 idle minutes (builder's
  call) and when the app quits. If it dies, the next recording starts it again.
- **The model.** `ggml-large-v3-turbo-q8_0.bin` (874 MB, sha256
  `317eb69c11673c9de1e1f0d459b253999804ec71ac4c23c17ecf5fbe24e259a1`) from
  `huggingface.co/ggerganov/whisper.cpp`, downloaded on first use after the user agrees,
  with progress, into the app's data folder. It is checked against the hash when the
  download ends and by size at each start; a broken download is redone. My call: q8_0 is close to the full model's accuracy at half
  its size.
- **Audio.** The chat records the microphone (Emdash already has the macOS microphone
  permission) as 16 kHz mono WAV, so no ffmpeg is needed, and hands it to the main process,
  which posts it to the helper with the prompt. Language is English (my call: fixing it
  avoids misdetection on short clips). A recording under half a second or near silence
  inserts nothing, because Whisper invents words for silence. No audio is written to disk.
  A recording stops by itself at 5 minutes, which keeps it under Wire's 16 MB frame.
- **Errors.** A denied microphone points to System Settings › Privacy & Security ›
  Microphone. A failed transcription says why and keeps the recording so "Try again" works.
- **Not a team feature.** Voice input shows whether or not Project Agents are on (5.15),
  since it serves every chat (my call). On Windows and Linux it works wherever
  `whisper-server` is on PATH; the install hint names Homebrew only on macOS and links to
  whisper.cpp elsewhere.
- **Upstream hooks.** None in `packages/ui`: the mic sits in the composer's existing
  `configurationControls` slot beside the model picker, and the text goes in through the
  editor's `insertMention` with `insertText`, which inserts plain text at the cursor. The
  hooks (the panel, the contract and controller manifests, the scope catalog, the
  bootstrap) go in the hook list of `agents/integrations/project-agent/README.md`.
- Not covered: voice commands, other languages, terminal (PTY) chats, cloud models. Words
  appearing while talking were left out here and added on 2026-12-16: see 5.21, which
  replaces this section where the two differ (recording, inserting, cancelling).

### 5.20 Agent logos in the sidebar and the Tasks panel (added 2026-12-12)

Why: the user cannot tell which agent (Claude Code, Codex, Pi, ...) runs each task and each
worker without opening it. Conversation lists and chat tabs already show the agent's logo;
the left sidebar and the Tasks panel's worker list do not.

- **Approaches.** (1) Picked: reuse `StackedAgentLogos`, the existing logo stack with the
  agent's name on hover, already used by the project task list. (2) A bare `AgentIcon`: no
  hover name, and a task with several agents would need its own stacking. (3) Text labels:
  take width the sidebar does not have.
- **Where (approved by the user).** Before the name on every sidebar task row, Project Agent
  rows included: one logo per agent among the task's conversations, overlapping when the
  task mixes agents. Before the name on every sidebar worker row and every worker card in
  the Tasks panel: the worker's own agent. Hovering a logo shows the agent's name.
- **Upstream hook.** The sidebar task row (`task-item.tsx`) gains one line; it goes in the
  hook list of `agents/integrations/project-agent/README.md` and the seams guard.
- Not covered: logos in the command palette or other lists that already show them.

### 5.21 Live voice input (added 2026-12-16)

Why: the user does not want to stop the recording before seeing any text. Words must appear
in the composer while they talk.

- **Approaches.** (1) Picked by the user: keep the same model and helper and transcribe the
  recent audio again about once a second, correcting the text in place. Measured on this Mac
  with synthetic speech: 0.3 s per pass for a short clip, 0.5 s for 28 s of audio. (2) A
  preview strip above the composer: reading in one place, editing in another. (3) A
  streaming-only model: a new engine, probably without the word hints.
- **Live text.** Words go in where the cursor was when recording started (a selection is
  replaced) and the last ones may change as more is heard. The composer takes focus, so
  Enter sends. Typing anywhere else leaves both alone. When the user changes the live text
  itself it becomes theirs: it is not corrected again, and new words go on after it. While
  they are typing there the caret waits before the new words, so no word is split; 1.5 s
  after the last key it goes along again. One undo takes the dictation out; if the user
  edited during it, undo goes back step by step, down to a replaced selection.
- **Long recordings.** Once the audio not yet settled passes 20 s, sentences that ended at
  least 5 s ago are locked in and their audio is dropped, so a pass stays under 30 s of
  audio, Whisper's window. Quiet longer than 1 s is cut out before the model hears it,
  because Whisper invents words for silence; nothing is sent while nobody speaks.
- **Stop** (mic, shortcut, the 5 minute limit, or the input device going away) runs one last
  pass. If it fails, the text so far stays and "Try again" redoes the rest. A failed pass
  during the recording ends live updates only; the last pass covers what is missing.
- **Esc** removes the live text of that recording and brings back a replaced selection. Undo
  brings the text back. An open menu or popover, or another field with the cursor in it, gets
  Esc first and the recording goes on.
- **Sending while recording** sends what is on screen and stops the microphone. So does
  anything else that replaces the whole composer.
- **Annotations** (fixed 2026-12-16). With the cursor in an annotation's text box, in its card or
  in the list above the composer, the words go there, by the same rules. Esc takes them out and
  leaves the card open. Adding, removing or sending the annotation stops the microphone. Undo does
  not cover words dictated there.
- **Leaving the chat** stops the recording like the mic does: the text finishes in that
  chat's draft (my call: 5.19 dropped it, but now the user has already seen it).
- **Segments.** The helper returns timed segments, whose text carries its own leading space.
  Joining them as they come also fixes words split in two ("restart ed").
- **Upstream hooks.** `PromptEditorModel` in `packages/ui` gains `openLiveText`, and its
  `clear`, `setText` and `dispose` end it; the range itself lives in a fork file beside it.
- Not covered: marking unsettled words with a colour, other languages, voice commands.

### 5.22 Effort per tier and complete briefs (added 2026-12-16)

Why: workers took their effort from the user's own Claude settings, which pinned Opus to
`xhigh`. In Anthropic's published coding runs `xhigh` solved about 4 points more than `medium`
for over three times the cost, and running low and redoing only the failures at `high` solved
as much as `xhigh`. Work has to finish, so the saving goes to first tries, not to checks.

- **Settings.** Per provider, an effort for each tier, for reviewers and for the Project Agent.
  Claude defaults: light and standard `medium`; max, reviewers and the Project Agent `high`.
  Codex stays on the provider's setting. Projects with stored settings get these defaults too.
  "Provider default" leaves the host's own setting in charge.
- **Applied** when a session starts, as the provider's own option (`effort`,
  `reasoning_effort`) after the model. A model without that level runs at its default. Running
  sessions are left alone.
- **Failed work** is redone by the same worker: `escalate_worker` takes an optional `effort`.
  With the worker's current tier only the effort changes. Next step up is the tier.
- **Briefs.** The Project Agent's brief (version 4) and `spawn_worker` name what each brief
  holds: goal and why, what is known, what to hand back, sources and limits, and a "Done when"
  check. Project Agents made earlier see only the tool description.
- Remote hosts offer `effort` on `escalate_worker`, and the new descriptions, once their
  workspace server is updated. The efforts sessions start with work without it.

### 5.23 The mic key (added 2026-12-16)

Why: the user wants the mic key (F5) to start voice input in an Emdash chat, not macOS dictation.
In a terminal there is no chat to type into, and macOS dictation works there, so it keeps the key.

- **Approaches.** (1) Picked: while a chat can use it, remap the key to F20 with macOS's
  `hidutil`. No permission, no dependency, and other apps keep the key. (2) An event tap: needs
  the Accessibility permission and a native module. (3) Ask the user to change the dictation
  shortcut in System Settings: macOS still keeps the key to itself.
- **Use.** The key starts and stops dictation in the chat on screen that was used last, from
  anywhere in the window but a terminal. While recording it stops that recording, wherever the
  focus is.
- **When macOS keeps it.** With the focus in a terminal, with no chat on screen, or with the chat
  behind a dialog. The renderer tells the main process each time this changes (`setMicKey`).
- **Other remaps** on the keyboard are kept. If the mic key already has another job, or two
  keyboards have different remaps, Emdash leaves them alone.
- **Giving it back.** Also when another app comes to the front and on quit. After a crash the key
  stays F20 until Emdash starts again or the Mac restarts, as `hidutil` remaps do not survive a
  restart.

### 5.24 Tones when the mic turns on and off (added 2026-12-16)

Why: the user wants to hear that the mic is on or off without looking, as macOS dictation does.

- Two soft notes of a quarter second, made by the app: up once the mic is listening, down once it
  has let go. They sound however the recording started or ended (button, shortcut, mic key, Escape,
  the five-minute limit, a lost input device). A mic that never opened makes no sound.
- The mic can hear the start tone, and Whisper makes a word of a lone tone. So the first 0.4 s
  does not count as a sign of speech. It is still transcribed when speech follows.
- The Sound setting does not cover them: it is for agent events. There is no switch for them.

### 5.25 Model and effort of a reused worker (added 2026-12-16)

Why: a reused worker kept the model and effort it had, whatever its next job was. Workers from
before efforts came back at the host's own setting, mostly `xhigh`, and one raised to max stayed
there for lookups.

- **The job says what it needs.** `send_message` from a Project Agent to its own worker takes
  `tier`, the lowest tier the job needs, and `effort`. Both are stored with the message and applied
  when it is delivered, after the session has started and before the prompt, also for a stopped or
  failed worker. Without `effort` the tier's effort is used. Without either, only a worker that has
  no saved effort gets its tier's one, and not in the middle of a job.
- **Emdash picks the cheaper way** (`api/reuse.ts`). A job that needs more always moves the worker
  up. A job that needs less moves it down only when that costs less; otherwise the worker keeps its
  model and tier. A cache belongs to one model, so a switch reads the whole history anew, and so
  does staying once the cache is gone, an hour after the last request.
- **The estimate** uses list prices, the size of the worker's history, how long it has been idle and
  the average follow-up job. Replayed on 975 past follow-up jobs it cost no more than always staying
  or always switching, for each pair of models. A model without a listed price (Codex) is never
  switched to save money.
- **Effort alone keeps the cache**: in transcripts on this Mac, 4 of 4 changes of effort did and 4
  of 5 changes of model did not.
- **Kept with the worker**: its effort (`list_workers` shows it), the size of its history and when
  it last worked.
- **A model the user picked in the worker's chat** is left alone. A model or effort set by emdash is
  now saved with the chat; before, an escalated worker that was stopped came back on its old model.
- **A refused model** does not hold up the job: it runs on the model the worker had, and the Project
  Agent is told.
- Remote hosts take `tier` and `effort` once their workspace server is updated.

## 6. Security

- The agent channel binds to `127.0.0.1` on the host with per-conversation
  bearer tokens. Tokens travel in the per-session tool-server entry, never in
  environment variables, ACP session intents, the desktop database or logs. The
  channel stores only token hashes.
- The trusted-server auto-approval (5.8) is scoped to servers the desktop
  injected and marked; it cannot be requested by a provider config or a model.
- A token grants only its own team's tools and addresses. Cross-project access is
  limited to Project-Agent-to-Project-Agent messages.
- Briefs, findings and messages are model-written text. They are stored and
  rendered as untrusted content and delivered inside a labelled wrapper.
- Worktree paths, branch names and spawn environments go through the existing
  helpers. No new shell construction.
- High-risk areas touched and to be called out in the PR: the ACP start input
  and permission path, headless session spawning, the workspace-server worker
  graph and packaging, and the daemon download location.

## 7. Testing

No test needs a real provider CLI.

- **Unit (node):** prompt composition, rule selection, tier resolution,
  permission-mode mapping, the worker state machine, message addressing and the
  loop guard, the orchestrator against `makeAcpHarness()` / `FakeAcpAgent`
  (`packages/core/src/runtimes/acp/node/acp-test-support.ts`).
- **Database:** repositories and operations against real SQLite
  (`*.db.test.ts`), plus the migration test.
- **Property (fast-check):** the worker state machine (no illegal transitions,
  terminal states stay terminal), rule revisions and proposals (accept and
  reject are idempotent; concurrent edit and accept never lose a change),
  message delivery (every stored message is delivered at most once and in order
  per pair), sidebar row derivation (every worker appears exactly once, under
  its Project Agent).
- **Agent channel runtime:** an MCP client from the SDK calls the loopback
  server over a memory Wire pair: authentication, tool visibility per toolset,
  input validation, typed errors, the durable queue (acknowledged calls survive
  a restart and are delivered once), request-and-wait timeout when no client
  answers, and registrations surviving a channel restart.
- **ACP runtime:** the new `mcpServers` input is merged and passed to
  `newSession` / `loadSession`, and absent input changes nothing. Trusted-server
  permission resolution, and its negative cases.
- **Disconnection (property and scripted):** workers report while the desktop
  is detached; on reattach every report is applied exactly once and in order,
  whatever the interleaving of disconnects, channel restarts and reports.
- **Capability detection:** a daemon without the channel runtime disables the
  feature on that host and affects nothing else; the workspace-server worker
  graph and aggregate contract tests; the channel worker failing to start does
  not block host readiness.
- **Fork delivery:** version-number computation (always above upstream and
  above earlier fork builds), pointer and layout generation, and an install
  from the generated layout on the Docker remote stack.
- **Seam test:** each hook into an upstream file listed in 5.17 is still wired.
- **Remote end-to-end:** the scripted flow below, run against the Docker remote
  stack with a daemon built from the branch, including a desktop disconnect
  mid-run.
- **End-to-end orchestration:** a scripted fake agent drives a full flow through
  the real channel and orchestrator: spawn an investigator, report, spawn an
  implementer, request review, spawn a reviewer, report. Asserts rows, prompts
  sent and Project Agent wake-ups. Also: missing report then reminder then
  capture; pending permission; worker failure; restart recovery.
- **Browser:** sidebar nesting and status roll-up, the Team panel, the rules
  editor and proposals (`*.browser.test.tsx` with `seedSliceWire`).
- **Manual smoke** with real Claude at the end, recorded in the handoff notes.
- Gate before handoff: `pnpm run format`, `lint`, `typecheck`, then
  `EMDASH_TEST_SKIP_BROWSER=1 pnpm run test` and the sharded browser run.

## 8. Build order

Each phase leaves the app working and is independently testable.

1. **Foundations.** Primitives and schemas, tables and migration, repositories,
   rules and settings service, wire contract and controller, team live model.
2. **Agent channel.** The `agent-channel` runtime (tool server, identities,
   durable queue, wire contract), registered as a worker on the desktop and the
   workspace server; the `mcpServers` injection and trusted-server permission
   path in ACP; capability detection; the fork publish script and its
   verification on the Docker remote stack.
3. **Orchestrator.** Spawner, prompt composer, session observer, findings
   capture, message router, permissions, tier resolution and escalation, host
   attach and reconnect reconciliation. Built and tested against local and
   remote hosts from the start, not ported afterwards.
4. **Workspace UI.** Chat default, create flow, sidebar nesting and roll-up,
   Team panel, worker banner.
5. **Rules UI.** Settings section, rule editor, proposals, tier mapping.
6. **Hardening.** Restart recovery, archive and delete cascades, property and
   end-to-end tests, the remote end-to-end run on the Docker stack with a
   branch-built daemon, agent docs under `agents/`.

Work happens on a feature branch off `main`; the uncommitted SSH changes on
`main` are left untouched.

## 9. Left to the builder

- Exact column types, indexes and versioned-schema shapes.
- Whether the team live model is `cell` + `expose` or `family` + `query` + poke.
- Loop-guard limits and the default concurrency limit (suggested: 4).
- Tool description wording and the exact brief texts.
- How the conversations slice exposes the tool-server registration point.
- Component breakdown inside the Team panel and rules editor.
