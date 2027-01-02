# Software Factory for bb

Run a team of AI agents on your repository inside [bb](https://getbb.app). You
talk to a Lead coordinator, which routes complex requests to a Planner and starts specialists.
Every pull request is reviewed by independent agents before you merge, and a
board in bb's left navigation rail shows who is working on what.

See [PLUGIN_OVERVIEW.md](PLUGIN_OVERVIEW.md) for what it does and what it
needs, and [skills/software-factory/SKILL.md](skills/software-factory/SKILL.md)
for the `bb factory` commands agents use.

## Install

The `desvio` branch uses plugin ID `desvio-factory` and the existing `bb factory`
command. Disable (do not uninstall) the upstream `factory` before activating
Desvio. Only one should run at a time. The two IDs have separate plugin storage;
reusing a Tasks tracker alone does not migrate private records or credentials.
For rollback disable Desvio first, then enable upstream. Use a reviewed commit
from the desvio branch for deployment; merging upstream does not deploy it.

A clean install starts the normal Factory CLI and page immediately: open
**Factory** in the left navigation rail, choose **New factory**, pick a project
and a task prefix, and start the Lead. To migrate disabled legacy storage on an
empty install instead, opt in with **Allow one-time staging from disabled
Factory** (`allowFactoryStage`); while that option is enabled on an empty
database, or while staged or uncommitted migration state exists without the
import marker, startup stays isolated to the `bb desvio-stage` CLI with no
workers, watchers, or live RPCs until cutover finishes.

### Migration recovery and deliberate limits

Interrupted multi-plugin cutovers are **not** resumed automatically — even if
source rows look unchanged. If `bb desvio-stage cutover` fails after committing
SQLite state, or returns an ambiguous error while writing KV or the
`desvio-live-v1` marker:

- Keep the target isolated and preserve both source installations and the failed
  target. Do not flip the marker by hand, delete staging/state tables, uninstall
  sources, rewind the whole server, or run competing watchers.
- Verify the persisted `desvio-live-v1` marker, database integrity, and backups
  with the operator first. If `desvio-live-v1` is already durably `true`, the
  install is live — stop the migration procedure.
- If the target is unmarked after a commit (or if an earlier build may have
  partially copied KV before SQL commit), do not reuse that target. Restore a
  verified empty **target-only** pre-stage backup covering plugin database, KV,
  and settings/credentials, or provision a separate clean isolated target
  through an approved recovery process while keeping current source data intact.
  Then re-stage from the authoritative sources, rehearse, and compare before a
  separately authorized cutover. If no safe restore or source of truth exists,
  stop and escalate.
- This applies only to the one-time `desvio-stage` multi-plugin migration; the
  ordinary single-plugin KV upgrade recovery described in [Storage and recovery](#storage-and-recovery)
  below is unchanged.

Deliberate limits of the one-time migration:

- Run cutover only in a maintenance window with no writers to either source or
  the isolated target throughout the invocation. Independent SQLite databases
  and KV cannot provide a single cross-store atomic snapshot, and the final
  both-disabled check cannot detect a transient enable/write/disable during a
  single run; concurrent live migration is not supported.
- Rehearsal and cutover re-read `factory` in an isolated child process and
  require full multiset equality against `desvio_stage` across the reader's
  persisted projections (all ten factory tables plus `plugin_kv`, non-secret
  `plugin_settings`, and `plugin_schedules`). Secret files remain governed by
  existing staging checks and must stay frozen from staging onward; no new
  credential comparisons or exports are performed.
- Earlier unmarked targets where an older build may have partially written KV
  before SQL commit cannot be identified reliably from SQLite alone; require a
  known-clean starting target for those builds, or raise in-place recovery
  separately before attempting it (no exception is needed for an already-marked
  live install).

## Quota routing and sharding (fork)

In **Settings → Software Factory**, select **Provider chain policy**.
This is server-wide. The default `off` preserves the Agents roster. Only enable
routing if each provider in the chains may access your checkout and thread history.
Providers can incur charges; this is not a spending limit.

- **most_quota** compares every eligible machine/provider pair. A provider with
  60% left in its session and 15% left weekly scores 15%, not 60%. Highest
  remaining percentage wins; ties use chain order, then machine rotation.
  Expired windows are ignored. Ready providers with unknown quota rank last.
  BB reports percentages, not comparable absolute token counts. Accounts shared
  across machines do not add capacity: fresh reports (including identified errors)
  with the same trimmed, case-folded `accountEmail` on the same provider are
  pooled per assignment, so exhaustion on one host blocks every matching host
  while stale, future, or unauthenticated observations discard their identity.
  Model-scoped windows (including Claude Opus/Sonnet/Haiku/Fable families, legacy
  `Weekly Opus limit`/`Weekly Sonnet limit` labels on `claude-code`, Antigravity's
  `Gemini Models:` and `Claude and GPT models:` groups on `acp-antigravity`, and
  catalog aliases across `models` and `selectedOnlyModels`) exclude a model only
  when provably disjoint; unrecognized Antigravity labels count for every model
  regardless of `window.model`, and missing, failed, or ambiguous catalogs retain
  constraints conservatively. Usage refreshes have a 5s deadline and 30s local freshness
  window from refresh start; provider catalog lookups run concurrently with a
  2s deadline and require `modelLoadError === null` before using either list
  (and only `models` supplies execution defaults). A named-model chain entry is
  skipped only when a valid catalog lacks the model; a slow or failed catalog
  keeps the ready entry with a fixed warning. Raw account identifiers,
  plan labels, window labels, provider messages, and exceptions are never logged
  or persisted; diagnostics report fixed reason codes and numeric summaries.
  Re-evaluation happens at assignment time. See [docs/PRD.md](docs/PRD.md).
- **exhausted** uses the first ready provider not at 100% usage.
  **balanced**, **save_quota** and **critical_ops** also require 20%, 30% or
  5% left respectively and cap usage pace at 1.2×, 1.05× or 1.5× for explicitly
  labeled 5-hour and weekly windows. The elapsed fraction has a 10% minimum.
  If all candidates are ruled out, assignment stops instead of bypassing the pool.
- **Provider chains by role** takes JSON mapping role names to ordered lists of
  1–8 entries. Each entry is either a provider ID string (as before) or an
  object with `provider`, `model`, optional `reasoningLevel`, and optional
  `quotaSource` (the provider ID whose quota reading applies, such as
  `acp-opencode` for OpenCode Go models run through `pi`). The same provider may
  appear more than once with different models:

  ```json
  {
    "designreview": [
      {
        "provider": "pi",
        "model": "omniroute/opencode-go/glm-5.3",
        "reasoningLevel": "medium",
        "quotaSource": "acp-opencode"
      },
      {
        "provider": "pi",
        "model": "omniroute/opencode-go/deepseek-v4.1-flash",
        "quotaSource": "acp-opencode"
      },
      "claude-code"
    ]
  }
  ```

  Defaults are Claude Code → Codex → acp-cursor for lead, plan, review1 and
  review2; Codex → Claude Code → acp-cursor for build and qa. Other regular
  assignments use the roster unless overridden. Design reviewers
  (`designreview`), the Scenario writer (`scenarios`) and the trial comparison
  (`comparison`) use their role's list when set; with no list, they keep their
  existing default behavior. A string entry that changes providers uses the
  destination's default model and reasoning; an object entry runs the named
  model and reasoning level (or skips that entry with a warning if the machine
  does not offer that model, never replacing it with the provider's default).
  When routing is active, Reviewer 1 never starts on any provider that built
  the PR and fails clearly if its list leaves no other choice. An invalid list
  is logged as a warning and falls back to defaults for that role without
  stopping other roles. A `providerChains` entry overrides the model and
  reasoning level set in **Agents**, including for Security. Note that `pi` and
  `acp-opencode` may not accept the default `auto` permission mode; choose a
  permission mode each configured provider supports. If a `scenarios` list has
  no eligible entry when holdouts are on, the failed start is recorded so QA
  can't pass until a writer runs or the person runs
  `bb factory holdouts-waive <TASK> --reason "<why>"`. Every start logs the
  role, provider, model and reason.
- **Fresh worktree machine IDs** takes comma-separated BB host IDs. Only
  connected, active hosts with a source for this project that pass
  `machine_check` are eligible. Configure the checkouts first. Blank keeps the
  default machine for `any` work. When a list is set, Xcode detection inspects
  healthy allowed machines (so an offline default machine does not block work
  when another allowed machine is up), machines whose thread limit is `0` are
  paused and skipped (`no_machine` if none remain), and among machines offering
  the chosen provider entry (within 10 quota points of its best under
  `most_quota`, or every machine offering that entry under the other policies),
  the factory picks the largest free share of thread slots (using
  `threads.listRunning()`, `concurrency-limit`'s `getConfiguration`, and
  short-lived in-flight reservations so concurrent assignments spread out). If
  any tied machine has an unknown limit, it compares by fewest running plus
  reserved threads instead.
  Each new Builder, Explorer or Designer gets one worktree; a second Builder or
  Designer for the same task is refused with `agent_running` while the latest
  one is active, starting, pending or stopping. A failed start releases its
  reservation and never tries another machine. QA, PR checks and continuing
  Builders stay on the worktree. Planning and coordination stay on the default
  host.

### Platform rules (Mac-only builds)

Projects and tasks can each require `mac`, `linux`, or `any` (`bb factory platform <PREFIX|TASK> [mac|linux|any|clear]`).
The task's setting wins over the project's. When neither is set, a repository with no Xcode project defaults to `any`,
and a repository with an Xcode project (`*.xcodeproj` or `*.xcworkspace`, ignoring `.swiftpm/`) is **undecided** until
someone sets a platform. Assigning a Builder, Explorer, Designer, QA or PR reviewer on an undecided task fails with
`platform_required` (planning still runs).

A `mac` task starts only on a connected machine reporting macOS via `machine_check` with a registered checkout,
matching GitHub remote, signed-in `gh`, ready Xcode, and a ready provider. If no machine qualifies, nothing starts and
`no_machine` lists each machine considered with its reason; it never falls back to Linux or the project checkout.
Reused worktrees are re-checked on assignment, quota handoff and supervisor retry (`wrong_machine`, `machine_offline`,
or `xcode_not_ready`).

If a PR changes Xcode files (or adds the first `*.xcodeproj`/`*.xcworkspace`) on a task not set to `mac` (unless the
person set the task or the project is set to `linux`), the factory sets the task to `mac`. If the Builder's worktree
isn't confirmed to be on a Mac, reviews and scans are held, QA is cleared when confirmed wrong, the PR returns to draft
if the factory marked it ready (even with `evidenceContract` off), and merge is blocked until rebuilt on a Mac.

Only the person, from a terminal outside an agent thread, can set a project's platform, change a task the person set,
override a `mac`/`linux` project, or move a task off `mac`. The Lead can set other tasks' platforms. `bb factory status`
shows `Mac only` (or `Linux only`) and each agent's recorded machine.

### Interrupted assignments

Keep BB Provider Retry enabled with its `decision.get` RPC. A structured blocked
subscription window can move a Lead, Builder, Planner, QA, Designer, Security
or Reviewer 1/2 to a fresh thread on the same environment. Each failed
`(provider, model)` entry and its spent quota source are skipped so another
entry on the same provider with a different quota source can still run; older
records with `triedProviders` remain honored (and Reviewer 1 still excludes
every provider that built the PR). The replacement reads the previous thread and
checks actual progress; this is not a transfer of provider session state.
Existing child threads keep their original parent. Generic 429s, credit limits
and authentication failures alone do not trigger handoff.

Factory waits for a matching retry decision. User queues, stale or imminent
retries, missing decisions and background agents prevent takeover. Only a
matched, delayed retry is cancelled. Cancellation, spawning and board updates
are not atomic: after a crash or dispatch error check the thread queue, Factory
board and worktree before retrying manually. Use `bb factory recover-agent`
for an unregistered successor. The routing log shows provider and host choices.

### Provider startup and connection errors

A provider can fail to start a turn while bb still marks the turn **completed**.
When an agent goes idle, the factory checks whether its last turn did no work
and its whole reply is one line of at most 500 characters.

- **Listed connection errors are retried.** The list is `RETRY_ERROR_RE` in
  `server.ts`. The reply is split at each `: `, and every part must be a listed
  error or a known wrapper such as `failed to construct executor`. The same
  message is sent again after 15 seconds, then after 30 seconds, at most twice.
- **Any other reply is an ordinary result**, whatever it says. Billing, sign-in,
  permission and policy errors are never retried. An agent that stops without
  what it was asked for is noticed by the missing result: the Lead gets its final
  reply from bb, or an alert from the factory for silent reviewers, Explorers
  and Scenario writers.

Before each resend the factory checks that the agent is still assigned, its
thread is idle with nothing queued or pending, and no newer message arrived. A
restart neither loses nor repeats a retry. A retry that did work gets one
`Automatic recovery` note on the task and no Lead message. If the resent turn
did no work, the Lead is told once, with the first error and the number of
retries, and the task isn't marked Blocked. If both retries fail, the factory
uses the provider handoff where the role and quota settings allow it. Otherwise
it marks the task Blocked and tells the Lead once. Scenario writers, Risk
reviewers and Shadow reviewers never block the task.

Notes and messages name the listed error and never copy the reply, which could
hold a key.

## Settings

Settings → Plugins → Factory, or `bb plugin config desvio-factory`:

- **Agents**: one line per agent (Lead, Planner, Explorer, Builder, QA, Designer,
  Reviewer 1, Reviewer 2, Security, Design reviewer, Scenario writer, Shadow security,
  and the reviewer-trial comparison),
  each with bb's provider, model and reasoning picker. Until you pick, an agent
  uses the provider's catalog defaults, exactly as shown (never the level a
  project used last); **Use defaults** goes back to them. The shadow
  reviewer also takes a **custom model id**, sent as-is, for a model the picker
  doesn't list, such as Codex's `gpt-daybreak-blue-latest`. From the command
  line: `bb factory agents` shows them, with a warning if the Builder, Reviewer 1
  and Security share a provider or a seat's provider isn't available, and `bb factory agents set <agent>
  --provider … --model … --reasoning … [--confirm <token>]` changes one (`--custom-model` for the
  shadow). It is refused from an agent thread. If changing Builder or Reviewer 1 creates or widens a
  provider overlap, the command prints a confirmation token and only saves when re-run with
  `--confirm <token>`. Upgrading from 0.1.2 copies the old per-role provider settings and
  the shadow model into Agents once.
- **Presets**: above the agents, **Balanced**, **Lower cost** and **Maximum
  depth** each propose a provider and reasoning level for every seat, with why,
  for you to tick and apply. Nothing changes until you choose **Apply**.
  - **Balanced** keeps each seat as you set it, except that it moves Reviewer 1
    to a provider other than the Builder's, design reviewers to one other than
    the Planner's, and any seat off a provider that isn't available.
  - **Lower cost** is Balanced with the lowest reasoning level on the seats that read
    more than they write: Lead, QA, Explorer, Design reviewer and Scenario writer.
  - **Maximum depth** is Balanced with the highest reasoning level on the Planner,
    the design reviewers and the PR reviewers, and Reviewer 2 on a third
    provider when there is one.
  - **What a preset keeps:** the model and reasoning level you picked, when the seat
    stays on the same provider and the preset doesn't target its level. A seat
    that moves starts from that provider's defaults. Maximum depth never lowers a
    level, such as ultra, and Lower cost never raises one, such as none. A level is left alone
    when the model's levels can't be read. It proposes only
    providers available on this machine, preferring ones the roster already
    uses, and never touches the shadow or the trial comparison.
  - **Reviewer seats** (Reviewer 1, Reviewer 2 and Security) are shown but
    unticked: tick them yourself to apply them.
  - **From the command line:** `bb factory agents preset balanced|lower-cost|max-depth`
    previews, and `--apply` applies the ticked seats, or only those named with
    `--seats review1,plan`. Applying is refused from an agent thread, and when
    the roster or the providers changed since the preview. If it creates or widens
    a Builder/Reviewer 1 provider overlap, pass the returned `--confirm <token>` to apply.
  - **From the Factory page:** open **Settings** on any board (or `factory/settings` for
    Defaults) to edit providers, fallbacks, quota rules, machines, reviews, planning,
    upkeep, trial settings, and view shared key status in one place. bb's plugin
    settings still edit these same defaults temporarily until PR 4 retires them.
- **Agent permissions**: `auto` (default) asks you before commands outside the
  sandbox. `full` removes all approvals.
- **Review factory pull requests automatically**, and the changed-line threshold
  that adds Reviewer 2.
- **Compact the Lead's context above this many tokens** (300,000 by default; 0 turns it off).
  - **Why:** every Lead turn re-reads its whole conversation, and providers only compact
    near the end of the model's window, which is 967K of 1M on Claude.
  - **When:** while the Lead is idle, the factory asks bb to compact it, after checking it's
    still idle. It waits while a merge card or a question waits for you, and compacts at most
    once every 30 minutes. After a failed attempt it waits 30 minutes, doubling with each
    failure in a row up to a day, so a provider that can't compact isn't asked every turn.
  - **What stays:** the Lead's standing rules come from the plugin, so they survive.
  - **Checking it:** `bb factory lead-context APP` shows how full the Lead's context is and
    when the factory last compacted it. Health's **Where tokens go** shows the effect on
    the Lead's cached tokens per turn.
- **Scan PRs with Rafter** (on by default): turn off to stop new Rafter scans
  without removing the key; the Security reviewer then reviews the diff by hand.
  If a final scan can't start, the Lead is told and the PR comment notes it
  without Rafter's error text; the PR isn't held.
- **Rafter API key** and an optional GitHub token for Rafter (both secret).
- **When the shadow security reviewer runs**: off, the next N PRs, or every
  sensitive PR. With blocking on, a sensitive PR waits if the shadow can't start
  and the Lead hears after five failed passes, while a "next N" PR continues and
  the Lead hears once.
- **Retry a failed agent once** (off by default): retry an interrupted agent
  once for failures outside bb's Provider retry policy; if it fails again,
  mark its task Blocked and tell the Lead. Overloads, rate limits, server errors
  and connection failures stay with BB Provider Retry except for the opt-in subscription handoff above,
  including when its retry budget is exhausted or that plugin is disabled.
- **Run a nightly check** (on by default): see [Nightly check](#nightly-check).

Requires bb 0.47 or newer. New workers explicitly report their outcomes to the
Lead; shadow reviewers have parent notifications turned off. Existing threads
retain their current notification settings.

Each agent also gets a short statement of its role with every turn, so its rules
survive when a long conversation is compacted.

## Planning and coordination

The Lead coordinates assignments and reports decisions. For a new feature,
ambiguous requirements, migrations or cross-cutting work, it first records the
original request on a task and assigns `bb factory assign APP-12 --role plan`.
Small, explicit fixes can go directly to a Builder.

The Planner defaults to Claude Opus 5.5 at high effort; it has its own model
picker. Existing Lead and specialist choices are preserved. It reads the project
checkout without editing code or git state and saves the PRD, acceptance criteria,
implementation steps, dependencies and open questions as a durable task comment.
Only that task's current Planner may mark its complete comment ready with
`bb factory plan-ready APP-12 --comment <comment-id>`.

Once planning is assigned, Factory rejects new Builder assignments for that task
until the plan is ready. Reassigning a Planner invalidates the old sign-off.
Builders receive the canonical comment reference, accessible from their worktree.
This gate does not stop an already-running Builder; the Lead must pause or steer
it when replanning. Child tasks need explicit references to their parent plan.

### Stop reports

A Builder that can't meet an acceptance criterion, a rule or a check (a test, the type check,
lint, a size or performance budget) after honest attempts is told to stop, not to work around it.
It commits what it has without pushing, posts a task comment starting "Factory stop report:" with
what can't be met, the exact numbers, what it tried and the options it sees, then runs
`bb factory block APP-12 --stop-report <comment-id> --reason "<one line>"`. Only the task's
latest Builder can file one. The task goes Blocked, and the factory tells the Lead to take a
conflict with the plan, a rule or the criteria to the Planner, and a product, scope or budget
choice to you, and not to send the Builder back until something has changed. A stop report is a
valid result, so Health counts it apart from failed turns. This applies to every factory. It's a
rule the Builder is given, not a check: nothing detects a workaround the Builder doesn't report.

## Tracks and exploration

Each task gets a track that decides its path before the production line. The Lead
picks it when it takes the task, with `bb factory track APP-12 direct|plan|explore`,
and you can change it from the task on the Factory page. Assigning a role also picks
one: the Planner makes a task plan, an Explorer makes it explore, and a Builder makes
a task with no track yet direct.

- **direct:** a small, explicit change. It goes straight to a Builder.
- **plan:** the Planner's READY plan comes first. The factory refuses a Builder until
  the plan is marked ready.
- **explore:** nobody knows yet which approach works, or whether the task is worth
  doing. `bb factory assign APP-12 --role explore` starts an Explorer in its own
  worktree with a 45-minute time box. It opens no PR and ends with a report, a task
  comment recorded with `bb factory explore-report`: hypothesis, what was tried, what
  was learned, a recommendation (build, plan, explore more or close) and what wasn't
  checked. The factory reminds it near the end of the time box, and tells the Lead if
  it runs past. An Explorer that finishes or is stopped without a report is given up
  on after twice its time box, and the comparison lists it as stopped without one. Once it has reported and finished, the factory archives its thread
  and deletes its worktree and local branch. The host worker deletes only a branch
  named as an Explorer's, never one still checked out, and a branch an Explorer
  pushed anyway stays on GitHub. A Builder
  isn't started on an explore task: you decide what comes next, and the Lead records
  it by changing the track.

One Explorer is the default. To compare approaches, ask for up to 3 candidates:
`--candidates 2 --instructions "1. ... 2. ..."` on separate lines, one numbered
approach for each. Each candidate tries only its own. When all have reported, the
Lead gets them side by side, and the task on the Factory page shows them in columns.

A Planner can also end without a plan: NEEDS SPIKE moves the task to explore, and
RECOMMEND CLOSE, like an Explorer's close recommendation, marks the task "Close
advised" until a track is chosen, a new Planner or Explorer starts, or a plan is
READY. Only you close a task on an agent's advice.

Turning tracks on in an existing factory keeps a Planner's gate: a task that already
has a Planner counts as plan, so no Builder starts until its plan is READY.

Tracks are on for new factories. Existing factories keep working as before until you
turn them on, from outside an agent thread: `bb factory tracks APP on`.

## Design review

When a Planner marks a plan READY, fresh design reviewers read it before any Builder
starts. They haven't seen the Planner's reasoning: each reads only the plan and the code
it names, read-only in the project checkout, one thread per lens. This is adapted from
Google's [Elephant & Goldfish Model](https://github.com/google/elephant-goldfish-model)
(Apache-2.0).

- **Core lenses:** Zoom Out (simplicity, YAGNI, reuse of existing code), Comprehension
  (a naive reader: undefined terms and assumed context) and Codebase Details (what the
  plan says about the code, checked against the code).
- **Full depth** adds Design Critic (failure modes, scale, trade-offs) and
  Implementation Readiness (files, steps and tests). It runs when the plan names
  sensitive paths, the same ones that bring in Reviewer 2 on a PR, or when the Lead or
  you set `bb factory design-depth APP-12 full` before the plan is READY.
- Each reviewer records its findings, each a Blocker, Major or Nit, with
  `bb factory design-findings`. The Planner resolves each one with
  `bb factory design-resolve`: **fix**, **contest** with evidence the reviewer could
  have read, **escalate** when only you know the answer, or **decline** for Nits. A
  Comprehension finding can't be contested.
- A Builder can't start until no Blocker or Major is unsettled. The Planner resolves
  every Blocker and Major first, then posts a new READY plan after a fix, which starts
  the next round and stops the old round's reviewers still reading. That round re-checks
  only the lenses that found a Blocker or Major, each with a fresh reviewer, plus any lens
  that hasn't read the plan yet (when its depth went up); a lens that found nothing isn't
  run again. Every lens runs for the first round, for a new plan once a review has ended
  (passed or accepted), and after a round where a lens didn't report. Status and the
  Factory page show a re-check as such. The same plan
  can't be marked ready again to shake off its findings. A READY plan no round has read, such as one whose
  reviewers couldn't start, can be marked ready again as it is to start its round, unless its review is at the round
  cap; its answered questions stay answered. A round with no unsettled
  Blocker or Major ends the review, and its findings can't change after that.
- **Fix checks** (off by default; `bb factory design-fix-checks APP on`, from outside an agent thread).
  Fresh readers of a long plan always find something new, so from round 3 of one
  review a re-check is a fix check. Its reviewers get their lens's findings from the last round
  and check that each was fixed without breaking anything else. Only Blockers hold the plan,
  and a new problem is a Blocker only if it would lose data, open a security hole or make the
  plan impossible to build. Majors go to the Builder: `bb factory plan APP-12` prints them after
  the plan, and each assignment points to them, for the Builder to settle and for QA and reviewers to check. A round where a lens
  reads the plan for the first time is a normal round.
- Only escalations reach you, through the Lead or as Keep and Fix buttons on the task
  on the Factory page. So do the plan's own questions for you: the Planner lists each
  one under "## Open questions" as `- For the person: Q1. <question> Assumed: <what the
  plan builds on>`. Options, and the "Assumed:" line, can go on indented lines under the
  question. The Lead gets them as soon as the plan is READY, and no Builder
  starts until you've answered each (an answer that kept the plan's assumption carries
  over to the same question in the next plan), through the Lead (`bb factory plan-answer APP-12
  keep|change --question Q1`) or on the task. A different answer sends the plan back to
  the Planner for a new READY plan. After 5 rounds of one review, the Lead brings the plan to you: you can accept it
  as it is (`bb factory design-accept APP-12 --reason "..."`) or send it back. A plan changed after its
  review ended, such as one your answers sent back, starts a new review with all its lenses,
  so the cap counts again from there. `plan-ready` tells the Planner whether a round started.
- READY plans also need a "## Success checks" heading. Every review, with findings or
  without, ends with "## Checked" (the plan sections and files read) and "## Not
  checked", so a clean review shows what it looked at.
- Once a reviewer has finished, the factory archives its thread and deletes the
  worktree and branch bb made for it, the same way as an Explorer's.

Design review is on for new factories. Existing factories turn it on from outside an
agent thread: `bb factory design-review APP on`. It applies to plans marked ready from
then on. The design reviewer seat in Agents defaults to Codex, a provider other than
the Planner's; if that provider isn't available, reviewers run on the Planner's and
the task says so. Turning design review off lets plans it was holding go ahead.

The Lead escalates technical disputes and substantive replanning to the Planner,
and product decisions to you. It cannot waive review gates. New PR reviewers
send parent notifications only when stuck; Factory reports the complete review
round and alerts when a reviewer finishes without recording a verdict. Existing
reviewer threads retain their notification settings.

## Holdout scenarios

QA's checks used to come from the same task and plan the Builder read, so a Builder could
aim its code at the checks it expected. Holdout scenarios are end-to-end checks written
separately, from the original request, that the Builder never sees.

- **Who writes them:** when a Builder is assigned, the factory also starts a **Scenario
  writer**. It reads the task's description and your answers to the plan's questions,
  never the plan, and reads the code only to learn how a person uses the product. It
  writes 3 to 7 scenarios, each with a starting state, steps and what you should see,
  including at least one failure case, and saves them with
  `bb factory scenarios-set APP-12 --text "..."`. It does that once; its final message is
  only a count, and it doesn't wake the Lead.
- **Who reads them:** only the task's latest QA thread, and you: on the task on the
  Factory page, or with `bb factory scenarios APP-12` from your own terminal. They're
  kept in the plugin's database, never as a task comment, since the Builder reads every
  task comment. Status, the board, the merge card and Health show counts only.
- **How QA uses them:** QA runs each one at the commit it checks and records it with
  `bb factory scenario APP-12 S2 --result pass|fail|invalid --sha <commit>`. **Invalid**
  is for a scenario that misreads the request or can't be run here, with QA's reason,
  which you see on the task. QA reports a failure to the Builder as a symptom, never by
  copying the scenario.
- **The gate:** `bb factory qa --verdict pass` is refused while a scenario has failed or
  hasn't been run at that commit, and while the writer is still at work. A fail is never
  held. If a writer ends without saving any, the Lead is told once, and assigning
  QA again starts a new writer. A writer whose thread can't be read 30 minutes after it
  started counts as gone, so it can't hold QA for good.
- **Changing them:** edit them on the task on the Factory page, or save new ones with
  `bb factory scenarios-set` from your own terminal. Each save is a new version: QA's
  results on the earlier one stop counting, and if QA had already run them, the Lead is
  asked to run QA again. A save from the page sends you a notification, like other page
  actions.
- **Health** shows how many scenarios passed on QA's first run of each task: checks the
  Builder never saw, so they measure the work better than its own tests do.

Holdouts are on for new factories. Existing factories turn them on with
`bb factory holdouts APP on`, or from **Settings** on the Factory page; turning them off
is from your own terminal only. The Scenario writer seat in Agents defaults to QA's
provider, Codex; if its provider isn't available, the writer runs on QA's and the task
says so. A writer that can't start is reported to the Lead and on the task, with or without a `scenarios` list.
If a writer fails or saves nothing, the task isn't blocked: the Lead hears, and QA
can still pass, with "Holdouts: none written" in its comment. The exception is when quota
routing is on and a `scenarios` list is set in **Provider chains by role**: then QA can't
pass until a writer saves some or the person runs
`bb factory holdouts-waive <TASK> --reason "<why>"`.

How they're kept from agents:

- **The writer's thread isn't advertised.** It has no parent, so it isn't listed among
  the Lead's child threads, and no task comment, `bb factory status` or run ledger names it.
- **QA reports through the factory.** With holdouts on, QA's final message reaches the
  Lead only if it quotes no scenario; one that does is held back and you're told. A QA
  task comment that quotes one, which the Builder could read, is flagged to you too.
- **Reads and saves from a terminal are reported.** Outside an agent thread is how the
  CLI knows it's you, and an agent could fake that, so you get a notification each time
  the scenarios are read or saved that way.

This is detection, not a security boundary. An agent with file access can still reach the
plugin's database, find the writer's thread by searching, or describe a scenario in its
own words, and the page's calls can't tell you from an agent. Agents are told never to
look for the scenarios or use `bb plugin rpc` on the factory.

## Merge policy

Each factory has one written rule for who may merge, and only you can change it,
from outside an agent thread: `bb factory merge-policy APP [person|when-green|when-green-all]`.

- **`person`** (the default): the Lead tells you when a PR is ready, and you merge.
- **`when-green`**: the Lead merges with `bb factory merge APP-12`, then reports it.
  Large or sensitive PRs, the ones that need Reviewer 2, stay with you.
- **`when-green-all`**: the Lead merges every PR without asking you, at any hour,
  including while you're away — large and sensitive PRs, and changes to agent rules or CI.
  Every required approval and check that counts must still pass on that exact commit, and
  large or sensitive PRs also need a QA pass on that exact commit (never a skip or an older
  pass). The factory tells the Lead when a PR can merge, if something blocks it for 10
  minutes, or if a check or scan is still running after 30 minutes, and reports each merge itself with a notification, a task comment (including the
  checks that counted) and how to undo it. To stop it: `bb factory merge-policy APP person`,
  or click **Person** in Settings.

"Green" means every check GitHub requires on the base branch passed (or every check, if the
base branch requires none), and GitHub counts `NEUTRAL` and `SKIPPED` as passing too. The
factory can't tell whether your GitHub checks run your tests. If a commit has no checks at
all, the factory refuses to merge it and tells the Lead why.

`bb factory merge` squash-merges only when the PR is open and not a draft, GitHub
reports it mergeable, every required reviewer approved the exact head, any shadow
block is cleared, no Rafter scan is running, and the checks GitHub requires on the base
branch all passed on the head. If the base branch requires none, every check counts. A
failing optional check doesn't hold a merge, and when a check ran more than once on the head, only its latest run counts. GitHub's own branch rules must also allow it:
a PR GitHub reports as blocked (for example a required check that hasn't started yet) or
behind its base isn't merged. It pins the merge to that head and records who ran it. You can run it
too under any policy, or merge on GitHub yourself.

**Merge card.** When a PR is ready for you to merge, with its required checks passing and no conflict on GitHub, the factory shows a card in the
Lead's chat and sends a notification to your phone and desktop. The card lists the
merge risk (see below), the reviewers' approvals, QA, CI, the final scan, any overlap with other open PRs, and
the changed files, with a link to the full diff on GitHub. Tap **Merge** to run the
same checks as `bb factory merge` for that exact commit, or **Not now** to close it.
While the card waits, it takes the place of the chat's message box. One card shows at
a time per factory, a new commit takes it back, and `bb factory merge-card APP-12`
shows it again. If a failing required check, a conflict, GitHub's branch rules or a repo
with no CI checks holds the card back, the Lead is told why, so it can tell you. Failing optional checks are listed on the card. Turn it off with the **Offer a merge card in the Lead's chat** setting.
Answering the card some other way never merges, and Merge only works while a card
for that exact PR and commit is showing. Still, the card isn't a lock: while it shows,
an agent could make the same call.

**This is not a security boundary.** Agents use your `gh` login, so an agent could
still run `gh pr merge` directly, and a merge may happen overnight under `when-green` or `when-green-all`.
The policy replaces conflicting instructions with one rule; it doesn't stop an agent
determined to ignore it.

**Actions on the Factory page can't tell you from an agent.** bb reports the page, the
`bb` CLI and agents alike as the same kind of caller, so an agent could run
`bb plugin rpc call factory …` to do what the page does. These page actions notify you on
your phone and desktop, each with "If you didn't do this, an agent made the call", and say
so in the plugin log:

- merging from the card;
- answering a plan's question or an escalated finding;
- changing a task's track;
- dismissing a shadow block;
- changing the agent roster, applying a preset, or changing/resetting agent permissions on the Factory settings page;
- deleting a factory, including a delete that stops partway.

Other settings on the Factory page can only tighten guards (or change non-guard options), so they don't notify.
Merges, answers, decisions, track changes and dismissals made there are recorded as "from
the Factory page", not as yours, and that's how the Planner hears about them. Every agent
is told never to use `bb plugin rpc` on the factory. That stops one following an
instruction planted in a PR or an issue, not one determined to get round it.

## Merge risk

Reviewers say whether a PR is correct. The merge-risk summary tells you what merging it
risks, so you can tell a quick merge from one to read line by line. Adapted from Warp's
merge-risk skill, with one difference: the Builder doesn't grade its own PR.

Once a PR is ready, with every approval on its head, the factory rates four things, each
Low, Medium or High with one line why:

- **Impact:** the blast radius, and whether it touches auth, permissions, payments,
  secrets, a migration, dependencies or deploy config.
- **Rollback:** whether a revert undoes it (a two-way door) or not (a one-way door: a
  migration that rewrites data, a changed stored format, an API others rely on).
- **Verification:** from the factory's evidence only: QA at this commit, and whether code
  came with tests.
- **Error detection:** whether a failure in production would be noticed, or swallowed.

Facts come from the diff: sensitive paths, migration and schema files, dependency files,
CI, build and infrastructure files, and size. When any is flagged, the factory starts a
**Risk reviewer** on a provider other than the Builder's (Codex by default, its own seat
in Agents). It reads the diff and records Impact, Rollback and Error detection with
`bb factory risk APP-12 --impact … --impact-why "…"`. Only that thread can record them,
for that commit. With nothing flagged, the facts are enough and Error detection reads
"not judged".

The overall level weighs Impact and Verification 2, Rollback 1.5 and Error detection 1,
and a High anywhere makes it at least Medium. It's shown:

- at the top of the **merge card**, which waits up to 15 minutes for the Risk reviewer,
  then shows the facts alone and says no rating came back. A card already showing when
  the summary is turned on stays;
- as one **PR comment** per approved commit, from the factory. If QA reports on that
  commit after the summary was posted, Verification is worked out again and posted as an
  update, and an open card comes back with it;
- as a **Risk** badge on the board, and with `bb factory risk APP-12`;
- in **Health**, counted by level, so the ratings can later be checked against reverts.

It's informational: it doesn't change who may merge, under either merge policy. It's on
for new factories. Existing factories turn it on with `bb factory risk-summary APP on`, or
from **Settings** on the Factory page; turning it off is from your own terminal only.

The Builder is also asked, before it reports done, whether a revert would undo its change
and whether a failure would be noticed, and to fix what's cheap, such as an error that's
caught and dropped.

## Visual proof

Reviewers read the diff; for a UI change, you want to see it. With visual proof on, QA
screenshots the change and the merge card shows the screenshots, so you can judge it from
your phone without checking out the branch.

- **QA captures.** For a change to something a person sees (components, pages, styles,
  markup), QA starts the app, walks the task's path and takes screenshots: with
  `bb browser-automation` for a web app, or computer use for a desktop app. If the repo has
  `.factory/verification.md`, QA follows it.
- **Stored on the task, not on GitHub.** QA attaches each screenshot to the task and
  records it with `bb factory proof APP-12 --sha <commit> --attachment <id> --caption "…"`,
  up to 8 per commit. Only the task's latest QA thread can, and only an image attached to
  that task counts. The PR comment says how many there are and where; no images go to
  GitHub or the branch.
- **When it can't capture** (the app needs a backend or a login, or the screen only exists
  on another platform), QA records why with `--none --reason "…"`. It never blocks QA. The
  reason shows on the card for that commit only, and never goes to GitHub, since it's free
  text that can name internal hosts.
