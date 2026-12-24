# Project Agent: fork seams

Project Agents exist only in this fork (`yushdotkapoor/emdash`). This page lists what the fork
keeps outside upstream's code paths, so an upstream merge stays cheap. Design:
`docs/superpowers/specs/2026-12-04-project-agent-design/README.md` (sections 5.16 and 5.17).

## Fork-hosted workspace server

A remote machine downloads the workspace server itself, from the desktop's
`remoteMachine.installBaseUrl`. Upstream's daemon has no `agent-channel` worker, so the fork
publishes its own build to its GitHub Releases and its desktop points there by default.

| What | Where |
| --- | --- |
| Default base URL | `FORK_BASE_URL` in `apps/emdash-desktop/src/core/services/hosts/node/fork-install-base-url.ts` |
| The same value for the scripts | `FORK_BASE_URL` in `apps/workspace-server/scripts/fork-layout.ts` (a test fails if they differ) |
| Version numbering | `apps/workspace-server/scripts/fork-version.ts` |
| Layout and `gh` commands | `apps/workspace-server/scripts/fork-layout.ts` |
| The command you run | `apps/workspace-server/scripts/publish-fork.ts` (`package:fork`, `publish:fork`) |
| Stored-setting upgrade | `apps/emdash-desktop/src/core/services/hosts/node/install-base-url-upgrade.ts` |

Two upstream files carry a hook for this:

- `apps/emdash-desktop/src/core/services/hosts/node/settings.ts`: the default `installBaseUrl` is
  `process.env['EMDASH_WORKSPACE_SERVER_ARTIFACTS_URL'] ?? FORK_BASE_URL`. Upstream's line ends in
  its own URL. On a conflict keep the import and `FORK_BASE_URL`.
- `apps/emdash-desktop/src/main/bootstrap/boot/phases/infrastructure.ts`: one call to
  `upgradeStoredInstallBaseUrl` before `appSettings.get('remoteMachine')`, and its import.

The installer (`provision/installer.ts`) and `apps/workspace-server/install.sh` are unchanged.
`install.sh` still names upstream as its own default, which the desktop never uses because it
always passes `--base-url`. A manual install must pass it too:

```bash
version=0.1.19-fork.1
base=https://github.com/yushdotkapoor/emdash/releases/download
curl -fsSL "$base/$version/install.sh" | sh -s -- --base-url "$base" --version "$version"
```

### How the URLs map

The installer requests four paths under the base URL. GitHub serves a release asset at
`https://github.com/<owner>/<repo>/releases/download/<tag>/<file>`, and a tag may contain a slash,
so each directory of the layout is one release and each file is one asset:

| Installer path | Release tag | Asset |
| --- | --- | --- |
| `channels/stable/protocol-<major>.json` | `channels/stable` | `protocol-<major>.json` |
| `<version>/install.sh` | `<version>` | `install.sh` |
| `<version>/emdash-workspace-server-<version>-linux-x64.tar.gz` | `<version>` | the archive |
| `<version>/<archive>.sha256` | `<version>` | the checksum |

Version releases are immutable: `gh release create` fails if the tag exists, and the script never
passes `--clobber` for them. The pointer is the only file that is replaced. It is uploaded last,
so a machine is never told about a version it cannot download.

What has been checked, and how:

- Confirmed on a public repository that uses slash tags
  (`kubernetes-sigs/kustomize`, tag `kustomize/v5.4.3`): GitHub serves the asset at the unencoded
  URL with a 302 to `release-assets.githubusercontent.com`, and every download form the installer
  uses follows it: `curl -fsSL -- <url>`, `curl -fsSL --output <file> -- <url>`,
  `curl -fL --output <file> -- <url>`, `wget -qO- -- <url>` and `wget -O <file> -- <url>`
  (curl 7.88.1 and GNU Wget 1.21.3 on Debian 12). A missing asset fails all of them.
