# Worker Routing by Kind of Work Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Project Agent workers start on the first usable harness of a per-kind ranked list, skip
harnesses that are out of usage or cannot start, and say why.

**Architecture:** Pure routing, default and usage-limit rules live in the project-agent
primitives. The orchestrator's spawner walks the ranked entries, reading the host's
provider-usage snapshot and model list through new ports. Follow-ups, escalations and mid-run
failures reuse the same rules. A settings editor writes the ranking.

**Tech Stack:** TypeScript, zod, Drizzle (project-agent SQLite store), `@emdash/wire` live
models, React + `@emdash/ui`, Vitest (node, main-db, browser projects).

**Spec:** `docs/superpowers/specs/2026-12-23-worker-routing-design/README.md`

## Global Constraints

- Work in `/Users/yushrajkapoor/emdash/.claude/worktrees/agent-a3cc69c1742ba4b5c` on branch
  `feat/worker-routing`. Paths are relative to `apps/emdash-desktop/` unless they start with
  `packages/`, `agents/` or `docs/`. Run app commands from `apps/emdash-desktop/`.
- `P` = `src/core/primitives/project-agent/api`; `O` = `src/core/features/project-agent/node/orchestrator`.
- Do not push, merge, build or release. Commit per task, Conventional Commits, trailer
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Kinds: `research | implementation | review | plan | other`. Role defaults: investigator
  research, implementer implementation, reviewer review, custom other.
- Default routes (no models): research codex, claude, pi; implementation claude, codex, pi;
  review codex, claude, pi; plan claude, codex, pi; other claude, codex, pi. Lists hold 1 to 20.
- `DEFAULT_SETTINGS.tierMap`: claude `{ light: 'sonnet', standard: 'opus', max: 'fable' }`, codex
  `{ light: 'latest:sol' }`. `effortMap.codex`: `{ light: 'medium', standard: 'high', max: 'xhigh',
  reviewer: 'high', projectAgent: 'high' }`. Claude efforts unchanged.
- `latest:<family>` = first id in the host's newest reported model list ending in `-<family>`;
  no match or no list = `null` (harness default). A `latest:` value never reaches a session.
- Exhausted = reading `status === 'ready'`, `checkedAt` within 10 minutes, and a counted window
  with `usedPercent >= 100` and `resetsAt === null || resetsAt > now` (spec, Usage section).
- Fall-through error codes: `unsupported-provider`, `host-unsupported`, `spawn-failed`. New code
  `no-usable-harness`. A named `provider` bypasses the ranking and has no fallback.
- Notification: kind `project-agent-usage`, groupKey `project-agent-usage:<projectId>`,
  dedupeKey `project-agent-usage:<formatHostRef(host)>:<provider>:<window.id>:<resetsAt ?? 'none'>`.
- `MANAGER_BRIEF_VERSION` becomes 6. Settings version stays `'1'`. Never hand-edit migrations.
- UI copy: "Who does the work", "Different per tier", "Skip the harness the work was done on",
  "Tier's model", "Newest <Family>" (family capitalised), "Add", "Move up", "Move down", "Remove".
- Files under 500 lines. No new dependencies.

## Review Focus

1. A saved row with `crossProviderReviews: false` and no `workerRouting` keeps reviews on the
   work's harness order (skip off). Pinned in Task 1.
2. A host whose usage snapshot never answers or errors (offline, older workspace server) must not
   stall a spawn past the read's wait or throw. Pinned in Task 5.
3. A review whose every entry is on the exhausted work harness ends in `no-usable-harness` with
   the reasons and a single notification per limit. Pinned in Task 6.
4. A saved entry or tier model the harness no longer reports stays visible and selected in the
   settings editor. Pinned in Task 10.
5. `latest:sol` on a host with no reported Codex list starts the worker on Codex's default, with
   no `model` option sent. Pinned in Tasks 1 and 6.

---

### Task 1: Routing settings and defaults

**Files:**
- Modify: `P/types.ts` (settings schema ~136-175)
- Modify: `P/tiers.ts` (`DEFAULT_SETTINGS` 14-35, `resolveModel` 38, `teamOptions` 82)
- Create: `P/routing.ts`
- Test: `P/routing.test.ts` (create), `P/tiers.test.ts`

**Interfaces:**
- Produces (types.ts): `workKindSchema = z.enum(['research','implementation','review','plan','other'])`,
  `type WorkKind`; `routeEntrySchema = z.object({ provider: z.string().min(1), model: z.string().min(1).optional() })`,
  `type RouteEntry`; `routeListSchema = z.array(routeEntrySchema).min(1).max(20)`;
  `kindRouteSchema = z.object({ all: routeListSchema, light, standard, max: routeListSchema.optional() })`;
  `workerRoutingSchema = z.object({ kinds: z.object({ <each kind>: kindRouteSchema.optional() }), reviewSkipsWorkHarness: z.boolean() })`,
  `type WorkerRouting`; `ProjectAgentSettings.workerRouting?: WorkerRouting` (schema and the hand-written type).
