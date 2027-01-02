# Software Factory PRD

## Factory overview

People with several factories should see what needs them, where work is, how today went and how the factories compare, without opening each board.

- It's a view on the existing Factory page, in front of the factory tabs and open by default. Links to boards and settings keep working.
- Four views over one summary: Needs you, The line, Today and Numbers. Each has its own link, and the page opens on the one used last. One filter applies to all four.
- Every count is the length of the list it opens, with and without a filter. Every row leads to its thread, task or pull request. Ratios and medians say what they measure and open nothing.
- A figure that can't be read says so, and so does any total it belongs to. It's never shown as 0.
- Headlines come from fixed rules over the counts, without a model: 3 tasks of one factory in Review, QA or Merging is piling up, and a pull request open for 12 hours is old.
- The person can start a task whose blockers have finished, resume one they paused, and take a report they've decided on off the list. Start and Resume go through the Lead, so planning and review still apply.
- The Lead records what went live. Merged is never counted as live.
- It works at 360 px and on a computer, in light and dark, with one factory, a paused one, no open work, and a provider whose quota can't be read.

Out of scope: who was working or what was waiting on an earlier day, which the factory doesn't keep, and dates for holds, whose reasons are free text.

## Settings clarity and per-project overrides (SF-13)

People should be able to see and change how their factory picks providers, falls back, uses quota, selects machines, and enforces guards without typing JSON or internal IDs, and each project should be able to override those settings independently.

### Delivery slices

1. **PR 1 — Effective values and overrides** (this change): typed registry (`settings.ts`), single read/preview/apply service (`settings-service.ts`), sparse per-project overrides on existing `Factory` records (no new SQL tables), idempotent legacy adoption preserving omitted-field `false` checks while inheriting equal-to-default values, scoped shadow trials using existing `factory_trials` rows without cloning shared budgets, effective-transition authority checks (including resets and agent-thread rejection on aliases), and synchronous cache refreshes for `contributeInstructions` and `settings.onChange`.
2. **PR 2 — Factory page** (in review): single grouped settings screen on the Factory page (`SettingsPage.tsx`, `settings-page-helpers.ts`, `settings-rpc.ts`) replacing `SettingsDialog` and `AgentsSettings`, displaying effective/built-in fallback lists, per-project overrides, shared key status links, read-only quota/start preview, and page-action notifications for role, preset, and permission changes, with a temporary banner while native plugin settings remain active.
3. **PR 3 — CLI**: `bb factory settings` subcommands exposing effective values, defaults, sources, preview, and confirmation using the same service.
4. **PR 4 — Copy defaults once and retire native duplicates**: one-time checked copy of the 17 nonsecret native defaults into plugin storage, leaving only the two secret fields and link in native plugin settings.

### Out of scope for SF-13

- Quota ranking changes (SF-3), quota reading normalization (SF-2), tier rules and Jev (SF-10), decision history and detailed dry run (SF-6).
- Changing any live installation setting or updating the live plugin without explicit operator approval.

## Quota reading normalization (SF-2)

Software Factory normalizes provider quota readings per assignment so routing sees one consistent, conservative view across machines and shared subscriptions without persisting account identifiers or guessing missing data.

### Time limits and observation freshness

- The SDK does not guarantee an upstream provider sample timestamp, so freshness is measured strictly from local refresh start time using a single decision instant after probes settle.
- Usage refresh deadline: `5s` per ready host (`refresh: true`, abort on expiry, settle locally without waiting for an SDK that ignores cancellation).
- Model catalog deadline: `2s` per distinct ready host/provider, launched concurrently with usage refresh so a stalled catalog cannot consume the usage freshness window.
- Freshness window: `30s` from that host's refresh start. Negative age or age `>= 30s` marks the observation stale and discards both its windows and account identity.
- Off paths (`quotaPolicy = "off"`): unsharded off skips readiness, usage, and batch catalog probes; sharded off checks readiness only and makes zero usage or batch catalog calls.

### Partial evidence and validation

- Percentages must be finite numbers in `0..100` inclusive. `0` used is `100` remaining; `100` used with a valid live or `null` reset proves exhaustion even beside malformed sibling inputs.
- Resets must be `null` (active without known end) or a valid timezone-qualified ISO 8601 instant without calendar rollover. Windows resetting at or before the decision instant are ignored.
- Invalid percentages or resets mark applicable readings incomplete (`unknown`, `remainingPercent: null`) unless a valid active exhaustion proves `0`. Other valid active constraints remain available for policy floor and pace checks.
- Missing labels leave duration unknown without marking the window incomplete. Only explicitly recognized `5h`/`5 hours` and `weekly`/`week`/`7d` labels infer pacing durations.
- Ready providers with missing usage, `status: "error"`, timeouts, rejected calls, empty windows, or expired-only windows stay `unknown` rather than being dropped or treated as exhausted/full. Execution credential exclusions (`not_installed`, `unauthenticated`, `expired`) continue to exclude that execution provider. When a separate `quotaSource` is unreadable, the ready execution provider remains eligible with `unknown` quota and a fixed sanitized warning.

### Shared-account pooling and model-scope projection

- Fresh reports (`status: "ok"` and identified `status: "error"`) are grouped request-locally by exact `(providerId, trimmed case-folded valid accountEmail)`. Anonymous, invalid, stale, or cross-provider reports never merge.
- Applicable windows are evaluated per reporting host before collapsing identical normalized constraints. One exhausted member vetoes every matching member until the constraint resets or a newer assignment supersedes it. A host with only error or empty data stays `unknown` even when associated with a usable peer, unless a peer proves exhaustion; a usable peer keeps its own measurement.
- Global windows always apply. Model-scoped windows (`window.model`, legacy `Weekly Opus limit` / `Weekly Sonnet limit` on `claude-code` when `window.model` is absent, or `Gemini Models:` / `Claude and GPT models:` on `acp-antigravity`) exclude a candidate only when provably disjoint:
  - Bounded-token Claude families (`opus`, `sonnet`, `haiku`, `fable`) match all members of the same family and exclude unambiguous different families only when any catalog-derived family evidence is unique and agreed by both catalogs.
  - On `acp-antigravity`, only the two recognized label prefixes (`Gemini Models:` and `Claude and GPT models:`) scope a window (with or without `window.model`); `gemini` models match the Gemini group and `claude`/`gpt` (and Claude-family) models match the Claude and GPT group, while unknown/ambiguous target IDs keep every limit. Any unrecognized Antigravity label counts for every model regardless of `window.model`, as does any conflicting or mismatched `label`/`model` pair.
  - Non-family scopes (when the scope has no Claude family) use both reporting and candidate host catalogs (the union of validated `(id, model)` pairs from `models` and `selectedOnlyModels`) and exclude only when both catalogs agree on unique normalized IDs that differ. Missing, failed, malformed, timed-out, swapped, or ambiguous catalogs retain constraints conservatively.
- Execution defaults and effort lookup use only validated primary `models` (`modelLoadError === null` and two valid arrays). `selectedOnlyModels` never supplies an execution default. A named-model chain entry is skipped only when a valid catalog lacks the model; if the catalog times out or fails, the ready entry is kept with its named model and reasoning level and a fixed warning.

### Privacy

- Account emails, plan labels, window labels, provider error messages, catalog error details, tokens, hashes, and raw exceptions are never logged, persisted, returned in RPC payloads, or included in spawn arguments.
- Diagnostics use allowlisted reason codes, configured identifiers (`hostId`, `providerId`, `model`, `reasoningLevel`, `role`), and numeric remaining percentages.
