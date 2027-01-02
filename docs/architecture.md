# Software Factory architecture

Software Factory runs as the `desvio-factory` plugin. The bb manifest in `package.json` declares three entry points (`server.ts`, `app.tsx`, `host.ts`). A factory prefix connects a bb project to a Tasks tracker. Tasks holds requests, comments and board status. The plugin keeps the coordination state required to resume work.

## Request to review

1. The React board in `app.tsx` calls the server's typed `rpcContract`. The factory CLI also enters `server.ts`. The server combines tracker data with stored factory records and bb thread state. Page actions and CLI commands have their own permissions.
2. The server checks the task track and applicable plan, design and person gates. It constructs role prompts, selects execution settings and starts bb threads. Fresh worktrees may use the configured pool. Existing work stays with its checkout. QA and reviewers need the Builder's work.
3. The server uses `hostContract` to reach the worker on the checkout machine. Repository inspection, Git operations and permitted GitHub CLI commands run there. The PR watcher associates the Builder branch with its PR, tracks head changes and collects reviews. A ready PR still has to pass merge checks (including confirming the watcher has processed the latest head) and the configured merge policy.
4. Recording a review verdict (`bb factory verdict`) or a merge-risk rating (`bb factory risk`) requires `--sha` naming a commit that thread was asked about (unique 7–40 hex prefixes resolve to the recorded commit). A verdict settles only the oldest unanswered request for its role, thread and commit (`openReviewIndices`), keeping newer requests open; quota handoffs prompt and move only those unanswered requests. Scan follow-ups and replacement reviewers target the scanned commit (`scan.sha`). While the shadow trial continues on a PR (`shadowContinues`), its approval must cover the head commit (`shadowHolds`); dismissing a shadow review records the dismissed review's commit.

## Module boundaries

| Path | Responsibility and dependencies | Read this first, because |
| --- | --- | --- |
| `app.tsx`, `server.ts`, `roles.ts` | Board, SDK handlers and role instructions. Enforce assignment rules in the server. | Hiding a button alone lets a CLI assignment bypass pending design findings or unanswered questions. See `designGate` and `personQuestionsGate` in `server.test.mjs`. |
| `roster.ts`, `routing.ts`, `server.ts` | Role settings and chain, quota and headroom helpers. The server probes hosts and providers through bb. | A stale limit can exclude a recovered provider. A retry can take over queued user input. See the routing cases in `server.test.mjs`. |
| `platform.ts`, `server.ts` | Pure platform resolution, Xcode file detection, permission rules and suggestion hints. The server checks machines before creating or reusing worktrees and guards PRs whose diff touches Xcode files. | Treating a failed repository check as "no Xcode" sends iOS work to Linux, and a push that adds Xcode files after approval can keep a Linux QA pass. |
| `host-contract.ts`, `host.ts` | Shared RPC schemas, argument restrictions and checkout worker. | Relaxing cleanup checks can delete the project checkout or a checked-out branch. See branch deletion, cleanup and run-list cases in `host.test.mjs`. |
| `server.ts` | PR watcher, review rounds and merge decisions using the host client. | A push can leave an old approval attached to changed code, or a merge check can run before the watcher sees the new head. See the exact-head `mergeBlockers` test in `server.test.mjs` and `view.headRefOid !== pr.headSha` in `server.ts`. |
| `factory-storage.ts` | Plugin database migrations, transactions and KV locators. | Replaying stale KV after an interrupted upgrade loses newer rows. See the failed KV cutover test in `factory-storage.test.mjs`. |
| `migration.ts`, `server.ts` | Explicit cross-install staging, activation and hold handling. | Closing a second SQLite runtime's read-only source connection in the server process can release the server's WAL writer lock. Re-running an interrupted post-commit cutover can corrupt or overwrite live data. See the populated WAL, interrupted cutover, stale stage and cutover failure-point tests in `migration.test.mjs` and the migration hold tests in `server.test.mjs`. |

## Persistence and recovery