- Produces (routing.ts): `WORK_KINDS: readonly WorkKind[]`; `DEFAULT_ROUTES: Record<WorkKind, RouteEntry[]>`;
  `kindOf(role: WorkerRole, kind?: WorkKind): WorkKind`;
  `routeFor(settings: ProjectAgentSettings, kind: WorkKind, tier: ModelTier): RouteEntry[]` (tier list, else `all`, else default);
  `reviewSkipsWorkHarness(settings: ProjectAgentSettings): boolean` (`workerRouting.reviewSkipsWorkHarness`, else `crossProviderReviews !== false`);
  `withWorkHarnessLast(entries: RouteEntry[], provider: string): RouteEntry[]` (stable).
- Produces (tiers.ts): `LATEST_MODEL_PREFIX = 'latest:'`;
  `concreteModel(model: string | null, models?: readonly string[]): string | null`;
  `resolveModel(settings, provider, tier, models?: readonly string[]): string | null` (passes its result through `concreteModel`);
  `teamOptions(settings, provider, mode, member, model?: string | null)` (a given `model`, including `null`, replaces the tier lookup).

- [ ] **Step 1: Write the failing tests**

`P/routing.test.ts`:
```ts
test('kindOf follows the role unless a kind is given', () => {
  expect(kindOf('investigator')).toBe('research');
  expect(kindOf('implementer')).toBe('implementation');
  expect(kindOf('reviewer')).toBe('review');
  expect(kindOf('custom')).toBe('other');
  expect(kindOf('custom', 'review')).toBe('review');
});
test('routeFor falls back to the defaults', () => {
  expect(routeFor(DEFAULT_SETTINGS, 'review', 'standard')).toEqual([{ provider: 'codex' }, { provider: 'claude' }, { provider: 'pi' }]);
  expect(routeFor(DEFAULT_SETTINGS, 'implementation', 'max')).toEqual([{ provider: 'claude' }, { provider: 'codex' }, { provider: 'pi' }]);
});
test('routeFor prefers the tier list', () => {
  const settings = { ...DEFAULT_SETTINGS, workerRouting: { reviewSkipsWorkHarness: true, kinds: { research: { all: [{ provider: 'claude' }], light: [{ provider: 'pi' }] } } } };
  expect(routeFor(settings, 'research', 'light')).toEqual([{ provider: 'pi' }]);
  expect(routeFor(settings, 'research', 'max')).toEqual([{ provider: 'claude' }]);
  expect(routeFor(settings, 'plan', 'max')).toEqual(DEFAULT_ROUTES.plan);
});
test('reviewSkipsWorkHarness reads old rows', () => {
  expect(reviewSkipsWorkHarness({ ...DEFAULT_SETTINGS, crossProviderReviews: false })).toBe(false);
  expect(reviewSkipsWorkHarness({ ...DEFAULT_SETTINGS, crossProviderReviews: undefined })).toBe(true);
  expect(reviewSkipsWorkHarness({ ...DEFAULT_SETTINGS, workerRouting: { kinds: {}, reviewSkipsWorkHarness: false } })).toBe(false);
});
test('withWorkHarnessLast keeps the order otherwise', () => {
  expect(withWorkHarnessLast([{ provider: 'claude', model: 'fable' }, { provider: 'codex' }, { provider: 'claude', model: 'opus' }, { provider: 'pi' }], 'claude'))
    .toEqual([{ provider: 'codex' }, { provider: 'pi' }, { provider: 'claude', model: 'fable' }, { provider: 'claude', model: 'opus' }]);
});
test('a ranked list holds 1 to 20 entries', () => {
  // projectAgentSettingsSchema.safeParse fails for all: [] and for 21 entries, passes for 20.
});
```
`P/tiers.test.ts`: change the `DEFAULT_SETTINGS` pin (line ~20) to the Global Constraints values, and add:
```ts
test('concreteModel resolves the newest model of a family', () => {
  const models = ['gpt-6.3-astra', 'gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6.1-sol'];
  expect(concreteModel('latest:sol', models)).toBe('gpt-6.2-sol');
  expect(concreteModel('latest:sol', [])).toBeNull();
  expect(concreteModel('latest:sol')).toBeNull();
  expect(concreteModel('opus', models)).toBe('opus');
  expect(concreteModel(null, models)).toBeNull();
});
test('teamOptions uses a model it is given', () => {
  const member = { role: 'investigator', tier: 'light' } as const;
  expect(teamOptions(DEFAULT_SETTINGS, 'claude', 'auto', member, 'fable').model).toBe('fable');
  expect(teamOptions(DEFAULT_SETTINGS, 'claude', 'auto', member, null)).not.toHaveProperty('model');
  expect(teamOptions(DEFAULT_SETTINGS, 'codex', 'agent', member)).not.toHaveProperty('model'); // latest:sol without models
});
```

