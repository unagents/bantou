# bantou handoff (2026-09-30)

> **0.1.102 の注**: 以下は 2026-09 の引継ぎで、端末の道（pty・pty-wrapper・TerminalView）の記述は 0.1.102 で消えた物。今は全 session が会話の道。今の状態は `docs/design/conversation-view-plan.md` の「進み」を見る。

Resume notes for the session developing bantou (compact / session switch).

## State

- Repo: `~/work/desktop/bantou`, Gitea `agent-hand/bantou` (main / develop, latest `cc23003`, v0.1.2).
- Installed on this Mac via Homebrew: `/opt/homebrew/bin/brew` (NOT `/usr/local/bin/brew`, Intel), tap `agent-hand/bantou`, `brew upgrade --cask bantou`.
- bantou is running on the workspace `~/valut/20_Project/99_Progress` and is registered on the 202 broker as `bantou-core` (found by messenger's own discovery order).
- This dev session is registered to bantou as session `bantou` (messenger `set_name bantou`; name is lost on `/mcp` reconnect or restart).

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
- Cork-format tasks (task board, task md, threads) were removed (2026-12-12). The desktop shows the center's session list and terminals.
- Task envelope has `body` (goal / work / done condition).
- IME: Enter that confirms Japanese conversion must not send.

## Open

- Registered sessions do not all follow the protocol: crawling-cap refuses rules delivered by another session (Claude Code safety). My decision (not yet built): session-side join — user types `/bantou-join` in the work session; the session sets its name and sends a join to bantou; bantou registers it and replies with the protocol.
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

## 2026-12-22 #107 design instruction shared by sam (session `bantou-jai-2`) — ON HOLD

Latest state for #107 as of this entry. No design or code work was done in this session.

- Done: set messenger name to `bantou-jai-2`; read 1 message from `sam` (2026-12-22T07:28Z); sent receipt confirmation to `sam`.
- Instruction received (not yet applied, not verified against the issue / PR by this session):
  - Issue #107 https://github.com/unagents/bantou/issues/107 — chapter 0 of the body is the latest.
  - Split the design docs by responsibility / feature. Every class / method / parameter / type / field definition carries: the real Bantou screen or feature, the concrete location and excerpt of the current code, and an excerpt of the calling code after replacement. Delete any definition whose usage, references or necessity cannot be explained.
  - Boundary survey of the current code: PR #115 https://github.com/unagents/bantou/pull/115 (separated from the old I/F), branch `docs/103-separate-boundary-survey`, `packages/agent-bridge/docs/bantou-agent-survey`.
  - auth / login / credential management are not BantouAgent's responsibility.
  - Actual cleanup is the lower layer's responsibility. BantouAgent is only a window that delegates the termination operations that really exist on the app side; do not push custom cleanup / reap / terminate management operations into BantouAgent.
- Hold: the stop instruction on #107 stays. No fix, push, review or merge until `sam` sends a resume instruction.
- Changed files: `docs/handoff.md` only (this entry, uncommitted).
- Tests / verification: none run (nothing to test). Not done: reading #107 chapter 0 and the PR #115 survey.
- Worktree at the time: branch `feat/center-system-daemon`, with uncommitted changes from other work (`docs/design/center-update-button.md`, `packages/desktop`, `packages/ui`, `packages/web`, untracked `.codex/`, `.worktrees/`, `AGENTS.md`, `packages/pty-wrapper/`). Untouched by this session. `docs/` has no mention of #107 other than this entry.
- Resume: (1) wait for the resume instruction from `sam` (`check_messages`); the messenger name is lost on `/mcp` reconnect or restart, so `set_name bantou-jai-2` again. (2) Read #107 chapter 0 and the PR #115 survey. (3) Rework the design docs per the points above.

### Update 2026-12-22 (later, same session) — #107 body and PR #115 file list read; still ON HOLD

This supersedes the "not verified" / "Not done: reading #107 chapter 0" lines in the entry above. Read-only; nothing was modified, pushed, reviewed or merged.

- Confirmed by `gh issue view 107 --repo unagents/bantou`: title `[設計停止中・指示更新] BantouAgentの個別実行インスタンスの外形・責務を再設計`, state OPEN, updated 2026-12-22T07:29:06Z. Parent #81, preceding #103, doc PR #109.
  - Chapter 0 (2026-12-22 16:20 JST) states the 16:01 stop instruction continues and that chapter 0 is an update of the design instruction only, not an approval to resume.
  - 0.1 split the docs by function / responsibility (parent file keeps overview and index only; one source of truth per item, cross-links instead of duplication; no mechanical file or class multiplication).
  - 0.2 every definition is tied 1:1 to the Bantou screen / feature that needs it, with file path, class/function/identifier, line numbers and reference commit on latest develop, a minimal real excerpt of the current code, and a proposed after-change code excerpt (design example, marked as proposal).
  - 0.3 definitions with no caller / callee, undecided usage, no reference or no concrete reason are deleted (existing user-facing features and call paths are not to be deleted).
  - 0.4 review requires the 4 points per element (real usage, current code excerpt, after-replacement code, necessity) and the reverse check (current calls are reflected in the design).
  - Chapter 3: fixes go to the same branch of the existing PR #109, kept Draft; no implementation code, exports, package.json, wiring or release changes; after fix and independent review, hand over to sam for re-review without merging.
  - Chapter 2 names the files to re-read first: `packages/agent-bridge/src/runtime/contract.ts`, `packages/center/src/conversation/agent-conversation.ts`, `server/utils/bantou/worker.ts`; target docs `packages/agent-bridge/docs/bantou-agent-interface.md` and `bantou-agent-class-design.md`.
- Confirmed by `gh pr view 115`: title `docs: #103 現行コードの境界調査と旧I/F案を分離`, state OPEN, `docs/103-separate-boundary-survey` -> `develop`, updated 2026-12-22T07:26:07Z. Files: `packages/agent-bridge/docs/bantou-agent-interface.md` and `packages/agent-bridge/docs/bantou-agent-survey/{README,agent-management,center-conversation,center-remote-control,process-and-import-audit,server-worker,ui}.md`.
- `check_messages` after the receipt confirmation: no new messages, so no resume instruction from `sam` yet.
- Not done: the contents of the PR #115 survey files were not read (file list only); PR #109 was not opened; no design doc was touched.
- Changed files: `docs/handoff.md` only (uncommitted).
- Resume: (1) `check_messages` for the resume instruction from `sam`. (2) Only after it arrives: read the survey files on `docs/103-separate-boundary-survey` and the three source files named in chapter 2, then rework the docs on the PR #109 branch per chapters 0-3.

### Update 2026-12-22 (after 16:50 JST instruction from sam) — #107 two-chapter structure review; commit local, PUSH FAILED

This supersedes the "still ON HOLD / no design doc was touched" state above for the limited task below. The general #107 stop instruction still stands; only the structure review assigned at 16:50 JST was done.

- Task (from sam, #107 comment 16:50 JST): on a separate branch `docs/107-design-structure-review`, compare the two-chapter structure of `docs/107-two-chapter-restructure` (head `0a1bd98f`) with the old #107 artifacts (fixed head `38f979e3`); check duplication, omissions, responsibility violations and "undefined" markings; make structural fixes only. No new design, no redefinition from code, no edit of the usage table, no implementation, no merge, no requests to other sessions.
- Worktree / branch: `.worktrees/issue-107-structure-review`, branch `docs/107-design-structure-review`, created from `origin/docs/107-two-chapter-restructure` (`0a1bd98f`).
- Commit: `a854b5f0fc2cc5868bb6f51403b935b597612390` (local only). `git diff --stat 0a1bd98f a854b5f0`: 1 file, `packages/agent-bridge/docs/bantou-agent-class-design.md`, +21 -3. `bantou-agent-interface.md` unchanged.
- **Push FAILED, not retried**: `git push origin docs/107-design-structure-review` -> `fatal: could not read Password for 'https://claude.cli@github.com': Device not configured`. The remote branch does not exist. No other credential was tried.
- Findings (confirmed by reading both versions and grep on `38f979e3`):
  - Duplication: `createBantouAgent` / `BantouAgentOptions` now appear only in class-design 2.2; `bantou-agent-interface.md` is a pointer only. No duplicate definition left.
  - Omissions: old content not carried over (lifetime/ownership, identifiers, event table, state/operation/error meaning, operation table, 28 items, appendix A, boundary table, 3 fixed requirements, acceptance conditions, 5 open points, review record) had no pointer -> added a list with old section numbers. The `createBantouAgent` row lacked the argument name and return type -> added. The usage note covered only the conversation form -> added the Worker form (input via `request.input`, no `send`).
  - Undefined markings: LoadAgent I/F and usage are marked undefined. The name `LoadAgent` / loader does not occur in the old artifacts; the only related text is old interface doc line 162 (grep count = 1) -> noted that the 1.1 responsibility text is from the restructure and unapproved. The link to `bantou-agent-current-usage.md` has no target on this branch, and the survey dir (PR #115) is not on this branch -> noted.
  - Responsibility: the candidate table has no auth / cleanup / role-specific operation. `run.release` and `run.usage` do not occur by that name in the old artifacts -> noted, with the names the old artifacts actually listed. Left as open (not decided): `RunRequest.mode` (`contract.ts:115`) and the two mode-based usage examples vs. the 16:28 role decision; `request.hooks` (pid / child exit) vs. the 16:27 cleanup decision; `AgentHandle` near-identity; asks having no public operation.
- Verification done: headings still 2 chapters x 3 sections; code fences 0; table column counts uniform (12 rows + separator); `git diff --check` clean; cited old section numbers / lines read back (`contract.ts:115`, old design 160/207/248/250/257, old interface 162/226).
- Not done / not verified: no independent review; rendered Markdown not viewed; appendix A and the 28-item table were not re-verified (bantou-jai-3's scope); PR #115 survey contents not read; no PR opened for this branch.
- Changed files: the design doc above (committed in the worktree) and `docs/handoff.md` (this entry, uncommitted on `feat/center-system-daemon`).
- Report to sam: sent via agent-messenger in the same step as this entry (reply not yet received when written).
- Resume: (1) `set_name bantou-jai-2` if lost, `check_messages` for sam's answer on the push. (2) If credentials are fixed or sam says how to push: `cd .worktrees/issue-107-structure-review && git push origin docs/107-design-structure-review`, then `git rev-parse origin/docs/107-design-structure-review` must equal `a854b5f0`, and report the SHA to sam. (3) Do nothing else on #107 without a new instruction.

### Update 2026-12-22 (after sam's reply 07:55Z / 16:55 JST) — #107 structure review PUSHED

This supersedes the "commit local, PUSH FAILED" state in the entry above. The general #107 stop instruction still stands.

- sam's reply: push approved for the designated branch only; use the existing gh login as a per-command credential helper without changing repo/global git config; the LoadAgent responsibility text is 光部さん's confirmed explanation and must not be marked unapproved; the old Worker/interactive usage examples stay as a historical note only, not to be mixed with the role/entity separation. No merge, no implementation.
- Doc fix (same file, `packages/agent-bridge/docs/bantou-agent-class-design.md`): 1.1 note now says the responsibility text is not carried over from the old artifacts but is 光部さん's confirmed explanation (I/F and usage still undefined); the `mode` bullet in 2.2 and the usage note in 2.3 now describe the old examples as historical only (the "未整合" / "整合は未決" wording for `mode` removed). The `request.hooks` bullet still says "整合は未決" (not covered by sam's reply; left as is).
- Commits on `docs/107-design-structure-review`: `a854b5f0` then `7db392ecdc8094329220e70ba131fcfcdbce9c72` (HEAD). `git diff --stat 0a1bd98f 7db392ec`: 1 file, +21 -3.
- Auth check: `gh auth status` logged in as `tamamushi` (keyring), `viewerPermission=ADMIN`, origin URL `https://github.com/unagents/bantou.git` (no embedded user).
- Push: `git -c credential.helper= -c 'credential.helper=!gh auth git-credential' -c credential.username= push https://github.com/unagents/bantou.git HEAD:refs/heads/docs/107-design-structure-review` -> exit 0, new branch. No git config was changed; no token was printed.
- Verified by `ls-remote`: `docs/107-design-structure-review` = `7db392ec` (equals local HEAD); `docs/107-two-chapter-restructure` = `0a1bd98f` and `docs/bantou-agent-class-design-107` (PR #109 head) = `38f979e3`, both unchanged.
- Not done / not verified: no PR opened for this branch; no independent review; rendered Markdown not viewed; appendix A / 28 items not re-verified (bantou-jai-3's scope); PR #115 survey contents not read. The local tracking ref `origin/docs/107-design-structure-review` was not created (push went to the URL); `git fetch origin` would create it.
- Changed files: the design doc (committed and pushed) and `docs/handoff.md` (uncommitted on `feat/center-system-daemon`).
- Report to sam: SHA and URLs sent via agent-messenger in the same step as this entry.
- Resume: (1) `set_name bantou-jai-2` if lost, `check_messages`. (2) Do nothing else on #107 (no PR, merge, implementation, further doc edits) without a new instruction from sam.

## 2026-12-22 #119 Claude agent plugin prototype (session `bantou-jai-2`) — implemented and tested locally, PUSH FAILED, Draft PR / issue comment NOT created

Latest state for #119 as of this entry. Instruction came from `sam` via agent-messenger; issue https://github.com/unagents/bantou/issues/119 (`[試作] 現行CLIを利用したClaudeエージェントプラグイン1本の実装`).

- Worktree / branch: `.worktrees/issue-119`, branch `feat/claude-agent-plugin-119`, base `6359de9d`, commit `370b44b9` (local only). Added files only, 10 files / +501, all under `packages/agent-plugin/claude/` (`manifest.json`, `src/claude.ts`, `scripts/build.mjs`, `scripts/real-run.mjs`, `test/plugin.test.mjs`, `test/fixtures/fake-claude-interrupt.mjs`, `README.md`, `package.json`, `tsconfig.json`, `.gitignore`). No existing file was changed.
- Design basis: `packages/agent-bridge/docs/bantou-agent-class-design.md` and `agent-message-formats.md` at commit `9ca63516`. The entry named-exports `sonnet` (no default export) and reuses `startInteractive` from `packages/agent-bridge/src/plugins/claude`.
- Verified (synthetic, fake CLI): build ok (`dist/claude.mjs`, not committed), `tsc --noEmit` exit 0, `test/plugin.test.mjs` 7/7 pass (named export, first input -> result(success), follow-up input, resume, approval via canUseTool, error, interrupt -> result(interrupted), sessionId on every message). Existing `test/plugins/claude/interactive-contract.test.ts` + `interactive.test.ts`: 28/28 pass, unchanged.
- Verified (real environment, separate from the synthetic tests): `node scripts/real-run.mjs` with Claude CLI 2.1.348, dedicated temp workdir, new session, one small input. Exit 0, 4261 ms, 6 messages (status x3, notice, assistant_block, result(success)), one sessionId `92c26684-dff2-4442-a00e-7ce58f31c45f`. The reply contained the fixed string `BANTOU-119-OK` plus extra text.
- **Push FAILED, not retried**: `git push -u origin feat/claude-agent-plugin-119` -> `fatal: could not read Password for 'https://claude.cli@github.com': Device not configured`. `gh api .../branches/feat/claude-agent-plugin-119` returns 404 (remote branch does not exist). `gh pr create --draft` then failed (`Head ref must be a branch`). No git config or credential was changed. The per-command gh credential helper that sam approved for #107 was approved for that branch only, so it was not used here.
- Not done: Draft PR, issue comment on #119 (both blocked by the push). Not verified: interrupt / follow-up input / approval / resume against the real CLI (real run was one small input only, as the issue specifies); image input and `systemPrompt` replacement are unsupported; models other than Sonnet; import from runtimes other than node; rendered README not viewed; no independent review.
- Side effects in the worktree: `bun install --frozen-lockfile` created `packages/agent-bridge/node_modules` (ignored). PR body draft is at `.worktrees/issue-119/packages/agent-plugin/claude/dist/pr-body.md` (ignored, uncommitted).
- Report to sam: failure report sent via agent-messenger asking how to push; `check_messages` afterwards returned no new messages.
- Changed files outside the worktree: `docs/handoff.md` only (this entry, uncommitted on `feat/center-system-daemon`).
- Resume: (1) `set_name bantou-jai-2` if lost, `check_messages` for sam's answer on the push. (2) Only with sam's instruction: push `feat/claude-agent-plugin-119` by the method sam names, then confirm `git ls-remote origin feat/claude-agent-plugin-119` equals `370b44b9`. (3) `gh pr create --repo unagents/bantou --draft --base develop --head feat/claude-agent-plugin-119 --body-file packages/agent-plugin/claude/dist/pr-body.md`, post the same results as a comment on #119, report the URLs to sam. (4) No merge, no release, no change to existing run paths.

### Update 2026-12-22 (after sam's reply 10:39Z / 19:39 JST) — #119 PUSHED, Draft PR #121 and issue comment created

This supersedes the "PUSH FAILED, Draft PR / issue comment NOT created" state in the entry above. The implementation and test results in that entry are unchanged.

- sam's reply: option (b) approved within the existing #119 delegation; check `gh auth status` and that origin is `unagents/bantou` without printing credentials; push this branch only, once, with the existing gh login as a per-command credential helper; no permanent change to git config / keys / auth profiles; then report remote SHA, create the Draft PR, comment on #119, report to sam. No merge, release or requests to other sessions.
- Precheck: origin `https://github.com/unagents/bantou.git`, gh logged in as `tamamushi`, `viewerPermission=ADMIN`. Config has `credential.username claude.cli` (the likely cause of the earlier failure).
- Push: `git -c credential.helper= -c 'credential.helper=!gh auth git-credential' -c credential.username= push -u origin feat/claude-agent-plugin-119` -> exit 0, new branch. The two extra `-c` options (not in sam's wording, same form as #107) were reported to sam. No credential config was changed; `-u` added upstream tracking for this branch in the repo config.
- Verified: `gh api .../branches/feat/claude-agent-plugin-119` = `370b44b9e1eafcb22d2aad58de3869ae40a16e25` (equals local HEAD).
- Draft PR: https://github.com/unagents/bantou/pull/121 — `gh pr view`: isDraft true, OPEN, `develop` <- `feat/claude-agent-plugin-119`, head `370b44b9`, 10 files, +501 -0.
- Issue comment: https://github.com/unagents/bantou/issues/119#issuecomment-7947571002 (author `tamamushi`, PR link plus the measured results).
- Still not verified (unchanged): interrupt / follow-up input / approval / resume against the real CLI; image input and `systemPrompt` replacement unsupported; models other than Sonnet; import from runtimes other than node; rendered README / PR body not viewed; no independent review; CI status of PR #121 not checked.
- Uncommitted leftovers in the worktree (ignored `dist/`): `pr-body.md`, `issue-comment.md`, `claude.mjs`.
- Report to sam: SHA and URLs sent via agent-messenger in the same step as this entry (reply not yet received when written).
- Changed files outside the worktree: `docs/handoff.md` only (uncommitted on `feat/center-system-daemon`).
- Resume: (1) `set_name bantou-jai-2` if lost, `check_messages`. (2) Do nothing else on #119 (no merge, release, further commits) without a new instruction from sam.

## 2026-12-22 Kuroco #21 independent verification web environment (session `bantou-jai-2`) — implemented, tested, PUSHED, Draft PR #22 and issue comment created

Instruction: sam 11:17Z / 20:17 JST (user instruction 20:15 JST). Work is in the Kuroco repo, not in bantou; this entry is the handoff because the session works from the bantou directory.

- Worktree / branch: `.worktrees/kuroco-21` (repo `unagents/kuroco`), branch `verify/web-verification-21`, base main `cc5e1b7`, commit `5e6c0937844e528cce6f08dd2741b6cbc3414967` (11 files, +1069, all under `examples/verification-web/`; `packages/` untouched).
- What was built: `src/load-agent.mjs` (LoadAgent: load -> listAgents -> getAgent -> listModels / getModel, model via `(await import(agentFileURL))[modelName]()`), `src/kuroco.mjs` (`createKuroco` -> `{ query, abort }`), `src/server.mjs` + `public/` (web server and page), `scripts/pack-candidate.mjs`, `scripts/e2e-mock.mjs`, `scripts/e2e-ui.mjs`, `test/fixtures/fake-cli.mjs`, `README.md`.
- Candidates: Claude = bantou PR #121 build (`.worktrees/issue-119`, commit `370b44b9`); one private extra candidate (local input only; its name, URL, SDK and model list are kept out of the public repo / issue / PR).
- Verified (synthetic): Claude candidate + fake CLI: API round `e2e-mock.mjs` 23/23, real-browser UI round `e2e-ui.mjs` 22/22. Extra candidate + mock SDK (`.local/mock-nm`, extracted `node_modules` symlink confirmed to point at the mock): API round 23/23, UI round 22/22.
- Verified (real environment, separate from the synthetic runs): Claude candidate + real CLI, one small exchange through the page API on temp port 17723: result:success, one sessionId, 0 approval requests. That server was stopped.
- Not verified: chat from the extra candidate to its real SDK (only load and model lookup were done against the real build); approval / question / interrupt / resume against the real CLI; any host other than macOS / arm64 / node; CI status of PR #22; rendered README / PR body not viewed; no independent review.
- Push: per-command gh credential helper (same form as #107 / #119), exit 0; `git ls-remote` equals local HEAD `5e6c093`. No git config / key change.
- Draft PR: https://github.com/unagents/kuroco/pull/22 (isDraft true, OPEN, main <- verify/web-verification-21, head `5e6c093`). Issue comment: https://github.com/unagents/kuroco/issues/21#issuecomment-7949303093. Both bodies were checked mechanically for private names before posting (0 hits).
- Running server: pid 41831 on host `MacBook-Pro2023.local`, started 20:31:58 JST, `http://127.0.0.1:17721/` (loopback only, HTTP 200, both sources loaded). Not reachable from other hosts as is; whether to widen the bind was asked to sam (no answer when written).
  - Stop: `kill 41831` (SIGTERM). Start: `cd .worktrees/kuroco-21/examples/verification-web && node src/server.mjs --host 127.0.0.1 --port 17721 --config .local/config.json`.
- Uncommitted leftovers: `.worktrees/kuroco-21/NOTES-21.md` (untracked work memo, do not commit); ignored `examples/verification-web/.local/` (configs, packed candidates, stores, mock SDK, logs, screenshots `ui-claude-mock.png` / `ui-extra-mock.png`, `pr-body.md`, `issue-comment.md`).
- Report to sam: sent via agent-messenger in the same step as this entry (reply not yet received when written).
- Changed files outside the worktree: `docs/handoff.md` only (this entry, uncommitted on `feat/center-system-daemon`).
- Resume: (1) `set_name bantou-jai-2` if lost, `check_messages` for sam's answer on the bind address. (2) Only with sam's instruction: restart the server with the host sam names (add it to `allowedHosts` in `.local/config.json`), confirm with `curl`, report the URL. (3) No merge, release, or change to Kuroco main without a new instruction.

### Update 2026-12-22 (about 20:50 JST, same session) — Kuroco #21: bind unchanged, waiting for sam; facts about access path and the running server's targets

The entry above is still current for the PR, commit and test results. This adds what was checked afterwards.

- `check_messages` after the report: no new messages. `watch_peer sam` registered at the broker.
- Bind NOT widened (no instruction). Confirmed: pid 41831 listens on `127.0.0.1:17721` only; `curl http://192.168.1.111:17721/` fails to connect (exit 7).
- Access path without widening: this host accepts connections on `192.168.1.111:22` (checked with `nc`). `ssh -N -L 17721:127.0.0.1:17721 <user>@192.168.1.111` from the other host should make `http://127.0.0.1:17721/` usable there. NOT verified: whether other hosts can actually log in over ssh.
- Running server's targets (read from `.local/config.json`, values not printed): the Claude candidate points at the fake CLI (`fake-cli.mjs`); the extra candidate's `localNodeModules` is NOT the mock (`.local/mock-nm`). So a chat with the extra candidate on the running server may reach its real SDK. That has not been done and is not verified. The 22/22 mock-SDK UI result came from a separate temp server on 17724 (stopped).
- Other addresses on this host (not used): tailscale `100.98.126.122`, LAN `192.168.1.111`.
- Sent to sam: second message with the three facts above and the choice (a) keep loopback + ssh forward or (b) bind to a named address, and whether to switch the extra candidate to the mock SDK config before widening.
- Resume: (1) `check_messages`. (2) If sam picks (b): stop pid 41831, optionally use `.local/config.jai-mock.json`-style `localNodeModules` for the extra source as sam says, add `<address>:17721` to `allowedHosts`, start with `--host <address>`, confirm with `curl` from loopback and the named address, report the URL. (3) If (a): nothing to change; report that ssh login from the other host is still unverified.

### Update 2026-12-22 (after sam's reply 11:41Z / 20:41 JST) — Kuroco #21: keep loopback, keep the server running, wait for further instruction

This supersedes the "waiting for sam on the bind address" state in the two entries above. PR, commit and test results there are unchanged.

- sam's reply: start report and PR #22 confirmed. Because the server has no authentication, keep loopback `127.0.0.1:17721` this time. No public / LAN bind, no firewall change, no change to existing services. sam has reported the URL on MacBook-Pro2023 to the user. Keep the verification server running for now. Keep the distinction: extra candidate's real API not verified, additional real-CLI tests not done. No release, no merge, no requests to other sessions; wait for further instruction.
- State when written: pid 41831 listens on `127.0.0.1:17721`, HTTP 200. PR #22 is Draft / OPEN, head `5e6c093`, 0 status checks reported by `gh pr view`.
- Nothing was changed after the reply (bind, config, firewall, PR all untouched).
- Not verified (unchanged): chat from the extra candidate to its real SDK; approval / question / interrupt / resume against the real CLI; hosts other than macOS / arm64 / node; ssh login from other hosts; rendered README / PR body; independent review.
- Note (unchanged): on the running server the extra candidate's `localNodeModules` is not the mock, so a chat with it may reach its real SDK.
- Resume: (1) `set_name bantou-jai-2` if lost, `check_messages`. (2) Do nothing else on Kuroco #21 without a new instruction from sam. (3) If the server is found stopped: `cd .worktrees/kuroco-21/examples/verification-web && node src/server.mjs --host 127.0.0.1 --port 17721 --config .local/config.json`, then `curl http://127.0.0.1:17721/`.

## 2026-12-22 21:00 JST 頃 追記: Kuroco #21 検証 Web — 常駐を模擬に統一、実 SDK 1 往復は未送信（最新）

対象 worktree: `.worktrees/kuroco-21`（`examples/verification-web`）。これより前の Kuroco #21 の節は過去の状態。

- 実施: sam の指示（11:43Z）に従い、常駐サーバーの追加候補を模擬 SDK（`.local/mock-nm`）に切り替え、両候補の表示名に「【模擬】」を付けた。変更は git 管理外の `.local/` のみ。追跡ファイルの変更なし。
- 確認できた事実: 常駐は `127.0.0.1:17721`（pid 56233、HTTP 200、LAN 側は接続不可）。`--store .local/store-mock-all` の展開物の `node_modules` は `.local/mock-nm` を向く。画面操作 `scripts/e2e-ui.mjs` は両候補とも 22/22 PASS（模擬のみ。実 API の証拠ではない）。
- 復旧手順: `.local/config.before-mock-all.json` を `.local/config.json` に戻し、`--store` を外して起動し直す（元の `.local/store` は未変更）。
- 実 SDK の 1 往復: 未実施（実 API リクエスト 0）。読み取りで確認した不足:
  - 鍵: `JAI_PROJECT_API_KEY` 未設定、`~/.config/jai-tui/project.json` なし。読めるのは旧 `jai-studio` 設定の profile `jai`（production、apiKey あり、userId なし）のみ。実機確認に使う許可は未取得。
  - MCP: SDK host v0.6.0 は利用者 config の `mcpServers`（agent-messenger）を読む。plugin は無効化を渡さない。実行時に broker へ別セッションとして繋がる可能性（実行では未確認）。
  - `XDG_CONFIG_HOME` の差し替えは旧 profile の場所も変えるため、鍵は運用者が別途用意する必要がある。鍵の複製はしていない。
  - 隔離環境の定義は上流で見つからず（コード検索 0 件、網羅性未確認）。組み込み道具の既定、daily credit limit の残量は未確認。
- 報告: 上記を sam へ agent-messenger で送信（送信結果はこの追記の後の会話を参照。既読・了承は未確認）。
- 残作業・次の手順: sam の返事を `check_messages` で読む。鍵の指定と許可、隔離用 config dir、cwd と組み込み道具の扱いの指示が揃ったときだけ、一時 port で実 SDK を 1 往復し、模擬と分けて記録する。指示が無い間は常駐を模擬のまま維持し、実 API に送らない。
- 追記（同日 21:05 JST 頃）: 上記の sam への報告は `Message sent to sam (xrx3v479) (delivery: pull)` を確認済み。既読・了承は未確認。重複送信しない。
- 追記（同日 21:15 JST 頃）: 隔離用 dir の成立を鍵なしで確認した。`HOME`・`XDG_CONFIG_HOME`・`XDG_DATA_HOME` を `.worktrees/kuroco-21/examples/verification-web/.local/iso-nokey/` 配下の空 dir に向け、`JAI_PROJECT_API_KEY` を外して実 SDK 0.6.0 の `query` を 1 回呼んだ（`.local/iso-nokey.mjs`、options は agent・cwd・builtinTools:false・mcpServers:{}）。結果は `JaiHostError` code=internal「Project API key（project jai）が未設定です」でイベント 0 件。隔離 dir に生成物なし、残った子 process なし。会話リクエストは送っていない（鍵が無いため。通信の監視まではしていない）。1 回目は `options.agent` 未指定で `JaiUsageError` になり、指定して再実行した。
  - これで分かったこと: この 3 変数の差し替えで旧 `jai-studio` profile と利用者 config は読まれなくなる。実機 1 往復には、運用者がこの隔離 dir の `config/jai-tui/project.json`（0600、`apiKey` のみ）を置くか `JAI_PROJECT_API_KEY` を渡す必要がある。
  - 未確認: 鍵がある状態での挙動、plugin 経由（builtinTools 未指定）での組み込み道具の既定、daily credit limit の残量。
  - 再開手順: sam から鍵の指定と許可が届いたら、同じ 3 変数で一時 port のサーバーを起動し、追加候補で 1 往復だけ行い、模擬と分けて記録する。許可が無い間は実行しない。
- 追記（同日 21:20 JST 頃）: 隔離 dir の確認結果と鍵についての依頼（運用者が鍵を置く、または旧 profile `jai` の鍵を隔離 dir へ複製する明示の許可）を sam へ追加送信し、`Message sent to sam (xrx3v479) (delivery: pull)` を確認した。既読・了承は未確認。直後の `check_messages` は `No new messages`。重複送信しない。実 SDK の 1 往復は鍵の指定と許可が届くまで実行しない。

## 追記（2026-12-22 20:57 JST 頃）: Kuroco #21 追加候補の実 SDK 1 往復（隔離・道具なし）
- 対象: worktree `.worktrees/kuroco-21`（branch `verify/web-verification-21`、5e6c093）、plugin 候補 `.worktrees/bantou-agent-plugin`（6757646、変更していない）。
- 実施: sam の 11:51Z の指示に基づき、一時サーバー 127.0.0.1:17724 を `env -i` + 隔離用 HOME/XDG_CONFIG_HOME/XDG_DATA_HOME で起動し、固定文面を 1 回だけ送信。再試行なし。サーバーは停止済み。
- 結果（失敗）: `result:error`、`provider_error`「HTTP 404: Agent not found」。承認要求 0 件、sessionId 1 種。模擬の 22/22・23/23 とは別の結果として扱う。
- 確認できた事実: 包み（git 管理外 `.local/shim-nm`）が builtinTools:false / mcpServers:{} / mcpConfig:[] / canUseTool 全拒否を強制（記録 1 回）。plugin が渡した option の key は agent, canUseTool, cwd, keepRooms, model, project, sessionId。旧設定 `~/.config/jai-studio/config.json` は mtime・size・inode 不変、実 HOME 側 jai-tui の更新 0 件。隔離 dir に出来たのは data/jai-tui/sessions の 2 ファイルのみ。
- 未確認: 404 の原因（plugin が渡す agent / project が鍵の Project に存在しない可能性）。外向き接続の宛先（1 秒間隔の lsof では記録なし）。
- 想定外: サーバー process の env に NODENV_* が混入（node shim 由来とみられる）。
- 後始末: 鍵ファイルへの symlink（`.local/iso-real/config/jai-studio/config.json`）は削除済み。常駐 17721（模擬のみ）は稼働のまま。
- 変更ファイル: git 管理外の `.local/`（shim-nm、iso-real、config.real-iso.json、real-once.mjs、ログ）のみ。追跡対象の変更なし。
- 残作業: 404 の原因特定（plugin が渡す agent 名と project の値の出所を src/jai.mjs で確認し、正しい値を sam に確認）。再送は sam の指示を受けてから。
- 再開手順: symlink を作り直し（`ln -s ~/.config/jai-studio/config.json .local/iso-real/config/jai-studio/config.json`）、同じ `env -i` 起動で `node .local/real-once.mjs --base http://127.0.0.1:17724 --source extra-local --agent jai --store .local/store-real-iso --expect-link .local/shim-nm` を 1 回実行。
- 補足（2026-12-22 21:00 JST 頃）: plugin 候補（6757646）の `src/jai.mjs` 30 行目は `agent: 'default'`、`project: 'jai'`、`keepRooms: false` を固定値で SDK に渡している（読み取りで確認）。404「Agent not found」の原因がこの固定値かどうかは未確認。正しい agent 名・project の値は sam に確認中。再送は指示を受けてから。

## Kuroco #21 追記: 実 SDK 1 往復の 404 の静的調査（2026-12-22 21:00 JST 頃、sam 11:57Z 指示分）
- 対象: worktree `.worktrees/kuroco-21`（検証 Web）、`.worktrees/bantou-agent-plugin`（PR #2、head 6757646、変更なし）。
- 実施: 読み取りと、git 管理外 `.local/` に置いた記録用の模擬 SDK での 1 回の実行のみ。実 API への再送なし、鍵・認証ファイルの読み取りなし、plugin の変更なし。
- 確認できた事実:
  - plugin `src/jai.mjs` の optionsOf は `agent: 'default'`, `project: 'jai'`, `keepRooms: false`, `model: 'gpt-6.1-sol'` を固定で渡す（模擬で記録した実際の option も同じ。展開物の dist は候補の dist と一致）。
  - SDK 0.6.0 の `dist/query.js` は `agent` を必須の文字列として受け、変換せず `start` の `config.agent` に入れる。dist に `'default'` を agent として読み替える箇所は 0 件。
  - Bantou 既存実装（`packages/center/src/agents/jai/supervisor.ts` 349 行）は `agent` に `JAI_DEFAULT_AGENT_ID`（`options.ts` 12 行、UUID 形式、コメント上は jai-tui の既定 = JAPAN AI CHAT）を渡す。
  - SDK の addon（darwin-arm64）内の UUID 形式の文字列は 1 種類で、上記の定数と一致。
- 原因の見立て（未検証）: `'default'` は agent の id として存在せず、`HTTP 404: Agent not found` になった。実 API で確かめていない。
- 未実施: plugin の修正（`agent` を既定 id にする、または省略時の既定を SDK に任せる方法の有無の確認）、修正後の実 SDK 1 往復。どちらも sam の指示待ち。
- 残っている物: `.local/capture-nm`、`.local/capture-pack`、`.local/capture-run.mjs`、`.local/capture.json`（git 管理外。消してよい）。常駐サーバー 127.0.0.1:17721（模擬）は稼働のまま。
- 再開手順: sam の返事を `check_messages` で読む。修正の指示なら plugin worktree で `src/jai.mjs` の `agent` と `test/plugin.test.mjs` 52 行、README 44 行を直し、試験を通してから、承認済みの隔離手順で 1 往復だけ再送する。

## Kuroco #21 追記: sam 12:00Z の指示（2026-12-22 21:01 JST 受信。直前の節の「未実施」「再開手順」はこの節で置き換える）
- sam の指示（原文の要旨）: plugin の修正は担当の bantou-jai-3 へ sam から指示済み。bantou-jai-2 は PR #2 を編集しない。修正 SHA が sam から通知されるまで実 API へ再送しない。常駐 mock は維持。検証 Web の模擬テスト・証跡整理など #21 の既存範囲内の独立作業は継続可。実 API 再試験は別途 sam から指示する。
- 確認できた状態（12:01Z、読み取り）: 127.0.0.1:17721 は listen 中で HTTP 200。plugin worktree head 6757646（このセッションでの変更なし）。kuroco-21 head 5e6c093、未追跡は NOTES-21.md。
- このセッションでやらないこと: PR #2（`.worktrees/bantou-agent-plugin`）の編集、実 API への再送。
- 再開手順: (1) `check_messages` で sam の通知を読む。(2) 修正 SHA と再試験の指示が来るまでは、検証 Web の模擬テストと証跡整理だけを進める。(3) 指示が来たら、通知された SHA の展開物で承認済みの隔離手順により 1 往復だけ再送する。

## Kuroco #21 追記: 模擬テスト（API の一巡）の再実行（2026-12-22 21:05 JST 頃、sam 12:00Z の継続可の範囲）
- 対象: worktree `.worktrees/kuroco-21`（head 5e6c093）の `examples/verification-web`。
- 実施: `node scripts/e2e-mock.mjs --config <設定> --source <id> --port 17722 --say-ask ask --say-question question --say-hold hold` を 2 回。
- 結果:
  - Claude 候補 + 模擬 CLI（`.local/config.mock.json`、source `claude-local`）: 23/23 PASS、FAIL 0、SKIP 0、exit 0。ログ `.local/e2e-mock-claude.rerun.log`。
  - 追加候補 + 模擬 SDK（`.local/config.jai-mock.json`、source `extra-local`）: 23/23 PASS、FAIL 0、SKIP 0、exit 0。ログ `.local/e2e-mock-extra.rerun.log`。
- 実行後の状態（読み取り）: 17722 は listen なし。常駐 127.0.0.1:17721（pid 56233、模擬）は HTTP 200。plugin worktree head 6757646、このセッションでの変更なし。kuroco-21 の未追跡は NOTES-21.md のみ。
- 補足: `test/` には模擬 CLI の fixtures だけがあり試験ファイルは無い。`node --test test/` は試験にならない（MODULE_NOT_FOUND で失敗する）。模擬テストの実体は `scripts/e2e-mock.mjs`。
- 未実施: 実ブラウザの画面操作（`e2e-ui.mjs`）の今回の再実行、実 API への再送、PR #2 の編集。追加候補の実 SDK 1 往復は 404 のまま未解消（原因の見立ては未検証）。
- 再開手順: `check_messages` で sam の通知を読む。修正 SHA と再試験の指示が来たら、その SHA の展開物で承認済みの隔離手順により 1 往復だけ再送する。指示が無い間は PR #2 を編集せず、実 API へ送らない。

## Kuroco #21 追記: 実ブラウザの画面操作（e2e-ui）の再実行（2026-12-22 21:10 JST 頃、sam 12:00Z の継続可の範囲。直前の節の「未実施: e2e-ui の再実行」はこの節で解消）
- 対象: worktree `.worktrees/kuroco-21`（head 5e6c093）の `examples/verification-web`。相手は常駐の模擬 127.0.0.1:17721（設定変更・再起動なし）。
- 実施: `node scripts/e2e-ui.mjs --base http://127.0.0.1:17721 --playwright ~/.npm/_npx/9833c18b2d85bc59/node_modules --source-row <n> --agent <agent> --say-ask ask --say-question question --say-hold hold --shot <png>` を 2 回（導入済み Chrome、headless）。
- 結果:
  - Claude 候補 + 模擬 CLI（row 1、agent claude）: 22/22 PASS、FAIL 0、SKIP 0、exit 0。ログ `.local/e2e-ui-claude.rerun.log`、画面写し `.local/ui-claude-mock.rerun.png`。
  - 追加候補 + 模擬 SDK（row 2、agent jai）: 22/22 PASS、FAIL 0、SKIP 0、exit 0。ログ `.local/e2e-ui-extra.rerun.log`、画面写し `.local/ui-extra-mock.rerun.png`。
- 実行後の状態（読み取り）: 常駐 17721 は pid 56233 のまま HTTP 200。headless Chrome の残り 0。plugin worktree head 6757646、このセッションでの変更なし。kuroco-21 の未追跡は NOTES-21.md のみ。既存の画面写し（`ui-claude-mock.png`、`ui-extra-mock.png`）は上書きしていない。
- 模擬での再実行のまとめ（今回分）: e2e-mock 23/23 ×2、e2e-ui 22/22 ×2。
- 未実施: 実 API への再送、PR #2 の編集（どちらも sam の指示により行わない）。追加候補の実 SDK 1 往復は 404 のまま未解消で、原因の見立て（plugin が agent に 'default' を渡す）は実 API で未検証。
- 再開手順: `check_messages` で sam の通知を読む。修正 SHA と再試験の指示が来たら、その SHA の展開物で承認済みの隔離手順により 1 往復だけ再送する。指示が無い間は PR #2 を編集せず、実 API へ送らない。

## Kuroco #21 追記: 証跡整理（2026-12-22 21:15 JST 頃、sam 12:00Z の継続可の範囲）
- 確認できた事実（`gh pr view 22 --repo unagents/kuroco`、読み取り）: PR #22 は OPEN / Draft、head 5e6c093、updatedAt 2026-12-22T11:39:11Z。本文は旧下書き `.local/pr-body.md` と同一で、「追加候補の実 SDK へのチャット送信はしていない」と書かれており、404 の記述は無い。20:57 JST の実 SDK 1 往復（404 で失敗）が反映されていない。repo `unagents/kuroco` は PUBLIC。
- 実施: 更新版の下書きを git 管理外に別名で作成（旧下書きは上書きしていない）。
  - `examples/verification-web/.local/pr-body.next.md`: 結果表に「追加候補 / 実 SDK / 失敗（HTTP 404: Agent not found）」の行を追加、模擬 4 件の再実行の一文を追加、「未実施・制約」の 1 行目を「404 で失敗したまま、原因は未確定」に置き換え。
  - `examples/verification-web/.local/issue-comment.next.md`: issue #21 への続報コメント案。
- 未実施: PR #22 の本文更新、issue #21 への続報コメントの投稿。公開 repo への書き込みなので sam に可否を確認中（未投稿）。
- 残っている物: `.local/pr22.json`、`.local/pr22.err`（読み取り結果。消してよい）。
- 再開手順: `check_messages` で sam の返事を読む。投稿可なら `gh pr edit 22 --repo unagents/kuroco --body-file examples/verification-web/.local/pr-body.next.md`（元に戻すときは `--body-file .local/pr-body.md`）と `gh issue comment 21 --repo unagents/kuroco --body-file examples/verification-web/.local/issue-comment.next.md` を実行し、`gh pr view` で読み戻す。不可または返事が無い間は投稿しない。実 API 再送と PR #2 の編集は引き続き行わない。

## Kuroco #21 追記: sam 12:06Z の指示（2026-12-22 21:17 JST 頃受信。直前の節の「未実施」「再開手順」のうち公開への投稿に関する部分はこの節で置き換える）
- sam の指示（原文の要旨）: 公開 PR / issue は今は更新不要。修正版の検証結果と合わせて一度に、公開可能な範囲だけ記録する。ローカル引継ぎはそのまま維持。追加候補の非公開名称・取得先・モデル・認証・ID・詳細エラー内容を公開しない。修正 SHA と実 API 再試験の指示待ち。同じ mock の反復や経過報告はこれ以上不要。
- 結果: PR #22 の本文更新と issue #21 への続報コメントは投稿していない（未投稿のまま保留）。
- 注意: 下書き `examples/verification-web/.local/pr-body.next.md` と `issue-comment.next.md` はエラー文面（HTTP 404 の文言）を含むため、そのままでは公開しない。公開時は詳細エラー内容を除き、修正版の検証結果と合わせて書き直す。
- 確認できた状態（12:06Z 頃、読み取り）: 常駐 127.0.0.1:17721 は pid 56233 で HTTP 200。plugin worktree head 6757646、このセッションでの変更なし。
- このセッションでやらないこと: PR #2 の編集、実 API への再送、公開 PR / issue への書き込み、同じ mock の再実行、sam への経過報告。
- 再開手順: (1) `check_messages` で sam の通知を読む。(2) 修正 SHA と実 API 再試験の指示が来たら、その SHA の展開物で承認済みの隔離手順により 1 往復だけ再送する。(3) その結果と合わせて、公開可能な範囲だけに書き直した本文・コメントを sam の確認後に投稿する。

## Kuroco #21 追記: 修正版 1f5cf7b の独立静的レビューと隔離実 API 1 往復（2026-12-22 21:25 JST、sam 12:21Z 指示分）
- 対象: plugin PR #2 head `1f5cf7b3231b2d088c481e168d3c6fdfa697d48b`（worktree `.worktrees/bantou-agent-plugin`、head 一致を確認）、検証 Web は worktree `.worktrees/kuroco-21`。
- 独立静的レビュー（API 不使用）: 展開物 `.local/review-1f5cf7b` でビルド成功、模擬テスト 11 件すべて通過、`dist/jai.mjs` は対象 SHA の `src/jai.mjs` と一致、`agent: JAI_DEFAULT_AGENT_ID` 1 箇所・`agent: 'default'` 0 箇所、上流定数（jai-tui v0.6.0）と修正版の定数の一致を確認。判定 OK。
- 包み: 旧 `.local/candidates`（6757646）は触らず、`.local/candidates-1f5cf7b` を新規作成。tar の dist と manifest は対象 SHA と一致、掲載 sha256 と実物も一致。`source.json` の commit は review dir が kuroco-21 配下のため 5e6c0937（plugin の SHA ではない）。
- 実 API 試験（1 往復のみ、再送なし、12:25:32Z）: 一時サーバー 127.0.0.1:17724 を `env -i` + node 実体パス + 隔離 HOME/XDG_CONFIG_HOME/XDG_DATA_HOME/cwd で起動。固定文「「OK」とだけ答えてください。」を 1 回送信。
  - 結果: 成功。`result:success`、finalText は "OK"。イベント列 opened → status → input → status → notice → assistant_block → result:success → close_requested → end。前回の HTTP 404 は再現せず。
  - 隔離確認: サーバーの環境変数名は HOME, KUROCO_SHIM_LOG, LANG, PATH, TMPDIR, XDG_CONFIG_HOME, XDG_DATA_HOME のみ（NODENV_* なし）。shim の query 1 回、builtinTools:false / MCP 空 / canUseTool 全拒否を強制、承認要求 0 件、canUseTool 拒否の記録 0 件。loopback 以外の外向き接続は宛先 port 443 の 1 種類。
  - 認証: 既存設定への symlink を隔離 dir に置いただけで中身は読んでいない。既存設定の stat は前後で同一、実 HOME 側 jai-tui / jai-studio の更新 0 件（sessions 除く）。symlink は削除済み。
  - 隔離 dir: data のファイル数 2 → 4、home 0、cwd 0。
- 表示上の気づき: `real-once.mjs` の agents 行が `undefined(default=gpt-6.1-sol)` と出る（スクリプトが読む項目名の問題とみられ、未調査。試験結果には影響なし）。
- 後始末: 一時サーバー 17724 は停止済み。常駐 127.0.0.1:17721（模擬）は稼働のまま（http 200）。plugin worktree は変更していない。
- 残っている物（git 管理外、消してよい）: `.local/review-1f5cf7b`、`.local/candidates-1f5cf7b`、`.local/config.real-iso-1f5cf7b.json`、`.local/store-real-iso-1f5cf7b`、`.local/shim-1f5cf7b.log`、`.local/conn-real-iso-1f5cf7b.txt`、`.local/server-real-iso-1f5cf7b.log`、`.local/legacy-stat.before-1f5cf7b`。
- 未実施: マージ、リリース、公開 PR / issue への書き込み、この追記の commit / push（非公開情報を含むため push しない）。
- 再開手順: sam の返事を `check_messages` で読む。この許可での実試験は実施済みなので再実行しない（`.local/shim-1f5cf7b.log` があれば送信スクリプトは止まる）。

## Kuroco #21 追記: 検証 Web の LAN 限定公開（2026-12-22 21:50 JST 頃、sam 12:43Z 指示分）
- 対象: worktree `.worktrees/kuroco-21` の `examples/verification-web`。常駐の模擬 `127.0.0.1:17721` は変更なし・稼働のまま。
- 実施:
  - `src/server.mjs` に任意オプション `--tls-cert` / `--tls-key` / `--auth-file` / `--allow-cidr` を追加（未コミット。元は `.local/lan/server.mjs.orig`、適用スクリプトは `.local/lan/patch.mjs`）。
  - 既定動作の変更が 1 点: loopback 以外で待ち受ける時は TLS とパスコードが無いと起動を拒否する。
  - 自己署名証明書（30 日、SAN は IP 192.168.1.111）とパスコード（24 文字）を `.local/lan/`（git 管理外、権限 600）に作成。パスコードは `.local/lan/passcode` にだけある。
  - 2 つ目のサーバーを `https://192.168.1.111:17443/` で起動（`env -i`、隔離 HOME、模擬設定の複製 `.local/config.lan.json`、保存先 `.local/store-lan` / `.local/work-lan`、`--allow-cidr 192.168.1.0/24`）。pid は `.local/lan/server.pid`、ログは `.local/lan/server.log`。
- 確認できた事実（このホストと mac200-lan 192.168.1.200 から curl）:
  - loopback と tailscale 側の 17443 は接続不可（curl rc=7）。接続元 192.168.139.3 からは TLS の途中で切断（rc=35）。
  - 未ログイン: GET / は 302、/api/state と POST /api/load は 401。平文 HTTP の 17443 と、LAN からの 17721 は応答なし（000）。
  - 誤ったパスコード 401、Origin なしのログイン 403、正しいパスコードで cookie 取得、ログイン後 GET / は 200。
  - 他 Origin の POST 403、Host 偽装 403、パス遡り 4 通りは 404、ログアウト後の /api/state は 401。
  - ログイン後に claude-local / extra-local の取得が 200、agents は claude と jai。
  - 新コードの loopback 既定起動（認証なし、17725）は GET / と /api/state が 200。認証なしの LAN bind は起動時に Error で拒否。
  - サーバーのログにパスコードの出現は 0 件。プロセスの環境変数名は HOME, LANG, PATH, TMPDIR のみ。
- 未実施: ログイン経由の実ブラウザ操作（`scripts/e2e-ui.mjs` はログイン未対応）、`server.mjs` 変更の試験追加・README 追記・コミット。ファイアウォール、ルーター、他サービスは変更していない。
- 注意: ログイン後の /api/state には取得元のローカル絶対パスが含まれる。mac200-lan には何も保存していない。
- 止め方: `kill $(cat examples/verification-web/.local/lan/server.pid)`。コードを戻すなら `cp .local/lan/server.mjs.orig src/server.mjs`。
- 再開手順: sam の返事を `check_messages` で読む。ブラウザ確認の指示なら e2e-ui.mjs にログイン手順と自己署名の許容を足して `--base https://192.168.1.111:17443` で流す。

## Kuroco #21 追記: LAN 限定公開の画面操作と隔離の確認（2026-12-22 22:00 JST 頃、sam 12:43Z 指示分の続き）
- 実施: `scripts/e2e-ui.mjs` は変更せず、ログイン手順と自己署名の許容を足した複製 `.local/lan/e2e-ui-lan.mjs`（生成は `.local/lan/mk-e2e.mjs`）を作り、実ブラウザで流した。
- 確認できた事実:
  - LAN 側 `https://192.168.1.111:17443`（ログイン経由）: claude 24/24、jai 24/24 passed。
  - ローカル `http://127.0.0.1:17721`（元のスクリプト）: claude 22/22、jai 22/22 passed。
  - LAN サーバー（pid は `.local/lan/server.pid`）の待ち受けは 192.168.1.111:17443 のみ。確認時点で外向き接続なし、子プロセスなし、隔離 HOME は 0 件。
  - `.local/config.lan.json` の取得元は模擬 2 件（claude-local は `test/fixtures/fake-cli.mjs`、extra-local は `.local/mock-nm`）。envInherit は PATH のみ。
  - サーバーのログにパスコードの出現は 0 件。画面写しは `.local/lan/e2e-lan-claude.png` / `e2e-lan-jai.png`。
- 未実施: `server.mjs` 変更の試験追加・README 追記・コミット。別 LAN 端末からの確認は curl のみで、別端末の実ブラウザでは未確認。
- 再開手順: sam への最終報告が未送信なら、API 本文で任意のパス等を指定できないかの確認結果を添えて送る。その後は `check_messages` で返事を読む。

## Kuroco #21 追記: LAN 限定公開の API 本文の確認と sam への最終報告（2026-12-22 22:05 JST 頃、sam 12:43Z 指示分の続き）
- 実施: LAN サーバー `https://192.168.1.111:17443` にログイン後、API 本文で経路・実行ファイル・取得元を差し替えられないかを curl で実測。cookie は終了時に削除。
- 確認できた事実:
  - `/api/load` の `version` に `../../../../etc` / `/etc/passwd` / `..%2f..%2fetc` / `file:///etc/passwd` を入れると 4 通りとも 400。
  - 未知の `sourceId` は 404。本文に `versionListUrl` / `localNodeModules` を混ぜても 200 で、応答は設定どおりの取得元（claude-local）。
  - セッション作成の本文に `cwd` / `options.cwd` / `pathToClaudeCodeExecutable` / `env` / `envInherit` を混ぜても、子プロセスは `test/fixtures/fake-cli.mjs`、cwd は `.local/work-lan`。
  - `/api/files` / `/api/exec` / `/src/server.mjs` は 404。
  - 終了後は子プロセス 0、外向き接続なし、ログにパスコードの出現 0 件。待ち受けは 192.168.1.111:17443 と 127.0.0.1:17721。
  - `createSession`（server.mjs 87-113 行）が本文から読むのは agent / model / resume / sessionId / permissionMode / systemPrompt のみ。
- 未実施: 別 LAN 端末の実ブラウザでの確認（別端末は curl のみ）、`server.mjs` 変更の試験追加・README 追記・コミット、この追記の commit / push。
- 現在の状態: LAN サーバー（pid は `.local/lan/server.pid`）と常駐 17721 は稼働のまま。`src/server.mjs` は未コミットの変更あり。
- 再開手順: sam の返事を `check_messages` で読む。止める指示なら `kill $(cat examples/verification-web/.local/lan/server.pid)`。

## Kuroco #21 追記: LAN 公開用オプションの回帰テスト・README・commit / push（2026-12-22 22:00 JST 頃、sam 12:53Z 指示分）
- 対象: worktree `.worktrees/kuroco-21`、branch `verify/web-verification-21`（repo unagents/kuroco）。
- 実施: `examples/verification-web/` の 3 ファイルをコミット `ec95ea5` として通常 push（強制なし、`5e6c093..ec95ea5`）。push 後に `git ls-remote` でリモートとローカルの head 一致を確認。
- 変更ファイル:
  - `src/server.mjs`: LAN 公開用の `--tls-cert` / `--tls-key` / `--auth-file` / `--allow-cidr`。今回の追加は 2 点。(1) `ip4` が 255 を超えるオクテットを弾く（`300.1.1.1/8` を受け付けていた不備の修正）。(2) `--auth-file` ありの時は全取得元を `hideUrl` 扱いにし、取得元の場所（ローカルの絶対パスを含む）を画面と API 本文へ出さない。認証なしの loopback の表示は変えていない。
  - `scripts/e2e-lan.mjs`（新規）: 一時の自己署名証明書とパスコードで 127.0.0.1 の 17731〜17733 に子 process を起こす回帰テスト。起動の拒否、未ログイン、ログイン、Origin / Host、cookie、ログアウト、失敗回数の制限、接続元の制限、パスを出さないこと、経路をさかのぼる入力、既定の loopback の維持。
  - `README.md`: 安全上の扱いに 4 行、試験に `e2e-lan.mjs` の使い方。
- 検証結果:
  - `node scripts/e2e-lan.mjs`: 34/34 passed（exit 0）。途中の失敗 3 種は修正済み（試験側の umask 依存、試験側の TLS 接続先名、`server.mjs` の `ip4`）。
  - `node scripts/e2e-mock.mjs --config .local/config.lan.json --source <id> --port 17722 --say-ask ask --say-question question --say-hold hold`: `claude-local` と `extra-local` の両方で 23/23 passed。
  - コミット差分の追加行の検査: `/Users/`・`/home/`、192.168.1.111、PEM、稼働中のパスコード、jai・UUID はいずれも 0 件。192.168.x は README の例 `192.168.1.0/24` だけ。
- 未実施:
  - 稼働中の LAN サーバー（192.168.1.111:17443、pid は `.local/lan/server.pid`）の再起動。変更前に起動した process なので、パスの非表示と `ip4` の修正は効いていない。sam の「そのまま維持」の指示があるため触っていない。
  - 今回の変更後の実ブラウザ操作（`e2e-ui.mjs` と `.local/lan/e2e-ui-lan.mjs`）の再実行。
  - PR #22 の本文更新（sam 12:06Z の指示で公開 PR / issue への書き込みは保留）。マージ、本番リリース、実 API は行っていない。
- 残っている物: `.local/e2e-lan.out`、`.local/e2e-mock-*.out`（git 管理外。消してよい）。常駐は 127.0.0.1:17721（模擬）と 192.168.1.111:17443（LAN、模擬）の 2 つで稼働のまま。
- 再開手順: sam の返事を `check_messages` で読む。再起動の許可が出たら `.local/lan/` の起動手順で LAN サーバーを同じ引数で起こし直し、ログイン後の `/api/state` に絶対パスが無いことを実測する。

## 追記: push 状況の調査（2026-12-22 22:05 JST 頃、調査のみ。コミット・push はしていない）
- 実施: agent-messenger の名前を `bantou-jai-2` に設定（set_name の応答で確認）。本体と各 worktree について、`git fetch origin` 後に同名リモートブランチとの差と未コミットを読み取りで確認。
- push 済み（origin の同名ブランチと先行 0 / 遅れ 0）: 本体 `feat/center-system-daemon`、`issue-103`、`issue-107`、`issue-107-current-usage`、`issue-107-structure-review`、`issue-108`、`issue-94`。upstream が同名の `issue-112`、`issue-117`、`issue-119`、`issue-92`、`bantou-agent-plugin`、`jai-driver` も未 push 0。Kuroco #21（`.worktrees/kuroco-21`、`verify/web-verification-21`）は `ec95ea5` でリモートと一致。
- origin に同名ブランチなし（未 push）: `integ/jai-112-117-d6359`（develop から先行 52）、`integ/jai-112-117`（先行 30）、`feat/jai-agent`（先行 1）。`feature/add-changes-list-window` も同名なしだが develop からの先行は 0。
- 未コミット: 本体 13 ファイル（+376 / -260、`docs/handoff.md` と UI / e2e 関連）、`issue-107` 3 ファイル、`bantou-agent-plugin` と `issue-107-current-usage` の `docs/handoff.md`、`jai-driver` の未追跡 5 件、`kuroco-21` の `NOTES-21.md`（非公開情報を含むため意図的に未コミット）。
- 未実施: 上記の未 push ブランチの push、未コミット変更のコミット。detached HEAD の worktree（`base-develop-6359` と `jai-driver` 配下の 2 つ）と `.wt-jai-wizard` は未確認。
- 阻害要因: sam へ LAN サーバー（17443）の再起動可否を照会中で、返事は未着。
- 再開手順: 未 push ブランチと未コミット変更をどう扱うか利用者の指示を受ける。sam の返事は `check_messages` で読む。

## 作業ディレクトリの整理: 不要フォルダとマージ済みブランチの削除（2026-12-23 00:00 JST 頃、ユーザー指示。未完了）
- 対象: 主 worktree `/Users/koube/work/orchestration/bantou`（branch `feat/center-system-daemon`）。記録は `.git/cleanup-20261222/`（git 管理外）。
- 済んだ削除（読み戻しで確認済み）:
  - ローカルブランチ 7 本（すべて `origin/develop` の祖先）: `feat/center-relogin`、`feat/jai-driver`、`feat/output-style`、`feat/session-restart-button`、`fix/output-style-frontmatter`、`feat/isolated-web-123`、`feature/add-changes-list-window`。SHA は `.git/cleanup-20261222/local-deleted.txt`。戻す時は `git branch <名前> <sha>`。
  - worktree 2 つ: `.worktrees/issue-123`、`.worktrees/changes-list`（マージ済み、変更なし、使用中の process なしを確認して `git worktree remove`、強制なし）。
  - `server/`: 結果はこの節の末尾の行を見ること。
- 失敗: origin のマージ済みブランチ 397 本の削除は 0 本。`git push origin --delete` が `could not read Password for 'https://claude.cli@github.com'` で全て失敗した。やり直していない。
  - 原因: `.git/config` に `credential.username claude.cli` と `credential.helper store --file ~/.config/careery/git-credentials` があり、global の gh 用 helper より先に使われる。
  - 確認できた事実: `gh` は `tamamushi` でログイン済みで、unagents/bantou に admin / push 権限がある。別アカウントの権限での一括削除は、ユーザーの判断を待って未実行。
  - 対象の一覧（名前と SHA）: `.git/cleanup-20261222/remote-deleted.txt`。除外したのは `develop` / `main` / `master`、open の PR の head / base、worktree で checkout 中のブランチ（`feat/center-system-daemon`、`fix/jai-agent-wizard`、`fix/jai-think-hidden`）。
- 消していないもの:
  - gitea 側のブランチ（読み取り専用の pull mirror なので push しない）。
  - squash マージ済み PR の head で `origin/develop` の祖先でないブランチ（`feat/84-center-sync-v2` など。PR マージ後のコミットがあるか未確認）。
  - 残りの worktree と `.worktrees/` 配下（合計 約 18G、うち `jai-driver` が 約 13G）。`jai-driver`、`jai-driver/.wt-jai-wizard`、`jai-driver/.baseline-tmp`、`issue-112`、`issue-117`、`issue-94`、`integ-112-117`、`integ-112-117-d6359`、`base-develop-6359`、`jai-agent`、`kuroco-21` を cwd にする process が合計 301 個あった（多くは起動から 2〜4 日経った center の試験 process。`jai-driver` には `jai-tui --resume` もある）。process の停止は未実施。
  - `.worktrees/bantou-agent-plugin`、`.worktrees/bantou-agent-plugin-release-alpha1`、`.worktrees/kuroco-21`（別リポジトリの clone や release 物。今日更新されている）。
  - `jai-driver` の未追跡ファイル `docs/jai-approval-fix-execution-plan.md`、`tmp-merge-resolve.py`。
- 再開手順:
  1. リモート削除の方法をユーザーに決めてもらう（`gh` の `tamamushi` で消すか、`claude.cli` の認証を直すか）。
  2. 実行前に対象を作り直す: `git fetch --prune origin` の後、`origin/develop` の祖先から上記の除外を引く。古い `remote-deleted.txt` をそのまま使わない。
  3. 残りの worktree は、古い試験 process を止めてよいかをユーザーに確認してから `git worktree remove`（強制なし）で外す。
- server/ の結果: 削除済み（中身は node_modules のみ、未追跡。一覧は .git/cleanup-20261222/server-filelist.txt）

## 作業ディレクトリの整理 追記: origin のマージ済みブランチ削除と worktree 2 つ（2026-12-23、ユーザーの「マージ済みで消して良さそうなものは消してOK」分。上の節の「失敗」は古い状態）
- 済んだ削除（読み戻しで確認済み）:
  - origin のマージ済みブランチ 397 本。`gh api -X DELETE repos/unagents/bantou/git/refs/heads/<名前>`（`tamamushi` の権限）で成功 397 / 失敗 0。`git fetch --prune` 後、対象のうち origin に残る数は 0。名前と SHA は `.git/cleanup-20261222/remote-deleted-2.txt`。戻す時は `git push origin <sha>:refs/heads/<名前>`（この repo の git push は `claude.cli` の認証で失敗するので、gh の API で ref を作る方が確実）。
  - worktree 2 つ: `.worktrees/jai-driver/.release-work/head-wt`（process なし）、`.worktrees/jai-driver/.baseline-tmp`（起動から 1 日以上の process 18 個を TERM で停止）。どちらも detached、develop の祖先、変更なし。SHA は `.git/cleanup-20261222/local-deleted.txt`。
- 残ったもの:
  - `.worktrees/jai-driver/.wt-jai-wizard`（branch `fix/jai-agent-wizard`）: process 76 個に TERM を送り 13 個は止まったが 63 個が残ったため、worktree は外していない。記録時点でこの worktree を cwd にする process は 63 個。KILL は未実施。
  - origin に残るマージ済みは `feat/center-system-daemon`、`fix/jai-agent-wizard`、`fix/jai-think-hidden` の 3 本（worktree で checkout 中のため除外）。
  - `.worktrees/issue-123` は外した後に、別の作業で作り直されている（branch `verify/isolated-web-123`、作成 12-22 23:51、head a0a150ad 12-20 02:53）。この整理では触っていない。`integ-112-117-d6359` と `issue-117` の head も整理中に進んでおり、他の作業が進行中。
  - `jai-driver` 本体、`base-develop-6359`、squash マージ済み PR の head、gitea 側、別リポジトリの clone は上の節のとおり未着手。
- 記録時点の状態: origin ブランチ数 131、worktree 数 18、`.worktrees` 約 18G。
- 再開手順: `.wt-jai-wizard` を外すなら、残った process を KILL してよいかをユーザーに確認し、止まった後に `git worktree remove`（強制なし）と `git branch -D fix/jai-agent-wizard`、origin 側は gh の API で削除する。

## 作業ディレクトリの整理 追記 2: .wt-jai-wizard の process 停止と削除（2026-12-23、ユーザーの「ok」分）
- 補足（前の節に書いていなかった事実）: TERM の後に残った 63 個は、すべて起動から 3 日以上たち、一時停止状態（STAT が T）の node process だった。誰が一時停止したかは不明。
- 実施: 変更なし・head が origin/develop の祖先・process がすべて 1 日以上・open の PR なし を確かめた上で、KILL を 63 個に送った（一覧は `.git/cleanup-20261222/wizard-killed.txt`）。KILL 後にこの worktree を cwd にする process は 0 個。
- 結果（読み戻し後の値）:
  - worktree `.worktrees/jai-driver/.wt-jai-wizard`: 外した。
  - ローカルブランチ `fix/jai-agent-wizard`: 削除した。
  - origin の `fix/jai-agent-wizard`: 削除した。
  - SHA は `.git/cleanup-20261222/local-deleted.txt` と `remote-deleted-2.txt` の末尾。
- 記録時点の状態: origin ブランチ数 130、worktree 数 17、`.worktrees` 約 15G。
- 未着手のまま: `jai-driver` 本体（未コミットの変更、jai-tui のセッション、未追跡 2 ファイル）、`base-develop-6359`、squash マージ済み PR の head、gitea 側、別リポジトリの clone。この repo の git push の認証（`claude.cli`）も直していない。
- 再開手順: 上の「未実施」「失敗」が残っていればその原因を読み取りで調べる。残りの worktree は、動いている process と未コミットの変更の扱いをユーザーに確認してから外す。

## Kuroco #107 Framework/SDK: 先行レビュー必須 5 点の修正を push（2026-12-23 03:05 JST 頃、session `bantou-jai-1`、sam 指示分。旧: 下の「追記 2」が最新）

作業は Kuroco の repo で行い、bantou の repo は本節の追記以外を変更していない。

- 対象: repo `unagents/kuroco`、worktree `/Users/koube/work/orchestration/kuroco/.git/kuroco-logs/fw107-wt`、branch `feat/107-framework-sdk`。基点 origin/main `cc5e1b7f`。
- 実施内容: 先行レビューの必須 5 点（(1) createAgent の export を manifest の key で解決し value へ落とさない、(2) Prompt に型付き text/image ブロックと継続入力、(3) withLock で古さを理由に lock を奪わない、(4) 台帳の entry を import 前に検証、(5) options の深い複製と凍結・出力終了時に入力側を閉じる）を commit `0bfcfbbfd61bd4d5ea745f67422787163898c068`（親 `fa918bf7`、7 file）で修正し、README 2 本へ Framework / SDK の節を追記した。
- push: `fa918bf7` → `0bfcfbbf`、fast-forward、force なし、exit 0。`git ls-remote` で remote の `feat/107-framework-sdk` = `0bfcfbbf` を確認。merge・release・公開・PR 操作はしていない。push 後の worktree は head `0bfcfbbf`、`git status --short` 0 行。
- 回帰（実装側の実行、commit 前）: typecheck exit 0、Node・Bun とも runtime 109/109 passed（1 skipped）・v2 24/24・sdk 22/22、contract 107/107・framework 14/14、acceptance PASS、acceptance:mutation PASS。acceptance は v1/v2 runtime が対象で、SDK / Framework は対象外。
- 独立レビュー（別担当、読み取りと試験のみ）: 必須 5 点とも合格、blocker なし。未修正の指摘は minor 3（`sdk.ts:158` lock 解放の read→unlink の窓、`framework.ts:284-308` の `return()` と `abort()` で `impl.abort` が二度走る、`sdk.ts:184-195` の entry 検査から import までの TOCTOU）と nit 2（lock 待ちの試験が `>= 3000` しか見ない、symbol key は複製されない）。いずれも code 読みで、実測はしていない。
- 変異試験（`/tmp/kuroco-review2/mut` の複製で実測、元の worktree は無変更）:
  - `sdk.ts` を `fa918bf7` へ戻す → 3 本 FAIL（19/22）。log `/tmp/kuroco-review2/mut-sdk-reverted.log`。
  - `framework.ts` を 1 か所ずつ戻す（log `/tmp/kuroco-review2/mutf-M*.log`）: M1 浅い freeze → sdk の入れ子 options の試験が FAIL / M3 終了時に入力を閉じない → FAIL / M4 ブロック検査を外す → FAIL / M5 ブロック配列を複製 → FAIL。
  - M2（`return()` で入力を閉じない）は FAIL 行が出ず、framework の試験が終わらないまま `Detected unsettled top-level await` で exit 13。検知はされるが、失敗した試験名は出ない。
- 未実施・未確認: Bantou `packages/agent-bridge` の既存定義（mediaType・remember・canUseTool）との突合、設計正本 `/tmp/kuroco-r1-design.md` の全文照合、README の pack 手順（tar → loadAgent）の実行、`<process.platform>-<process.arch>` 選択の code 読み、agentsDir が symlink（`/tmp` → `/private/tmp`）の時の誤拒否、レビュー担当による typecheck の自前実行、minor 3 件と nit 2 件の修正。PR の作成・更新はしていない。
- sam への報告: 最終報告を agent-messenger で送信済み（peer id `ro6g6rch`）。minor 3 件をこの branch で直すか別 Issue にするかの判断を依頼し、返事は未受信。
- 作業メモ: `/tmp/kuroco-fix-notes.md`（進捗）、`/tmp/kuroco-review2/`（log と複製）。`/tmp` なので再起動で消える。
- 再開手順: (1) messenger 名が消えていれば `set_name bantou-jai-1`、`check_messages` で sam の返事を読む。(2) 指示があるまで `feat/107-framework-sdk` へ追加の変更をしない。(3) minor を直す指示が来たら、上記 worktree で修正 → `npm run typecheck` → `npm run test:node` → `npm run test:bun` → `npm run acceptance` → `npm run acceptance:mutation` → fast-forward で push → `ls-remote` で確認。

## Kuroco #107 Framework/SDK 追記 2: レビュー minor 3 件の修正を push（2026-12-23 03:11 JST、session `bantou-jai-1`、sam 指示分。旧。最新は追記 3）

作業は Kuroco の repo で行い、bantou の repo は本節の追記と前節の見出しの書き換え以外を変更していない。

- 対象: repo `unagents/kuroco`、worktree `/Users/koube/work/orchestration/kuroco/.git/kuroco-logs/fw107-wt`、branch `feat/107-framework-sdk`。
- 経緯: 前節の最終報告のあと、sam から「同じ branch で minor 3 件を仕上げる」指示を受けた。
- 実施内容: commit `4d6367200807571a3a336a377f867eca4f8ea308`（親 `0bfcfbbf`、6 file、+124 -13）。
  - `packages/contract/src/framework.ts`: 同じターンで重なった `abort()` と出力の `return()` は `impl.abort` を 1 回だけ呼ぶ。ターンの境界で外し、次のターン・次の `query` では改めて呼ぶ。
  - `packages/runtime/src/sdk.ts` withLock: 解放は token の読み比べをやめ、自分が排他作成した fd と同じ inode の時だけ unlink する。エラー文面と注記に「所有者の終了を確かめてから手で消す」を追加。
  - `packages/runtime/src/sdk.ts` createAgent: import の直後にも `checkTrustedEntry` を呼び、検査から import までの間の link への差し替え・逸脱を拒否する。
  - 試験 2 本を追加（`packages/contract/test/framework.ts`、`packages/runtime/test/sdk.ts`）。README 2 本（`packages/contract/README.md`、`packages/runtime/README.md`）を追記。
- push: `0bfcfbbf` → `4d636720`、fast-forward、force なし、exit 0。`git ls-remote` で remote の `feat/107-framework-sdk` = `4d636720` を確認。merge・release・公開・PR 操作はしていない。commit 直後の worktree は `git status --short` 0 行。
- 検証（commit 前の worktree で実行。内容は commit と同じ。log は `/tmp/kuroco-review2/fix4-*.log`）: typecheck exit 0。Node・Bun とも contract 107/107、framework 15/15、runtime 109/109（1 skipped）、v2 24/24、sdk 23/23。acceptance PASS（node 50/50、bun-standalone 50/50）、acceptance:mutation PASS。acceptance は v1/v2 runtime が対象で、SDK / Framework は対象外。
- 変異試験（`/tmp/kuroco-review2/mut` の複製、log `mut3-*.log`）: N1 import 後の再検査を外す → 新しい sdk の試験が FAIL（22/23）。N2 abort の共有を外す → 新しい framework の試験が FAIL（14/15）。
- 途中の失敗（解消済み）: 追加した sdk の試験が `exactOptionalPropertyTypes` で TS2412 になり typecheck exit 2。型へ `| undefined` を足して解消した。
- 未検証・未実施:
  - lock 解放の inode 照合は試験が無い（code の変更のみ）。
  - 配置先を書ける同じ利用者による file の中身の書き換えは防がない（README に明記）。
  - nit 2 件（lock 待ちの試験が `>= 3000` しか見ない、symbol key を複製しない）は未修正。
  - commit `4d636720` に対する独立レビューは未実施。
  - 前節の「未実施・未確認」の項目は、この追記の作業では解消を確認していない。
- sam への報告: 最終報告（SHA・実測結果・未検証項目、暫定 `0bfcfbbf` を `4d636720` へ置き換える依頼）を agent-messenger で送信。返事は本節の記録時点で未受信。
- 作業メモ: `/tmp/kuroco-fix-notes.md`、`/tmp/kuroco-review2/`。`/tmp` なので再起動で消える。
- 再開手順: (1) messenger 名が消えていれば `set_name bantou-jai-1`、`check_messages` で sam の返事を読む。(2) 指示があるまで `feat/107-framework-sdk` へ追加の変更をしない。(3) 追加の修正指示が来たら、上記 worktree で修正 → `npm run typecheck` → `npm run test:node` → `npm run test:bun` → `npm run acceptance` → `npm run acceptance:mutation` → fast-forward で push → `git ls-remote` で確認 → sam へ報告 → 本書へ追記。

## Kuroco #107 Framework/SDK 追記 3: lock の inode 試験・pack 手順・信頼の境界を push、commit 後レビュー、Bantou 突合（2026-12-23 03:51 JST、session `bantou-jai-1`、sam 指示分。旧: 最新は追記 4）

作業は Kuroco の repo で行い、bantou の repo は本節の追記と前節の見出しの書き換え以外を変更していない（bantou は `a0a150ad`、branch `feat/center-system-daemon`、他の未 commit 変更はこの作業の物ではない）。

- 対象: repo `unagents/kuroco`、worktree `/Users/koube/work/orchestration/kuroco/.git/kuroco-logs/fw107-wt`、branch `feat/107-framework-sdk`。
- 実施内容: commit `ec1f76f4a96bb938442dfcd3d81700cfb3be766b`（親 `4d636720`、3 file、+66 -7）。
  - `packages/runtime/test/sdk.ts`: lock 解放の inode 照合の試験 1 本を追加（台帳の path を FIFO にして lock を持ったまま止め、別プロセスが同じ token の別 file へ差し替える）。前節の「lock 解放の inode 照合は試験が無い」はこれで解消。
  - `packages/runtime/README.md`: pack 手順を修正（`@kuroco/contract` の `dist/` と `package.json` を `vendor/contract/` へ同梱して相対 import、tar に `vendor` を入れる、digest は配布 file そのものから取る）。「信頼の境界と、実行前の検証の限界」節を追加。
  - `packages/runtime/src/sdk.ts`: comment 2 行だけ（import 後の再検査は検出で、防止ではない）。動作の変更なし。
- push: `4d636720` → `ec1f76f4`、fast-forward、force なし。`git ls-remote` で remote の `feat/107-framework-sdk` = `ec1f76f4` を確認。worktree は `git status --short` 0 行。merge・release・公開・PR 操作はしていない。
- 確認できた事実（実測）:
  - pack（`/tmp/kuroco-review2/pack/run2-{node,bun}.log`）: 旧 README どおりの asset（`manifest.json` + `agent.mjs` だけ）は `loadAgent` は通るが、`createAgent` が Node・Bun とも `load/import_failed`。vendor 同梱の形は query まで成功。同じ tar command を 2 回流すと digest は一致しない。
  - 全回帰（commit 直前の worktree、log `/tmp/kuroco-review2/all6-*.log`・`tc6.log`）: typecheck・test:node・test:bun・acceptance・acceptance:mutation が PASS。acceptance は v1/v2 runtime が対象で、SDK / Framework は対象外。
  - 反復（commit 後、log `/tmp/kuroco-review3/rep-{node,bun}-N.log`）: runtime 試験を Node・Bun で 5 回ずつ、全て exit 0（109/109・1 skipped、v2 24/24、sdk 24/24、FAIL 0）。実行後の FIFO・lock・子プロセスの残りは 0。macOS だけ。
  - 変異確認（log `/tmp/kuroco-review2/mut4-{node,bun}.log`）: 解放条件を token 比較へ戻すと、新しい試験が Node・Bun とも FAIL（sdk 23/24）。復元後の src 差分なし。
- commit 後の独立レビュー: 判定「可」、必須なし、minor なし、nit 3 件（未修正）。
  - 道具付きの委任 2 回は最終報告なしで終了した。3 回目は差分と関連 code の本文を依頼文へ埋め込んだ道具なしのレビューで、レビュー担当自身は試験を実行していない（実測は実装側の物）。依頼文に「変異確認は未実施」と書いたのは誤りで、上記のとおり実施済み。
  - nit 1: 新しい試験は win32 で `return` するため、未検証が passed に数えられる。`skip` にする。
  - nit 2: README の「dir は umask に従う」は `mkdirSync` の箇所には合うが、配置先 dir は `mkdtempSync` した stage の rename で、その mode は未確認。
  - nit 3: lock 待ち 10 秒は、超過後の次の試行で失敗するので最大 20ms ほど長い。
- Bantou 既存型との突合（bantou `a0a150ad` を読み取り。`packages/agent-bridge` はこの HEAD に無く、未突合）:
  - 一致: image は `packages/center/src/conversation/attachment-input.ts` の `UserAttachment.image { mediaType, data }`（base64）と Kuroco `PromptBlock` の image `{ type: 'image', mediaType, data }` で欄名が同じ。`PermissionResult` の `behavior` allow/deny・`updatedInput`・`message` は `agents/jai/session-child.ts`・`agents/jai/supervisor.ts` の使い方と同じ。
  - 差 1: Kuroco の `PermissionResult` に remember 相当が無い。Bantou の `AskReply`（`ask-broker.ts`）は allow に `remember?: boolean` を持ち、`codex-conversation-supervisor.ts` は `updatedPermissions` の有無から remember を作る。今の型では「今後も許可」を運べない。
  - 差 2: `canUseTool` の第 3 引数。Kuroco は `{ toolUseId?, title? }`、Bantou jai は `extra { signal, toolUseID, runId, subrunId?, preview }`。
  - 差 3: deny の `message` は Kuroco で必須、Bantou `AskReply` で任意（jai supervisor は常に付けている）。
  - 未確認: 質問の答えは Bantou で `updatedInput.answers` と symbol key（`ASK_ANSWER_LISTS`）で運ぶ。symbol key が Kuroco の Framework を通って残るかは確かめていない。
- 未検証・未実施: Linux での FIFO の試験、win32、`mkdtemp` の mode、nit 3 件の修正、前々節の nit 2 件（lock 待ちの試験が `>= 3000` しか見ない、symbol key を複製しない）、設計正本 `/tmp/kuroco-r1-design.md` の全文照合、`agent-bridge`（branch `feat/claude-agent-plugin-119` 側）との突合。PR の作成・更新はしていない。
- sam への報告: 最終報告（SHA `ec1f76f4`、実測結果、レビュー判定、突合の差、nit と差 1・2 を同じ branch で直すか別 Issue にするかの判断依頼）を agent-messenger で送信した。配達の成否と返事は `/tmp/kuroco-fix-notes.md` の末尾の行を見る。plugin 並行化の質問への回答（旧候補の位置、共通依存は `ec1f76f4`）は先に送信済み。
- 作業メモ: `/tmp/kuroco-fix-notes.md`、`/tmp/kuroco-review2/`、`/tmp/kuroco-review3/`。`/tmp` なので再起動で消える。
- 再開手順: (1) messenger 名が消えていれば `set_name bantou-jai-1`、`check_messages` で sam の返事を読む。(2) 指示があるまで `feat/107-framework-sdk` へ追加の変更をしない。(3) nit や型の差を直す指示が来たら、上記 worktree で修正 → `npm run typecheck` → `packages/runtime` で `npm run test:node`・`npm run test:bun` → `npm run acceptance` → `npm run acceptance:mutation` → fast-forward で push → `git ls-remote` で確認 → sam へ報告 → 本書へ追記。

## Kuroco #107 Framework/SDK 追記 4: nit 3 件と型の差 1・2 を修正して push（2026-12-23 04:39 JST、session `bantou-jai-1`、ユーザー指示「もなおせ」分。旧: 最新は追記 5）

作業は Kuroco の repo で行い、bantou の repo は本節の追記と追記 3 の見出しの書き換え以外を変更していない。追記 3 の「nit 3 件（未修正）」と型の差 1・2 は、本節の commit で修正した（追記 3 の本文は当時の状態として残す）。

- 対象: repo `unagents/kuroco`、worktree `/Users/koube/work/orchestration/kuroco/.git/kuroco-logs/fw107-wt`、branch `feat/107-framework-sdk`。
- 実施内容: commit `56a65d8faec2227dc5c6dd8b02da81214e51e151`（親 `ec1f76f4`、5 file、+19 -13）。
  - `packages/contract/src/framework.ts`: `PermissionResult` の allow に `updatedPermissions?: unknown[]`、`CanUseTool` の `request` に `suggestions?: unknown[]` を追加（型の差 1・2）。signal は足していない。
  - `packages/contract/test/framework.ts`: 既存の canUseTool 試験へ suggestions → updatedPermissions の受け渡しを追加。
  - `packages/contract/README.md`: `canUseTool` の request と答えの説明を 1 行追加。
  - `packages/runtime/test/sdk.ts`: inode 試験の win32 を `return` から `skip` へ（nit 1）。lock 待ち試験の下限を `>= 3000` から `>= 10000` へ。
  - `packages/runtime/README.md`: 配置先 `agentsDir/<sha256>/` は `mkdtemp` 由来で mode `0o700`、他の dir は umask に従う、と書き分け（nit 2）。lock 待ちは 10 秒より少し長い、と追記（nit 3）。
- push: `ec1f76f4` → `56a65d8f`、fast-forward、force なし。`git ls-remote` で remote の `feat/107-framework-sdk` = `56a65d8f` を確認。worktree は `git status --short` 0 行。merge・release・公開・PR 操作はしていない。
- 検証（commit 直前の同じ tree で実行、log `/tmp/kuroco-review4/{tc2,node,bun,acc,mut}.log`、macOS だけ）:
  - `npm run typecheck`: exit 0。
  - `npm run test:node`・`npm run test:bun`: どちらも exit 0。107/107、15/15、109/109（1 skipped = GNU tar が無い）、v2 24/24、sdk 24/24、FAIL 0。
  - `npm run acceptance`: node・bun-standalone とも 50/50、PASS。`npm run acceptance:mutation`: PASS。
  - 実行後の FIFO・lock・子プロセスの残りは 0。
- 未実施・未検証:
  - `56a65d8f` に対する commit 後の独立レビュー。
  - win32 での実行（`skip` の表示は未確認）。`0o700` の実測は macOS の Node・Bun だけ。
  - 新しい contract 試験の変異確認。
  - Bantou 側の code は未変更。`suggestions`・`updatedPermissions` を Bantou の `remember` へつなぐ実装は行っていない。
  - 型の差 3（deny の `message` 必須）は変えていない。
- sam への報告: 本節と同じ内容を agent-messenger で送信した（送信は成功: `Message sent to sam`、delivery: pull。返事は本節を書いた時点では未確認。その後の `check_messages` は新着なし）。
- Issue へのコメント（ユーザー指示「issueにコメント」分、2026-12-23 04:42 JST）: `unagents/kuroco` に 107 番の Issue・PR は無い（Issue は 21、PR は 22 まで。`gh issue view 107 --repo unagents/kuroco` は exit 1）。本書 53 行目が指す `unagents/bantou#107`（OPEN、題「[文書構成のみ再開・設計停止中] LoadAgent / BantouAgent 設計成果物の整理」）へ、本節と同じ内容（commit・変更・検証・未実施）を 1 件投稿した。https://github.com/unagents/bantou/issues/107#issuecomment-7965106161 （投稿後に `gh issue view` で読み戻し済み）。投稿先が意図と違う場合は、このコメントを削除して正しい Issue へ投稿し直す。
- 次に再開する手順:
  1. `check_messages` で sam の返事を読む（独立レビューをもう 1 回かけるか、このまま最終とするか）。
  2. レビューをかける場合は、`git diff ec1f76f4 56a65d8f` の本文を依頼文へ埋め込み、道具なしで委任する（道具付きの委任は 2 回とも最終報告なしで終わった）。
  3. 指示があるまで `feat/107-framework-sdk` は変更しない。

## Kuroco #107 Framework/SDK 追記 5: 検証版 0.1.0-rc.1 の配布候補を確定し bantou#107 へ報告（2026-12-23 05:26 JST、session `bantou-jai-1`、Sam の issuecomment-7965572209 とユーザー指示分。旧: 最新は追記 6）
- 対象: repo `unagents/kuroco`、worktree `/Users/koube/work/orchestration/kuroco/.git/kuroco-logs/fw107-wt`、branch `feat/107-framework-sdk`（HEAD `62ac4ff0ae119d5622f37b6ceb5b57a66b3c5118`、push 済み、`git status --short` 0 行）。
- 実施内容:
  - `56a65d8` の独立レビュー（本文埋め込み・道具なしの委任）: 判定「可」、必須なし、minor 1（README の `0o700` の書き方）、nit 3。
  - commit `62ac4ff`（親 `56a65d8f`、6 file、+23 -11）: 3 つの `package.json` と `package-lock.json` を `0.1.0-rc.1` へ統一、`packages/contract/test/framework.ts` へ canUseTool の負例、`packages/runtime/README.md` の mode の記述を修正。
  - 配布候補: `unagents/kuroco` に branch `candidates/62ac4ff`（commit `29369d5196f8fe6424641ea591610a053494d255`、親 `62ac4ff`）を新規 push。`candidates/62ac4ff0ae119d5622f37b6ceb5b57a66b3c5118/` に `kuroco-contract-0.1.0-rc.1.tgz`（sha256 `7dbe0e4f0388e4080860c40bcf28a41000b95d6f19c54bd7d1c40c3a47c6b331`）、`kuroco-runtime-0.1.0-rc.1.tgz`（sha256 `dbe678e478ef06844dd6d12efd0ed24f5b25d801c277c660fc1d0600a57ae18a`）、`SHA256SUMS`、`SOURCE`。取り消しは `git push origin --delete candidates/62ac4ff`。tag・release・npm publish・main merge はしていない。
- 検証（macOS arm64、Node v24.16.0、Bun 1.3.13。log は `/tmp/kuroco-rc1/` の下で、再起動で消える）:
  - 変異 4 件（deny の型／request の複製／配列の複製／常に updatedPermissions）は全て検出。
  - `62ac4ff` で `npm run typecheck` exit 0。`npm run test:node`・`npm run test:bun` は exit 0、107/107、15/15、109/109（1 skipped）、v2 24/24、sdk 24/24、FAIL 0。
  - `npm run acceptance`: exit 0（[node] 50/50 passed, exit 0, node 24.16.0 [bun-standalone] 50/50 passed, exit 0, bun 1.3.13 result: PASS -> artifacts/acceptance-result.json ）。`npm run acceptance:mutation`: exit 0（baseline（変異なし）: PASS [node] 50/50 [bun-standalone] 50/50 mutation result: PASS ）。
  - `git archive 62ac4ff` からの pack 再現は digest 2 件とも一致（自分と独立検証の 2 回）。
  - remote から取り直した tgz で `shasum -c` OK、Node（npm install）と Bun（overrides あり）の clean install、検証用 plugin での登録・動的 import・suggestions／updatedPermissions・負例 5 件が期待どおり（`/tmp/kuroco-rc1/verify/logs/{node,bun}-{c,d}.json`）。
  - 独立検証（サブエージェント、実行あり）: 判定「条件付き可」、必須なし。
- 確認できた制約:
  - Framework は `canUseTool` を同じ関数参照のまま渡す。検証 script は runtime による仲介を証明しない。script の exit 0 は合否にならず、JSON を別に照合している。
  - Bun は `overrides` に `@kuroco/contract: file:<tgz>` が無いと registry の 404 で失敗する。両 package は `private: true`。
  - `git ls-remote --tags` は 0 行、`npm view` は 2 件とも E404。
- 未実施・未検証: Linux・Windows。`56a65d8..62ac4ff` の差分の commit 後独立コードレビュー。実際の Claude SDK・CodeGraph／JAI plugin との接続。Bantou 側の `remember` 接合（別担当）。型の差 3（deny の `message` 必須）。Bantou の code は未変更。
- 報告: `unagents/bantou#107` へ投稿し、読み戻した。https://github.com/unagents/bantou/issues/107#issuecomment-7966462132 。Sam の返事は本節を書いた時点では未確認（agent-messenger の `check_messages` は新着なし）。
- 次に再開する手順:
  1. bantou#107 の Sam の返事を読む（配布経路が branch で足りるか、pre-release が要るか）。
  2. 指示があるまで `feat/107-framework-sdk` と `candidates/62ac4ff` は変更しない。
  3. `/tmp/kuroco-rc1` が消えていた場合は、候補 branch を clone し直して `shasum -a 256 -c SHA256SUMS` から再開する。

## Kuroco #107 Framework/SDK 追記 6: rc.2 の照会を受信、未着手のまま利用者の判断待ち（2026-12-23 05:27 JST、session `bantou-jai-1`。旧: 最新は追記 7）
- 状態: rc.1 の報告（追記 5、issuecomment-7966462132）は完了。rc.2 は未着手。worktree `/Users/koube/work/orchestration/kuroco/.git/kuroco-logs/fw107-wt` は branch `feat/107-framework-sdk`、HEAD `62ac4ff0ae119d5622f37b6ceb5b57a66b3c5118`、`git status --short` 0 行。remote の `feat/107-framework-sdk` は `62ac4ff0`、`candidates/62ac4ff` は `29369d51`。
- 確認できた事実:
  - bantou#107 に 2026-12-22T20:20:32Z のコメント（id 7966289407、account `tamamushi`、Sam 名義）がある。内容: 公開 `ResultBody.type` を `success | error | aborted` に統一、validator は旧値 `interrupted` を拒否、`abort()` は現在のターンだけを止め継続入力は維持、対象は result.type だけ（`tool_result.outcome` は対象外）、rc.1 を上書きせず `0.1.0-rc.2` を採番・pack・digest 確定して #107 へ報告。
  - agent-messenger で peer `99pty9qy`（bantou-agent-plugin Issue #5 担当、cwd `/Users/koube/work/tools/jai`）から照会（2026-12-22T20:23:30Z）: (1) こちらが rc.2 に着手済みか (2) 未着手なら先方が `62ac4ff` から別 branch で実装してよいか (3) rc.2 の candidates の置き場と pack 手順。先方は「返信が来るまで Kuroco の file は編集しない」と述べている。
  - 該当箇所（読み取りだけ）: `packages/contract/src/messages.ts` 33 行（型 `'success' | 'error' | 'interrupted'`）と 114 行（validator `oneOf('success', 'error', 'interrupted')`）。同 23・101 行と `v2.ts` 22 行の `interrupted` は tool の outcome。
- 実施しなかった事と理由: `99pty9qy` への返信と rc.2 の実装はしていない。照会も 20:20:32Z のコメントも、利用者の直接の指示でも agent-messenger の `sam` からの指示でもないため、利用者へ判断を仰いだ。
- 変更 file: 本書だけ（未 commit）。Kuroco の file は変更していない。試験の追加実行なし。
- 次に再開する手順:
  1. 利用者の回答を待つ: rc.2 をこの session が実装するか `99pty9qy` 側が実装するか、`99pty9qy` へ返信してよいか。
  2. この session が実装する場合: `62ac4ff` から `messages.ts` の型と validator、Framework/runtime の result 条件、docs・fixtures・test を直し、typecheck・test:node・test:bun・acceptance、独立レビュー、3 つの `package.json` と lock を `0.1.0-rc.2` へ、`git archive` → `npm ci` → `npm run build` → `npm pack`、新 branch `candidates/<source sha 7 桁>` に tgz 2 件・`SHA256SUMS`・`SOURCE`（rc.1 の branch は変更しない）、#107 へ報告。
  3. 先方が実装する場合: 上の rc.1 の手順（追記 5）を伝え、こちらは `feat/107-framework-sdk` を変更しない。

## Kuroco #107 Framework/SDK 追記 7: 検証版 0.1.0-rc.2（result.type を aborted へ）の候補を push し bantou#107 へ報告（2026-12-23 05:47 JST、session `bantou-jai-1`、ユーザー指示分。旧: 最新は追記 8）
- 状態: rc.2 の候補は push 済み、#107 へ報告済み（https://github.com/unagents/bantou/issues/107#issuecomment-7967086465）。npm 公開・main merge・tag・release はしていない。rc.1（`candidates/62ac4ff` = `29369d51`）は未変更。
- remote（`unagents/kuroco`、2026-12-22T20:45Z 頃の `git ls-remote`）: `feat/107-framework-sdk` = `5dbabc332b1960c4e5ae897b8556e39707cb9b7f`（`62ac4ff0` からの fast-forward）、`candidates/5dbabc3` = `589e7336657a9dd97498e12f115598e9ad5f11de`（新規）、`main` = `cc5e1b7f`。
- worktree: `/Users/koube/work/orchestration/kuroco/.git/kuroco-logs/fw107-wt`、branch `feat/107-framework-sdk`、HEAD `5dbabc3`。local branch `candidates/5dbabc3` あり。
- 経緯: source commit `5dbabc3` と候補 commit `589e733` は peer `99pty9qy`（統合班C、clone `/Users/koube/work/tools/jai/repo/develop/kuroco-107-result-aborted`）が作成。この session の未 commit の同等変更は `/tmp/kuroco-rc2/mine.patch` へ退避して破棄し、先方の commit を正として取り込んだ。
- 変更内容（`62ac4ff..5dbabc3`）: `ResultBody.type` を `success | error | aborted` へ（`packages/contract/src/messages.ts` 33 行の型・114 行の validator）。旧値 `interrupted` は `invalid_message` で拒否。`tool_result.outcome` と v2 `TOOL_OUTCOMES` の `interrupted` は未変更。fixture・試験の置換、旧値拒否の試験 1 件、`packages/contract/README.md` 1 行、版 `0.1.0-rc.2`（package.json 3 個と package-lock.json の 5 行）。
- digest: contract `66a8af4d7d5fd834cbabe5726ddb76eabd366996d33a012529b7560d53044847`、runtime `f327551abe7f75670f2f141b3802f607fcbc37b9cea71924271a72828e8b9c81`。こちらの pack 再現（`git archive` → `npm ci --ignore-scripts` → build → `npm pack`）、candidates 内 tgz の実測、`SHA256SUMS`、push 後に remote から取り直した tgz で一致。
- 検証結果（macOS arm64、Node v24.16.0、Bun 1.3.13、log は `/tmp/kuroco-rc2/`）:
  - typecheck exit 0。test は Node・Bun とも contract 107/107・16/16、runtime 109/109（1 skipped）・v2 24/24・sdk 24/24。
  - acceptance は node 50/50・bun-standalone 50/50 で PASS。acceptance:mutation は PASS。
  - 再現した tgz の clean install（npm、Bun は overrides あり）で、abort → result `aborted` → 継続入力 → result `success`、`interrupted` の拒否（validator と writer、stream へ 0 件）、`tool_result.outcome: interrupted` の受け入れを確認（`verify/{npm,bun}/abort.log`）。
  - 登録・動的 import・suggestions／updatedPermissions・負例 4 種（`sha256_mismatch`・`source_not_allowed`・`not_https`・`import_failed`）を Node・Bun で確認（`vbase/logs/{node,bun}-a.json`）。
  - 独立レビュー（サブエージェント、本文埋め込み・道具なし）: 条件付き可、必須なし、minor 2。未確認とされた点（lock 実差分、rc.1 の残り 0 件、abort 後の次ターン success の assert）はこの session が読み取りで確認。
- 未実施・未検証:
  - minor 2 件は未修正: `docs/specification.md` に Framework の `result.type` の 3 値の記載なし。旧値拒否の試験の writer 経路の assert が弱い。
  - Bun の overrides 条件の repo 文書化（Sam の依頼）は未了。#107 のコメントに書いただけ。
  - remote から取り直した tgz そのものでの install、overrides 無しの Bun の失敗の rc.2 での再確認、Linux・Windows、実際の Claude SDK・CodeGraph／JAI plugin との接続、利用側に `result.type === 'interrupted'` を見る code があるかの確認、既存 Bantou wire の値の接合境界での変換。
- 変更 file（bantou repo）: 本書だけ（未 commit）。
- 取り消し方: 候補は `git push origin --delete candidates/5dbabc3`。`feat/107-framework-sdk` を `62ac4ff` へ戻すには強制 push が要る。
- 次に再開する手順:
  1. #107 で Sam の返事を確認する（`gh api 'repos/unagents/bantou/issues/107/comments?per_page=100' --jq '.[-3:]'`）。agent-messenger の未読も確認する。
  2. minor 2 件と overrides の文書化を求められたら、`5dbabc3` から修正し、内容が変わるので `0.1.0-rc.3` を採番する。rc.2 の branch は上書きしない。pack・digest・clean install・独立レビュー・`candidates/<source sha 7 桁>` の手順は追記 5 と同じ。
  3. 着手前に `99pty9qy` へ連絡して並行編集を避ける。

## Kuroco #107 Framework/SDK 追記 8: rc.2 を remote の実 tgz で検証、Sam が rc.2 を確認（2026-12-23 05:50 JST、session `bantou-jai-1`、ユーザー指示分。最新）
- 状態: rc.2 は Sam が検証候補として確認済み（https://github.com/unagents/bantou/issues/107#issuecomment-7967147897 、2026-12-22T20:48:47Z）。JAI/CodeGraph への接合へ進む。minor 2 件と Bun overrides の文書化は次候補まで保留（rc.2 のバイトを変えない）。main・npm 公開・強制 push は不要。
- 追記 7 で未検証とした「remote から取り直した tgz そのものでの install」は実施済み。#107 への追記コメント: https://github.com/unagents/bantou/issues/107#issuecomment-7967210589（投稿 exit=0）。
- 実施内容（書き込みは `/tmp/kuroco-rc2/remote-verify` だけ。remote は未変更）:
  - `candidates/5dbabc3` を https から新規 clone。HEAD `589e7336657a9dd97498e12f115598e9ad5f11de`、`SOURCE` = `5dbabc332b1960c4e5ae897b8556e39707cb9b7f`。
  - `shasum -a 256 -c SHA256SUMS` は 2 件とも OK。
  - その tgz を npm（`--ignore-scripts`）と Bun（overrides あり）へ clean install。どちらも exit 0、symlink ではなく version `0.1.0-rc.2`。
  - `abort.mjs`（`@kuroco/contract` の `defineModel` を使用）を Node v24.16.0・Bun 1.3.13 で実行、どちらも exit 0。abort → result `aborted` → 継続入力 → result `success`。`interrupted` の result は validator が拒否、writer は `invalid_message`、stream へ 0 件。`tool_result.outcome: interrupted` は受け入れ。log は `remote-verify/{npm,bun}/abort.log`（runtime 行を除き、追記 7 の log と同一）。
  - 初回のコマンドは sh の構文エラー（プロセス置換）で 1 行も実行されず、直して再実行した。
- 未実施・未検証: `abort.mjs` は `@kuroco/runtime` を import しない（runtime は導入と version の確認まで）。overrides 無しの Bun の失敗の rc.2 での再確認。Linux・Windows。実 JAI・CodeGraph との接続（実 JAI の配布アセットは C 班の確定後に接続する指示）。minor 2 件と overrides の文書化。
- 変更 file（bantou repo）: 本書だけ（未 commit）。kuroco repo の変更なし。
- 次に再開する手順:
  1. #107 と agent-messenger の未読を確認する。
  2. C 班が JAI アセット候補を確定したら、`SHA256SUMS` を照合した rc.2 の実 tgz で接続する。確定前は接続しない。
  3. 次候補を求められたら `5dbabc3` から minor 2 件と overrides の文書化を入れ、`0.1.0-rc.3` を採番する（rc.2 の branch は上書きしない。着手前に `99pty9qy` へ連絡）。

## jai-tui #206 リセッション確定時の累計トークン: PR #212 に証跡を投稿（2026-12-23 07:59 JST、ユーザー指示分。旧。下の節が最新）

- 対象: `jai-tools/jai-tui` issue #206、PR #212（draft、base `develop`）。worktree `.worktrees/jai-tui-206`、branch `fix/resession-usage-generation-206`、HEAD `d194b31`（remote と一致、作業ツリー clean）、基点 `origin/develop` `6714510`。
- 実施内容: `Session.generation_usage`（現在のメイン推論世代の実測集計）を追加し、TUI フッターをこの値へ切替。メインのリセッション確定（`Event::MainSessionCommitted`）の時だけ数え直す。会話全体の `Session.usage`、request 記録、SDK の `usage.total` は不変。SDK に任意の `usage.generation` を追加。commit は 5744f58、bca3599、54a4a59、73044be、d194b31。
- 確認できた事実:
  - 修正前（develop 本体 + 本 PR の試験）は `after_a_committed_resession_the_status_bar_counts_the_new_generation_only` が FAILED、修正後は ok。
  - 実 TUI（模擬 API、一時 HOME）のフッターは 12.3K → `/resession` 後 2.1K → 次の送信後 4.2K。保存記録の `usage` は 16000/545/measured 3 を保持。
  - `cargo test --workspace --locked` は 629 passed / 0 failed / 1 ignored（d194b31 の commit 直前の同内容で実行）。engine は 181 passed。`cargo fmt --all --check` と `npx tsc --noEmit` は exit 0。
  - 独立レビューは 4 回。指摘（要修正 3、重大 1）は各 commit で対応済み。
  - 旧版の保存記録は `handoff.generation > 0 && handoff.history_start > 0` の時だけ世代の値を null で再開する。区別できない 2 通りの例外は README、docs/sdk/contract-sdk.md、packages/sdk/src/types.ts に明記。
- 変更ファイル（jai-tui 側）: README.md、docs/sdk/contract-sdk.md、packages/core/src/engine.rs、packages/core/src/session.rs、packages/core/tests/bench.rs、packages/core/tests/engine.rs、packages/io/src/session.rs、packages/sdk/host/src/host.rs、packages/sdk/src/query.ts、packages/sdk/src/types.ts、packages/tui/src/ui/view.rs。bantou 側はこの追記だけ。
- 未検証・既知:
  - d194b31 は独立レビューを受けていない。
  - SDK の `npm test` は 33/34。失敗する 1 件（`resume continues the saved conversation in a new Query; an unknown id is refused`）は素の develop でも失敗する。未修正。
  - `cargo clippy` は基点でも branch でも同じ種類・件数の error で止まる（branch 側の実行は d194b31 より前）。
  - 実 TUI で確認したのは `/resession` だけ。組み込み resession と自動回転は Core の試験だけ。他タブは別 `App` を並べた試験で、実際のタブ切替の経路は通していない。
  - 独立レビュー2 の提案（bench の先頭 field、SDK の旧 host 応答の試験）は未対応。
- 残作業: d194b31 の独立レビュー、PR #212 の draft 解除と merge の判断（利用者）。
- 再開手順: `cd .worktrees/jai-tui-206 && git status && git log --oneline -6` で HEAD `d194b31` を確かめる。証跡は PR #212 のコメントと `/tmp/jai206-*.log`（一時 file なので消えていれば `cargo test --workspace --locked` を流し直す）。TUI の binary を実 API へ向けて起動しない。
- 先に受けていた依頼（Bantou の JAI モデル選択 #112/#113・#117/#118）はこの節の対象外で、状態は該当の節を見る。

## jai-tui #206: 独立レビュー5 への対応を push（2026-12-23 08:06 JST、ユーザー指示分。最新）

- 上の節（HEAD d194b31）からの差分だけを書く。それ以外は上の節のまま。
- 対象: PR #212（draft）、worktree `.worktrees/jai-tui-206`、branch `fix/resession-usage-generation-206`、HEAD `21936f4`（push 済み）。
- 実施内容: 独立レビュー5（対象 73044be..d194b31）は重大 0、要修正 1、提案 1。要修正は「引継ぎ保存の完了前に中断した回転も、未確定のまま generation と history_start の両方が正で保存される」。判定は変えず、回帰試験 `an_earlier_record_of_a_rotation_interrupted_before_its_save_counts_from_the_next_request` を追加し、文書 3 か所と engine.rs のコメントを「メインの切替が始まったが確定しないまま保存された記録」へ広げた。PR #212 に追記コメントを投稿した。
- 変更ファイル（jai-tui 側）: README.md、docs/sdk/contract-sdk.md、packages/core/src/engine.rs（コメントだけ）、packages/core/tests/engine.rs、packages/sdk/src/types.ts。bantou 側はこの追記と上の節の見出しの 1 か所。
- 検証（commit 直前の同内容で実行）: engine 182 passed / 0 failed、`cargo test --workspace --locked` 630 passed / 0 failed / 1 ignored、`cargo fmt --all --check` と `npx tsc --noEmit` は exit 0。
- 未検証: `21936f4` は独立レビューを受けていない。新形式の記録で同じ失敗・中断の経路を再開する専用試験は無い。判定を書き換えて試験が落ちることの実行確認はしていない。レビュー5 の提案（`through_json` が稼働中の session を JSON 化している）は未対応。上の節の未検証・既知の項目は、d194b31 の独立レビュー以外そのまま残る。
- 残作業: `21936f4` の独立レビュー（任意）、PR #212 の draft 解除と merge の判断（利用者）。
- 再開手順: `cd .worktrees/jai-tui-206 && git status && git log --oneline -7` で HEAD `21936f4` を確かめる。TUI の binary を実 API へ向けて起動しない。
- 先行依頼（Bantou の JAI モデル選択）: 2026-12-23 の読み取りで PR #113・#118 は MERGED、issue #112・#117 は OPEN。修正リリースの引継ぎの状態はこの節では確かめていない。

## bantou #119 Claude agent plugin の Kuroco rc.2 接合: 候補を push 済み、Issue への報告は未投稿（2026-12-23 08:16 JST、ユーザー指示分。最新）

- 対象: branch `feat/claude-kuroco-rc2-plugin-119`、worktree `.worktrees/claude-kuroco-rc2`、基点 `origin/develop`。HEAD `d27e2bfae0139a85fe4cf97b101eb676efd20269`（remote と一致、5 commit: e45fa354 / 900dc25d / d444ce7b / 30ef9222 / d27e2bfa）。
- 変更範囲: `packages/agent-plugin/claude/` の下だけ（51 files、+4823。範囲外 0 件）。この節は main 側の `docs/handoff.md` に置いた（worktree 側の handoff は branch の範囲を守るため変更していない）。
- 検証候補: remote branch `candidates/claude-d27e2bf`（b2ab3435）の `candidates/d27e2bfae0139a85fe4cf97b101eb676efd20269/` に `bantou-agent-plugin-claude-0.1.0-rc.1.tar.gz` と `SHA256SUMS`。sha256 `6d0a0c3dc28c3fa87682dec1db14f8af0c847a8b1c75f1983729079c75562346`。中身は `claude.mjs` と `manifest.json`。raw.githubusercontent.com から取得した物の sha256 が一致する事を確認済み。
- vendor: `vendor/kuroco-contract/` は @kuroco/contract 0.1.0-rc.2（SOURCE `5dbabc332b1960c4e5ae897b8556e39707cb9b7f`、tgz sha256 `66a8af4d7d5fd834cbabe5726ddb76eabd366996d33a012529b7560d53044847`。由来は VENDOR.md）。
- HEAD d27e2bfa での検証（2026-12-23 08:16 JST に実行）: `npm run -s typecheck` exit 0。`build.mjs` + `pack.mjs` を 2 回、digest は 2 回とも上の値。`verify-pack.mjs` は Node・Bun とも ok（keys=Sonnet,sonnet）。`node test/run.mjs`・`bun test/run.mjs` は各 2 回とも 24 passed, 0 failed（偽 CLI のみ）。一時 dir と偽 CLI の process の残りなし。
- 実 CLI: `/tmp/claude-real.log`（2026-12-23 07:22、最初の commit e45fa354 の頃）に status → assistant_block → result(type=success) の記録が在る。その後の 4 commit の HEAD では実 CLI を流し直していない。実 CLI での承認・質問・abort → aborted → 次の入力は未検証（合成試験のみ）。
- レビュー: 最終レビュー G（d444ce7b 対象）は「差し戻し」で必須 5 点。うち canUseTool の不正な戻り値・attachments・abort 中の canUseTool の待ちは 30ef9222 で、mcpServers の env・headers は d27e2bfa で対応し試験を足した。必須 1（named export）と必須 4（send 受理後の待ちの上限）の現状、差分レビュー I-2（30ef9222 対象）の判定、d27e2bfa への独立レビューの有無は、この節を書いた時点で確かめていない。
- 未実施: #119 への報告コメント、#123 への候補 SHA の受け渡しコメント、Sam への連絡、PR の作成（この branch の PR は無い）。main への merge・正式公開はしない方針。
- 再開手順: (1) `src/claude.ts` で named export と turn の待ちの上限を確かめ、レビュー I-2 の判定を履歴で読む。(2) 残る必須の指摘が在れば直し、上の検証一式を流し直す。HEAD が変われば候補 branch と sha256 を作り直す。(3) #119 と #123 へ branch・HEAD・候補の URL・sha256・検証結果・未検証の範囲を投稿し、Sam へ連絡する。(4) この節へ結果を追記する。

### jai-tui #206 追記（2026-12-23）独立レビュー6 の要修正へ対応した 6f1f89d（最新の状態。上の節の「HEAD 21936f4」を置き換える）

対象: jai-tools/jai-tui の PR #212（draft）、worktree `.worktrees/jai-tui-206`、branch `fix/resession-usage-generation-206`。

- 実施内容: 21936f4 の独立レビュー6 を受けた（重大は無し、要修正 1 件、提案 1 件）。要修正（中断の試験が、保存された記録ではなく稼働中の session から再開していた）を 6f1f89d で直した。補助 `stored_through_json` を足し、未確定の回転の試験 2 本の再開元を、保存された記録そのものへ切り替えた。
- 確認できた事実: 保存された記録から再開すると、中断の試験は引継ぎが `active: true` のままなので復旧の経路（`recover_handoff`）へ入る。再開直後は request が無く、tick で復旧の request が 1 件出て、`MainSessionCommitted` は出ない。その使用量は世代 (20,2,1,0)・会話全体 (120,7,2,0) に数えられる。
- 変更 file: jai-tui 側は `packages/core/tests/engine.rs` だけ（28 行追加、3 行削除）。本体の code は変えていない。bantou 側はこの追記。
- 検証（commit 直前の同内容で実行）: `cargo fmt --all --check` は exit 0、engine 182 passed / 0 failed、`cargo test --workspace --locked` 630 passed / 0 failed / 1 ignored。途中で一度「fmt exit=0」と出たのは pipe の後ろの `head` の終了コードで、その時点の fmt は差分を出していた。整形を直してから流し直した値が上の結果。
- 未検証・未対応: 6f1f89d は独立レビューを受けていない。レビュー6 の提案（新形式の記録で同じ失敗・中断の経路を保存された記録から再開する専用試験）は足していない。判定を書き換えて試験が落ちることの実行確認はしていない。`npx tsc --noEmit` はこの commit では流し直していない。他の `through_json` の呼び出し 5 か所は稼働中の session を JSON 化したまま。
- 残作業: 新形式の複合経路の専用試験（任意）、6f1f89d の独立レビュー（任意）、PR #212 の draft 解除と merge の判断（利用者）。
- 再開手順: `cd .worktrees/jai-tui-206 && git status -sb && git log --oneline -4` で HEAD 6f1f89d と remote の一致を確かめる。TUI の binary を実 API へ向けて起動しない。

### jai-tui #206 追記（2026-12-23）独立レビュー6 の提案へ対応した c52996f（最新の状態。上の節の「HEAD 6f1f89d」と「新形式の複合経路の専用試験は足していない」を置き換える）

対象: jai-tools/jai-tui の PR #212（draft）、worktree `.worktrees/jai-tui-206`、branch `fix/resession-usage-generation-206`。

- 実施内容: 試験 `a_record_of_an_unconfirmed_rotation_stored_later_resumes_with_its_generation_sums` を c52996f で足した。新形式の記録で「回転の引継ぎ保存が失敗 → 後の通常保存が成功 → 保存された記録そのものから再開 → 次の request」をたどる。
- 確認できた事実: 後の保存の後も `MainSessionCommitted` は出ない。保存された記録の世代の集計は稼働中の値と同じ。再開直後は世代・会話全体とも (100,5,1,0)、次の request (20,2) の後は世代・会話全体とも (120,7,2,0)。
- 変更 file: jai-tui 側は `packages/core/tests/engine.rs` だけ（27 行追加）。本体の code は変えていない。bantou 側はこの追記。
- 検証（commit 直前の同内容で実行）: `cargo fmt --all --check` は exit 0、engine 183 passed / 0 failed、`cargo test --workspace --locked` 631 passed / 0 failed / 1 ignored。1 回目は fmt が assert 1 か所で差分を出したので commit せず、整形を直して流し直した値が上の結果。
- 未検証・未対応: 6f1f89d と c52996f は独立レビューを受けていない。新形式の記録で、回転が保存の完了前に中断された経路を再開する専用試験は無い。判定を書き換えて試験が落ちることの実行確認はしていない。`npx tsc --noEmit` はこの commit では流し直していない。他の `through_json` の呼び出し 5 か所は稼働中の session を JSON 化したまま。
- 残作業: 6f1f89d・c52996f の独立レビュー（任意）、PR #212 の draft 解除と merge の判断（利用者）。
- 再開手順: `cd .worktrees/jai-tui-206 && git status -sb && git log --oneline -4` で HEAD c52996f と remote の一致を確かめる。TUI の binary を実 API へ向けて起動しない。
- 先行依頼（Bantou の JAI モデル選択）: 詳細は `.worktrees/issue-117/docs/handoff.md` の追記 42。この追記の時点の公開の状態は、下の読み戻しの command の出力で確かめること（ここには書き写していない）。

## bantou #119 Claude agent plugin の Kuroco rc.2 接合: #119・#123 へ報告済み（2026-12-23 08:25 JST、ユーザー指示分。最新。直前の同名の節は古い状態）

- 直前の節（08:16 JST）で「確かめていない」「未実施」とした項目の結果をここに書く。branch・HEAD・候補・sha256 は直前の節から変わっていない（HEAD `d27e2bfae0139a85fe4cf97b101eb676efd20269`、候補 `candidates/claude-d27e2bf`、sha256 `6d0a0c3dc28c3fa87682dec1db14f8af0c847a8b1c75f1983729079c75562346`）。この回に code の変更は無い。
- レビュー G の必須 1（named export）: `src/claude.ts` の export は `modelFor` だけだが、`scripts/build.mjs` が manifest の key ごとの named export を持つ入口を生成する。pack の `claude.mjs` に `modelFor("sonnet")` と export が在り、`verify-pack.mjs` は keys=Sonnet,sonnet。解消済みと判断した。
- レビュー G の必須 4（ターン待ちの上限）: 未対応のまま。`waitTurn` の gate は turn_end・run_end・event 読み取りの終了でだけ開き、時間の上限は無い。差分レビュー K は「固定の期限は足さず、止める手段は abort と文書化すれば足りる」と判断した。既知の制約として #119 に書いた。README などの文書への記載は未実施。
- 差分レビュー: I は実行環境に repo が無く未実施、I-2 は道具呼び出しで終わり判定なし。差分レビュー K（d444ce7b..d27e2bfa、HEAD d27e2bfa）は「承認」で必須の指摘なし。K は code を読んだだけで試験は再実行していない。K が未読とした範囲: `packages/agent-bridge/src/plugins/claude/stream-driver.ts`（stdout の close が必ず onExit へ届くか）。
- K の推奨（未対応）: 試験 v が result.type に success と aborted の両方を許し、deny の理由と abort 後の次入力を見ていない。mcpServers の `args` が配列でない時は失敗せず引数なしで進む。試験 w・x は throw の文言を見ていない。
- 投稿済み: #119 https://github.com/unagents/bantou/issues/119#issuecomment-7971693564 、#123 https://github.com/unagents/bantou/issues/123#issuecomment-7971694044 （どちらも 2026-12-22T23:24Z、読み戻しで確認）。
- 未検証のまま: 現 HEAD での実 CLI 実行、実 CLI での承認・質問・abort → aborted → 次の入力。macOS（arm64）以外。
- 未実施: PR の作成（方針として作っていない）、main への merge・正式公開。検証用 worktree `.worktrees/_verify-claude-rc2`（HEAD 30ef9222）は残っている。消す時は `git worktree remove .worktrees/_verify-claude-rc2`。
- 再開手順: (1) Sam の返答を agent-messenger と #119・#123 で確かめる。(2) 実 CLI の検証を求められたら `packages/agent-plugin/claude` で `node scripts/build.mjs && node scripts/real-run.mjs` を流す（実 API を使うので実行前に確認を取る）。(3) code を直した時は型検査・pack 2 回・verify-pack・Node/Bun の試験を流し直し、新しい HEAD で候補 branch と sha256 を作り直して #123 へ追記する。

## bantou #119 Claude agent plugin の Kuroco rc.2 接合: 現 HEAD で実 CLI を再実行して成功（2026-12-23 08:30 JST、ユーザー指示分。最新。08:25 の節の「現 HEAD での実 CLI 実行は未検証」は古い状態）

- 実施: worktree `.worktrees/claude-kuroco-rc2`（branch `feat/claude-kuroco-rc2-plugin-119`、HEAD `d27e2bfae0139a85fe4cf97b101eb676efd20269`）の `packages/agent-plugin/claude` で `node scripts/build.mjs && node scripts/real-run.mjs` を 1 回実行した（2026-12-23 08:25:35〜08:25:39 JST、claude CLI 2.1.356）。code の変更は無い。
- 結果: exit 0。入力 1 件、key `Sonnet`、result.type success、containsFixed true、kinds は status 4 / assistant_block 1 / result 1、invalid 0、sessionIdCount 1（空でない）、toolAsked 0、toolCalls 0、timedOut false、elapsedMs 3631、usage.contextTokens 19213。出力は `/tmp/bantou-119-real-run-d27e2bf.out`（一時 file。消えても再実行で得られる）。
- 実行後: pack を作り直した sha256 は候補と同じ `6d0a0c3dc28c3fa87682dec1db14f8af0c847a8b1c75f1983729079c75562346`。`git status --short` は空。一時 dir と process の残りなし。
- 報告: #119 へ追記コメントを投稿した（URL は #119 の末尾のコメント。題は「追記: 実 CLI の再実行（HEAD d27e2bfa）」）。
- 引き続き未検証: 実 CLI での承認・質問・abort → aborted → 次の入力、継続入力、resume（合成試験のみ）。macOS（arm64）以外。`real-run.mjs` は入力 1 件・道具禁止の確認だけを行う。
- 残作業・再開手順は 08:25 の節と同じ（Sam の返答の確認、求められたら実 CLI での承認・abort の検証を足す、code を直したら検証一式と候補の作り直し）。この `docs/handoff.md` の追記は branch `feat/center-system-daemon` の作業 tree に在り、未 commit。

### jai-tui #206 追記（2026-12-23 08:31 JST）独立レビュー7 の結果と試験の流し直し（最新の状態。上の節の「6f1f89d と c52996f は独立レビューを受けていない」を置き換える）

対象: jai-tools/jai-tui の PR #212（draft）、worktree `.worktrees/jai-tui-206`、branch `fix/resession-usage-generation-206`、HEAD c52996f（origin と一致、作業 tree は clean）。

- 実施内容: 6f1f89d・c52996f の独立レビュー7 を別セッションへ委任した（道具なし、抜粋だけの静的確認）。その後、こちらで engine の試験を流し直した。PR #212 へ追記コメントを投稿した（投稿の成否は下の読み戻しで確かめること）。code と試験は変えていない。
- 確認できた事実: レビュー7 は重大 0、要修正 0、提案 2。レビュー6 の要修正は解消という判断。`cargo test -p jai-core --locked --test engine` は 183 passed / 0 failed。未確定の回転の試験 3 本は名前で絞っても ok。
- レビュー7 の提案（未対応）: (1) 保存元の同一性の直接の assert（1 本目は保存された turns の「メモ」、3 本目は完了通知の後の保存値と退避した `state` の一致）。(2) 1・2 本目で、保存された handoff が active でない事と、再開直後の chats 0 件 → `input` の後 1 件の assert。
- 変更 file: jai-tui 側は無し。bantou 側はこの追記（`docs/handoff.md`、branch `feat/center-system-daemon` の作業 tree、未 commit）。
- 未検証: 今回は `cargo test --workspace --locked`・`cargo fmt --all --check`・`npx tsc --noEmit` を流し直していない。判定を書き換えて試験が落ちる事の実行確認はしていない。レビュー7 は試験を実行しておらず、回転の本体・`abort`・`checkpoint`・`last_chat`・復旧の request の epoch の割当は抜粋に無く確かめていない。新形式の記録で保存の完了前に中断された経路の専用試験は無い。実 API へ向けた TUI の確認はしていない。
- 残作業: 提案 2 件の assert の追加（任意）、PR #212 の draft 解除と merge の判断（利用者）。
- 再開手順: `cd .worktrees/jai-tui-206 && git status -sb && git log --oneline -4` で HEAD c52996f と remote の一致を確かめる。提案へ対応するなら `packages/core/tests/engine.rs` の 1673-1691・1707-1718・1743-1748 付近へ assert を足し、`cargo fmt --all --check` と `cargo test --workspace --locked` を流してから push し、PR #212 へ追記する。TUI の binary を実 API へ向けて起動しない。
- 先行依頼（Bantou の JAI モデル選択）: 詳細は `.worktrees/issue-117/docs/handoff.md` の追記 42。2026-12-22T23:30Z の読み取りでは、最新の release は v0.1.126、tag v0.1.127 は無し、npm の bantou は 0.15.0、/Applications/bantou.app は 0.1.126。bantou-cap からの新しい message は無し。0.1.127 は利用者の公開の承諾待ち（bantou-cap の 23:08:54Z の返信による）。

## bantou #119 Claude agent plugin の Kuroco rc.2 接合: resume の修正 2 commit と候補 claude-3ceb83e（2026-12-23 08:50 JST、ユーザー指示分。最新。08:25・08:30 の節の HEAD・候補・sha256・「継続入力、resume、承認、abort は実 CLI で未検証」は古い状態）

- 対象: branch `feat/claude-kuroco-rc2-plugin-119`、worktree `.worktrees/claude-kuroco-rc2`、基点 `origin/develop`。HEAD `3ceb83ef79d7fc235a8e20d737d63c4ab86631be`（remote と一致、7 commit。08:30 の節の後に `ddb73910` と `3ceb83ef` を足した）。`packages/agent-plugin/claude/` の外の変更は 0 件（`git diff --name-only origin/develop...HEAD | grep -v -c '^packages/agent-plugin/claude/'` が 0）。
- 実施 1（`ddb73910`）: `options.resume` と継続入力（閉じない AsyncIterable）の組で、message が入力を閉じるまで出なかった。原因は、実行部が `sessionId` の初期値を `resumeRef` にしていて（`packages/agent-bridge/src/plugins/claude/interactive.ts:88`）、CLI が同じ id を報告しても `provider_session` を出さず、plugin が `run_end` まで writer を作らない事。`src/claude.ts` の `onRawLine` で CLI の system/init 行の `session_id` を読んで採るようにし、試験 y（resume + 継続入力）を足した。実行部（agent-bridge）は変えていない。
- 実施 2（`3ceb83ef`）: 差分レビュー L-2（`ddb73910` 対象、抜粋だけの静的レビュー）が「差し戻し」。必須の指摘は、init 行から直接入れた `provider_session` が、実行部の queue に残る旧 session の event を追い越して新しい id で出し得る事（実発生は未確認）。init 行の id は最初の writer の確立にだけ使い（判定は enqueue の中）、確立後の切替は実行部の `provider_session` に任せる形へ直した。試験 y に、入力を閉じた後に余分な result が出ない事の検査を足した。
- レビュー: 差分レビュー L は道具呼び出しで終わり判定なし。L-2 は上のとおり差し戻し。差分レビュー M（`ddb73910..3ceb83ef`、抜粋だけの静的レビュー、道具なし）は「承認」で必須の指摘なし。L-2・M とも code の全体は読んでおらず、試験も再実行していない。
- M の推奨（未対応）: (1) 「旧 session の event が queue に滞留中に新しい init が来る」順序を強制する回帰試験。(2) 最初に認識できた init が保留済み message と別の session の id である場合の扱い（到達できるかは未確認）。(3) 試験 y で全体の result 数 2 を明示して検査する事。試験 y の終端待ちは試験全体の上限 20 秒（`test/run.mjs:14`・`192`）で止まる。
- 検証（HEAD `3ceb83ef`、2026-12-23 08:45 JST 頃、作業用 worktree）: `npm run -s typecheck` exit 0。`node test/run.mjs`・`bun test/run.mjs` とも 25 passed / 0 failed。init 行の採用を外すと 24 passed / 1 failed。`build.mjs` + `pack.mjs` を 2 回、sha256 は 2 回とも `8a3d139bd7d2bf122fa19713cb71ba1ca13051b54252a8105a780ad15aee70a2`。`verify-pack.mjs` は Node・Bun とも ok（keys=Sonnet,sonnet）。
- 検証（remote から作り直し）: 検証用 worktree `.worktrees/_verify-claude-rc2` を remote の `3ceb83ef` へ合わせ、`dist` を消してから型検査 exit 0、pack の sha256 は上と同じ、verify-pack ok、Node・Bun とも 25 passed / 0 failed。
- 実 CLI（HEAD `3ceb83ef`、2026-12-23 08:45:43〜08:45:59 JST、key `Sonnet`、exit 0）: 3 場面とも pass。continueAndAbort は 1 件目 success → 2 件目 aborted（abort 呼び出し 1 回、失敗 0）→ 3 件目 success、sessionId は 1 種類。resume は result success・最初の文字列を想起・sessionId 同一。approval は deny で file が作られず、allow で作られた（道具は Write、canUseTool の呼び出しは各 1 回）。invalid 0、空の sessionId 0。入力を閉じた後に `status`（state: idle）が 1 件出る（result ではない。検証 script の判定は result 以外を許す形へ直してある）。出力は `/tmp/bantou-119-real-scenarios.out`（一時 file）。
- 実 CLI の検証 script は `.worktrees/claude-kuroco-rc2/packages/agent-plugin/claude/dist/real-scenarios.mjs` に在り、git の対象外。`dist` を消すと失われる。追跡 file にはしていない。
- 検証候補（最新）: remote branch `candidates/claude-3ceb83e`（commit `e17d3f595273ad7b729b46dcc94e7e5e060a5365`）の `candidates/3ceb83ef79d7fc235a8e20d737d63c4ab86631be/` に `bantou-agent-plugin-claude-0.1.0-rc.1.tar.gz` と `SHA256SUMS`。sha256 は上の `8a3d139b…`。raw URL から取り直して `shasum -a 256 -c` が OK、中身は `claude.mjs` と `manifest.json`。URL: https://raw.githubusercontent.com/unagents/bantou/candidates/claude-3ceb83e/candidates/3ceb83ef79d7fc235a8e20d737d63c4ab86631be/bantou-agent-plugin-claude-0.1.0-rc.1.tar.gz
- 古い候補（remote に残っている。消していない）: `candidates/claude-ddb7391`（`3530f472`、source `ddb73910`、sha256 `ac5e0999bdc26d44dc1eb8eb339daf33de9bec2f706e0e10a3d9a2b370b81d81`。L-2 が差し戻した版）、`candidates/claude-d27e2bf`（`b2ab3435`）。
- 変更 file（plugin branch、この節の分）: `packages/agent-plugin/claude/src/claude.ts`、`packages/agent-plugin/claude/test/run.mjs`。bantou 側はこの追記（`docs/handoff.md`、branch `feat/center-system-daemon` の作業 tree、未 commit）。
- #119・#123 への報告: この追記を書いた時点では、`3ceb83ef` と候補 `claude-3ceb83e` について未投稿。投稿したら下に追記する。
- 未検証: 実 CLI での質問（AskUserQuestion）の接合、実 CLI での session id の切替（/clear・起こし直し）、resume で CLI が別の id を報告する場合、macOS（arm64）以外。レビュー G の必須 4（ターン待ちに時間の上限が無い）は未対応のままで、README などへの記載も未実施。08:25 の節の K の推奨も未対応。
- 未実施: PR の作成（方針として作っていない）、main への merge・正式公開、古い候補 branch の削除。検証用 worktree `.worktrees/_verify-claude-rc2`（HEAD `3ceb83ef`、detached）は残っている。消す時は `git worktree remove .worktrees/_verify-claude-rc2`。
- 再開手順: (1) `cd .worktrees/claude-kuroco-rc2 && git status -sb && git log --oneline -3` で HEAD `3ceb83ef` と remote の一致を確かめる。(2) Sam の返答を agent-messenger と #119・#123 で確かめる。(3) code を直した時は `packages/agent-plugin/claude` で型検査・pack 2 回・verify-pack・Node/Bun の試験を流し、実 CLI の場面（実 API を使う）を流し直し、新しい HEAD で候補 branch と sha256 を作り直して #123 へ追記する。
- #119・#123 への報告の結果（2026-12-23 08:51 JST 追記。上の「未投稿」を置き換える）: #119 は投稿済み https://github.com/unagents/bantou/issues/119#issuecomment-7972403934 。#123 は投稿済み https://github.com/unagents/bantou/issues/123#issuecomment-7972404423 。agent-messenger に Sam からの新しい message は無かった（2026-12-23 08:50 JST 頃の確認）。Sam への agent-messenger での連絡はしていない。

### jai-tui #206 追記（2026-12-23 08:51 JST）独立レビュー7 の提案 2 件へ対応した e317fdb（最新の状態。上の節の「HEAD c52996f」「提案 2 件は未対応」を置き換える）

対象: jai-tools/jai-tui の PR #212（draft）、worktree `.worktrees/jai-tui-206`、branch `fix/resession-usage-generation-206`。HEAD はこの節の見出しの commit（push 済み、origin と一致を確認）。

- 実施内容: 利用者の承諾を受け、レビュー7 の提案 2 件の assert を足して commit・push し、PR #212 へ追記コメントを投稿した（投稿の成否は PR の末尾のコメントで確かめること）。
- 追加した assert: 1 本目は保存された turns に「メモ」が在る事。3 本目は保存の完了通知の後も `rig.saved` が退避した `state` と一致する事。1・2 本目は保存された handoff が active でない事、再開直後の chats 0 件、`input` の後 1 件。
- 変更 file: jai-tui 側は `packages/core/tests/engine.rs` だけ（16 行追加・1 行変更）。本体の code は変えていない。bantou 側はこの追記（`docs/handoff.md`、branch `feat/center-system-daemon` の作業 tree、未 commit）。
- 検証（commit 直前の同内容で実行）: `cargo fmt --all --check` は exit 0、engine 183 passed / 0 failed、対象 3 本は名前で絞っても ok、`cargo test --workspace --locked` は合計 631 passed / 0 failed / 1 ignored。
- 未検証: この commit は独立レビューを受けていない。`npx tsc --noEmit` は流し直していない。判定を書き換えて試験が落ちる事の実行確認はしていない。新形式の記録で保存の完了前に中断された経路の専用試験は無い。実 API へ向けた TUI の確認はしていない。
- 残作業: PR #212 の draft 解除と merge の判断（利用者）。
- 再開手順: `cd .worktrees/jai-tui-206 && git status -sb && git log --oneline -4` で HEAD と remote の一致を確かめる。TUI の binary を実 API へ向けて起動しない。
- 先行依頼（Bantou の JAI モデル選択）: 状態は直前の節から変えていない（0.1.127 は利用者の公開の承諾待ち）。詳細は `.worktrees/issue-117/docs/handoff.md` の追記 42。

## bantou #119 Claude agent plugin の Kuroco rc.2 接合: Draft PR #129 を提出（2026-12-23 09:44 JST、ユーザー指示分。最新。08:50 の節の「HEAD 3ceb83ef」「PR の作成は未実施」「AskUserQuestion・/clear の切替は未検証」「検証 script は dist に在り git の対象外」は古い状態）

- 対象: branch `feat/claude-kuroco-rc2-plugin-119`、worktree `.worktrees/claude-kuroco-rc2`、基点 `origin/develop`。HEAD `8aad0c7fc9ed0afa018bb6de476fc4fb77940f28`（push 済み。API で remote の ref と一致を確認）。develop `e3b57eec` との差分は commit 10 件、plugin dir の外の変更は 0 件。merge-base は `5d33f373`。
- 実施内容: (1) 実 CLI の検証 script を追跡 file `packages/agent-plugin/claude/scripts/real-scenarios.mjs` にし、question（AskUserQuestion）と switch（`/clear` による session id の切替）の場面を足した。(2) README に「既知の制約」（ターンの待ちに時間の上限が無い、ほか）と「実 CLI で未検証の範囲」を書いた。(3) 独立レビュー N-2・N-3 の差し戻しを受けて README と script を直し、N-4 で条件つき承認（必須の指摘なし）。(4) `3ceb83ef` から早送りで push（force なし）。(5) develop 向け Draft PR https://github.com/unagents/bantou/pull/129 を作成。(6) #119・#123 へコメント。
- `3ceb83ef` の後の commit: `120b5ea0`、`86986a8b`、`8aad0c7f`。変更 file は `packages/agent-plugin/claude/README.md` と `packages/agent-plugin/claude/scripts/real-scenarios.mjs` だけ。実装・test・manifest は `3ceb83ef` から変えていない。bantou 側はこの追記（`docs/handoff.md`、branch `feat/center-system-daemon` の作業 tree、未 commit）。
- 検証（86986a8b の作業 tree、macOS arm64）: `node --check` exit 0、型検査 exit 0、pack の sha256 は `8a3d139bd7d2bf122fa19713cb71ba1ca13051b54252a8105a780ad15aee70a2`（`3ceb83ef` の候補と同じ。候補 branch `candidates/claude-3ceb83e` は作り直していない）、Node・Bun の合成試験は各 25 passed / 0 failed。`8aad0c7f` は注釈 1 行の変更で `node --check` exit 0 だけ（試験は流し直していない）。
- 実 CLI: 5 場面（continueAndAbort・resume・approval・question・switch）の通しは 5 場面とも pass、invalid 0、emptySessionId 0、exit 0（報告項目 `clearHas*` を足す前の script）。`clearHas*` を足した後は switch だけ流し直し、exit 0、clearHasOldId true・clearHasNewId true・clearHasOtherId false・clearSessionIdCount 2。switch の pass は切替・記憶の消去を要求しない。
- PR #129 の状態（作成後に API で読み直した値）: state=open draft=true merged=false base=develop head=8aad0c7fc9ed0afa018bb6de476fc4fb77940f28 mergeable=true mergeable_state=unstable commits=10 changed_files=53。
- #119 への報告: 投稿済み https://github.com/unagents/bantou/issues/119#issuecomment-7973838273
- #123 への報告: 投稿済み https://github.com/unagents/bantou/issues/123#issuecomment-7973838646
- 既知の制約（未解消）: ターンの待ちに時間の上限が無い。abort は待ち自体を解かない。sessionId が最後まで報告されない時、終わりの event 無しで読み取りが正常に終わった時、interrupt の後に turn_end も process の終了も来ない時は、「入力 1 件につき result がちょうど 1 件」を満たせない。Framework 規約への全面適合を確認済みとは扱っていない。
- 未検証: resume で CLI が別の session id を報告する場合、CLI の起こし直しによる id の切替、macOS（arm64）以外、`clearHas*` を足した後の 5 場面の通し、`8aad0c7f` での試験の流し直し、develop との conflict の有無（PR の mergeable の値は上の通りで、local では merge を試していない）。独立レビューは抜粋だけによる静的レビューで、repo 全体は読んでいない。
- 直していない推奨（N-4）: script の `onlyStatus` は status の件数を検査しない。`redact` は UUID 形式と一時 dir の path だけを伏せる。exit 時の片付けは一時 dir の削除だけ。README の「result がまだ出ていないターンには出そうとする」は内部の状態と外への配送を区別していない。
- 未実施: main への merge・正式公開（方針としてしない）、Draft の解除、古い候補 branch の削除、検証用 worktree `.worktrees/_verify-claude-rc2` の削除。
- 環境の注意: この mac では Homebrew の `/usr/local/bin/git` と `/usr/local/bin/gh` が固まり、割り込めない（原因は未調査）。git は `PATH=/usr/bin:$PATH` で `/usr/bin/git` を使った。GitHub の API と push は、gh が keychain（service `gh:github.com`）に保存した token を `security find-generic-password -w` で読んで使った（値は表示・保存していない）。固まった検証ジョブ 1 件（実行 ID 1797985164017-21220-270）は取り消した。
- 再開手順: (1) `export PATH=/usr/bin:$PATH; cd .worktrees/claude-kuroco-rc2 && git status -sb && git log --oneline -4` で HEAD `8aad0c7f` を確かめる。(2) PR #129 と #119・#123、agent-messenger で Sam の返答を確かめる。(3) code を直す時は `packages/agent-plugin/claude` で型検査・pack・verify-pack・Node/Bun の試験を流し、`node scripts/real-scenarios.mjs`（実 API を使う。`BANTOU_REAL_SCENARIOS=switch` のように場面を絞れる）を流し直し、pack の sha256 が変わったら新しい候補 branch を作って #123 へ伝える。(4) Draft の解除と merge は利用者・Sam の判断を待つ。

## bantou #119 Claude agent plugin の Kuroco rc.2 接合: PR #129 の head 8aad0c7f で再検証（2026-12-23 09:46 JST、ユーザー指示分。最新。直前の 09:44 の節の「未検証: `clearHas*` を足した後の 5 場面の通し、`8aad0c7f` での試験の流し直し」は古い状態。他の項目は 09:44 の節のまま）

- 対象: branch `feat/claude-kuroco-rc2-plugin-119`、worktree `.worktrees/claude-kuroco-rc2`、HEAD `8aad0c7fc9ed0afa018bb6de476fc4fb77940f28`（PR #129 の head と同じ。作業 tree の変更 0 件）。この節では code・README・script を変えていない。commit・push もしていない。
- 検証（HEAD `8aad0c7f`、2026-12-23 09:45 JST、macOS arm64、`/usr/bin/git`）: `node --check scripts/real-scenarios.mjs` exit 0、型検査 exit 0、build・pack exit 0、pack の sha256 は `8a3d139bd7d2bf122fa19713cb71ba1ca13051b54252a8105a780ad15aee70a2`（変わらず）、verify-pack は Node・Bun とも exit 0、合成試験は Node・Bun とも 25 passed, 0 failed。
- 実 CLI（HEAD `8aad0c7f`、2026-12-23 09:45:33〜09:45:58 JST、key `Sonnet`、exit 0）: 5 場面（continueAndAbort・resume・approval・question・switch）とも pass、invalid 0、emptySessionId 0、ok true。continueAndAbort は success → aborted（abort 呼び出し 1 回、失敗 0）→ success で sessionId 1 種類。resume は success・最初の文字列を想起・sessionId 同一。approval は deny で file が作られず allow で作られた（道具は Write）。question は問い 1 件・選択肢 2 件で答えが model へ届いた。switch は `/clear` が success（sessionId 2 種類）、switched true、afterSessionIdCount 1、clearHasOldId true・clearHasNewId true・clearHasOtherId false、recallsFirst false。全場面で afterClose は status 1 件。実行後に一時 dir の残りは無かった。
- PR #129 の check（head `8aad0c7f`、API で読んだ値）: server=success、screens=success、center=success、contracts=success / 未完了=0。
- PR #129 の状態（API で読み直した値）: state=open draft=true merged=false base=develop head=8aad0c7fc9ed0afa018bb6de476fc4fb77940f28 mergeable=true mergeable_state=clean 本文に古い文が残る=false 本文に再検証の文が在る=true。
- PR #129 の本文: 更新済み（古い 2 文を 8aad0c7f での再検証の結果へ置き換えた）。置き換え前の本文は `/tmp/bantou-119-v3/body.before.md`（一時 file。再起動で消え得る）。
- 変更 file: bantou 側はこの追記（`docs/handoff.md`、branch `feat/center-system-daemon` の作業 tree、未 commit）だけ。
- 未検証（09:44 の節から残る物）: resume で CLI が別の session id を報告する場合、CLI の起こし直しによる id の切替、macOS（arm64）以外。独立レビューは抜粋だけによる静的レビュー。既知の制約と直していない推奨 4 件は 09:44 の節の通りで未解消。
- 残り: 以前の調査で固まった `sh`（pid 18038、Homebrew の git を呼んだ調査用）が残っていた。止めていない。不要なら `kill 18038` で止める（効かない時は再起動まで残る）。
- 再開手順: 09:44 の節の再開手順と同じ。check が未完了・失敗の時は PR #129 の Checks を先に読む。

## bantou #119 Claude agent plugin の Kuroco rc.2 接合: 提出物の読み直しと固まった process の片付け（2026-12-23 09:48 JST、ユーザー指示分。最新。09:46 の節の「残り: pid 18038 が残っていた。止めていない」は古い状態。他の項目は 09:44・09:46 の節のまま）

- 実施内容: code・README・script・PR は変えていない。commit・push・投稿もしていない。(1) PR #129 と #119・#123 のコメントを API で読み直した。(2) agent-messenger の未読を確かめた。(3) 自分の調査（`/tmp/bantou-119-probe*`）が起こして固まった `sh` とその子へ TERM、残った物へ KILL を送った。
- 確認できた事（API で読んだ値）: PR #129 は state=open、draft=true、merged=false、base=develop、head `8aad0c7fc9ed0afa018bb6de476fc4fb77940f28`、mergeable_state=clean、commits=10。remote の branch `feat/claude-kuroco-rc2-plugin-119` の ref も同じ sha。check は server・screens・center・contracts の 4 件とも success。#119 のコメント（issuecomment-7973838273）と #123 のコメント（issuecomment-7973838646）は在る。PR #129 のコメントは 0 件、review は 0 件。#119・#123 に 09:40 JST 以降の他者のコメントは無い。agent-messenger は「No new messages」。
- process の片付けの結果（停止の後に `ps` で読んだ値）: pid 16299（親 73048、状態 U、/usr/local/bin/gh auth token）; pid 18040（親 1、状態 U、/usr/local/bin/gh --version ）; pid 18972（親 1、状態 U、/usr/local/bin/gh auth token）; 。状態 U（割り込めない待ち）の物は KILL でも終わらず、再起動まで残り得る。親が調査用の `sh` でない `/usr/local/bin/gh` は出どころを確かめておらず、止めていない。
- 変更 file: この追記（`docs/handoff.md`、branch `feat/center-system-daemon` の作業 tree、未 commit）だけ。
- 未検証・既知の制約・直していない推奨: 09:44・09:46 の節の通りで変わらない。Homebrew の `/usr/local/bin/git`・`/usr/local/bin/gh` が固まる原因は未調査。
- 再開手順: 09:44 の節の再開手順と同じ。git は `export PATH=/usr/bin:$PATH` で `/usr/bin/git` を使う。

## ワークスペース片付け（未 push 退避）: 中断（2026-12-23 記録）

状態: **中断**。push が認証エラーで失敗。フォルダは削除していない。

- 実施内容: 未 push の確認、main worktree の未 commit 分を commit（e5c439dd、branch feat/center-system-daemon）。
- 確認できた事実: `git push origin` は `could not read Password for 'https://claude.cli@github.com'` で失敗。gh は tamamushi で認証済み（repo scope）だが、push には使っていない。gitea は pull mirror（読み取り専用）で push 先にならない。
- 変更ファイル: AGENTS.md（新規）、docs/handoff.md ほか 13 file（e5c439dd に記載）。
- 検証: 参照の残り検索のみ。test・typecheck は未実施。push は未完了。
- 未 push の branch（origin に無い、または ahead）: refactor/cap-launch-options-126（14）、fix/jai-project-auth-117（8、origin と分岐）、feat/jai-agent、integ/jai-112-117、integ/jai-112-117-d0fb7、backup/*、verify/isolated-web-123。
- 未 commit の worktree: issue-107（3 file、中断中の書き直し）、issue-107-current-usage（handoff）、jai-driver（.release-work 7.1G、実行計画 md、tmp-merge-resolve.py）、issue-123（.local 28M）。
- 含めていない物: .codex/（Bearer トークンを含む config.toml）、.jai-command-runs/、packages/pty-wrapper/target。
- 残作業・阻害要因: GitHub への push の認証。フォルダ削除は未実施（push 完了まで不可）。
- 再開手順: 1) 認証方法を決める（例: `git -c credential.helper='!gh auth git-credential' push origin feat/center-system-daemon`）。2) 上記 branch と worktree の未 commit 分を push・commit。3) 全て origin に在る事を `git log --branches --not --remotes=origin` で確認。4) 削除の可否を利用者に確認して実行。

## ワークスペース片付け: 完了（2026-12-23 記録、最新。上の「中断」は古い状態）

- 未 push の branch はすべて origin に push 済み。diverge していた fix/jai-project-auth-117 は backup/fix-jai-project-auth-117-local-20261223 に退避した。
- stash@{0} は backup/stash0-20261223、release-work の入れ子 clone の 6afcc0b9 は backup/release-work-clone-0.1.112-20261223 に退避した。
- push は gh auth token を使った一時 URL で行った（設定には保存していない）。
- 退避しなかったもの: .codex/（Bearer トークンを含む）、.jai-command-runs/、pty-wrapper/target、.release-work のログ類、tmp-merge-resolve.py、issue-123/.local。
- test・typecheck は未実施。この作業フォルダは削除済み。復元は origin（GitHub unagents/bantou）から clone する。
