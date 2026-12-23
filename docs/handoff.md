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


## 2026-12-22 #107 現行利用箇所監査（最新・bantou-jai-3）

- 対象：`.worktrees/issue-107-current-usage`、ブランチ `docs/107-current-usage-audit`、変更前基点 `0a1bd98fd3e57ef49695170eb8caed1072575083`。旧表は `38f979e3b94b1a80855cde7e2687eab0a2c5ec9d` の §6。
- 実施：旧28分類を独立文書 `packages/agent-bridge/docs/bantou-agent-current-usage.md` に保存し、番号・代表コードアンカーを再検証。設計2章、実装、#103/#115、他ブランチ・別セッションは変更していない。
- 確認：28は機能分類数。欠落0・番号重複0。代表アンカー延べ98件、固有path:行95件、27ファイル。全物理call site数ではない。分類16（JAI使用量経路・コメント引用）、20（終了通知と待機）、22（開始時刻と生存判定）、28（schemaとUI実呼出し）の限定・訂正を明記。
- 変更ファイル：上記独立文書と本引継ぎのみ。機械検証：番号1〜28完全一致、代表アンカー存在・行・文字列、対象コードの旧基点との差分なしは成功。実行時テスト・E2E・全call site再列挙は未実施。
- 現在：文書生成と読み戻し、旧表・監査表の番号1〜28、代表アンカー98件／固有95件／27ファイル、対象コードの旧基点との差分なし、git diff --check の検証は成功。実行時テスト・E2Eは未実施。commit・push・PR作成・samへの最終返信は、この記録時点では未実施。
- 次：差分と文書を読み戻し、代表アンカーと番号を再検証してcommit。この専用ブランチだけをoriginへpushし、base `docs/107-two-chapter-restructure` のPRを作成（マージしない）。固定正本URL・検証結果・commit SHAをsamへ返信する。


### 2026-12-22 最新追記：公開は認証エラーで停止

- 監査文書と引継ぎをローカルcommit済み：`12f83bf797e2fe7f6f4719f686d362b720886f4d`。対象worktree・ブランチ・検証結果・未実施項目は上記のとおり。上記「commit未実施」「次にcommit」はこの追記で更新する。
- `origin`への専用ブランチのpushは `fatal: could not read Password for 'https://claude.cli@github.com': Device not configured` で失敗。後続のPR作成は実行されていない。失敗後の読み取りではリモートの対象ブランチなし、該当PR一覧は空だった。公開正本URLは未取得。
- 認証エラー後のpush再試行・別経路での公開は行っていない。設計2章、実装、他ブランチ、別セッションは変更せず、マージもしていない。
- samへ監査commit SHA、28分類の検証結果、認証エラーとPR未作成を送信し、送信成功を確認。認証復旧後の対応指示を依頼済み。
- 今回の変更は本引継ぎへの追記のみ。追記の読み戻しと `git diff --check` を実施する。追記は未commitのまま保持し、外部操作は行わない。
- 再開手順：samから明示的な対応指示を受けた後、対象ブランチ・ローカル差分・リモートブランチ・既存PRを読み取り確認する。本追記を確認して必要ならローカルcommitし、許可された認証復旧手順を経て専用ブランチのみpushする。PRがなければbase `docs/107-two-chapter-restructure` のDraft PRを作成し、固定正本URL・検証結果・SHAをsamへ返す。マージしない。


### 2026-12-22 再開：既存GH CLI認証による公開準備

- samから明示的な再開指示を受信。既存GH CLIログイン有効、対象repoのviewerPermissionはADMINと確認。以前のpush失敗は履歴として残す。
- repo/global設定は変更せず、sam指定のコマンド単位credential helperで専用ブランチのみpushする。トークン値の取得・出力・転送は行わない。
- 監査文書のcommitは12f83bf797e2fe7f6f4719f686d362b720886f4d。本追記と既存の停止記録をローカルcommitしてから公開する。公開先はunagents/bantou、PRのbaseはdocs/107-two-chapter-restructure、Draftを維持しマージしない。
- この記録時点では再開後のpush・PR作成は未実施。成功後にremote SHAとPRのbase/head/Draft/変更ファイルを確認し、正本URL・検証結果・SHAをsamへ返信する。失敗した場合は自動再試行せず、その結果を記録する。
- 変更は監査文書と本引継ぎのみ。28分類・代表アンカーの検証結果は前記のとおり。実行時テスト・E2E・全物理call site再列挙は未実施。


### 2026-12-22 最新確定：公開成功・samへ報告済み

- 上記の認証停止・公開準備は過去の状態。sam指定のコマンド単位credential helperによるpushが成功し、Draft PR https://github.com/unagents/bantou/pull/116 を作成した。repo/global設定は変更していない。
- 公開HEAD：`cbc123659d917071a9a298a7d0fb42dc85ef92d3`。監査本文commit：`12f83bf797e2fe7f6f4719f686d362b720886f4d`。公開正本：https://github.com/unagents/bantou/blob/cbc123659d917071a9a298a7d0fb42dc85ef92d3/packages/agent-bridge/docs/bantou-agent-current-usage.md
- 公開後にremote SHAとPR HEAD一致、OPEN・Draft、base `docs/107-two-chapter-restructure`、head `docs/107-current-usage-audit`、変更が監査文書と本引継ぎの2ファイルのみであることを確認した。
- 検証結果：28は機能分類数。旧表・監査表の番号欠落0・番号重複0。代表アンカー延べ98件／固有95件／27ファイルであり、全物理call site数ではない。分類16・20・22・28の訂正・限定を保持。実行時テスト・E2E・全物理call site再列挙は未実施。
- samへPR・正本URL・SHA・検証結果・未実施項目を送信し、Message sent（delivery: pull）を確認した。既読・承認を意味しない。マージ・リリースはしていない。
- 今回は公開成功記録として本引継ぎのみ追記し、読み戻しとdiff --checkで確認する。この追記は未commitで保持し、追加pushはしない。
- 残作業：samのレビュー待ち。再開時は本worktreeの未commit追記とPR状態を確認し、明示的な指示の範囲で対応する。設計2章・#103/#115・実装・他ブランチは変更しない。