- [ ] **Step 2: Run, expect FAIL** — `pnpm exec vitest run --project node src/core/primitives/project-agent` → fails on missing exports and the changed defaults.
- [ ] **Step 3: Implement** the Interfaces above. `concreteModel`: a value starting with `latest:` returns the first `models` id ending in `-<family>`, else `null`; any other value is returned trimmed, empty → `null`.
- [ ] **Step 4: Run, expect PASS** — same command, then `pnpm exec vitest run --project node src/core/features/project-agent` and fix tests that pinned the old defaults (for example `haiku` for Claude light) to the new values.
- [ ] **Step 5: Commit** — `feat(project-agent): rank harnesses per kind of work in settings`

### Task 2: Usage limits

**Files:**
- Create: `P/usage-limits.ts`, `P/usage-limits.test.ts`

**Interfaces:**
- Consumes: `ProviderUsage`, `UsageWindow` from `@emdash/core/primitives/provider-usage/api`.
- Produces: `USAGE_STALE_MS = 10 * 60_000`;
  `exhaustedWindow(provider: string, model: string | null, usage: ProviderUsage | null | undefined, now: number): UsageWindow | null`;
  `limitNotice(provider: string, window: UsageWindow): string` → `"<provider> is out of usage (<label>, resets <when>)"`, or `"(<label>)"` when `resetsAt` is null; `<when>` = `new Date(resetsAt).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' })`.

- [ ] **Step 1: Write the failing tests** (a `reading(windows, overrides?)` helper builds a `ready` `ProviderUsage` with `checkedAt: now`):
  - `a full harness-wide window exhausts the harness`: claude `five_hour` 100 / now+1h → returns it; codex `codex:secondary` 100 → returns it; claude `seven_day` 99 → `null`.
  - `a full Codex window without a reset time counts`: codex `codex:primary` 100, `resetsAt: null` → returns it.
  - `a window that has reset does not count`: `resetsAt: now - 1` → `null`.
  - `a model window counts only for its model`: claude `model:fable` 100 → returned for `'fable'` and `'claude-fable-5-2'`; `null` for `'opus'` and for `null`.
  - `a Codex bucket counts only for models named after it`: `spark:primary` 100 → returned for `'gpt-6.3-astra-spark'`, `null` for `'gpt-6.3-astra'`.
  - `missing, unready or stale readings mean usable`: `undefined`, `status: 'loading'`, `status: 'unavailable'` with a full window, `checkedAt: now - 11 * 60_000` → all `null`.
  - `the OAuth apps window is ignored`: claude `seven_day_oauth_apps` 100 → `null`.
  - `limitNotice names the window and its reset`: contains `'claude is out of usage (Weekly · Fable, resets '`; with `resetsAt: null` equals `'codex is out of usage (Weekly)'`.
- [ ] **Step 2: Run, expect FAIL** — `pnpm exec vitest run --project node src/core/primitives/project-agent/api/usage-limits.test.ts`.
- [ ] **Step 3: Implement** per the spec's Usage section.
- [ ] **Step 4: Run, expect PASS** — same command.
- [ ] **Step 5: Commit** — `feat(project-agent): tell when a harness is out of usage`

### Task 3: `kind` on spawn_worker

**Files:**
- Modify: `packages/core/src/runtimes/agent-channel/api/tools.ts` (`spawnWorkerInputSchema` 45-62, `spawn_worker` description ~171)
- Test: `packages/core/src/runtimes/agent-channel/api/tools.test.ts`, `P/routing.test.ts`

**Interfaces:**
- Produces: exported `kindSchema = z.enum(['research','implementation','review','plan','other'])`;
  `spawnWorkerInputSchema.kind: kindSchema.describe('The kind of work, whatever the role: research, implementation, review, plan or other. emdash picks the harness from the project ranking for it. Defaults from the role.').optional()`;
  `targetWorkerId` describe: `'The worker whose work this checks: required for a reviewer (an implementer), optional for any other review.'`;
  `provider` describe: `'claude, codex or pi; leave it out so the project ranking picks one for the kind of work, unless the user asked for a harness'`.
