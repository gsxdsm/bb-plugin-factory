# Software Factory contributor guide

This is a brownfield TypeScript plugin. Follow your assignment's input restrictions first. Scenario writers derive expected behavior only from the supplied task description and the person's answers. They may inspect code only for startup, user-facing operations and initial data. Plans, task comments and other agents' threads are off limits to them. Design reviewers read only the registered plan and the code it names. Neither role should fetch other task comments. Where your assignment permits, consult the SF task, original request and canonical plan for planned work. The table applies only within those reading limits.

| Read first | When | Why |
| --- | --- | --- |
| [.specify/memory/constitution.md](.specify/memory/constitution.md) | Before planning, implementation or PR review | It defines required evidence and grounds for blocking a change. |
| [docs/architecture.md](docs/architecture.md) | Before changing a module | It identifies where a read can release database locks and where stale approvals can admit a changed PR. |
| [docs/roadmap.md](docs/roadmap.md) | Before sequencing work | The live switch, reviewed branch and rollback proof are separate milestones. |

## Roles

When tracks are enabled, direct work can go to a Builder without a plan. The plan track requires a READY plan and applicable gates. The explore track produces a time-boxed report without a PR. The person chooses the next step. See [roles.ts](roles.ts).

- Lead coordinates SF, checks board and alignment, routes product questions to the person and opens draft PRs. Keep implementation with Builders.
- Planner reads the sources and posts the PRD and plan in Tasks. A `Factory plan: READY` comment needs `Problem and scope`, `Acceptance criteria`, `Implementation plan`, `Dependencies`, `Open questions` and `Success checks` as level-two headings. Register it with `bb factory plan-ready <KEY> --comment <id>` only when actionable. Resolve required design findings and person decisions before implementation.
- Builder works in an isolated worktree, follows the assigned track, updates affected living documents in the same commit, verifies locally and pushes the task branch.
- QA checks the requested behavior. PR reviewers and Security apply the constitution to the diff and verify the current PR head. Keep required gates intact. Inspect CI for the current head and the recorded QA verdict. Report missing evidence regardless of settings. (This repository currently tracks no GitHub workflows, so note when no CI checks are configured or reported.) Identify the tested commit when known. If a verdict lacks a verifiable SHA, report the verdict, mark the tested commit unknown and leave current-head QA coverage unverified. When the factory's `evidenceContract` setting is enabled, a missing verdict or failure holds the PR, a pass carries forward and a skip covers only its recorded commit. Run only the narrowest check needed to assess a specific finding. Leave dependency installation, full suites and builds to the Builder.

## Builder verification before pushing

Builders only. From the repository root with Node 24, npm, native module support and the bb CLI on PATH, run these in order. Stop on failure.

```sh
npm ci
node --test *.test.mjs
./node_modules/.bin/tsc --noEmit
bb plugin build .
```

Keep generated dependencies and build output out of commits. Target this fork's `desvio` branch and pass the fork explicitly with `gh --repo` on repository commands. Factory branch names may contain bb thread IDs. Code, commit messages and PR text may not. Keep private deployment and account details out of public changes.
