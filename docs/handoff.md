# bantou handoff (2026-09-30)

Resume notes for the session developing bantou (compact / session switch).

## State

- Repo: `~/work/desktop/bantou`, Gitea `agent-hand/bantou` (main / develop, latest `cc23003`, v0.1.2).
- Installed on this Mac via Homebrew: `/opt/homebrew/bin/brew` (NOT `/usr/local/bin/brew`, Intel), tap `agent-hand/bantou`, `brew upgrade --cask bantou`.
- bantou is running on the workspace `~/valut/20_Project/99_Progress` and is registered on the 202 broker as `bantou-core` (found by messenger's own discovery order).
- This dev session is registered to bantou as session `bantou` (messenger `set_name bantou`; name is lost on `/mcp` reconnect or restart).
- Cork MCP `cork-99_Progress` is added (local scope, this project).

## Dev flow (agreed)

- Implement locally. E2E (Playwright + mocked Tauri IPC) runs on Playwright's own chromium (`playwright install chromium`), on a remote Linux host by default, never as a full run on the Mac where the center is running; no ssh. Full run once at review, related specs otherwise, one run per host. Details and env: `packages/desktop/CLAUDE.md` (E2E).
- Rust: `cargo test` locally. Live tests (`--ignored`) need a test broker; never register a second `bantou-core` on the shared 202 broker.
- Release: bump `package.json` + `src-tauri/Cargo.toml`, commit develop, ff main, push, `CI=true bun run tauri build`, Gitea release with dmg, `scripts/publish-cask.sh`, then `brew upgrade --cask bantou`.
- Web-only dev (nuxt dev on 204) was rejected: backend would be mocked.

## Decisions (user)

- Board: registered sessions only, as rows; tasks indented under the session; working first, queued below, done folded.
- Session add: pick from broker peer list; unnamed peers get a name at registration (set_name instruction sent).
- Task add: icon-only button on each session row (sends an add-task instruction to that session). No header task button.
- Status: read-only in the UI; only sessions change it via `task` messages.
- Storage: nothing in the workspace except Cork task md. bantou data in `~/.local/share/bantou/<workspace path with / → ->/` (`threads/`, `inbox.jsonl`). No bantou connection setting.
- Task envelope has `body` (goal / work / done condition).
- IME: Enter that confirms Japanese conversion must not send.

## Open

- Registered sessions do not all follow the protocol: crawling-cap refuses rules delivered by another session (Claude Code safety). My decision (not yet built): session-side join — user types `/bantou-join` in the work session; the session sets its name and sends a join to bantou; bantou registers it and replies with the protocol.
- `bantou-protocol` skill exists in `packages/plugin/bantou/` but is NOT installed. The user said skills were not permitted; installing is a Claude Code config change and needs the user's direct approval.
- Rust commands `create_task` / `update_task_status` are no longer used by the UI (still registered).
- Icons are fetched at runtime from `api.iconify.design`.

## Lessons from this session (do not repeat)

- Do not register non-work as tasks (umbrella names, "waiting for decision"). A task = concrete work with body. All my earlier task md were deleted on user request.
- Do not push decisions to the user that can be made from evidence; decide, state the basis, act.
- Do not invent settings/specs (config files, storage) without agreement.
- Never `pkill -f` a broad pattern (killed every local messenger MCP once). Stop processes by PID.
- Classifier denials (Create Public Surface / Permission Grant / Auto-Mode Bypass) apply to the outcome; do not retry via other routes. See vault `99_System/postmortem/2026-09-25-classifier-excuse-careery.md` for the order of alternatives.
- Screen: this Mac's terminal has no Screen Recording / Accessibility; verify UI by headless render (Playwright + mock) and look at the screenshot yourself before reporting.
- Credential expiry on mac200 (2026-11-08) was not a login problem: the login keychain was locked after a WindowServer crash / forced re-login under memory pressure, so claude could not save the refreshed OAuth token and every session hit `401 ... Please run /login` ~8 h later while `claude auth status` still said `loggedIn: true`. Check the keychain (`security find-generic-password -s "Claude Code-credentials"` hangs when locked, `SecurityAgent` running) before suspecting the account. The center now reports `auth` per session and the desktop offers the re-login (see `packages/center/README.md` 再ログイン).
- The wrapper's `text` stream is the TUI's diff rendering: spaces are missing and letters drop out (`Could't ave yo login`). Never match claude's messages exactly on it; use `fuzzyIndexOf` (space-insensitive, a few drops) and verify a new pattern against the real `<session>.log` in `center-logs`.

## JAI agent foundation — checkpoint 2026-12-18

This section records the current worktree state; the dated State and release notes above are historical, not verified current instructions.

- Branch: `feat/jai-agent`; worktree: `.worktrees/jai-agent` under the current bantou working directory. Changes are uncommitted.
- Implemented foundation: `agentProvider` accepts `claude` / `jai`; session settings override common settings, with Claude as the default when both are unset. A null patch removes the override. Invalid effective stored values are rejected rather than silently routed to Claude. Settings changes apply to the next launch without restarting an active session.
- Added the shared UI selector and form serialization/validation. The UI explicitly states that selecting JAI does not yet make JAI usable.
- Current JAI launch behavior is deliberately fail-closed: report an unimplemented bridge error without spawning Claude, including resume requests. Actual JAI bridge launch, authentication, event contract, and tool execution are NOT implemented or verified.
- Added a JSONL transport foundation for UTF-8 JSON objects with LF framing, a byte limit, strict decoding, and fail-closed handling of malformed input and incomplete EOF. It does not define the bridge event schema or perform authentication/tool execution.
- Changed tracked files: `CLAUDE.md`; center `src/project-settings.ts`, `src/remote-control.ts`, `src/sessions.ts`, `test/remote-control.test.ts`, `test/resession.test.ts`, `test/sessions.test.ts`; UI `components/AddSessionDialog.vue`, `components/ProjectSettingsFields.vue`, `composables/sessionInstructions.ts`, `types/index.ts`. This checkpoint also updates `docs/handoff.md`.
- New files: center `src/jai-jsonl.ts`, `test/agent-provider-settings.test.ts`, `test/jai-jsonl.test.ts`; UI `test/agent-provider-settings.test.ts`.
- Related center tests run with the package's Node runner (`node --import tsx --test --test-timeout=60000`): 178 passed, 0 failed across agent-provider-settings, jai-jsonl, remote-control, sessions, and resession. Center `bun run typecheck` passed. An earlier run of those Node-oriented tests under Bun failed; it is not the authoritative result for them.
- UI agent-provider tests: 4 passed, 0 failed. Full UI test run: 118 passed, 1 failed, 1 error; `session-board-sleep-failed.test.ts` fails during module loading because `node:test`'s `mock.fn` is undefined under this Bun run. The failing test file is not modified by this work; a baseline comparison has not been performed.
- Full center `npm test` returned failure in its Bun subscription phase: SSE disconnect cleanup assertion in `graphql-subscription-leak.test.ts`, and `NotImplementedError: test() inside another test()` while loading `graphql-subscription.test.ts`. Do not report the whole suite as passing or classify these failures as pre-existing without a baseline check. The complete Node phase totals were not retained in the compact output.
- Desktop/shared UI `bun run typecheck` reports a missing `vue-router/volar/sfc-route-blocks` plugin from generated Nuxt configuration. Its process exit code is 0, but this is NOT treated as successful verification. Do not remove the plugin or change dependencies merely to suppress the diagnostic.
- `git diff --check` passed before this checkpoint. No browser E2E, actual JAI connection, authentication, bridge execution, or release/deployment has been verified in this checkpoint.
- Remaining work / next steps: verify this handoff edit with a diff; review the remaining remote-control and UI diffs; establish the actual JAI bridge contract from project-approved material before implementing launch/events/tools. Investigate broader test-runner and Nuxt plugin issues separately, with a baseline comparison where feasible and without changing unrelated behavior just to make tests green. No dedicated JAI plan/handoff document was found in the inspected docs; this file currently holds the checkpoint.