- Description: replace the sentence from "unless you name a `provider`, work done on claude is reviewed on codex" through "the result says when it could not." with: "Set `kind` to the kind of work whatever the role. Unless you name a `provider`, emdash starts the worker on the first harness the project ranks for that kind and tier that can start it and has usage left, and the result says which and why."

- [ ] **Step 1: Write the failing tests**: in `tools.test.ts`, `accepts a kind` (parse with `kind: 'review'` succeeds), `rejects an unknown kind` (`kind: 'design'` fails), and the description matches `/kind of work/` and not `/reviewed on codex/`. In `P/routing.test.ts`, `the kinds match the tool's`: `expect(workKindSchema.options).toEqual(kindSchema.options)`.
- [ ] **Step 2: Run, expect FAIL** — from `packages/core`: `pnpm exec vitest run src/runtimes/agent-channel`; from the app: the routing test.
- [ ] **Step 3: Implement** the Interfaces.
- [ ] **Step 4: Run, expect PASS** — both commands; also `pnpm exec vitest run src/runtimes/agent-channel/node/tool-server.test.ts` from `packages/core`.
- [ ] **Step 5: Commit** — `feat(agent-channel): let spawn_worker say what kind of work it is`

### Task 4: Store the kind on the worker

**Files:**
- Modify: `src/core/features/project-agent/node/store/schema.ts` (`projectAgentWorkers` 40-76): `kind: text('kind')`
- Modify: `P/types.ts` (worker schema 211-245): `kind: workKindSchema.optional()`
- Modify: `src/core/features/project-agent/node/repo/workers-repo.ts` (insert; `toWorker` maps null to absent)
- Generated: `src/core/features/project-agent/node/store/migrations/0005_*.sql`, `meta/`, `migrations.generated.ts`
- Test: `src/core/features/project-agent/node/repo/repos.db.test.ts`

- [ ] **Step 1: Write the failing test** `stores a worker's kind and reads old rows without one`: insert a worker with `kind: 'review'` → `getWorker(...).kind === 'review'`; insert one without → `kind` is `undefined`.
- [ ] **Step 2: Run, expect FAIL** — `pnpm exec vitest run --project main-db src/core/features/project-agent/node/repo`.
- [ ] **Step 3: Implement** the column, type and repo mapping, then `pnpm run db:generate project-agent`. Expected: one new `0005_*.sql` with `ALTER TABLE ... ADD \`kind\` text` and an updated `migrations.generated.ts`.
- [ ] **Step 4: Run, expect PASS** — `pnpm exec vitest run --project main-db src/core/features/project-agent/node` (includes `open-store.db.test.ts`).
- [ ] **Step 5: Commit** — `feat(project-agent): remember each worker's kind of work`

### Task 5: Read a host's usage and models; notify the user

**Files:**
- Create: `src/core/features/conversations/api/reported-models.ts` (move `reportedModels` and `ProviderModel` here from `src/core/features/conversations/api/browser/provider-models.ts`; update `provider-models.ts`, `tier-mapping.tsx` and `provider-models.test.ts` imports; no re-export) and `reported-models.test.ts` (move the `reportedModels` cases)
- Modify: `O/ports.ts` (`HostClient` 29-33, `OrchestratorDeps` 73-122), `O/desktop-ports.ts`, `O/test-support.ts`
- Modify: `src/main/bootstrap/boot/project-agent-orchestrator.ts` (options and ports), `src/main/bootstrap/boot/phases/services.ts` (`bootProjectAgentOrchestrator({...})` at ~494)
- Create: `O/usage-reader.ts`, `O/usage-reader.test.ts`
- Modify: `src/core/features/project-agent/node/seams.test.ts` (hooks table), `agents/integrations/project-agent/README.md` (hooks table)

**Interfaces:**
- Produces: `HostClient.providerUsage: HostRuntimesClient['providerUsage']`;
  `OrchestratorDeps.modelsOf(host: HostRef, providerId: string): Promise<string[]>` (desktop: `getProviderSettingsService(appDb).read({ host: formatHostRef(host), providerId })`, then `reportedModels(catalogs).map((model) => model.value)`);
  `OrchestratorDeps.notify(notification: PublishNotification): void`;
  `modelFamilies(models: readonly ProviderModel[]): string[]` in `reported-models.ts` (trailing `-<letters>` word of each id, unique, first-seen order);
  `readUsage(client: HostClient, providerId: string, options?: { force?: boolean; waitMs?: number }): Promise<ProviderUsage | null>` in `O/usage-reader.ts`.