- **The merge card** shows the screenshots with their captions, and says whether they're at
  this commit or another one; a task's earlier PR doesn't count, except screenshots of this exact commit. Only
  screenshots of this commit count as proof: with only other commits' screenshots, Merge becomes **Merge
  without proof of this commit**, with the same second tap. GitHub lists at most 100 changed
  files, so a PR at that limit with no UI file among them counts as possibly UI, on the card,
  in the merge risk and in the ready comment. Screenshots
  recorded after the card opened bring it back with them, update the merge risk, and post
  one PR comment saying they're there. A UI change with none shows **No visual proof**, with QA's
  reason, and **Merge** becomes **Merge without visual proof**, which takes a second tap.
- **Merge risk:** a UI change without screenshots of its head commit makes Verification at
  least Medium. Turning visual proof on or off updates the open PRs' summaries.
- **Gotchas.** When capturing the app taught QA something, it passes `--gotchas`. The Lead
  is told and makes a task to add them to `.factory/verification.md` through a normal
  reviewed PR, so the file only changes in ways you've merged.

Visual proof is on for new factories. Existing factories turn it on with
`bb factory visual-proof APP on`, or from **Settings** on the Factory page; turning it off
is from your own terminal only. Screenshots only for now, no video. The factory keeps the
screenshots of each task's latest three commits. A plain `.ts` or `.js` file counts as UI only
in a UI folder (`components/`, `pages/`…), never an API route.