- Confirmed by tests against the real functions
  (`apps/emdash-desktop/src/core/services/hosts/node/fork-install-base-url.test.ts`):
  `validateInstallBaseUrl` accepts the base URL and the installer builds exactly the URLs in the
  table. `install.sh` accepts any `https://` base URL.
- Confirmed on the Docker remote (2026-12-04): the layout `package:fork` writes was copied as it
  is into local minio and installed on an x64 container by the desktop provisioner. The daemon
  reported `0.1.19-fork.1` and answered `agentChannel.describe` with
  `{ "version": 1, "toolsets": ["manager", "worker"] }`. Steps:
  `apps/workspace-server/docs/docker-remote.md`, "Fork Build".
- Not confirmed until the first real publish: that `gh` creates the two releases on this fork with
  these tag names, that replacing the pointer with `--clobber` is served without a stale copy, and
  an install on a real machine from GitHub. The checks below cover the first two.

### Version numbers

The desktop offers an update only when the pointer's version is strictly newer by SemVer than the
installed one (`isNewerRelease`), and a prerelease sorts below its release. A fork build is a
prerelease of the patch after the upstream version it contains:

| Upstream `apps/workspace-server/package.json` | Already published | Next fork version |
| --- | --- | --- |
| `0.1.18` | none | `0.1.19-fork.1` |
| `0.1.18` | `0.1.19-fork.1`, `0.1.19-fork.2` | `0.1.19-fork.3` |
| `0.1.19` | `0.1.19-fork.3` | `0.1.20-fork.1` |

So a fork build is above the upstream version it was built from and above every earlier fork
build. `publish-fork.ts` computes it from `package.json` and the fork's release tags. Do not write
a fork version into `package.json`; that file keeps upstream's number, which keeps merges clean.

The scheme passes every check on the install path. Tests run the real ones: `releaseVersionSchema`
and `validateReleaseVersion`, `validatePackageVersion`, the pattern in `install.sh`,
`validateWorkspaceServerVersion`, and `isNewerRelease`.

One consequence: upstream's own `0.1.19` sorts above `0.1.19-fork.N`. A machine that already runs
an upstream daemon newer than the fork's base is not offered the fork build. Merge upstream and
publish again; the new fork version is above it.

### What the desktop does

- The base URL is read once at startup. A change needs an app restart.
- On connect, a daemon that is running and speaks the desktop's protocol major is kept. Nothing is
  updated automatically.
- When no daemon is running and none is installed, or the installed one has an older protocol
  major, the desktop installs the pointer's version and starts it. A new machine therefore gets
  the fork daemon on first connect.
- In the machine's settings, the "Workspace Runtime" row shows `Runtime v<version>`. The card
  below it asks the machine to fetch the pointer (cached for five minutes; "Check for updates"
  fetches again) and offers an update when the pointer's version is newer. Updating installs that
  version, then stops and starts the daemon.
- A machine whose daemon lacks the agent channel answers `agentChannel.describe` with "unknown
  procedure". The desktop reports that host as `needs-update` for Project Agents and changes
  nothing else about it.

A machine that already runs upstream's daemon keeps it until you update it from that card.

### A stored base URL

A stored `remoteMachine.installBaseUrl` overrides the default
(`apps/emdash-desktop/src/main/bootstrap/boot/phases/install-base-url-upgrade.db.test.ts` shows
it). The settings store saves only values that
differ from the default and the app has no control that edits this one, so a stored copy of
upstream's URL is unlikely, but it would keep that desktop on upstream's daemon. At startup
`upgradeStoredInstallBaseUrl` drops a stored value equal to
`https://releases.emdash.sh/workspace-server` once, so the default applies. It records completion
in the app database's `kv` table under `workspace-server-fork:installBaseUrlUpgrade`. Any other
stored URL is kept. No app-database migration is involved.

## Publishing

Run from `apps/workspace-server/`. Docker Desktop must be running, and `gh` must be signed in with
write access to the fork.