- `readUsage`: `waitMs` defaults to 8_000. With `force`, first races `client.providerUsage.refresh()` against `waitMs` and ignores its errors. Subscribes with `remote(providerUsageContract.snapshot, client.providerUsage.snapshot, { scope, lingerMs: 15_000 })` on `createScope({ label: 'project-agent:usage' })`, as `src/core/features/usage/node/usage-overview.ts:87-104` does. Resolves with the provider's entry once it is neither `loading` nor `refreshing`, with `null` at once when a value has no entry for the provider, with the last entry seen (or `null`) at `waitMs`, and with `null` on a snapshot error or throw. Always disposes the scope.
- services.ts passes `notify: (notification) => notificationService.publish(notification)`; the closure runs only after boot, so the later `const` is initialised by then.

- [ ] **Step 1: Write the failing tests** in `O/usage-reader.test.ts`, faking `providerUsage` the way `src/core/features/usage/node/usage-overview.test.ts` fakes it: `returns the reading once it is ready`; `waits while the host refreshes` (a `refreshing: true` value, then a ready one → the ready one); `returns null for a provider the host does not probe` (value without `pi`, resolves before `waitMs`); `forces a refresh first when asked` (`refresh` called once); `gives up after waitMs with the last reading` (fake timers; still `refreshing` → that entry); `returns null when the snapshot fails`. In `reported-models.test.ts`: `modelFamilies lists each family once` → for `gpt-6.3-astra, gpt-6.2-astra, gpt-6.2-sol, gpt-6.1-terra, gpt-6-luna, opus[1m]` gives `['astra', 'sol', 'terra', 'luna']`. In `seams.test.ts`, a hooks row for services.ts with needle `notify: (notification) => notificationService.publish(notification)`.
- [ ] **Step 2: Run, expect FAIL** — `pnpm exec vitest run --project node src/core/features/project-agent src/core/features/conversations`.
- [ ] **Step 3: Implement** the Interfaces, the test-support fakes (a `providerUsage` fake with a settable snapshot; `modelsOf` returning `[]` and `notify` recording calls by default), and the agents README row.
- [ ] **Step 4: Run, expect PASS** — same command, then `pnpm run typecheck` from the repo root.
- [ ] **Step 5: Commit** — `feat(project-agent): read a host's usage and models for routing`

### Task 6: Start workers on the first usable entry

**Files:**
- Modify: `O/spawner.ts` (`spawn` 101-127, `spawnOnce` 129+)
- Create: `O/routing-notices.ts`
- Test: `O/spawner.test.ts`, and update `O/review-fixes.test.ts` or any test that asserted the old cross-review notes
- Modify: `docs/superpowers/specs/2026-12-04-project-agent-design/README.md` (~690: point "Cross-provider reviews" to the new spec)

**Interfaces:**
- Consumes: Task 1 (`kindOf`, `routeFor`, `reviewSkipsWorkHarness`, `withWorkHarnessLast`, `resolveModel`, `concreteModel`, `teamOptions`), Task 2 (`exhaustedWindow`, `limitNotice`), Task 4 (`Worker.kind`), Task 5 (`readUsage`, `deps.modelsOf`, `deps.notify`).
- Produces: `spawnOnce(agent: ProjectAgent, input: SpawnWorkerInput & { provider: string }, model: string | null): Promise<ToolResult<SpawnResult>>` (uses `model` for `requestedModel` and `teamOptions(..., model)`; sets `worker.kind = kindOf(input.role, input.kind)`);
  `routing-notices.ts`: `skipReason(entry: RouteEntry, model: string | null, reason: string): string` (`"<provider> (<model>): <reason>"`, model part only when set) and `publishUsageNotice(deps: OrchestratorDeps, agent: ProjectAgent, host: HostRef, provider: string, window: UsageWindow): void` (Global Constraints notification; title `"<provider> is out of usage"`, body `"<limitNotice>. <agent.name> starts its workers elsewhere until then."`, target `{ kind: 'task', projectId: agent.projectId, taskId: agent.taskId }`, source `{ kind: 'app' }`, sound `null`).
