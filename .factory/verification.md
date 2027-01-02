# Verification notes

Notes for QA runs against this plugin. Never use the live bb server or its data.

## Starting a throwaway server

1. Pick a short working root outside any git checkout (for example under `/tmp`) and create separate `home`, `data`, and `tmp` folders. A short `TMPDIR` keeps Unix socket paths (such as the Pi bridge's `bb-pi-XXXXXX/channel.sock`) under OS `sun_path` limits (104 bytes on macOS, 108 on Linux).
2. Choose two unused local ports for `--server-port` and `--host-daemon-port`. If the daemon port is already busy, the whole server shuts down and exits.
3. Start `bb-app` with `env -i` so no `BB_*` variables reach the live server:
   - Pass only `HOME=<dir>/home`, `TMPDIR=<dir>/tmp`, and a minimal `PATH` containing `<dir>/home/.local/bin`, `bb-app`, `bb`, `node`, and system bins.
   - Run `bb-app --data-dir <dir>/data --server-bind-host 127.0.0.1 --server-port <server-port> --host-daemon-port <daemon-port> --no-in-app-updates`.
4. Point `bb` commands at that server with `env -i`, the same `HOME`/`TMPDIR`/`PATH`, `BB_SERVER_URL=http://127.0.0.1:<server-port>`, `BB_HOST_DAEMON_PORT=<daemon-port>`, and `BB_DATA_DIR=<dir>/data`. (`BB_HOST_DAEMON_PORT` is needed for daemon-backed commands such as `bb project create`.)
5. Install `builtin:tasks` and this plugin with `--yes` before running `bb factory create` (without `--yes`, `bb plugin install` waits for interactive confirmation).
6. Direct edits to `plugin_settings.value` in `bb.db` must be JSON-encoded; raw strings fail `JSON.parse` and silently fall back to defaults.
7. Stop the throwaway server and delete its folder when finished.

## Stand-ins for GitHub and providers

- **Fake `gh`:** `host.ts` checks `$HOME/.local/bin/gh` first. Place an executable fake `gh` there and give the test project a GitHub-style `origin` remote to exercise PR flows without GitHub.
- **Model picker without credentials:** Add the directories containing the provider CLIs (such as `claude` and `codex`) to the throwaway server's `PATH`; `bb provider models` then lists their models with an empty `HOME`.
- **Dummy provider credentials:** Setting `ANTHROPIC_API_KEY`/`ANTHROPIC_BASE_URL` and `OPENAI_API_KEY`/`OPENAI_BASE_URL` to a dummy key and a dead local port (e.g. `http://127.0.0.1:1`) marks Claude Code and Pi as ready during onboarding (Codex still prompts to sign in).
- **Custom or scripted ACP agents:** Set the factory's permission mode to `full` on the throwaway server. `provider-acp` rejects the default `auto` mode and requires `full` for launch commands that do not end with `acp`.

## Opening the Factory page and settings

- On a fresh data directory, click through the four-step first-run onboarding (`Continue` × 3, then `Start using bb`) before opening settings or plugin pages.
- Open the Factory page at `/plugins/desvio-factory/factory/<PREFIX>`.
- On bb settings pages, pressing `Escape` with no popover open leaves the page and returns to `/`.

## Capturing and phone checks

- **Browser-automation screenshots:** Request JPEG only (`p.shot({ type: "jpeg", maxEdge: 960, quality: 70 })`), at most 4 per run and 500 KB combined. Requesting PNG fails with `screenshot_limit` and ends the session (`session_unavailable` on the next call).
- **Phone scroll checks:** Use a mobile touch viewport (`p.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true })`) and real touch drags via CDP `Input.synthesizeScrollGesture` (`gestureSourceType: "touch"`). To test long nightly-report scrolling, insert a JSON report into `plugin_kv` with `plugin_id = 'desvio-factory'` and `key = 'nightly-report:<PREFIX>'`.
- **iOS Simulator:** Safari in the simulator can load the throwaway server on `http://127.0.0.1:<server-port>/`. Create your own temporary device (`xcrun simctl create`), verify against it, then shut it down and delete it (`xcrun simctl delete`).

## Tests

- If `TMPDIR` is inside a git checkout (such as under `.factory-tmp/`), `host.test.mjs` fails two git-discovery tests unless `GIT_CEILING_DIRECTORIES` is also set to that `TMPDIR`.
- On a slow `/tmp`, point `TMPDIR` at a directory on a faster disk outside any git checkout.
- Pass `--test-timeout=120000` on full test runs so a hung test cancels instead of blocking indefinitely.
