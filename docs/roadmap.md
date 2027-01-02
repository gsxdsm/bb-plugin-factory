# Software Factory roadmap

## Brownfield baseline

- The live switch to `desvio-factory` is complete. Earlier installations remain disabled.
- SF-9 completed the registration and alignment check. A local scaffold passed discovery while fresh worktrees lacked the files.
- SF-12 merged PR #1 into `desvio`, bringing the live migration code (isolated SQLite reader, `desvio_import_state` cutover guard, staged-source verification, migration hold and person-only CLI checks) through review.
- SF-11 follows SF-12 by tracking these four alignment documents on `desvio` (merged in #4).
- Merging into `desvio` does not change which branch the live installation follows. SF-1 must rehearse rollback preserving the plugin identity and migration hold before the installation follows `desvio`. Reverting to the pre-migration package would change the plugin ID and remove the hold.

## Work order

The routing code already supports provider chains, quota checks and machine selection. The following tasks extend and verify that behavior. SF-1, SF-2, SF-4 and SF-5 can proceed independently according to the tracker.

| Work | Recorded prerequisites | Status |
| --- | --- | --- |
| SF-9 verify registration and repository alignment | None | merged (no PR) |
| SF-12 bring the live migration branch into `desvio` with review | None | merged in #1 |
| SF-11 fill in and commit the project alignment docs | Sequenced after SF-12 | merged in #4 |
| SF-25 let provider lists name models and use them for every role | None | merged in #2 |
| SF-18 tie every review verdict to the commit it covers | None | merged in #3 |
| SF-2 normalize quota readings across machines and accounts | Built on SF-12 and SF-25 | merged in #6 |
| SF-27 retry agents that stop on a provider startup or connection error | None | merged in #5 |
| SF-36 keep the factory's helper threads out of Needs You | None | merged in #10 |
| SF-38 keep all factory agents out of Needs You | None | merged in #11 |
| SF-39 enforce hidden-thread visibility rule with typed roles and tests | None | merged in #15 |
| SF-35 let the Lead merge large PRs under `when-green-all` | None | merged in #12 |
| SF-41 hold a merge when a PR's base branch changed after review | None | merged in #18 |
| SF-40 make sure every merge hold has a tested way out | None | merged in #20 |
| SF-43 run machine-choice and signed-out tests across quota policies | None | merged in #17 |
| SF-44 recheck outside answers before irreversible steps | None | merged in #22 |
| SF-45 make the Factory page scroll on narrow and short screens | None | merged in #19 |
| SF-37 add QA's verification notes to the repository | None | merged in #23 |
| SF-32 rank Antigravity's Gemini models on Gemini's own limits only | SF-2 | merged in #24 |
| SF-30 report every review step that can't start | None | merged in #21 |
| SF-50 fix small problems found in the new settings page | SF-13 part 2 | merged in #25 |
| SF-51 click a number on the Factory page to see what it counts | None | merged in #26 |
| SF-4 shard independent work across eligible machines | None | parts 1–2 merged in #8, #13; part 3 open (board) |
| SF-13 make factory settings clear and allow per-project overrides | None | parts 1–2 merged in #7, #14 (live); parts 3–4 open |
| SF-34 re-read a factory record after slow work before using it | None | part 1 merged in #9, part 2 first half merged in #16; second half open |
| SF-1 prove migration continuity and rehearse rollback | None | open |
| SF-5 harden provider chains and mid-task failover | None | open |
| SF-33 keep QA from changing the Builder's files | SF-4, SF-18, SF-27, SF-30, SF-40, SF-41 (all merged) | open (plan ready) |
| SF-52 fix adding a task on a phone and add a New task button | None | open (draft PR #27; waits for review and QA) |
| SF-53 close or reset open editors when the project changes | SF-50 and SF-51 (merged); waits for SF-52 (#27) | open (plan ready) |
| SF-54 show a factory's agents in the Lead's thread and sidebar | SF-30 and SF-51 (merged) | open (plan ready) |
| SF-56 show quota readings when a machine answers slowly (settings page) | None | open (draft PR #28; waits for review and QA) |
| SF-57 test machine and provider selection under every quota policy | SF-50 (merged); waits for SF-56 (#28) | open (plan ready) |
| SF-58 use a recent quota reading when starting an agent (part 2 of SF-56) | SF-50 (merged); waits for SF-56 (#28) | open (plan ready) |
| SF-3 rank eligible candidates by quota | SF-2 (merged) | open (plan ready) |
| SF-10 select Frontier, Everyday or Cheap tiers and follow Auto Router | None recorded | open (plan ready) |
| SF-6 expose project controls, preview and decision history | SF-3, SF-4, SF-5 | open |
| SF-7 exercise routing, recovery and continuity in isolation | SF-1 through SF-6 | open |
| SF-8 validate migration and rollback while retaining upstream | SF-1 and SF-7 | open |

The proposed implementation order for overlapping routing work is SF-3, then SF-10, then SF-6. Tier selection supplies candidates, quota ranking orders them and the shared controls explain the decision. Confirm the current plan, status and dependencies in Tasks before scheduling. Refresh milestones against `bb factory status SF` and `bb task-dependencies show <KEY>`. Pair `bb factory doctor SF` with a check of tracked paths in the target branch.
