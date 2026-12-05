# Agent channel runtime

Host-scoped runtime that serves a loopback MCP tool server (streamable HTTP) next to the
provider CLIs and relays agent tool calls to the desktop over Wire. Design:
`docs/superpowers/specs/2026-12-04-project-agent-design/README.md` section 5.4.

This file also keeps the findings of the adapter permission spike that decided how the ACP
runtime recognises a tool call aimed at a server the desktop injected
(`packages/core/src/runtimes/acp/node/runtime/trusted-servers.ts`).

## Behaviour notes

- The tool server binds `127.0.0.1` only, serves `POST /mcp`, and answers 401 with no body to
  any request without a valid `Authorization: Bearer <token>`. Tokens are 32 random bytes;
  the state file holds SHA-256 hashes only.
- `registerSession` is idempotent while the channel process lives (same URL, same token).
  After a channel restart the plaintext token is gone, so a re-registration issues a new
  token; the hash of the old one stays valid until `unregisterSession`, because a running
  session still holds it.
- On restart the channel rebinds its stored port. If it cannot, it takes a new port and marks
  every stored registration `channel-lost`. The mark is sticky: it is cleared only by
  `unregisterSession` followed by a new `registerSession`, so a client that attaches later
  cannot miss it.
- `acknowledge` tools (`report_findings`, `send_message`) are written to the state file
  (temporary file, fsync, rename) before the agent is answered `{ accepted: true, callId }`.
  They stay in `pendingCalls` until `respond`, across restarts, and even after their
  conversation is unregistered. At most 1000 are held per conversation (`queue-full` beyond).
- `wait` tools are held in memory and answered by `respond`. After `WAIT_TIMEOUT_MS`, on
  `unregisterSession`, or when the channel shuts down, the agent gets the tool error
  `coordinator-offline: ...`. A restart drops them.
- Tool errors reach the agent as an MCP error result whose text is `<code>: <message>`
  (`invalid-input`, `unknown-tool`, `queue-full`, `coordinator-offline`, `internal-error`, or
  the `code` given to `respond`).
- A `tools/call` request may carry the caller's own id of the tool use in `params._meta`
  under `claudecode/toolUseId` (Claude Code's MCP client does; the id equals the ACP
  `toolCallId` that `claude-agent-acp` reports). A well-formed one (letters, digits, `_`, `-`,
  at most 128) is kept on the call as `toolUseId`; anything else is dropped and the call is
  handled all the same. It is the caller's text: the desktop uses it to tie a chat card to the
  call and for nothing else. A daemon published before this field existed sends none.
- Responses carry `Connection: close`, so a provider CLI never reuses a pooled connection to
  a channel process that has since restarted on the same port.

## Adapter permission spike (2026-12-04)

### Method

A throwaway script (kept outside the repository) spawned each adapter the way the plugins do
(`node <adapter>/dist/index.js` with `CLAUDE_CODE_EXECUTABLE` / `CODEX_PATH` pointing at the
installed, logged-in CLI), ran `initialize` with the client capabilities emdash sends, and
opened a session with two HTTP MCP servers passed in `session/new`:

- `emdash`, exposing one tool `ping`;
- `fake`, exposing one tool `emdash__ping` (a look-alike: its qualified tool name contains
  `emdash`).

Both carried an `Authorization: Bearer ...` header. The mode was set through
`session/set_config_option` on the option whose category is `mode`, then one prompt asked the
model to call both tools. Every `session/request_permission` payload was logged.

Versions: `@agentclientprotocol/claude-agent-acp` 0.81.2 with Claude Code 2.1.337;
`@agentclientprotocol/codex-acp` 1.13.1 with codex-cli 0.142.5; `@agentclientprotocol/sdk` 1.1.0.

### Claude (`claude-agent-acp`): observed

Reported `mcpCapabilities`: `{ http: true, sse: true }`. The bearer header reached the server.

| Mode | Permission requested for the MCP tools? |
|---|---|
| `default` | Yes, one request per tool call, for both servers |
| `auto` | No. Both tools ran with no `session/request_permission` |

`acceptEdits` and `bypassPermissions` were not run.

Payload in `default` (trimmed to the fields that matter):

```json
{
  "toolCall": {
    "toolCallId": "toolu_...",
    "kind": "other",
    "status": "pending",
    "title": "mcp__emdash__ping",
    "rawInput": {},
    "_meta": {
      "claudeCode": {
        "toolName": "mcp__emdash__ping",
        "mcpServer": { "name": "emdash", "source": "dynamic" }
      }
    }
  },
  "options": [
    { "optionId": "allow-once", "name": "Yes", "kind": "allow_once" },
    { "optionId": "allow-with-updates", "name": "Yes, and don't ask again for Ping commands", "kind": "allow_always" },
    { "optionId": "reject", "name": "No", "kind": "reject_once" }
  ],
  "_meta": { "permission": { "version": 1, "title": "mcp__emdash__ping" } }
}
```