```bash
pnpm run package:fork               # build and lay out. Cannot publish.
pnpm run publish:fork               # the same, then print the gh commands. Publishes nothing.
pnpm run publish:fork -- --publish  # build, lay out, create the release, move the pointer.
```

Each run packages `linux-x64` with `--verify` (the daemon is started and stopped in a
`debian:bookworm-slim` container), then writes `dist-artifacts/fork-layout/`. Every `gh` command
names `--repo yushdotkapoor/emdash`, so `gh` cannot fall back to the parent repository. Options:
`--target <target>` (repeatable; default `linux-x64`), `--version <X.Y.Z-fork.N>`,
`--skip-package` (lay out an archive that is already in `dist-artifacts/`; needs `--version`),
`--out <directory>`.

Measured on this Apple silicon Mac (Docker Desktop 28.5.1, emulated `linux/amd64`, Node and
ripgrep downloads already cached): `pnpm run package:fork` took 1 minute 35 seconds. The archive
is 88 MB.

The release tags are created on the fork's default branch, not on the built commit. The release
notes name the commit.

### Checks after the first publish

The script prints these with the real version. Both must answer `200` after redirects:

```bash
curl -fsSLI -- https://github.com/yushdotkapoor/emdash/releases/download/channels/stable/protocol-13.json
curl -fsSLI -- https://github.com/yushdotkapoor/emdash/releases/download/0.1.19-fork.1/install.sh
```

Then confirm the pointer names the version you published:

```bash
curl -fsSL -- https://github.com/yushdotkapoor/emdash/releases/download/channels/stable/protocol-13.json
```

After the second publish, run that last command again. If it still shows the previous version,
GitHub is serving a stale pointer and the fallback below applies.

### Fallback: an orphan branch

If GitHub does not serve the slash tag as expected, the same layout works from a branch, because
`dist-artifacts/fork-layout/` is already the directory tree the installer reads:

1. Create an orphan branch (for example `workspace-server-releases`) whose root is the contents of
   `dist-artifacts/fork-layout/`, and push it to the fork.
2. Change `FORK_BASE_URL` in both files of the table above to
   `https://raw.githubusercontent.com/yushdotkapoor/emdash/workspace-server-releases`.

Limits: GitHub rejects files over 100 MB in a branch and the archive is 88 MB, so this has little
room. `raw.githubusercontent.com` caches for about five minutes, so a moved pointer is seen late.
Every published archive stays in the branch history.

To try another location without a rebuild, start the app with
`EMDASH_WORKSPACE_SERVER_ARTIFACTS_URL=<base url>`.

## Code hooks in upstream files

The feature's own code is in new folders: `packages/core/src/runtimes/agent-channel/`,
`apps/emdash-desktop/src/core/primitives/project-agent/`,
`apps/emdash-desktop/src/core/features/project-agent/`, and the fork scripts under
`apps/workspace-server/scripts/`. It reaches the rest of the app through the lines below. When an
upstream merge conflicts in one of these files, keep the fork's lines.
`apps/emdash-desktop/src/core/features/project-agent/node/seams.test.ts` fails if a hook is lost.

Paths under "Desktop" are relative to `apps/emdash-desktop/src/`.