## Outcome signals

The merge-risk summary is a judgment. Outcome signals check it against what happened: for
14 days after a factory PR merges, the factory looks for three things.

- **A revert:** a merged PR whose body says `Reverts owner/repo#12`, as GitHub's Revert
  button writes it, or titled `Revert "APP-12: …"`. The factory opens a Backlog task to find
  out why, comments on the reverted task and sends you a notification. Nothing from the
  revert's text reaches an agent, and the task stays in Backlog until you move it.
- **CI failing on the base branch** at the PR's merge commit. Only push runs on the base
  branch count, not a tag, release or schedule run at the same commit, and only the latest
  run of each workflow, so a rerun that passes clears it. A run waiting for approval is
  pending, and a workflow that never finishes doesn't hide another's failure. You get a notification and the task
  gets a comment, but no task is opened, since base-branch CI can be flaky.
- **A problem you record:** `bb factory outcome APP-12 --kind bug|incident|revert --note "…"`,
  from your own terminal only, so an agent can't write the record its work is judged by.

Health shows, for each merge-risk level, how many merged PRs had one of these within 14
days: High should go wrong more often than Low. Only PRs the factory watched after merging
count, plus any you recorded something on, so a PR merged while signals were off doesn't
read as a clean merge. Turning signals off stops reading GitHub; what's recorded stays in
Health. One revert is counted per PR, whether you or the factory recorded it. Until it does, the rating stays
informational. Reverts and CI are read every 10 minutes at most. CI is read with a
read-only `gh run list`, which the host worker allows only for one commit's runs, as JSON.
A revert pushed straight to the base branch, without a PR, isn't seen; record it yourself.

