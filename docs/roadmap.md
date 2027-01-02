# Software Factory roadmap

## Brownfield baseline

- The live switch to `desvio-factory` is complete. Earlier installations remain disabled.
- SF-9 completed the registration and alignment check. A local scaffold passed discovery while fresh worktrees lacked the files.
- SF-12 merged PR #1 into `desvio`, bringing the live migration code (isolated SQLite reader, `desvio_import_state` cutover guard, staged-source verification, migration hold and person-only CLI checks) through review.
- SF-11 follows SF-12 by tracking these four alignment documents on `desvio`.
- Merging into `desvio` does not change which branch the live installation follows. SF-1 must rehearse rollback preserving the plugin identity and migration hold before the installation follows `desvio`. Reverting to the pre-migration package would change the plugin ID and remove the hold.

## Work order

The routing code already supports provider chains, quota checks and machine selection. The following tasks extend and verify that behavior. SF-1, SF-2, SF-4 and SF-5 can proceed independently according to the tracker.

| Work | Recorded prerequisites | Status |
| --- | --- | --- |
| SF-9 verify registration and repository alignment | None | Done |
| SF-12 bring the live migration branch into `desvio` with review | None | Done (PR #1 merged) |
| SF-11 fill in and commit the project alignment docs | None recorded (sequenced after SF-12) | Done when this page is on `desvio` |
| SF-1 prove migration continuity and rehearse rollback, SF-4 shard independent work, SF-5 harden provider failover | None | SF-4 PR 1 (Mac-only rule) merged (PR #8); SF-4 PR 2 (load balancing) in progress; SF-1 and SF-5 open |
| SF-2 normalize quota readings | None (built on SF-12 and SF-25) | Done (PR #6 merged) |
| SF-13 make factory settings clear and allow per-project overrides | PR 1 of 4 merged (`dae8342`, live); PR 2 of 4 (Factory settings page) in progress; PRs 3–4 follow | In progress (PR 2 of 4) |
| SF-54 show a factory's agents: a bar in the Lead's thread and a sidebar switch | PR 1 builds on PR #26 (SF-51); PR 2 follows PR 1 | In progress (PR 1 of 2: Agents bar) |
| SF-3 rank eligible candidates by quota | SF-2 | Open (Backlog) |
| SF-10 select Frontier, Everyday or Cheap candidates and integrate Auto Router preferences | None recorded | Open (Backlog) |
| SF-6 expose project controls, preview and decision history | SF-3, SF-4, SF-5 | Open (Backlog) |
| SF-7 exercise routing, recovery and continuity in isolation | SF-1 through SF-6 | Open (Backlog) |
| SF-8 validate migration and rollback while retaining upstream | SF-1 and SF-7 | Open (Backlog) |

The proposed implementation order for overlapping routing work is SF-3, then SF-10, then SF-6. Tier selection supplies candidates, quota ranking orders them and the shared controls explain the decision. Additional follow-up tasks (SF-13 and later, including settings clarity, per-head review verdicts, provider model lists, and SF-35 automatic merging of large PRs under `when-green-all`) are tracked in Tasks. Confirm the current plan, status and dependencies in Tasks before scheduling. Refresh milestones against `bb factory status SF` and `bb task-dependencies show <KEY>`. Pair `bb factory doctor SF` with a check of tracked paths in the target branch.