| File | What the fork adds |
| --- | --- |
| **Core** `packages/core/src/runtimes/acp/api/schemas.ts` | `mcpServers` on the session start input |
| `packages/core/src/runtimes/acp/node/runtime/mcp-servers.ts` | `mergeInjectedMcpServers` |
| `packages/core/src/runtimes/acp/node/runtime/session-materializer.ts` | merges injected servers, records trusted names |
| `packages/core/src/runtimes/acp/node/runtime/session-manager.ts` | auto-allows calls to trusted injected servers |
| `packages/core/src/runtimes/acp/node/runtime/conversation-handle.ts`, `conversation-types.ts` | carry the injected list and trusted names |
| `packages/core/src/services/runtime-broker/api/contract.ts` | mounts `agentChannel` on the host runtimes |
| `packages/core/package.json`, `tsdown.config.ts` | exports and the MCP SDK dependency |
| `packages/core/src/runtimes/conversations/node/runtime.ts` | publishes `records` as diffs; upstream resends the whole map, briefs included, on each change (`runtime.test.ts` fails without it) |
| **Workspace server** `src/gateway/workspace-workers.ts`, `worker-manifest.ts`, `src/api/controller.ts`, `src/runtime/paths.ts`, `scripts/package.ts` | run and bundle the optional `agent-channel` worker |
| **Desktop** `main/gateway/desktop-workers.ts`, `runtime-broker.ts`, `core/manifests/node/workers.ts` | run the `agent-channel` worker locally |
| `main/bootstrap/boot/phases/services.ts`, `gateway.ts`, `infrastructure.ts`, `boot/wiring.ts` | boot the service and orchestrator (with a `notify` hook into the notification service and a `modelsOf` reader of the stored provider models), follow host attach and detach, run the install URL upgrade |
| `core/manifests/` (`controllers`, `domain-contracts`, `settings-contributions`, `browser-contributions`, `scope-catalog`, `command-catalog`, `command-palette-catalog`, `memento-catalog`) | register the slice's contributions |
| `core/features/conversations/node/wire-controller.ts` | consults `sessionMcpServerProviders`; exports `resolveHeadlessAcpStartInput`; the `switchDeps` block, `switchProvider`, `conversationProviderSwitch.set(...)`, the `acp.switchProvider` and `acp.earlierTurns` handlers and `describeError` (provider switch) |
| `core/features/conversations/api/contract.ts` | `acp.switchProvider` and `acp.earlierTurns` |
| `core/features/conversations/contributions/browser.ts` | registers the usage-limit banner (`usageLimitChatBanner`) |
| `core/features/conversations/contributions/settings.ts` | chat (`acp`) is the default transport |
| `core/features/conversations/browser/acp/acp-chat-tab-provider.tsx` | hosts chat banners |
| `core/features/conversations/browser/acp/acp-chat-panel.tsx` | emdash slash commands in the composer: the `useLocalSlashCommands(store, promptLibrary)` call and its import, `localSlash.interceptSubmit(value)` in `handleSubmit` (and its dependency), `localSlash.withLocalItems(...)` in `querySlashItems` (and its dependency), `onCommand={localSlash.onCommand}` on the composer, and `<UnknownSlashCommandHint />` above it |
| `core/features/conversations/browser/acp/acp-chat-store.ts` | chat items pass through the registered mappers: the `createChatItemMapping` import, the `_itemMapping` field, `this._itemMapping = createChatItemMapping(this);` in the constructor, `this._itemMapping.dispose();` in `dispose`, `this._itemMapping.page(this._withEarlierTurns(history.data))` around both `applyPage` arguments, and `this._itemMapping.source(...)` around the session state handed to `connectSession` |
| `core/features/conversations/browser/acp/acp-chat-store.ts` (provider switch) | `lastAssistantText` (field, `observable` entry, set at the end of `_syncMessageCount`) for the usage-limit banner; `modelPickerOpen` and `setModelPickerOpen`; `_earlierTurns`, `_loadEarlierTurns()` (called in the constructor) and `_withEarlierTurns(...)` around `history.data` at both `applyPage` sites |
| `core/features/conversations/browser/acp/acp-model-picker.tsx` | other providers' models: `OtherProviderModels`, the `providerName`/`otherProviders`/`onSwitchProvider` props of `ModelChoices` and the `switches` map in it, and the `otherProviders`/`onSwitchProvider`/`open`/`onOpenChange` props of `AcpModelPicker` |
| `core/features/conversations/browser/acp/acp-chat-panel.tsx` (provider switch) | `otherProviders` in `AcpChatPanel` (from `useChatModels(targetProvider, host)`) passed through `ComposerForStore`, `confirmProviderSwitch(...)` in the picker's `onSwitchProvider`, and the picker props that use them |
| `core/features/conversations/browser/acp/acp-chat-store.ts` (again) | prompts the app sent stay out of the queue list: the `chatItemMappers` import, `_isHostPrompt`, its filter in `queuedPrompts`, and the order built in `reorderQueuedPrompts` so hidden prompts keep their places |
| **Chat UI** `packages/chat-ui/src/model.ts`, `src/state/transcript.ts` | `ephemeral` on `ChatEventCard`; `withoutEphemeral` drops such cards when the active turn is committed or replaced |
| `core/features/conversations/browser/acp/acp-chat-panel.tsx` (again) | event card buttons: `onEventAction: (arg) => runChatEventAction(store, arg),` in the transcript commands, and its import |
| `renderer/index.css` | `--chat-fg-error: var(--foreground-destructive);` in the `.emlight` and the `.emdark` chat token blocks, so the danger card follows the app theme |
| `core/features/usage/contributions/settings-page.ts` | `import './slash-commands';`, which registers `/usage` |
| `core/features/tasks/api/node/task-service.ts`, `node/operations/createTask.ts`, `api/node/utils/utils.ts` | optional task `type`; the archive and delete interceptor |
| `core/primitives/tasks/api/tasks.ts`, `core/primitives/task-state/browser/task-state.ts` | task types `project-agent` and `agent-worker` |
| `core/features/tasks/` browser files (`types.ts`, `mementos.ts`, `delete-task-modal.tsx`, `task-titlebar.tsx`, `view/task-sidebar.tsx`) | the Tasks tab (id `team`) and the removal note |
| `core/features/workbench/browser/sidebar/` (`sidebar-store.ts`, `sidebar-virtual-list.tsx`, `task-item.tsx`), `window-scope.tsx` | nested worker rows; agent logos before each task name |
| `core/features/projects/browser/components/` (`active-project.tsx`, `task-list.tsx`, `settings-panel.tsx`) | the create button and the project settings section |
| `core/features/settings/browser/pages/general-settings-page.tsx` | mounts the feature's on/off switch (`ProjectAgentsSettingsRow`) |
| `core/services/hosts/node/settings.ts` | default download location is the fork |
| `scripts/db-generate.ts`, `package.json` | migrations for the slice's own database |
| `core/features/conversations/browser/acp/acp-chat-panel.tsx` (voice input) | `<ChatDictation chat={store} />` at the start of `configurationControls`, which now always renders (the model picker keeps its own condition) |
| `core/manifests/` (`domain-contracts`, `controllers`, `command-catalog`, `scope-catalog`) (voice input) | the `dictation` contract and controller, `DICTATION_COMMAND_DEFS`, `dictationScope` |
| `main/bootstrap/boot/phases/services.ts`, `boot/wiring.ts` (voice input) | create the dictation service (model folder `userData/models/whisper`) and pass it to the controllers; `bindMicKey` on macOS |
| `packages/ui/src/react/components/prompt-editor/prompt-editor-model.ts`, `components/index.ts` (voice input) | `openLiveText`, the `liveText` field, `this.liveText?.end();` in `setText`, `clear` and `dispose`, and the `LiveText` type export. The logic is in `live-text.ts` beside it |
| `main/core/utils/exec.ts` | `findExecutableOnPath` is exported, to find `whisper-server` |
| `core/features/tasks/contributions/browser/task-config/initial-conversation-section.tsx` (model lists) | the terminal model picker calls `useTerminalModels(...)` from `conversations/api/browser/provider-models.ts` instead of reading `capabilities.models` itself |
| **Repo** `tooling/oxlint/index.js`, `.oxlintrc.json` (model lists) | the `emdash/no-static-model-catalog` rule (`tooling/oxlint/rules/no-static-model-catalog.js`), on for `src/**/browser/**` and `src/renderer/**`, off for `provider-models.ts` |
| `packages/plugins/src/agents/helpers/acp-stdio.ts` (Pi chat) | the optional `rewrite` parameter of `connectStdioAcp`, applied to each message before `normalizeConfigUpdate` |
| `packages/plugins/src/agents/adapter-manifest.ts`, `impl/pi/index.ts`, `packages/plugins/package.json` (Pi chat) | `piAdapter` and `piSessionExtension` in the manifest; Pi's `acp` capability and behavior; `pi-acp`, pinned; the `./package.json` export, through which the extension's source is found. The logic is in `impl/pi/acp-updates.ts`, `acp-session.ts` and `session-extension.ts` |
| `main/core/acp/session-title-action.ts` (provider titles) | the `[emdash-event ` check in `deriveAcpSessionTitleAction`: providers that name a chat after its first message would use the brief |
| `packages/core/src/primitives/agent-env/api/index.ts` | `NODE_EXTRA_CA_CERTS` in `AGENT_ENV_VARS`, for providers behind a private certificate |
| `packages/core/src/runtimes/acp/api/models/prompt.ts` (Pi chat) | `withoutHiddenContext`, used by `impl/pi/acp-updates.ts` |
| **Repo** `package.json`, `pnpm-lock.yaml`, `patches/` (Pi workers) | the `pi-acp` entry of `pnpm.patchedDependencies` and its patch: `pi-acp` reports HTTP MCP support and passes the session's servers and `PI_ACP_EXTENSION` to `pi` |
| `renderer/tests/browser/acp-chat-startup-layout.test.tsx`, `core/features/conversations/browser/acp/local-slash-commands.browser.test.tsx` | mock `useDictationStatus` and `useProjectAgentTeam`, like every other hook the panel uses |