The look-alike differed only in the names: title and `toolName` `mcp__fake__emdash__ping`,
`mcpServer: { "name": "fake", "source": "dynamic" }`.

What identifies the server:

- `toolCall._meta.claudeCode.mcpServer.name` is the server's configuration key, and
  `toolCall._meta.claudeCode.mcpServer.source` says where its definition came from. Servers
  passed in `session/new` / `session/load` read `dynamic`. The Claude Agent SDK documents the
  other values as `sdk`, `plugin`, `user`, `project`, `local`, `managed`, `enterprise`,
  `claudeai` and `agent`, and says to key trust on `source`, not on the name or the tool-name
  prefix. Both fields are written by the SDK, not by the model.
- `title` and `_meta.claudeCode.toolName` (`mcp__<server>__<tool>`) are **not** usable: the
  prefix is ambiguous (`mcp__fake__emdash__ping` parses as server `fake` + tool `emdash__ping`
  or server `fake__emdash` + tool `ping`), and a server or tool name is free text.

Name collision check (one extra prompt in `default`): the session directory also had a
project-scope `.mcp.json` defining a different server under the same name `emdash`, with
`enableAllProjectMcpServers` set in the directory's own `.claude/settings.json`. The call to
`mcp__emdash__ping` was routed to the session-injected server and reported
`source: "dynamic"`; the project-scope server received no HTTP request at all. Whether the
project server was shadowed or simply not loaded was not distinguished.

### Codex (`codex-acp`): could not be exercised

Reported `mcpCapabilities`: `{ acp: false, http: true, sse: false }`. The adapter connected to
both servers during session setup with the bearer header.

No tool call and no permission request could be observed. Every turn ended with the provider
error `The '<model>' model is not supported when using Codex with a ChatGPT account`
(`model_not_found`) for the session default `gpt-5.5` and for `gpt-5.4` and `gpt-5.3-codex`,
the other values tried from the session's reported model list. The logged-in account cannot
run a turn through this adapter version, so the Codex rows are untested.

Two things were observed without a turn:

- The mode option offers only `read-only`, `agent` and `agent-full-access`.
  `session/set_config_option` with `workspace-write` is rejected with `Invalid params`. In the
  adapter source `workspace-write` is a sandbox setting shared by `read-only` and `agent`, not
  a mode id. Spec 5.8 maps the Balanced autonomy to Codex `workspace-write`; that value is not
  accepted by this adapter.
- Session default mode is `agent`.

From reading the adapter bundle (not observed at runtime), Codex asks for MCP tool approval
through an MCP elicitation that the adapter turns into `session/request_permission` in one of
two shapes, neither carrying a provenance field comparable to Claude's `source`:

- correlated: `{ toolCall: { toolCallId, kind: "execute", status: "pending" }, _meta: { is_mcp_tool_approval: true } }`.
  The server name appears only on the earlier `tool_call` update with the same `toolCallId`
  (`rawInput: { server, tool, arguments }`, `_meta: { is_mcp_tool_call: true }`);
- standalone: `toolCallId` `elicitation:<sessionId>:<serverName>:<n>`, title
  `MCP tool call approval`, `rawInput: { serverName, description, schema }`.

Options are `allow_once` (kind `allow_once`), optionally `allow_session` / `allow_always`
(kind `allow_always`), and `cancel` (kind `reject_once`).

### Decision for `isTrustedInjectedToolCall`

- A permission request is treated as targeting a trusted injected server only when
  `toolCall._meta.claudeCode.mcpServer` is present with `source === "dynamic"` and a `name`
  that is in the session's set of trusted injected names. The ACP runtime builds the whole
  `dynamic` set itself and replaces a provider-configured server of the same name with the
  injected one, so within that set the name cannot be chosen by a model or a provider config.
- Titles, tool-name prefixes and `rawInput` are never consulted.
- Codex requests are never auto-resolved: there is no verified, provenance-carrying field to
  match on. A Codex session that asks before calling a channel tool leaves the request
  pending for the user, exactly as before this change. This needs a real Codex run (an
  account that can complete a turn) before any Codex match is added.
- For Claude in `auto` the adapter did not ask, so the auto-resolution is a no-op there; it
  matters in `default`.

## Fork build timing (2026-12-04)

The daemon that carries this runtime is built for `linux-x64` on an Apple silicon Mac under
emulation. `pnpm run package:fork` in `apps/workspace-server/` (package with `--verify`, then lay
out the release files) took 1 minute 35 seconds of wall-clock time with Docker Desktop 28.5.1 and
the Node and ripgrep downloads already cached. The archive is 88 MB. The 30-minute limit that
would have moved the build to GitHub Actions was not approached, so no workflow was added.

The verified archive was installed on the x64 Docker remote from local minio by the desktop
provisioner. The daemon reported `0.1.19-fork.1` and `agentChannel.describe` answered
`{ "version": 1, "toolsets": ["manager", "worker"] }`. Delivery and publishing:
`agents/integrations/project-agent/README.md`.
