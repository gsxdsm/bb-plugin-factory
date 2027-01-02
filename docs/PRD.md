# Software Factory PRD

## Settings clarity and per-project overrides (SF-13)

People should be able to see and change how their factory picks providers, falls back, uses quota, selects machines, and enforces guards without typing JSON or internal IDs, and each project should be able to override those settings independently.

### Delivery slices

1. **PR 1 — Effective values and overrides** (this change): typed registry (`settings.ts`), single read/preview/apply service (`settings-service.ts`), sparse per-project overrides on existing `Factory` records (no new SQL tables), idempotent legacy adoption preserving omitted-field `false` checks while inheriting equal-to-default values, scoped shadow trials using existing `factory_trials` rows without cloning shared budgets, effective-transition authority checks (including resets and agent-thread rejection on aliases), and synchronous cache refreshes for `contributeInstructions` and `settings.onChange`.
2. **PR 2 — Factory page**: single grouped settings screen on the Factory page replacing duplicate editors, with live fallback/quota/machine pickers and temporary banner while native plugin settings remain active.
3. **PR 3 — CLI**: `bb factory settings` subcommands exposing effective values, defaults, sources, preview, and confirmation using the same service.
4. **PR 4 — Copy defaults once and retire native duplicates**: one-time checked copy of the 17 nonsecret native defaults into plugin storage, leaving only the two secret fields and link in native plugin settings.

### Out of scope for SF-13

- Quota ranking changes (SF-3), quota reading normalization (SF-2), tier rules and Jev (SF-10), decision history and detailed dry run (SF-6).
- Changing any live installation setting or updating the live plugin without explicit operator approval.