### Switching a chat's provider

The conversations slice holds the switch in files of its own: `api/node/provider-switch.ts`
(the `providerSwitchHooks` registry and the `conversationProviderSwitch` seam),
`node/switch-provider.ts` (the copied turns, the Markdown handoff and the switch itself),
`api/browser/provider-switch.ts` (the renderer call, usage-limit detection and the
`registerTeamSwitch` registry), `browser/acp/switch-provider-flow.ts` (the confirmation),
`browser/acp/earlier-turns.ts` (the copied turns placed in front of the history) and
`browser/acp/usage-limit-banner.tsx`. The Project Agent slice registers its hook in
`orchestrator.start()` (`node/orchestrator/provider-switch-hook.ts`) so a moved worker or
Project Agent points at its new chat, and its team switch from `contributions/browser.ts`
(`browser/team-switch.ts`).

The models the switch offers come from `api/browser/provider-models.ts`: what the other provider
last reported on the chat's host (the same cached catalogs the new-task picker uses), and the
plugin's built-in list only until it has reported. The built-in list is written when the app is
built, so it lacks any model a provider ships later. Renderer code reads model lists only through
that file; the `emdash/no-static-model-catalog` lint rule fails on any other read of
`capabilities.models`. Terminal sessions still use the built-in list (`useTerminalModels`),
because their ids are the CLI's own model flag values, which a chat's report does not give.