- `spawn` first takes `host` and `client` from `runtime.access(agent.projectId)` (a failure returns its error). When `input.provider` is set: one `spawnOnce` with `resolveModel(settings, provider, tier, await deps.modelsOf(host, provider))`, no fallback. Otherwise:
  1. `kind = kindOf(input.role, input.kind)`, `entries = routeFor(settings, kind, input.tier)`.
  2. For a review, look up `input.targetWorkerId` among this agent's workers. With a target and `reviewSkipsWorkHarness`, `entries = withWorkHarnessLast(entries, target.provider)`. Without a target and with the skip on, the note adds "No targetWorkerId was given, so the harness the work was done on was not skipped."
  3. Per entry: `models = await deps.modelsOf(host, entry.provider)` (once per provider per call); `model = entry.model !== undefined ? concreteModel(entry.model, models) : resolveModel(settings, entry.provider, input.tier, models)`; an `exhaustedWindow(entry.provider, model, await readUsage(client, entry.provider), deps.now())` skips with `limitNotice` and calls `publishUsageNotice`; otherwise `spawnOnce`. A fall-through code skips with the error message; success returns with the note; any other error returns as it is.
  4. Note on success when anything was skipped or said: `"Started on <provider>[ (<model>)]. Skipped: <reasons joined by '; '>."`, plus for a review that landed on the work's harness: "Every other harness was unusable, so the review runs on <provider>, the harness the work was done on."
  5. Nothing usable: `deps.notify` (same kind and groupKey; title `"No harness could start a worker"`, body the reasons; no dedupeKey) and `err(toolFailure('no-usable-harness', "No harness could start this <kind> worker. <reasons>."))`.

- [ ] **Step 1: Write the failing tests** in `O/spawner.test.ts` (use the test-support fakes; set usage readings per provider and `modelsOf` per test):
  - `a research worker starts on codex by default` → `worker.provider === 'codex'`, `worker.kind === 'research'`.
  - `an implementation worker starts on claude by default`.
  - `the kind wins over the role`: role `custom`, kind `review` → `codex`, `kind === 'review'`.
  - `a named provider skips the ranking`: `provider: 'pi'` failing to start → `spawn-failed`, no other provider attempted.
  - `an exhausted harness is skipped and the note says why`: claude `five_hour` 100 → implementation on `codex`; note contains `'claude'` and `'5-hour'`; `notify` called once with a dedupeKey ending `':claude:five_hour:<resetsAt>'`.
  - `an entry that fails to start falls through`: codex start throws → research on `claude`; note contains codex's error message.
  - `a host that cannot run a harness falls through`: `describe().providers` without `pi`, ranking `[pi, claude]` → `claude`.
  - `errors that are not about the harness stop at once`: at the concurrency limit → `concurrency-limit`, one attempt.
  - `a review skips the harness the work was done on`: implementer on `codex`, reviewer with its id → `claude`.
  - `a review runs on the work harness only when nothing else is usable`: claude exhausted → `codex`, note says "the harness the work was done on".
  - `turning the skip off keeps the ranking order`: `reviewSkipsWorkHarness: false`, implementer on `codex` → `codex`.
  - `a review without a target says so`: role `custom`, kind `review`, no target → note contains "was not skipped".
  - `an entry model replaces the tier model`: entry `{ provider: 'claude', model: 'fable' }` at standard → `requestedModel === 'fable'`, session options `model === 'fable'`.
  - `latest:sol picks the host's newest Sol`: codex light, `modelsOf` → `['gpt-6.3-astra', 'gpt-6.2-sol']` → `requestedModel === 'gpt-6.2-sol'`; with `[]` → `requestedModel === null` and options have no `model`.
  - `nothing usable fails with no-usable-harness and tells the user`: every entry unusable → code `no-usable-harness`, message names each harness, `notify` called with title "No harness could start a worker".
- [ ] **Step 2: Run, expect FAIL** — `pnpm exec vitest run --project node src/core/features/project-agent/node/orchestrator/spawner.test.ts`.
- [ ] **Step 3: Implement** the Interfaces; keep `spawner.ts` under 500 lines by putting the note and notice helpers in `routing-notices.ts`. Update the old spec's cross-provider paragraph to one line pointing to the new spec.
- [ ] **Step 4: Run, expect PASS** — `pnpm exec vitest run --project node src/core/features/project-agent`; fix tests that asserted the old notes ("for an independent view").
- [ ] **Step 5: Commit** — `feat(project-agent): start workers on the first usable harness of their kind`

### Task 7: Say when a worker stopped on a usage limit

**Files:**
- Modify: `O/session-observer.ts` (`onWorkerState` 425-455, `failWorker` 374)
- Test: `O/session-observer.test.ts`

**Interfaces:**
- Consumes: `readUsage` (Task 5), `exhaustedWindow`, `limitNotice` (Task 2), `publishUsageNotice` (Task 6).
- On `state.lastTurnErrored && !isBusy(state)` for a worker not yet reported: set `watch.failing = true` (return early on later states while it is set), read `readUsage(client, worker.provider, { force: true })` through `runtime.access(worker.projectId)`, and fail with `"<limitNotice>. Start the work again: new workers skip <provider> until then."` when `exhaustedWindow(worker.provider, worker.effectiveModel ?? worker.requestedModel, reading, deps.now())` returns a window (also `publishUsageNotice`), else with the existing `'The last turn ended with an error.'`. A failed access or read keeps the existing reason.