Outcome signals are on for new factories. Existing factories turn them on with
`bb factory outcomes APP on`, or from **Settings** on the Factory page; PRs merged in the
last 14 days are included. Turning them off is from your own terminal only.

## Evidence contract

New factories run with a stricter contract for what counts as done. Existing factories
keep working as before until you turn it on, from outside an agent thread:
`bb factory evidence-contract APP on` (or `off`, or no argument to show it).

- **Evidence.** Every role gets a table of what proves a claim, and every report ends with
  "Not checked:". Another agent's word for it doesn't count.
- **QA can block.** QA records `bb factory qa APP-12 --verdict pass|fail --sha <commit>`. A PR
  can't be marked ready or merged with `bb factory merge` until QA passes. If a change doesn't
  need QA, the Lead records why with `bb factory qa-skip APP-12 --reason "..."`, once the PR is
  open. A skip covers that commit only, so a new commit needs a new skip or a QA run. Only you can
  skip QA once it's been assigned on the task, including on a later PR. Only the task's latest QA thread can record a
  verdict, and assigning QA again clears the results on all the task's open PRs, so with several open, ask the running thread to record on each rather than assigning again. A pass is recorded with its commit, and
  the PR's later fix commits don't require another QA run. The ready message and PR
  comment say which commit QA passed and how many came after, so whoever merges can decide. A result belongs to one PR, so another
  PR on the same task needs its own. If a task has several open PRs, one QA thread can record
  on each, and `--pr` says which on `qa` or `qa-skip`.