### Chat cards

The conversations slice gained three new files of its own, which carry the logic the hooks
above call: `api/browser/chat-item-mappers.ts` (the `chatItemMappers` and `chatEventActions`
registries), `browser/acp/chat-item-mapping.ts` (maps history pages and the live active turn,
splits a tool group around a call that became a card, and maps again when a mapper's data
changes) and `browser/acp/chat-event-action.ts`. The Project Agent slice registers its mapper,
its button handler and `/tasks` from `contributions/browser.ts`; the mapper lives in
`features/project-agent/browser/chat/` and reads the team through
`api/browser/team-directory.ts`.

What a Project Agent's team tells it (worker reports, messages, notices) does not go into its
session's prompt queue. The orchestrator stores each event in the agent's inbox
(`node/orchestrator/agent-inbox.ts`, table `project_agent_inbox`) and hands the inbox over
between turns: at once when the agent is free, otherwise as one `digest` prompt when its turn
ends. The team view carries what waits, and the chat shows it at the end of the running turn as
cards marked "Not read yet" (`chatItemMappers.registerTail`); a digest in the transcript is
drawn as one card per event (`chatItemMappers.registerExpander`).

The registry also takes a prewarm (`chatItemMappers.registerPrewarm`), which the chat's mapping
calls once when it is created, and hands each mapper the outcome of the turn an item is in
(`turnOutcome`). The Project Agent slice uses the first to start watching a project's team
before the chat's first page is mapped, and the second to leave a tool call alone that the
runtime marked done only because its turn was cancelled. While the "Project Agents" setting is
off the slice maps nothing and watches no team.

