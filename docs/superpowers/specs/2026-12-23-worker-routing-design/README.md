# Worker routing by kind of work — design

Approved in chat on 2026-12-23. Extends the Project Agent design
(`docs/superpowers/specs/2026-12-04-project-agent-design/README.md`); this page replaces its
"Cross-provider reviews" rule (§5.9 area, line ~690).

## Intent

A Project Agent starts workers on one of three harnesses: Claude Code, Codex or Pi. The user wants
to choose, per kind of work, which harness and model a worker runs on, as a ranked list with
fallback. Work should go where each harness is strongest, the harness with the smaller allowance
(Codex) should not carry the heaviest work, and a harness that is out of usage should not stop
the team.

Evidence from the user's main project (152 workers, 2026-12-07 to 12-22): implementation used 69%
of worker tokens, plans 18%, reviews 13%, research 1%. All 6 failed Codex workers stopped on
"You've hit your usage limit"; both failed Claude workers stopped on "You've hit your Fable
limit" (a per-model weekly limit). The Project Agent labelled 89 of 152 workers `custom`, so the
role alone does not say what the work is.

## Goals

1. Five kinds of work: research, implementation, review, plan, other.
2. Each kind has a ranked list. An entry is a harness (`claude`, `codex`, `pi`) plus an optional
   model. A blank model means the harness's model for the worker's tier (the project's tier
   table; unmapped = the harness's own default). 1 to 20 entries; a harness may appear more than
   once with different models.
3. Per kind, "Different per tier": when on, light, standard and max each have their own list.
4. Review only: "Skip the harness the work was done on" (default on). Entries on the reviewed
   worker's harness are tried only after every other entry is unusable, and the result says so.
   It replaces `crossProviderReviews` ("Review on the other provider"); an old row with that set
   to false and no new setting reads as off.
5. At spawn the first usable entry wins. An entry is skipped when the host cannot run that
   harness (`unsupported-provider`, `host-unsupported`), its usage is exhausted, or it fails to
   start (`spawn-failed`). Each skip has a reason.
6. Every skip is reported in the spawn result's `note`. A usage skip also raises one system
   notification per harness and limit until that limit resets. Nothing usable: spawn fails with
   `no-usable-harness` listing the reasons, and the user is notified.
7. A worker whose turn fails while its harness is out of usage is marked failed with the limit
   and its reset time, so the Project Agent can start the work again; the ranking then skips that
   harness. No automatic restart, no harness switch mid-conversation.
8. `spawn_worker` gets an optional `kind`, defaulted from the role (investigator research,
   implementer implementation, reviewer review, custom other). The brief tells the Project Agent
   to always set it. A named `provider` still wins and bypasses the ranking. Any review may pass
   `targetWorkerId`; without one nothing is skipped and the note says so.
9. Follow-ups and escalations keep the worker's harness. A new tier re-runs the kind's list using
   only entries on the same harness, skipping exhausted ones; when none is usable the worker keeps
   its model and the user is told.
10. The worker record stores its kind (one generated migration).

## Defaults

| Kind           | 1st    | 2nd    | 3rd |
| -------------- | ------ | ------ | --- |
| Research       | Codex  | Claude | Pi  |
| Implementation | Claude | Codex  | Pi  |
| Review         | Codex  | Claude | Pi  |
| Plan           | Claude | Codex  | Pi  |
| Other          | Claude | Codex  | Pi  |

All entries have a blank model. Review skip on.

| Tier      | Claude            | Codex                              | Pi            |
| --------- | ----------------- | ---------------------------------- | ------------- |
| Light     | `sonnet`, medium  | newest Sol (`latest:sol`), medium  | Pi's default  |
| Standard  | `opus`, medium    | Codex's default, high              | Pi's default  |
| Max       | `fable`, high     | Codex's default, xhigh             | Pi's default  |
| Reviewers | high              | high                               |               |

Claude's names are aliases Claude Code maps to the newest model of each family. Codex has none,
so `latest:<family>` means the first model in the host's newest reported Codex list whose id ends
in `-<family>` (that list comes most capable first: `gpt-6.3-astra`, `gpt-6.2-astra`,
`gpt-6.2-sol`, ...). No match means Codex's default. Saved settings keep what they hold.

## Usage

Source: the host's provider-usage live model (`HostUsage.providers[]`, windows
`{id, label, usedPercent, resetsAt}`), read when a worker starts or fails, never polled in the
background. A reading older than 5 minutes is refreshed on read (the host's own cache rule).

An entry is exhausted when its harness's reading is `ready`, no older than 10 minutes, and has a
window with `usedPercent >= 100` whose `resetsAt` is null or in the future, among:

- harness-wide windows: Claude `five_hour`, `seven_day`; Codex ids starting `codex:`;
- the model's window: Claude `model:<name>` when the name and the entry's model share a family
  word (opus, sonnet, haiku, fable); Codex `<bucket>:<slot>` (bucket not `codex`) when the
  model id contains the bucket.

Anything else (missing, loading, unsupported, unavailable, stale) is usable. Pi reports no usage.

## Settings UI

Project settings, Project Agent section: "Who does the work" replaces the "Review on the other
provider" checkbox. One row per kind with its ranked list; each entry has a harness select, a
model select ("Tier's model" first, then "Newest <Family>" choices, then the models the harness
reports, plus a saved value it no longer reports), move up/down, remove (not on the last entry)
and Add (up to 20). "Different per tier" per kind shows Light/Standard/Max lists started from the
single list. The review row has "Skip the harness the work was done on". The tier table also
offers "Newest <Family>".

## Data

`ProjectAgentSettings.workerRouting?: { kinds: Partial<Record<kind, { all, light?, standard?,
max? }>>, reviewSkipsWorkHarness: boolean }`, entries `{ provider, model? }`. Absent = defaults;
settings version stays `'1'`. Worker gets optional `kind`.

## Non-goals

Automatic restarts; moving a running worker to another harness; changing the Project Agent's own
harness; token budgets; usage for Pi; effort per entry; rankings shared across projects;
background usage polling.

## Constraints

Tool schemas are served by the host, so SSH hosts get `kind` with the next workspace-server
release (the fork's release workflow publishes on push). Tests first. Files under 500 lines.

## Approaches

- **emdash picks (chosen):** routing in the spawner, from settings and live usage.
- **Tell the Project Agent the ranking in its brief:** rejected; it does not follow such labels
  reliably (89 of 152 `custom`) and cannot see usage limits.

## Calls made for the user

Usage on demand only; a full Codex window without a reset time counts; Codex per-model limits
only when the bucket names the model; one notification per limit until it resets; follow-ups
stay on their harness; the kind is stored on the worker.