- **File coverage.** An approval must account for each file in the PR, as `reviewed <path>` or
  `skipped <path> -- <reason>`, passed with `--coverage`. Reviewers 1 and 2 and Security are
  covered, and the shadow isn't. Blocking needs no coverage, but what's given is kept. On a
  re-review, only files that reviewer thread hasn't accounted for yet need listing. It's checked
  against the PR's latest file list, and a file stays covered after later commits change it, so
  treat it as an account of what was looked at, not proof. If GitHub lists fewer files than the PR
  has, the approval still goes through, and the task notes how many weren't checked.
- **Findings.** A blocking finding needs a concrete failing case. A finding about behavior is
  proven with a narrow run when one exists (a failing test, or a repro script under `.factory-tmp/`,
  with its command and output); otherwise it is traced at file:line and labeled "traced, not run".
  One root cause is one finding. Other concerns, including risks that matter only after a future
  change, go under "Design notes (not blocking)" in the reviewer's PR comment.
- **Shortcuts.** Builders mark a deliberate shortcut with `shortcut: <the limit>, <when to
  upgrade>`, reviewers treat it as a decision, and `git grep "shortcut:"` lists them.
- **Fix loops.** After 3 rounds of requested changes, the Lead is told to involve the Planner.
  After 5, it's told to bring the PR to you instead of sending it back to the builder. This is
  guidance to the Lead, not a hard stop.