#### Tool call cards

A transcript tool item carries a tool's name, its status and the provider's id of the call
(`toolCallId`), but not its input, its result or its error text. The card of an emdash tool
call gets those from a record, with no change to upstream files:

1. Claude Code's MCP client sends the id of the tool use in the `_meta` of its `tools/call`
   request, under `claudecode/toolUseId`. `claude-agent-acp` reports the same id as the ACP
   `toolCallId`, which the transcript keeps on the tool item. Observed on 2026-12-04 with
   adapter 0.114.0 and Claude Code 2.1.337: two `spawn_worker` calls carried
   `toolu_...` ids equal to the `toolCallId` of their `tool_call` updates.
2. The channel's tool server checks the id's shape (`parseToolUseId`: letters, digits, `_` and
   `-`, at most 128) and puts it on the channel call as the optional `toolUseId`.
3. When the orchestrator answers a held call it stores a row in `tool_call_records` of the
   slice's own database (`node/orchestrator/tool-call-recorder.ts`): the id, the calling
   conversation, its Project Agent, the tool, whether it succeeded, the worker or plan item it
   was about (only one of that agent's own), and the error code and message of a refusal. A
   Project Agent keeps its newest 300; they go with the agent and the project.
4. The team view carries an agent's records (`toolCalls`). The mapper
   (`browser/chat/tool-cards.ts`) uses a record only when it has the item's id, the chat's
   own conversation, the chat's own Project Agent and the same tool, and is the only one.

The id is text the calling CLI wrote. It labels a record and decides nothing: who called comes
from the registered conversation, and a record is read only from the chat's own team.

The mapper knows a call is one of emdash's by its name. A provider reports an MCP call with
server and tool apart, as the tool name `mcp__emdash__<tool>`, or as the title
`emdash: <tool>`. The last is what claude-agent-acp really sends (an `unknown-tool-call`
named `emdash: spawn_worker`, read from the running app on 2026-12-06); until the mapper
accepted it, no call was ever drawn as a card. The name only chooses how a call is drawn. In a
turn that is still running, a completed call is a plain card at once and becomes the full one,
under the same id, when the team view with its record arrives.

What the user reads says "tasks" and "workers", never "team" or "plan": the sidebar tab is
"Tasks" (its id is still `team`), the plan is its "Tasks" section, and the one slash command
is `/tasks`. The names in code, on the wire and in the agents' tools (`plan_set`,
`plan_update`, `get_plan`) are unchanged.

A call without such a record keeps a plain card: a transcript from before this, a provider
that sends no id (only Claude was observed), a daemon without `toolUseId`, a record pruned
since, or an error the channel answered itself (`invalid-input`, `coordinator-offline`). A
plain card never says a call succeeded in a turn that was cancelled or interrupted, and for a
failed call it says only that the call did not run.

`settings-panel.tsx` is the one most likely to conflict: the form is wrapped in a fragment, so
its body is re-indented.

### Voice input

The mic in every chat's composer lives in `core/features/dictation/`. It is not part of Project
Agents and works whether that setting is on or off. The renderer reads the microphone as 16 kHz
mono samples (`browser/capture.ts`) and about once a second sends the recent audio as WAV over
Wire (`dictation.transcribe`). The main process
runs whisper.cpp's `whisper-server` from the PATH on `127.0.0.1` with the
`ggml-large-v3-turbo-q8_0.bin` model, and stops it after 15 idle minutes. The model (874 MB) is
downloaded once into `userData/models/whisper`, after the user agrees, and its SHA-256 is
checked. Each recording carries a hint of at most 600 characters: the user's own words (memento
`dictation.words`), the project and task names, the team's open plan items and workers, and
file names from the chat's recent tool calls. `Mod+Shift+Space` toggles it while the composer
has focus.

