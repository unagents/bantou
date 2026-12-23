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

## #107 BantouAgent クラス設計（PR #109）: 中断（2026-12-22 16:07 JST 記録）

状態: **中断**。sam 経由の光部さんの停止指示（agent-messenger、2026-12-22T07:01:28Z）による。別の指示があるまで再開しない。

- worktree: `.worktrees/issue-107`、branch `docs/bantou-agent-class-design-107`、HEAD `38f979e3b94b1a80855cde7e2687eab0a2c5ec9d`（PR #109 の head と同じ。Draft・未マージ）。
- 実施内容: sam の再レビュー（PR #109 コメント 7940145153、判定は差し戻し、8.2 の未決 5 点への確定指示）を受け、`packages/agent-bridge/docs/bantou-agent-class-design.md` と `bantou-agent-interface.md` を確定 5 点に沿って書き直した（改訂 2 / v3）。
- 変更ファイル（すべて未 commit・未 push）: 上の文書 2 file と、この `docs/handoff.md`。実コード・exports・package.json は変えていない。
- 検証の実施結果: 作者の側の機械検査だけ（表の列数の不揃い無し、定義する型・関数の一覧の確認）。
- 未実施: 書き直した版の `file:行` の引用の機械照合、commit、push、経緯を渡さない独立レビュー、PR 本文の更新、sam への再レビュー依頼。書き直した版は誰のレビューも受けていない。
- 過去の状態（古い）: push 済みの `38f979e3` の版は sam が差し戻した版で、受入されていない。
- 再開の手順（再開の指示が出た時だけ）: 1) `git -C .worktrees/issue-107 status --short` で未 commit の 3 file が残っている事を確かめる。2) 引用行を照合。3) commit・push（Draft のまま）。4) #107 の改訂後の本文と sam の確定 5 点を基準に独立レビュー。5) 指摘を解消し、最終 head とレビュー証跡を PR #109 と #107 に記して sam へ再レビュー依頼。マージ・後続実装は sam の受入まで不可。
