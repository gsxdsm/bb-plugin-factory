# Software Factory project constitution

## Correctness and ownership

Prefer the smallest coherent, verified change. Keep orchestration, checkout operations and presentation within the boundaries in [the architecture](../../docs/architecture.md). Surface failures with actionable, redacted diagnostics. Mark a deliberate shortcut with a known limit in a code comment using exactly `shortcut: <the limit>, <when to upgrade>`. Keep execution plans in Tasks. When architecture, protocols, contracts or milestone state change, update each affected living document in the same commit. Check the impact on [the contributor guide](../../AGENTS.md), architecture and [roadmap](../../docs/roadmap.md). If only milestone progress changed, update only the roadmap. Protect credentials, hidden QA scenarios and private installation data.

## Builder verification before pushing

Builders use Node 24 with native module support, npm and the bb CLI at the repository root. Run each command and require success before pushing.

```sh
npm ci
node --test *.test.mjs
./node_modules/.bin/tsc --noEmit
bb plugin build .
```

## Evidence for all roles

Every claim requires fresh evidence from the same turn. Cite exact source locations and command results. Earlier local runs and another agent's word alone do not count. PR reviewers follow the contributor guide's narrow verification limits. Inspect CI for the current head and the recorded QA verdict. Report missing evidence regardless of settings. (This repository currently tracks no GitHub workflows, so note when no CI checks are configured or reported.) Identify the tested commit when known. If a verdict lacks a verifiable SHA, report the verdict, mark the tested commit unknown and leave current-head QA coverage unverified. When the factory's `evidenceContract` setting is enabled, a missing verdict or failure holds the PR, a pass carries forward and a skip covers only its recorded commit. A carried pass does not establish that QA ran on a later head. Check acceptance criteria individually. For regression fixes reproduce the symptom, show the test failing before and passing after, and verify the original symptom is gone. Report failures honestly. Unless the role mandates its own report format, end reports with a `Not checked:` line covering gaps and risks, or nothing if all checks ran.

## Review contract

Request changes for unmet task acceptance criteria, violations of this constitution or documented contracts, and demonstrable correctness, security, concurrency or data-loss defects. Cite the affected lines and evidence. Prefer deterministic checks. Record subjective preferences, duplication and complexity concerns without a concrete violation as nonblocking design notes. On subsequent rounds verify prior blockers and regressions introduced by the delta. Keep unrelated redesigns out of scope. Preserve all required approvals, security checks, QA gates and merge policy.