- `mutateFactory` queues read, change and save by prefix. Keep slow I/O outside the change callback. The queue is process-local.
- In `createFactoryStorage`, `factory:<prefix>` in KV becomes a version 2 locator. Legacy conversion backs up the original in `factory_legacy_backups`. Committed database rows take precedence if the locator write fails.
- A transaction writes `factory_metadata`, ordered `factory_records` for agents, plans and PRs with reviews and scans linked by parent position, and separate `factory_holdouts` for private scenarios. Keep scenarios out of metadata.
- `factory_trials` and `factory_trial_runs` store comparisons. `factory_runs` and `factory_run_cursors` track finished work and processing progress. `factory_lessons` and `factory_lesson_hits` associate recurring findings with tasks.

## Migration boundaries

For imported factories, `factoryThreads` in `server.ts` includes prior-origin threads only when their IDs match stored agents. Removing that lookup can hide migrated workers. `bb factory recover-agent` accepts a thread from the matching prior-origin plugin (`desvio` for `SF`, `factory` otherwise) using `pluginId: thread.originPluginId` after checking its project, factory and task metadata. Verdict recording does not use plugin origin: `recordVerdict` accepts only a thread already recorded as that role's reviewer on the PR (`not_the_reviewer` otherwise) and requires `--sha` naming a commit that thread was asked about.

All migration commands (`bb desvio-stage` `rehearse`, `cutover`, `stage-legacy`, and `bb factory stage-legacy`) require explicit `allowFactoryStage` opt-in and reject calls from agent threads (`ctx.threadId != null`). `bb desvio-stage cutover` also requires `migrationHold` normalized to `LAB`.

When `desvio-factory` starts without `desvio-live-v1` set to `true`, it enters isolated staging mode only if `hasStagingState(startupDb)` is true or `allowFactoryStage === true && !hasActiveFactories(startupDb)`. In staging mode it registers `bb desvio-stage` (including `stage-legacy`, `rehearse` and `cutover`), then returns before registering normal services. After cutover sets `desvio-live-v1` to `true`, reload enters normal service. The separate `bb factory stage-legacy` handler accepts only the earlier `desvio` identity.

Cross-install migration is separate from ordinary storage upgrades. Read source databases only in a child Node process (`snapshot`). Keep credentials out of reports and log only redacted error codes. Before creating the snapshot transaction, `stageLegacy` also copies missing `rafterApiKey` and `rafterGithubToken` values from the legacy install into the target plugin's secret settings (refusing conflicts); a later snapshot failure does not undo that copy. The isolated `desvio_stage` snapshot is outside active worker lookup; `clearStagedFactory` cleans staged rows when a factory is removed.

`activate` verifies no `desvio_import_state` table exists (refusing interrupted post-commit targets automatically), re-reads the legacy `factory` source and calls `verifyStagedMatches` both before and inside the SQL transaction so a stale stage is rejected. It checks source layout and roster, prefers current `SF` over staged `SF`, allows clearing only a verified empty trial-zero placeholder, remaps related identifiers, checks row counts and foreign keys, and writes `desvio_import_state` inside the transaction. Preview rolls back the SQL transaction and skips KV writes.

For a real cutover, KV writes, the post-commit source check and the `desvio-live-v1` marker follow the committed SQL transaction. If any post-commit step fails, `activate` logs a diagnostic code and throws `Cutover state uncertain. Stop and verify target before recovery`. After interruption, preserve isolation and verify `desvio_import_state`, target table population and `desvio-live-v1` before any recovery; never resume or overwrite populated tables automatically.

A migration hold pauses normal PR watching, merging (including refusing approvals recorded under hold until the watcher classifies the head) and Rafter scans for the held prefix. Any nonempty `migrationHold` also pauses automatic trial comparisons for every factory; `bb factory shadow compare` is not held. The narrow `heldReviewPass` exception can re-contact eligible idle existing Reviewer 1 and Security threads that requested changes on an earlier head, once for the explicitly selected open, same-repository PR and exact new SHA. It does not authorize a merge.