On a Mac the mic key (F5) toggles it from anywhere in the window but a terminal. macOS keeps that
key for its own dictation, so `node/mic-key.ts` turns it into F20 with `hidutil` while Emdash is in
front and a chat can use it. In a terminal, with no chat on screen, in other apps and on quit, macOS
has it back. `browser/mic-key.ts` picks the chat and tells the main process when one can use the
key. After a crash the key can stay F20; starting Emdash or restarting the Mac frees it.

`browser/mic-tones.ts` plays two notes up when the mic is listening and down when it has let go.

The words appear at the composer's cursor while the user talks, and nothing is sent.
`browser/live-transcript.ts` transcribes the open audio again on every pass, so the last words
can still change. Past 20 s of open audio it settles finished sentences: their text stays and
their audio is dropped. Quiet longer than a second is cut out, because Whisper invents words for
it. `LiveText` (`packages/ui`) puts each pass in place. Text the user edits becomes theirs, and
the next words go after it. All passes between two edits are one undo step. Stopping runs a last
pass. Esc takes the text out, unless an open menu, popover or other field wants the key. Sending
or clearing the composer stops the microphone. Leaving the chat stops the microphone and finishes
the text in its draft.

## After an upstream merge

1. Merge `generalaction/emdash` `main`. Conflicts in the hook files listed on this page are
   resolved by keeping the fork's lines.
2. `pnpm run test:project-agent` from the repository root.
3. Build the app (`pnpm install --frozen-lockfile`, `pnpm run build`, then the packaging step).
4. `pnpm run publish:fork -- --publish` from `apps/workspace-server/`.
5. Start the new app. On each remote machine, open its settings and update the workspace server.

Publish in step 4 before you start the new app. When upstream raises the protocol major, the new
desktop looks for `protocol-<new major>.json`. The script reads the major from the code and writes
that file; until it is published, machines cannot install a daemon the new desktop can talk to.
An upstream version bump needs nothing: the next fork version is computed from it.

## `~/.local/bin/emdash-update`

The script lives outside the repository and is not edited by this work. To make it run the sync
check and publish the daemon, add these two lines to step `3/4 Building`. Put the first after
`pnpm run build` and the second after the `electron-builder` line:

```bash
pnpm run test:project-agent
(cd "$REPO_DIR/apps/workspace-server" && pnpm run publish:fork -- --publish)
```

The script runs with `set -e`, so a failed check or a failed publish stops it before step `4/4`
installs the new app. Things to know before adding the second line:

- It publishes a new fork version on every run, whether or not the daemon changed: one more
  release and an 88 MB upload each time. Leave the line out and run step 4 by hand if you would
  rather publish only when needed.
- It needs Docker Desktop running. `emdash-update` checks for `git`, `gh`, `pnpm`, `ditto` and
  `codesign` but not for `docker`.
- In a session with no access to the login keychain, `docker` hung at
  `resolve image config for docker-image://docker.io/docker/dockerfile:1`, inside
  `docker-credential-desktop get`. This was seen in an agent session on 2026-12-04; a normal
  terminal was not tested. If `emdash-update` hangs there when the app starts it, run the publish
  from a terminal.

## Local verification

`apps/workspace-server/docs/docker-remote.md`, "Fork Build", installs the generated layout on the
Docker remote through local minio without publishing. On 2026-12-04 the images that
`apps/workspace-server/docker-compose.yaml` names (`minio/minio`, `minio/mc`) could not be pulled:
Docker Hub answered that the repositories do not exist. The run recorded above used
`cgr.dev/chainguard/minio` and `cgr.dev/chainguard/minio-client:latest-dev` through a Compose
override file that was not committed. The Compose file is unchanged.