- **Ready means ready.** If a PR the factory marked ready gets new commits, requested changes or a
  hold, the factory puts it back to draft and says why on the PR, then marks it ready again once
  that's resolved. This is a signal rather than a lock: anyone can still mark it ready and merge it
  on GitHub, and a PR you marked ready by hand is left alone. Only `bb factory merge` checks the
  gates. To enforce them on GitHub, use branch protection.

Turning it on affects open PRs too: an approved PR without QA is held until QA passes or is
skipped, and the Lead is told.

## Overview

The Factory page opens on **Overview**, which covers every factory that isn't archived. It has
four views. Switch at the top, at the bottom on a phone, or with the keys 1 to 4. Each view has
its own link, and the page opens on the one you used last.

- **Needs you:** questions, merges, tasks whose blockers have finished, reports to decide on and
  work you paused. Below are pull requests that wait on someone else, and who is working.
- **The line:** every open task at its stop, from Backlog to Live. A stop is marked as piling up
  when one factory has 3 or more tasks in Review, QA or Merging.
- **Today:** merges by hour, yesterday and today compared, hours worked by role, what landed and
  what's coming up. Go back a day to see an earlier one.
- **Numbers:** the counts, the factories side by side, and each open pull request's checks.

The filter narrows all four views to one factory. Every count opens the list behind it, and each
row opens its thread, task or pull request. A figure bb can't read says so instead of showing 0.
A pull request open for more than 12 hours shows its age in red.