- [ ] **Step 1: Write the failing tests**: `a turn that ends on a usage limit says so` (codex `codex:primary` 100 → `statusReason` contains `'codex is out of usage'` and the Project Agent's notice text contains it); `an error without a full window keeps the old reason`; `two error states during the usage read fail the worker once` (one `worker-failed` notice).
- [ ] **Step 2: Run, expect FAIL** — `pnpm exec vitest run --project node src/core/features/project-agent/node/orchestrator/session-observer.test.ts`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS** — `pnpm exec vitest run --project node src/core/features/project-agent`.
- [ ] **Step 5: Commit** — `feat(project-agent): tell when a worker stopped on a usage limit`

### Task 8: Follow-ups and escalations keep their harness

**Files:**
- Create: `O/routed-model.ts`, `O/routed-model.test.ts`
- Modify: `P/reuse.ts` (`planReuse` 78), `O/worker-options.ts` (`fitWorkerToJob` 44), `O/team-tools.ts` (`escalate_worker` ~193-278)
- Test: `O/worker-reuse.test.ts`, `P/reuse.test.ts`

**Interfaces:**
- Produces: `routedModel(runtime: TeamRuntime, worker: Worker, tier: ModelTier): Promise<{ model: string | null; warning?: string }>`:
  entries = `routeFor(settings, worker.kind ?? kindOf(worker.role), tier)` on `worker.provider` only. None → `resolveModel(settings, worker.provider, tier, models)`. Else the first whose model (as in Task 6 step 3) is not exhausted. All exhausted → `{ model: worker.effectiveModel ?? worker.requestedModel, warning: "<worker.title>: every <provider> model ranked for <tier> <kind> work is out of usage, so it keeps its model." }`.
  `planReuse(settings, worker, tier, session, wanted?: string | null)`: a given `wanted` replaces `resolveModel(settings, worker.provider, tier)`.
- `fitWorkerToJob` passes `(await routedModel(runtime, worker, job.tier)).model` as `wanted` and sends a warning to `deps.service.addWarning(worker.projectId, warning)`. `escalate_worker` uses `routedModel(...).model` in place of `resolveModel(settings, provider, input.tier)` and sends its warning the same way; `no-model-for-tier` is unchanged.

- [ ] **Step 1: Write the failing tests**: in `routed-model.test.ts`, `uses the first ranked entry on the worker's harness` (ranking `[codex, claude/fable, claude/opus]`, claude worker, max → `'fable'`); `skips an exhausted model for the next on the same harness` (`model:fable` 100 → `'opus'`); `keeps the current model when every ranked model is out` (→ current model plus a warning); `falls back to the tier table when the ranking has no entry for the harness` (pi worker, ranking `[claude, codex]` → the `resolveModel` result); `derives the kind from the role for old workers` (no `kind`, role `reviewer` → uses the review list). In `reuse.test.ts`, `planReuse uses the wanted model it is given`.
- [ ] **Step 2: Run, expect FAIL** — `pnpm exec vitest run --project node src/core/features/project-agent/node/orchestrator/routed-model.test.ts src/core/primitives/project-agent/api/reuse.test.ts`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS** — `pnpm exec vitest run --project node src/core/features/project-agent src/core/primitives/project-agent`.
- [ ] **Step 5: Commit** — `feat(project-agent): keep follow-ups on their harness's ranked models`

### Task 9: Manager brief

**Files:**
- Modify: `P/prompts.ts` (`MANAGER_BRIEF_VERSION` 14, points 6 and 7)
- Test: `P/prompts.test.ts`, `P/__snapshots__/prompts.test.ts.snap`

**Interfaces:**
- Point 6 gains: "Set kind to the kind of work whatever the role: research, implementation, review, plan or other. emdash picks each worker's harness from the project's ranking for that kind; name a provider only when the user asked for one."
- Point 7 gains: "A review spawned with another role also passes targetWorkerId, so it runs on a different harness from the work."

- [ ] **Step 1: Write the failing tests**: change `is version 5` to `is version 6`; add `tells the Project Agent to set kind`: `expect(MANAGER_BRIEF).toContain('Set kind to the kind of work whatever the role')`.
- [ ] **Step 2: Run, expect FAIL** — `pnpm exec vitest run --project node src/core/primitives/project-agent/api/prompts.test.ts`.
- [ ] **Step 3: Implement**, run with `-u`, and read the snapshot diff: only the two added sentences change.
- [ ] **Step 4: Run, expect PASS** — same command without `-u`.
- [ ] **Step 5: Commit** — `feat(project-agent): tell the Project Agent to say what kind of work it starts`

### Task 10: "Who does the work" settings

**Files:**
- Create: `src/core/features/project-agent/browser/settings/work-routing.tsx`, `.../settings/work-routing-updates.ts`, `.../settings/work-routing-updates.test.ts`
- Modify: `.../settings/project-agent-settings-section.tsx` (replace the checkbox block ~126-140 with `<WorkRouting />`), `.../settings/tier-mapping.tsx` (family options)
- Test: `.../settings/project-agent-settings-section.browser.test.tsx`

**Interfaces:**
- Consumes: Task 1 types and `routeFor`, `reviewSkipsWorkHarness`, `WORK_KINDS`; Task 5 `reportedModels`, `modelFamilies`; `PROJECT_AGENT_PROVIDER_IDS`.
- Produces (`work-routing-updates.ts`, pure): `withRoute(settings, kind: WorkKind, list: ModelTier | 'all', entries: RouteEntry[]): ProjectAgentSettings`; `withPerTier(settings, kind, on: boolean)` (on copies the current `all` into light, standard, max; off removes them); `withReviewSkip(settings, on: boolean)`. Each first materialises `workerRouting = { kinds: {}, reviewSkipsWorkHarness: reviewSkipsWorkHarness(settings) }` and the kind's saved `all`, or `DEFAULT_ROUTES[kind]` when none is saved.
- `WorkRouting({ host, settings, save }: { host: HostRef; settings: ProjectAgentSettings; save: (change: (current: ProjectAgentSettings) => ProjectAgentSettings) => void })`. Labels: kinds "Research", "Implementation", "Review", "Plan", "Other"; aria names `"<Kind> <n> harness"`, `"<Kind> <n> model"`, `"Move <Kind> <n> up"`, `"Move <Kind> <n> down"`, `"Remove <Kind> <n>"`, `"Add to <Kind>"`, `"<Kind> different per tier"`; with tiers on, `<Kind>` becomes `"<Kind> <tier>"`. Model options: `''` "Tier's model", each `latest:<family>` "Newest <Family>", the reported models, and the saved value when not among them. Remove is disabled with one entry, Add with 20; Add appends the first harness not yet in the list, else `claude`. Harness options use the same provider names as the tier table.
- Tier table model select also lists "Newest <Family>" options and shows a saved `latest:<family>` with that label.

- [ ] **Step 1: Write the failing tests**: in `work-routing-updates.test.ts`, `withRoute writes one list and keeps old review settings` (from `{ crossProviderReviews: false }` → `reviewSkipsWorkHarness: false`), `withPerTier copies and removes tier lists`, `withReviewSkip sets the switch`. In the browser test (remove the "Review on the other provider" cases): `shows the default ranking` (Research 1 harness shows Codex, 2 Claude, 3 Pi); `moves an entry down` (Research 1 down → saved `kinds.research.all` is `[claude, codex, pi]`); `adds and removes entries` (Remove disabled when one is left); `sets an entry model` ("Fable" on Implementation 1 → `{ provider: 'claude', model: 'fable' }`; "Tier's model" → no `model` key); `turns on different per tier` (saved light, standard and max lists equal the `all` list); `turns off the review skip` (→ `reviewSkipsWorkHarness: false`); `shows a saved model the harness no longer reports`; `offers the newest of each Codex family in the tier table` ("Newest Sol" → `tierMap.codex.light === 'latest:sol'`).
- [ ] **Step 2: Run, expect FAIL** — `pnpm exec vitest run --project node src/core/features/project-agent/browser/settings` and `pnpm exec vitest run --project browser src/core/features/project-agent/browser/settings`.
- [ ] **Step 3: Implement** with `Select`, `Checkbox` and `Button` from `@emdash/ui/react/primitives`, following the existing section's layout; keep each file under 500 lines.
- [ ] **Step 4: Run, expect PASS** — both commands.
- [ ] **Step 5: Commit** — `feat(project-agent): rank harnesses per kind of work in project settings`

## Finish

From the repo root: `pnpm run format`, `pnpm run lint`, `pnpm run typecheck`; from
`apps/emdash-desktop`: `pnpm exec vitest run --project node src/core/features/project-agent src/core/primitives/project-agent src/core/features/conversations`,
`pnpm exec vitest run --project main-db src/core/features/project-agent`,
`pnpm exec vitest run --project browser src/core/features/project-agent`; from `packages/core`:
`pnpm exec vitest run src/runtimes/agent-channel`. All pass. SSH hosts need a workspace-server
release for the new `kind` field; that happens only when the user asks to push.
