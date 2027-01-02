# Verification notes

Notes for QA runs against this plugin. Never use the live bb server, its data directory, or your real `$HOME`.

## Starting a throwaway server

1. Pick a short working root `<dir>` outside any git checkout (for example under `/tmp`) and create separate `<dir>/home/.local/bin`, `<dir>/data`, and `<dir>/tmp` folders. This is a deliberate exception to QA's brief (`roles.ts` normally keeps `TMPDIR` under `.factory-tmp/`) because a short `TMPDIR` keeps Unix socket paths (such as the Pi bridge's `bb-pi-XXXXXX/channel.sock`) under OS `sun_path` limits (104 bytes on macOS, 108 on Linux). Always delete `<dir>` afterwards.
2. Choose two unused local ports for `--server-port` and `--host-daemon-port`. If the daemon port is already busy, the whole server shuts down and exits.
3. Start `bb-app` with `env -i` so no `BB_*` variables reach the live server:
   - Pass only `HOME=<dir>/home`, `TMPDIR=<dir>/tmp`, and a minimal `PATH` containing `<dir>/home/.local/bin` and system bins, with only the CLIs the test needs (`bb-app`, `bb`, `node`, and any provider CLI) symlinked into `<dir>/home/.local/bin`. Do not add shared bin directories that contain `hermes`: when `hermes` is on `PATH`, the `provider-acp` provider check can load a one-off macOS launchd job (`com.nousresearch.hermes.runtime.*`) under `gui/$(id -u)` that outlives the server.
   - Run `bb-app --data-dir <dir>/data --server-bind-host 127.0.0.1 --server-port <server-port> --host-daemon-port <daemon-port> --no-in-app-updates`.
4. Point every `bb` command at that server with `env -i`, the same `HOME`/`TMPDIR`/`PATH`, `BB_SERVER_URL=http://127.0.0.1:<server-port>`, `BB_HOST_DAEMON_PORT=<daemon-port>`, and `BB_DATA_DIR=<dir>/data`. (`BB_HOST_DAEMON_PORT` is needed for daemon-backed commands such as `bb project create`.)
5. Using step 4's command, install `builtin:tasks` and this plugin with `--yes` before running `bb factory create` (without `--yes`, `bb plugin install` waits for interactive confirmation). Run `bb factory start <PREFIX>` before `bb factory assign`, which requires a Lead.
6. Direct edits to `plugin_settings.value` in `<dir>/data/bb.db` must be JSON-encoded (with a non-null `updated_at`); raw strings fail `JSON.parse` and silently fall back to defaults.
7. Stop the throwaway server with `bb-app --data-dir <dir>/data stop` under the same `env -i` (or by killing the PID you started), then delete `<dir>`. Never run a bare `bb-app stop` — it inherits `BB_DATA_DIR` from the shell and can stop the live server. On macOS, if `hermes` ever ran, check `launchctl list | grep 'com\.nousresearch\.hermes\.runtime\.'` (never touch `ai.hermes.*`); inspect each match with `launchctl print "gui/$(id -u)/<label>"` to confirm it belongs to `<dir>`, then remove only that job with `launchctl bootout "gui/$(id -u)/<label>"`.

## Stand-ins for GitHub, inbox, and providers

- **Fake `gh`:** `host.ts` checks `homedir() + "/.local/bin/gh"` first. Place an executable fake `gh` at `<dir>/home/.local/bin/gh` — never in your own `$HOME` — and give the test project a GitHub-style `origin` remote to exercise PR flows without GitHub.
- **Needs You list:** Using step 4's command, install `git:https://github.com/notpritam/bb-plugin-inbox.git` with `--yes` on the throwaway server; the **Needs You** sidebar entry opens `/plugins/inbox/inbox`.
- **Model picker without credentials:** Symlink only the provider CLIs you need (such as `claude` and `codex`) into `<dir>/home/.local/bin` rather than adding a shared bin directory that may contain `hermes`; `bb provider models` (via step 4) then lists their models with an empty `<dir>/home`.
- **Dummy provider credentials:** In the throwaway server's `env -i` environment, setting `ANTHROPIC_API_KEY`/`ANTHROPIC_BASE_URL` and `OPENAI_API_KEY`/`OPENAI_BASE_URL` to a dummy key and a dead local port (e.g. `http://127.0.0.1:1`) marks Claude Code and Pi as ready during onboarding (Codex still prompts to sign in).
- **Scripted fake Messages API:** To trigger real questions and command approvals in Claude Code threads, point `ANTHROPIC_BASE_URL` at a local `http://127.0.0.1:<port>` server returning SSE `AskUserQuestion` or `Bash` tool calls on `/v1/messages` and a JSON token count (such as `{"input_tokens": 10}`) on `/v1/messages/count_tokens`. Under `--permission-mode accept-edits`, include `"dangerouslyDisableSandbox": true` on the `Bash` call to force a pending approval prompt (`auto` fails its classifier against the fake API).
- **Custom or scripted ACP agents:** Set the factory's permission mode to `full` on the throwaway server, and use only a scripted agent you wrote (`env -i` and a separate `HOME` are not a sandbox). `provider-acp` rejects the default `auto` mode for every ACP agent; other ACP agents also accept `accept-edits`, and the rule requiring a launch command ending in `acp` applies only to OpenCode. To stand in for `acp-antigravity`, add a `provider-acp` `customAgents` entry with `"id": "antigravity"` (in `plugin_settings`, store the JSON-stringified array as a JSON-encoded `value` with `updated_at`, then restart the throwaway server).

## Opening the Factory page and settings

- On a fresh `<dir>/data`, click through the four-step first-run onboarding (`Continue` × 3, then `Start using bb`) before opening settings or plugin pages.
- Open the Factory page at `http://127.0.0.1:<server-port>/plugins/desvio-factory/factory/<PREFIX>`.
- On bb settings pages, pressing `Escape` with no popover open leaves the page and returns to `/`.

## Capturing and phone checks

- **Browser-automation screenshots:** Request JPEG only (`p.shot({ type: "jpeg", maxEdge: 960, quality: 70 })`), at most 4 per run and 500 KB combined. Requesting PNG fails with `screenshot_limit` and ends the session (`session_unavailable` on the next call).
- **Phone scroll checks:** Use a mobile touch viewport (`p.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })`) and real touch drags via CDP `Input.synthesizeScrollGesture` (`gestureSourceType: "touch"`). To test long nightly-report scrolling, insert a JSON report into `plugin_kv` in `<dir>/data/bb.db` with `plugin_id = 'desvio-factory'` and `key = 'nightly-report:<PREFIX>'`.
- **iOS Simulator:** Safari in the simulator can load the throwaway server on `http://127.0.0.1:<server-port>/`. Create your own temporary device (`xcrun simctl create`), verify against it, then shut it down and delete it (`xcrun simctl delete`).

## Tests

- If `TMPDIR` is inside a git checkout (such as under `.factory-tmp/`), `host.test.mjs` fails two git-discovery tests unless `GIT_CEILING_DIRECTORIES` is also set to that `TMPDIR`.
- On a slow `/tmp`, point `TMPDIR` at a directory on a faster disk outside any git checkout (a deliberate exception to QA's brief; delete that directory afterwards).
- Pass `--test-timeout=120000` on full test runs so a hung test cancels instead of blocking indefinitely.