Four buttons and records go with it:

- **Start** tells the Lead to start a task whose blockers have finished. Planning and review
  still apply. If nothing has started after 2 hours, the task is back on your list.
- **Resume** clears the Blocked mark of a task you paused and tells the Lead. A task counts as
  paused by you when you move its card to Blocked, or when the Lead records it with
  `bb factory block APP-12 --paused --reason "..."`. Any other Blocked task is on hold, and
  Overview shows its reason without asking you for anything.
- **Decided** takes an Explorer's report, or advice to close a task, off your list. It also
  leaves by itself when the task's track changes or a Planner or Builder starts on it.
- **Live** counts what the Lead records after a deploy or a plugin update, with
  `bb factory live APP-12 APP-13 --sha <commit>`. Naming a task again after a later deploy keeps
  its first date and commit. Nothing is recorded for earlier merges, so a factory shows "not
  recorded yet" until its first one.

**Quota left** says when a limit runs out if its use goes on at the speed it's had since it last
reset. It reads the limits again every few minutes, not with each change.

## Health

Open **Health** on the Factory page, or run `bb factory health APP [--json]`, to see how
much rework PRs take: review rounds per merged PR, how often changes are requested, time
from open to ready, tokens per merged task excluding cached input, PRs closed without
merging, how many holdout scenarios passed on QA's first run, how many stop reports
Builders filed, with how many of those tasks have merged since, and how many PRs got a
merge-risk summary, by level. With outcome signals on, it also shows how many merged PRs
had a revert, a CI failure on the base branch or a recorded problem within 14 days, by merge risk. Each number shows its sample size, because a small history can swing on one PR.
PRs from before this view estimate time to ready from their last approval on the head.

To compare before and after a change, such as turning on the evidence contract, count only
PRs opened in a window: on the Factory page, pick the days in **Health**, or run
`bb factory health APP --since 2026-11-05` for that day on and `--before 2026-11-05` for
before it. Days are YYYY-MM-DD, from midnight on the machine bb runs on. A PR with no open date
can't be placed in a window, so it's left out and counted.

**Where tokens go**, below the PR numbers, reads the run ledger, for the turns that started in the window:

- **By role:** tokens excluding cached, cached tokens, each role's share, failed and interrupted turns, and the median cached tokens per turn.
- **By what became of the task:** merged, closed without merging, PR still open, no PR (plans, explorations or work that never reached one), and turns not tied to a task, mostly the Lead's. A task's outcome counts every PR, whenever it opened.
- **Failed or interrupted turns,** and their share.
- **The Lead's cached tokens per turn,** in the first and last quarter of each Lead thread's turns, for threads with at least 8. A replaced Lead starts with a fresh context, so each thread is read on its own.

Cached tokens per turn grow with both the context and the steps in a turn, so they're a
sign of growth, not a measure of context size. Providers count cached input differently,
so compare roles on the same provider. Turns from before the ledger counted tokens are
counted but add none. A turn never counts below zero, even when a provider reports more
cached input than its total; tokens per merged task use the same definition.

## Run ledger

Factory records every finished turn of every factory agent: its task, role,
provider, model, reasoning level, outcome and duration, plus token use. Open
**Runs** on the Factory page, or run `bb factory runs APP [--task APP-12] [--json]`.
The report groups turns by role and model, and joins review verdicts to the model
that gave them, so you can compare reviewers on real results.

- **Tokens, not money.** The ledger stores tokens because none of the Claude Code,
  Codex and Cursor threads checked while building it reported a cost. "New input"
  is total minus cached and output, because providers count cached input differently;
  it is the number that compares across providers.
- **Token accounting.** Providers report running totals that restart with each
  session. Factory reads every usage event bb still has, adds across restarts, and
  credits each event to the turn and model running when it was reported. A turn with
  no usage event shows no tokens, and providers that report no usage show zero.
- **Older threads are a lower bound.** New turns are read as they finish, but bb
  drops older usage events, so tokens from before the ledger was installed can be
  far too low. Turn counts, outcomes, durations and verdicts don't depend on those
  events. The nightly check reads threads older than the ledger, or you can run
  `bb factory runs APP --sync`.
- **Storage.** The rows live in the plugin database and are never pruned while the
  factory exists. Deleting a factory deletes its ledger.

## Recurring review findings

When a reviewer blocks on something a check or a repository rule would have prevented, it
records a lesson with `bb factory lesson APP-12 --rule "..."`, or `--same-as <id>`
if `bb factory lessons APP` already lists it. Only that task's Reviewer 1, Reviewer 2
or Security thread can do this.

When the same lesson appears on a second task, the factory tells the Lead once. The
Lead creates a task and assigns the Planner, who checks the rule against the cited
PRs and picks the strongest way to enforce it: a type, lint rule, test or CI check where
one can express it, and wording in `AGENTS.md` or the Constitution only when none can. A
Builder makes the PR, which goes through normal review and merges under the factory's merge policy.
The rule never reaches the repository without that PR.

## Nightly check

At 3:00 server time, for each factory that isn't archived, Factory reads new turns
into the ledger, moves tasks with merged PRs to Done, and looks for stalled tasks,
READY plans waiting for a Builder, tasks whose blocker has cleared and agents that have
gone silent. It runs only while bb is running, and a failure also shows in `bb plugin list`.

**It never messages an agent**, so nothing starts while nobody is watching. Findings
wait for you in a notice on the Factory page and in `bb factory nightly [APP]`.
Dismissing the notice keeps it hidden until a later run finds something different.

A Backlog or To do task shows as "Blocker cleared, waiting for your go" once every task
it waits for is Done or has a merged PR. Factory reads blockers from the description,
and only from clear wording: `Depends on: APP-12, APP-13`, or "Blocked by", "Wait for"
or "Start after" followed by the key. If a blocker was canceled, the notice says so, and
you decide whether the task still makes sense. Nothing starts until you say so.

A task counts as stalled only if a worker other than the Planner was assigned. A task
with no agents is treated as yours, and one with only a Planner as coordination. A
Planner-only task with a READY plan still shows as waiting for a Builder, so mark a
long-running task with `bb factory task-kind APP-88 coordination` or `person` to stop
reporting it, and `work` to undo that. The Lead or you can set this.

## Quiet agents

The Factory page also shows, during the day, agents that are at work but quiet:

- **No sign of life**: nothing has happened in the agent's thread for 2 hours. The line
  gives the task, the role and the last thing it did, such as a command it ran or a long
  sleep it started. Long turns are normal and aren't reported; long silences are.
- **Waiting for your answer**: the agent asked you something and can't go on until you
  reply. It shows as soon as the page refreshes and is never called silent.

Select a line to open that agent's thread. **Factory never stops, restarts or messages a
quiet agent**; you decide. Dismissing hides that silence or question, and a new one shows
again. The page looks when you open it, when the board changes and every 10 minutes.

`bb factory doctor` lists both kinds and the nightly check lists the silent ones. A silent
agent doesn't count as working, so its task can show as stalled.

## Cleaning up finished tasks

Each Builder or Designer gets its own worktree, and a repository's `.bb-env-setup.sh` may
give each worktree build caches outside it. bb removes a worktree, running the repository's
`.bb-env-teardown.sh`, only once every thread on it is archived. With task cleanup on:

- When a task is **Done** or **Canceled**, the factory clears the caches of the worktrees its
  agents ran in: it runs the repository's `.bb-env-teardown.sh` there, then deletes the files
  git ignores (build output, dependencies). Committed and untracked work stays.
- **24 hours later**, it archives the task's agent threads on those worktrees, so bb removes
  them and deletes each branch whose commits are safe on the remote or merged.
- A worktree with any other thread on it (yours, or another task's agent) or a turn still
  running is left alone and tried again later. A task moved back out of Done is forgotten.
- QA and reviewers build in the builder's worktree, keep anything extra in
  `.factory-tmp/<their thread id>/`, and delete it once their verdict is recorded.

Task cleanup is on for new factories. Existing factories turn it on with
`bb factory cleanup APP on`, or from **Settings** on the Factory page; tasks already finished
count from that moment. `bb factory cleanup APP` shows how many finished tasks are cleaned up.

## Storage and recovery

Factory keeps only a fixed-size locator in each `factory:<PREFIX>` KV entry.
The plugin database stores metadata plus individual rows for each task's agent
assignments, PRs, reviews, scans and planning comment references. Current and
retired shadow trial runs are database rows too. Task statuses and comments
remain owned by Tasks.

On the first load after upgrading, Factory backs up the original KV JSON in
`factory_legacy_backups`, writes all records in a database transaction, then
replaces KV with the locator. Restarting after an interrupted cutover resumes
from the database. No history is pruned, including Done and merged tasks.
Back up both the plugin database and KV when moving or restoring an installation;
older plugin versions cannot read the new locator format.

If an older assignment spawned a thread but failed to save it, reattach that
existing thread with `bb factory recover-agent APP-12 --thread <id>`. Factory
checks its project, plugin ownership and task metadata; it never starts or
messages another thread.

`bb factory assign APP-12 --role review1 --pr 81` can now discover an untracked
open PR whose branch matches that task's builder. Add `--track-only` to save and
validate the link without starting a reviewer or writing to GitHub. The watcher
resumes missing reviewers when automatic reviews are enabled.

For local recovery without automatic GitHub actions, the person (outside an
agent thread) can run `bb factory reviews pause APP`; `bb factory reviews resume APP`
resumes automatic reviewers, scans and ready gates. Both commands are person-only
and refused from agent threads (including the Lead). Changing `projectMode` with
`--mode` on `bb factory start` or `bb factory init-specs` is likewise person-only
and refused from agent threads. Assignments and verdict recording stay available
while paused.

## Develop

```sh
npm install
npx tsc --noEmit -p .
node --test *.test.mjs
npm run test:ui
bb plugin install .   # registers this directory in place
bb plugin dev         # rebuilds and reloads on save
```

- `factory-storage.ts`: transactional database storage, legacy KV migration, the
  run ledger and lessons.
- `server.ts`: the `bb factory` CLI, the page's RPC, the board
  change feed, and the pull request flow (watcher, verdicts, Rafter, ready gate,
  shadow trial), the per-turn role instructions, the failed-turn supervisor, the
  run ledger, lessons and the nightly check.
  Tasks are read and moved through the built-in Tasks plugin's RPC.
- `host.ts` and `host-contract.ts`: the host worker that runs the allowlisted
  `gh pr` commands and saves Rafter reports.
- `roles.ts`: the Lead and specialist prompts, and the short standing rules
  re-supplied every turn.
- `app.tsx`: the Factory page.
- `OverviewPage.tsx`, `overview-views.tsx` and `overview-parts.tsx`: the page's Overview.
  `overview.ts` and `overview-lists.ts` hold its rules and lists, and `overview-rpc.ts` its calls.

## License

Apache License 2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE). The role
prompts are adapted from [OpenRig](https://github.com/mvschwarz/openrig).
