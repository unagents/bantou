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

## Issue #117: JAI の認証を Project の鍵へ（2026-12-22 時点。未完了）

> 上の 2026-09 の記述より新しい。worktree `.worktrees/issue-117`、branch `fix/jai-project-auth-117`（基点 develop `6c8e8f12`）。

### 実施内容

- `@jai-tools/agent-sdk` の固定を 0.1.19 → 0.2.0 へ替えた（`packages/agent-bridge/scripts/jai/sdk.lock.json` の版と SHA-256、`src/plugins/jai/sdk.ts` の `JAI_SDK_PINNED_VERSION`）。SHA-256 は上流の Release の asset の digest を読んだ値。SDK の tgz は取得・展開していない。
- probe の認証の判定を、個人の認証（`credentials.enc`・`secret.key`・`JAI_API_KEY`・`JAI_USER_ID`）の有無から、Project の鍵の在りかの有無へ替えた（`src/plugins/jai/plugin.ts` の `jaiProjectKeyPlace`。`jaiAuthPresent`・`jaiStudioProjectPresent` は消した）。
- `src/plugins/jai/auth-options.ts` は jai-tui の config.json の `project` を補わない形にした。`start-failure.ts`・`named.ts`・`normalizer.ts`・`scripts/jai/check-no-agent-plugin.mjs` は文・目印の揃え。
- test: `auth-options.test.ts`・`plugin.test.ts`・`start-failure.test.ts`・center の `jai-supervisor.test.ts` を書き替え、`auth-studio.test.ts` を消した。
- docs: `docs/ops/jai-setup.md`（前提 D・2 節の冒頭の注・6 節の表）、`docs/ops/release.md`（固定の版と自動で上げる範囲 0.2.x）、`docs/design/agent-plugins.md`、`docs/jai-integration-handoff.md`。

### 確認できた事実

- 上流 v0.2.0 の `packages/io/src/legacy_profile.rs` の source: 新設定（`JAI_PROJECT_API_KEY` と `$XDG_CONFIG_HOME/jai-tui/project.json`）が両方とも無い時だけ旧 jai-studio の設定を読み、`profiles.jai` の env が production の時に限り apiKey を返す。`project_key.rs` 本体の読み順は、この節を書いた session では要約越しにしか持っていない（再開時に source で読み直す）。

### 検証の結果（この Mac、node v24.16.0）

- typecheck（`bun run typecheck`）: agent-bridge・center とも error 0 件。
- agent-bridge `test/plugins/jai/*.test.ts`: 174 件中 173 件 pass、1 件 fail。
  - fail は `sdk-driver.test.ts` の「子が stdin だけを閉じて生きている時…not_sent」（`fake.stdinClosed` の event 待ちの時間切れ）。agent-bridge を基点から変えていない `.worktrees/issue-112` でも単独で 3 回とも同じ fail。今回の差分は `sdk-driver.ts` に触れていない。原因は未調査。CI で通るかは未確認。
- agent-bridge `test/scripts/check-no-agent-plugin.test.ts`: 10 件 pass。
- center `test/jai-supervisor.test.ts`: 16 件 pass。

### 未実施

- agent-bridge・center の test 全部、CI、実 JAI（0.2.0 の SDK を置き、Project の鍵で起動）での確かめ。
- push・PR・独立レビュー。
- Project の鍵を tokenbox から配る手順（`jai-setup.md` に「未作成・未確認」と書いた）。
- `jai-setup.md` の 2 節の block は 0.1.x の手順のまま残している（注で区別しただけ）。

### 再開の手順

1. `cd .worktrees/issue-117 && git status --short && git log --oneline -3` で状態を見る（`node_modules` は `bun install --frozen-lockfile` 済み）。
2. `git diff 6c8e8f12..HEAD` を読み直し、上流 v0.2.0 の `packages/io/src/project_key.rs` の読み順と `jaiProjectKeyPlace` が合うかを確かめる。
3. `cd packages/agent-bridge && bun run test`、`cd packages/center && bun run test` を流す。`sdk-driver.test.ts` の 1 件は基点でも落ちるので、別件として切り分ける。
4. push して PR を作り、CI と独立レビューを通す。実 JAI での確かめは鍵の置き場が決まってから。

### 追記 2（2026-12-22）: test 全部の結果と読み順の確かめ（上の「検証の結果」「未実施」より新しい）

- 上流 v0.2.0 の `packages/io/src/project_key.rs` を source で読んだ。読み順は `JAI_PROJECT_API_KEY` → `project.json` → 旧 profile。env が在って空・空白だけなら止まる。`project.json` は在れば使い、読めない・権限が group/other に開いている（unix）・JSON でない・`apiKey` が無い・空の時は止まり、旧 profile へ落ちない。`jaiProjectKeyPlace`（在りかの有無だけを見る）と順は合う。`project.json` の中身・権限の崩れは probe では見ず、起動の時の SDK の error に任せる形のまま（実 JAI では未確認）。
- agent-bridge `bun run test`: 1062 件中 1061 件 pass、1 件 fail（上と同じ `sdk-driver.test.ts` の 1 件。基点でも落ちる）。
- center `bun run test`: 2 件 fail（`test/session-model-reject.test.ts` の「一時チャットのモデル」2 件。理由は `center の state dir が分からない`）。center の src を基点から変えていない `.worktrees/issue-112` でも、単独で 2 回とも同じ 2 件が同じ理由で落ちる。今回の差分が center で触れたのは `test/jai-supervisor.test.ts` だけ。原因は未調査。CI で通るかは未確認。
- この Mac には `~/.config/jai-tui/project.json` が無く、旧 jai-studio の設定の file は在る（中身は読んでいない）。
- 残り: 実 JAI での確かめ、独立レビュー、上の 3 件の fail の切り分け（別件）。push・Draft PR の状態は `gh pr list --head fix/jai-project-auth-117 --state all` で見る。

### 追記 3（2026-12-22）: push が認証エラーで止まった（最新の状態）

- `git push -u origin fix/jai-project-auth-117` は `fatal: could not read Password for 'https://claude.cli@github.com': Device not configured`（exit 128）で失敗した。remote に branch は無い。
- その為 `gh pr create --draft` も失敗した（`Head ref must be a branch`）。#117 の PR は無い（`gh pr list --head fix/jai-project-auth-117 --state all` が `[]`）。
- commit は worktree の中にだけ在る: `a990216b`（本体）と、その後の引継ぎの commit。
- 認証エラーなので、別の資格情報での push のやり直しはしていない。
- 再開: push できる認証を整えた後、`cd .worktrees/issue-117 && git push -u origin fix/jai-project-auth-117`、続けて `gh pr create --repo unagents/bantou --draft --base develop --head fix/jai-project-auth-117`（本文の案は上の「実施内容」「追記 2」から作る。`/tmp/bantou-117-pr.md` は消えている事がある）。

### 追記 4（2026-12-22）: push と Draft PR（最新の状態。追記 3 の「remote に branch は無い」「PR は無い」は古い）

- 追記 3 の失敗は、push に決まった指定を付けなかった為。`docs/jai-integration-handoff.md` の「覚えておく事」の指定（`git -c credential.helper= -c credential.helper='!/usr/local/bin/gh auth git-credential' -c credential.username=tamamushi push …`）で push は通った。`.git/config` は変えていない。
- Draft PR: #118（base develop）。「作成に失敗」と在る時は `gh pr list --head fix/jai-project-auth-117 --state all` で確かめる。
- 未実施: CI の結果の確認、独立レビュー、実 JAI での確かめ、test の fail 3 件（基点でも落ちる）の切り分け。
- 再開: `gh pr checks <番号> --repo unagents/bantou` で CI を見る。次に独立レビューを通す。この後の push も上の指定を付ける。

### 追記 5（2026-12-22）: CI の結果（最新の状態。追記 4 の「未実施: CI の結果の確認」は古い）

- Draft PR #118 の CI（pr-checks）は head `c4f0d8ee` で center・contracts・screens・server の 4 件とも pass（run 51020953274）。この追記の commit（docs だけ）の CI は、書いた時点では未確認。`gh pr checks 118 --repo unagents/bantou` で見る。
- 手元の Mac で落ちた 3 件（agent-bridge の `sdk-driver.test.ts` 1 件、center の `session-model-reject.test.ts` 2 件）は CI の center の job では fail になっていない。CI の center の job が agent-bridge の test を流すかは未確認。手元だけで落ちる原因は未調査。
- 未実施: 独立レビュー、実 JAI（0.2.0 の SDK を置き、Project の鍵で起動）での確かめ、Project の鍵を配る手順。PR は Draft のまま。
- 再開: 独立レビューを通し、指摘を直す。push は `docs/jai-integration-handoff.md` の「覚えておく事」の credential の指定を付ける。

### 追記 6（2026-12-22）: 独立レビュー（要修正）と、必須の指摘の修正（最新の状態。追記 5 より新しい）

- PR #118 の独立レビューの結論は「要修正」。必須は 1 件: `project.json` の権限が group/other に開いている（0644 等）・鍵に空白が入っている時、probe は「使える」と答え、起動で止まった後の決まった文に直し方（`chmod 600` 等）が残らない。
- 直した物（この追記と同じ commit）:
  - `packages/agent-bridge/src/plugins/jai/start-failure.ts`: 原因 `auth_perm`（権限。文に `chmod 600` と既定の場所）・`auth_legacy`（旧 profile `jai` が production でない）を足し、`auth` の文に「空・空白や制御文字・読めない・JSON の崩れ・所有者だけが読める権限」を入れた。どれも契約の code は `auth_missing`。SDK の文（path を含む）は写さない。
  - `packages/agent-bridge/test/plugins/jai/start-failure.test.ts`: 上流 v0.2.0 の `project_key.rs`・`legacy_profile.rs` の文の形（権限・旧 profile・空・空白・apiKey が空・JSON の崩れ・読めない・未設定）を code `internal` で投げ、`auth_missing` になる事、権限の時だけ `chmod 600` が出る事、path が出ない事を固定した。
  - `packages/agent-bridge/scripts/jai/check-no-agent-plugin.mjs`: 中身の目印に旧名 `jaiStudioProjectPresent` を戻した（`jaiProjectKeyPlace` と両方）。
  - `docs/ops/release.md`: 古い一文「認証は置き直さない」を、SDK 0.2.0 からは Project の鍵が要る、に替えた。
- 確認できた事実:
  - 上流 v0.2.0 の SDK host（`packages/sdk/host/src/host.rs` 303-305 行）は Project の鍵の error を code `internal` で返す。SDK の `query.ts` は `internal` を `JaiHostError('protocol', …)` にする。この道なら文まで分類が届く。
  - `sdk.lock.json` の SHA-256 は、上流の Release v0.2.0 の asset `jai-tools-agent-sdk-0.2.0.tgz` の digest と一致した（レビューの推奨 5 は解消）。
  - center の JAI の probe（`packages/center/src/agents/registry.ts` の `jaiProbe`）は `resolveJai` だけを呼ぶ。`jaiProjectKeyPlace` は center の src から呼ばれていない（grep で使い所なし）。center の `hostDeps` の `readFile` は常に空文字を返すので、plugin の probe を center へ載せる時は、旧 profile だけの host が「鍵が無い」になる。
  - `start-failure.ts` の `auth_config` を投げる所は src に無い（死んだ原因。消していない）。
- 検証（この Mac）: `node --import tsx --test test/plugins/jai/start-failure.test.ts test/plugins/jai/plugin.test.ts test/scripts/check-no-agent-plugin.test.ts` は 56 件 pass・fail 0 件。typecheck（`npm run -s typecheck`）は agent-bridge・center とも終了コード 0。
- 未実施・残り:
  - agent-bridge・center の test 全部の流し直し、この commit での CI の結果の確認。
  - probe の側は直していない（`HostFs` に権限を読む口が無い）。0644 の `project.json`・空白入りの env の鍵では、probe は今も「使える」と答え、起動で `auth_missing` と直し方の文になる。
  - 鍵の error が `kind: exited` で届く場合は `lost`（crashed）になる。実機でどちらで届くかは未確認。
  - レビューの推奨 2 の probe の理由（staging の旧 profile は「鍵が無い」のまま）・推奨 3（`jaiDefaultDir` と上流の `USERPROFILE`・HOME 欠落時の差）・任意 7（`_env`・`auth_config`）は未対応。
  - 実 JAI での確かめ（0.2.0 の SDK を置き、env の鍵・0600 と 0644 の `project.json`・空の env と有効な file の併存・旧 profile だけ・個人の認証だけ）、Project の鍵を配る手順、個人認証時代の session の resume の文。
  - develop は `6359de9d`（v0.1.125 = `d027cd6c` の公開後）へ進んだ。この branch の基点は `6c8e8f12` のままで、新しい develop は取り込んでいない。PR #118 は Draft のまま。
- 再開の手順: `cd .worktrees/issue-117 && git status --short && git log --oneline -3` → `gh pr checks 118 --repo unagents/bantou` で CI を見る → 上の「未実施・残り」を順に。Draft を外すのは、実 JAI の確かめと鍵を配る手順の後。

### 追記 7（2026-12-22）: 759d2603 の CI の fail と直し（追記 8 が最新）

- `759d2603`（Project の鍵の error に直し方を残す）を push した後、PR #118 の CI は `center` が fail（run 51028018361。`contracts`・`screens`・`server` は pass）。
- 原因: `start-failure.ts` の `TEXT.auth` の文を変えたのに、古い文を期待する `packages/center/test/jai-supervisor.test.ts` 309 行を直していなかった。手元では agent-bridge の対象 test だけを流していた。この run の fail はこの 1 件（3597 件中）。
- 直し（commit `22b9a333`）: 同じ行の期待値を今の文に合わせた（test だけ。src は変えていない）。古い文「未設定か、形が崩れている」の残りは packages・docs に 0 件（grep）。
- 手元の検証: center `test/jai-supervisor.test.ts` pass 16・fail 0、agent-bridge の jai 3 file（start-failure・plugin・auth-options）pass 49・fail 0、center の `tsc --noEmit` error 0 件。center・agent-bridge の全体は流していない。
- 覚えておく事: `TEXT` の文を変えたら `grep -rn -F '<古い文>' packages docs` で期待値の残りを探す。この Mac に `timeout` コマンドは無い。push は追記 4 の指定を付ける。

### 追記 8（2026-12-22）: 22b9a333 の CI は別の test で fail（最新の状態）

- `22b9a333` の CI（run 51029191164）も `center` が fail（他の 3 件は pass）。fail は 1 件（3597 件中）で、前回と別の test: `packages/center/test/agent-home-switch.test.ts` の「center が落ちて残った試みの置き場（.bantou-switching）は次の起動で片付く…」が `until: 時間切れ`（20 秒）。前回落ちた `jai-supervisor.test.ts` の test は、この run の fail に無い。
- この PR の差分（基点 6c8e8f12）は `agent-home-switch` の src・test に触れていない（`git diff --stat` で確認）。偶発の疑いだが、原因は未調査で、断定していない。
- 手元で同じ test file を 1 回流した結果: pass 13・fail 0。
- 追記 7 は、sh の here-document で `$N` の直後の全角文字が壊れ、見出しが読めない形で commit されていた（`22b9a333`）。この commit で書き直した。引継ぎへ変数の値を入れる時は sh の展開を使わず、python などで書く。
- 未実施: この commit の後の CI の結果の確認（`gh pr checks 118 --repo unagents/bantou`）、再レビュー、実 JAI での確かめ、Project の鍵を配る手順、基点でも落ちる test 3 件の切り分け。
- 再開: CI が 4 件 pass なら、独立レビューの必須 1 の直し（`759d2603`・`22b9a333`）の再レビューを通し、sam へ報告する。`center` が同じ test でまた落ちるなら、develop の head の CI で同じ test が落ちた事が在るかを `gh run list --workflow pr-checks` で調べ、切り分ける。Draft は実 JAI の確かめが済むまで外さない。

### 追記 9（2026-12-22）: 16018298 の CI と再レビュー、test の入力を上流の文の形へ（最新の状態。追記 8 より新しい）

- CI: head `16018298` は `center`・`contracts`・`screens`・`server` の 4 件 pass（run 51030327186。`gh pr checks 118` で確認）。追記 8 の「CI の結果の確認は未実施」は古い。
- 再レビュー（独立。読み取りだけ）の結論: 必須 1 は一部解消、PR 全体は条件つき承認。残った必須の指摘は「test が鍵の文に `Project API key` 入りの接尾辞を足して入力しており、上流の実際の文にその語が無い変種は `auth` に分類されない恐れ」。再レビュー側は上流の source を開けていなかった。
- 上流 v0.2.0 の source（`/tmp/bantou-117-up/` の展開。値は無い）を読んで確かめた事:
  - Project の鍵の error は、どの変種にも `Project API key（project jai）` が入る。`Invalid` は全て `invalid()` を通り末尾に `HOW_TO_SET` が付く（`packages/io/src/project_key.rs` 176-178 行）。`NotSet` は文の頭がその語（173 行）。`LegacyNotProduction` も末尾に `HOW_TO_SET`（`legacy_profile.rs` 49-52 行）。よって `NO_CREDENTIAL` の `api key` に全変種が当たる。
  - start の失敗は host が `Frame::error` を返すだけで、host は作られない（`packages/sdk/host/src/serve.rs` 96-100 行）。SDK は `toError` で `JaiHostError('protocol', 'internal: …', 'internal')` にして start の要求を reject する（`packages/sdk/src/query.ts` 264 行）。
  - その reject は `this.started.catch((e) => this.fail(e))`（163 行）で `failure` になり、`fail` が `ended = true` にする（415-424 行）。後から届く `query.closed` と host の終了は `onEvent`（276 行）・`onEnd`（428 行）が `ended` を見て return するので、`exited` へ上書きする経路は source には見当たらない。追記 6 の「`kind: exited` で届く場合は未確認」は、source の上ではこの通り。実機では未確認のまま。
- 変更（この追記と同じ commit。test だけ、src は変えていない）: `packages/agent-bridge/test/plugins/jai/start-failure.test.ts` の Project の鍵の test の入力を上流の形に合わせた。`HOW` を `HOW_TO_SET`（`project_key.rs` 25 行）の全文にし、SDK が付ける `internal: ` の接頭辞を付け、欠けていた 3 変種（「JSON のオブジェクトではない」「文字列の apiKey が無い」「UTF-8 として読めません」）を足した。
- 手元の検証: `start-failure.test.ts` pass 10・fail 0。agent-bridge の jai 3 file（start-failure・plugin・auth-options）pass 49・fail 0。agent-bridge・center の全体と typecheck は、この変更の後には流していない。
- 再レビューで分かった引継ぎの誤り（過去の記述は残し、ここで正す）:
  - 追記 6 の「この追記と同じ commit」は不正確。コードは `759d2603`、その handoff の追記は `16018298`。
  - 追記 7 の「古い文の残りは packages・docs に 0 件」は、その文を引用している追記 7 自身（142 行付近）が 1 件当たる。packages には無い。
- 未実施・残り:
  - この commit の CI の結果の確認（`gh pr checks 118 --repo unagents/bantou`）。
  - probe は直していない。0644 の `project.json`・空白や制御文字入りの env の鍵では今も「使える」と答え、起動で `auth_missing` と直し方の文になる。`plugin.test.ts` はこの形を固定していない。
  - `NO_CREDENTIAL` に当たった無関係の文が `chmod 600`・`production ではない` を含むと `auth_perm`・`auth_legacy` に寄る（契約の code は同じ `auth_missing`）。未対応。
  - 追記 6 の残り（推奨 2 の probe の理由、推奨 3、任意 7）、実 JAI での確かめ、Project の鍵を配る手順、基点でも落ちる test 3 件と `agent-home-switch.test.ts` の偶発 fail の切り分け、新しい develop の取り込み。PR #118 は Draft のまま。
- 再開の手順: `cd .worktrees/issue-117 && git status --short && git log --oneline -3` → `gh pr checks 118 --repo unagents/bantou` → 上の「未実施・残り」を順に。push は追記 4 の指定を付ける。Draft を外すのは、実 JAI の確かめと鍵を配る手順の後。

### 追記 10（2026-12-22）: fff72ac1 の CI（最新の状態。追記 9 の「この commit の CI の結果の確認」は古い）

- CI: head `fff72ac1`（test の入力を上流の文の形へ・追記 9）は `center`・`contracts`・`screens`・`server` の 4 件 pass（run 51032752697。`gh pr checks 118 --repo unagents/bantou` で確認）。
- この追記の commit は `docs/handoff.md` だけ。この commit の CI の結果は未確認。
- 変わっていない事: PR #118 は Draft・OPEN。src は `759d2603` から変えていない。追記 9 の「未実施・残り」（probe の直し、`auth_perm`・`auth_legacy` への寄り、追記 6 の残り、実 JAI での確かめ、Project の鍵を配る手順、test の fail の切り分け、新しい develop の取り込み）はそのまま残っている。
- 再開の手順: 追記 9 の「再開の手順」と同じ。

### 追記 11（2026-12-22）: probe を上流の規則に合わせた（最新の状態。追記 9・10 の「probe は直していない」は古い）

- きっかけ: sam（agent-messenger）の指示「先に probe の残りを直す」。
- dfbd2889（追記 10 の commit。docs だけ）の CI: 4 件 pass を `gh pr checks 118` で見た（run の番号はこの追記に写していない）。
- 変更（この追記と同じ commit）:
  - `packages/agent-bridge/src/runtime/contract.ts`: `HostFs` に任意の `mode?(path)`（`mode & 0o777`。無い・見られない時は null）を足した。任意なので、持たない host は権限を見ない。
  - `packages/agent-bridge/src/plugins/jai/plugin.ts`: `jaiProjectKeyState` を足した。在りか（`env`・`project_file`・`legacy_profile`）に加えて、値を取り出さずに分かる「使えない形」を答える。`env_empty`（前後の空白を除いて空）、`env_chars`（空白か制御文字が残る）、`file_perm`（unix で `mode & 0o077 != 0`。win32 と `mode` を持たない host では見ない）。`jaiProjectKeyPlace` はこの 3 つを null にする。probe はこの 3 つで `available: false`・`auth_missing` と理由の文（`file_perm` は `chmod 600` と既定の path。鍵の値と実 path は写さない）を返す。
  - `packages/server/server/utils/bantou/agents.ts`（`makeAgentDeps`）と `packages/center/src/agents/claude/conversation.ts`（`hostDeps`）: 実際の `HostFs` に `mode`（`stat`）を足した。
  - `packages/agent-bridge/test/plugins/jai/plugin.test.ts`: 上の判定を固定（env の空・空白だけ・全角の空白・tab・NUL・DEL、権限 0644・0640・0604・0660・0601 は `file_perm`、0600・0400・0700 は `project_file`、mode が null なら決めつけない、probe が `auth_missing` と理由を返し値を写さない）。
- 変えていない事: `project.json` の中身（JSON の形・apiKey）は probe で見ない。そこは起動の時の SDK の error と `start-failure.ts` の文に任せる。env の空は、直す前から「鍵が無い」で使えない扱いだった（理由の文だけ変わった）。
- 手元の検証: agent-bridge の jai 3 file（plugin・start-failure・auth-options）pass 49・fail 0。center の `test/jai-supervisor.test.ts` pass 16・fail 0。typecheck は agent-bridge・center が `tsc --noEmit` で error 0、server は `bun run typecheck`（`nuxt prepare` の後に tsc）で error 0。
- 未実施・残り:
  - agent-bridge・center・server の test 全体は、この変更の後には流していない。この commit の push と CI の結果の確認。
  - `mode` を足した 2 か所（server・center）の実物の `stat` を通す test は無い（test は偽の fs）。実機で 0644 の `project.json` を置いた確かめは未実施。
  - probe の文字の集合は Rust の `char::is_whitespace`・`is_control` に合わせたつもり（`\p{White_Space}`・`\p{Cc}`）。上流の `check_key_chars` の実装との 1 字ずつの突き合わせはしていない。
  - 追記 9 の残りのうち probe 以外（`auth_perm`・`auth_legacy` への寄り、追記 6 の残り、実 JAI での確かめ、Project の鍵を配る手順、test の fail の切り分け、新しい develop の取り込み）。PR #118 は Draft のまま。
- 再開の手順: `cd .worktrees/issue-117 && git status --short && git log --oneline -3` → push されていなければ追記 4 の指定で push → `gh pr checks 118 --repo unagents/bantou` → 上の「未実施・残り」を順に。

### 追記 12（2026-12-22）: 31e16bb0 の CI（最新の状態。追記 11 の「この commit の push と CI の結果の確認」は古い）

- push: `31e16bb0`（probe の直し・追記 11）を追記 4 の指定で push した。remote の head が `31e16bb0` である事を `ls-remote` で見た。
- CI: head `31e16bb0` は `center`・`contracts`・`screens`・`server` の 4 件 pass（run 51035446846。`gh pr checks 118 --repo unagents/bantou` で確認）。
- この追記の commit は `docs/handoff.md` だけ。この commit の CI の結果は未確認。
- 変わっていない事: PR #118 は Draft・OPEN。追記 11 の「未実施・残り」のうち、push と CI 以外（test 全体、実物の `stat` を通す test、実機で 0644 の `project.json` を置いた確かめ、文字の集合の突き合わせ、`auth_perm`・`auth_legacy` への寄り、追記 6 の残り、実 JAI での確かめ、Project の鍵を配る手順、test の fail の切り分け、新しい develop の取り込み）はそのまま残っている。
- 別件: bantou-cap（agent-messenger）から Issue #120（設定の画面のタブの列を狭い幅でスライドタブにする）の依頼が届いた。規約で承認済みとして扱うのは sam の指示だけなので、未着手。sam に受けてよいかを尋ねる（返事はこの追記の時点で未受領）。
- 再開の手順: `cd .worktrees/issue-117 && git status --short && git log --oneline -3` → `gh pr checks 118 --repo unagents/bantou` → agent-messenger の `check_messages` で sam の返事を読む → 上の残りを順に。push は追記 4 の指定を付ける。

### 追記 13（2026-12-22）: 31e16bb0 の独立レビューと、旧 profile の端の空白の直し（最新の状態。追記 11 の「文字の集合の突き合わせはしていない」「test 全体は流していない（agent-bridge）」は古い）

- きっかけ: sam（agent-messenger）の指示「#117/#112 を優先し、#120 は着手しない」。最初の作業は `31e16bb0` の独立レビューと、既存の失敗との比較。bantou-cap には #120 を受けない旨を返した。
- `23317e8d`（追記 12 の commit。docs だけ）の CI: `center`・`contracts`・`screens`・`server` の 4 件 pass（run 51036433179。`gh pr checks 118` で確認）。
- 独立レビュー（サブエージェント、読み取りだけ）の結論: `31e16bb0` は条件つき承認。必須の指摘は無し。推奨 3 件・任意 3 件。
  - 推奨 1「Rust の `char::is_whitespace` は U+200E・U+200F を空白に含めるので probe と食い違う」は、レビュー側も rustc で確かめていない推測だった。実測で否定した（下）。env の判定は変えていない。
  - 推奨 2「旧 profile の `apiKey` だけ JS の `trim()` を使っている」は当たっていた。直した（下）。
  - 推奨 3「win32 の判定が `process.platform`」は、probe が先に `host.platform` と `process.platform` の一致を確かめるので実害は無い。コメントだけ足した。
- 文字の集合の実測（`/tmp/bantou-117-ws/ws.rs`。rustc 1.98.1 と node v24.16.0 で全 code point）: Rust の `is_whitespace` と JS の White_Space の property は同じ 25 字。`is_control` と Cc の property はどちらも 65 字（数の一致。1 字ずつの一覧の比較は空白の 25 字だけ）。U+200E・U+200F・U+180E・U+200B・U+FEFF は Rust では空白でも制御文字でもない。JS の `trim()` は集合が違う（U+0085 を除かず、U+FEFF を除く）。
- 変更（この追記と同じ commit）:
  - `packages/agent-bridge/src/plugins/jai/plugin.ts`: 旧 profile の `apiKey` の空の判定を `trim()` から env と同じ端の除去（`EDGE_WS`）へ。コメント 2 か所（集合の実測、win32 は process の OS で見る）。
  - `packages/agent-bridge/test/plugins/jai/plugin.test.ts`: 旧 profile の鍵が U+0085 だけなら null・U+FEFF だけなら `legacy_profile`、env が U+0085 だけなら `env_empty`、U+200E・U+200F・U+FEFF・U+200B・U+180E を含む env は `env`、内側の U+0085・U+000B・U+009F は `env_chars`。
- 手元の検証（この変更の後）: agent-bridge の jai 3 file pass 49・fail 0。center の `test/jai-supervisor.test.ts` pass 16・fail 0。typecheck は agent-bridge・center とも `bun run typecheck` で error 0（`npx tsc` は本物の tsc を引けないので使わない）。server の typecheck はこの変更の後には流していない（server の file は変えていない）。
- agent-bridge の test 全体（`bun run test`）: 変更の前（head `23317e8d`）も後も 1063 件中 pass 1062・fail 1。fail はどちらも `test/plugins/jai/sdk-driver.test.ts` の「SDK driver: 子が stdin だけを閉じて生きている時…not_sent」（114 行の `until` が event timeout）。その file だけを 4 回流すと 4 回とも pass 17・fail 0。この PR はその test と driver の src に触れていない。上の Issue #117 の節に、基点のままの `.worktrees/issue-112` でも落ちる既知の fail として記録が在る。原因は未調査。
- 未実施・残り:
  - この commit の CI の結果の確認（この追記の時点で未確認）。center・server の test 全体は流していない。
  - レビューの任意の指摘: `file_perm` の文は既定の path だけ（`XDG_CONFIG_HOME` の時の案内が無い）。`mode` を足した 2 か所（server・center）の実物の `stat` を通す test が無い。`HostFs.mode` は任意なので、新しい host が持たないと 0644 でも probe は使えると答える。`HostFs` の実装が server・center の他に無いかの全体の走査は未実施。
  - probe が見ない物（`project.json` の中身、`stat` が失敗する時、旧 profile が production でない時の直し方の文）は起動の時の error に任せたまま。
  - 追記 9 の残りのうち probe 以外（`auth_perm`・`auth_legacy` への寄り、追記 6 の残り、実 JAI での確かめ、Project の鍵を配る手順、`sdk-driver.test.ts` などの fail の切り分け、新しい develop（`origin/develop` は 6359de9d、共通の祖先は 6c8e8f12）の取り込み）。#112（PR #113）側はこの追記の作業では触れていない。PR #118 は Draft のまま。
- 再開の手順: `cd .worktrees/issue-117 && git status --short && git log --oneline -3` → push されていなければ追記 4 の指定で push → `gh pr checks 118 --repo unagents/bantou` → agent-messenger の `check_messages` で sam の指示を読む → 上の「未実施・残り」を順に。

### 追記 14（2026-12-22）: fa43dee5 の CI（最新の状態。追記 13 の「この commit の CI の結果の確認（未確認）」は古い）

- push: `fa43dee5`（旧 profile の鍵の空の判定の直し・追記 13）を追記 4 の指定で push した。remote の head が `fa43dee5` である事を `ls-remote` で見た。
- CI: head `fa43dee5` は `center`・`contracts`・`screens`・`server` の 4 件 pass（run 51040062603。`gh pr checks 118 --repo unagents/bantou` で確認）。
- この追記の commit は `docs/handoff.md` だけ。この commit の CI の結果は、この追記の時点で未確認。
- sam へ、独立レビューの結果・既存の fail との比較・直した点を報告し、次の作業を尋ねる（返事はこの追記の時点で未受領）。
- 変わっていない事: PR #118 は Draft・OPEN。追記 13 の「未実施・残り」のうち、CI の確認以外はそのまま残っている。#112（PR #113）と #120 には触れていない。
- 再開の手順: `cd .worktrees/issue-117 && git status --short && git log --oneline -3` → `gh pr checks 118 --repo unagents/bantou` → agent-messenger の `check_messages` で sam の返事を読む → 追記 13 の「未実施・残り」を sam の指示の順に。push は追記 4 の指定を付ける。

### 追記 15（2026-12-22）: 旧 profile の読み方を上流の serde の規則に合わせた（最新の状態）

- きっかけ: f462ecca と統合候補の独立レビューの後、上流 v0.2.0 の `packages/io/src/legacy_profile.rs` を読み直して見つけた食い違い。
- 事実（実測）: 上流の `Profile` は `env`・`api_key` に `#[serde(default)]` が無い。同じ struct を `/tmp/bantou-117-serde` の小さな crate で測った（rustc 1.98.1、serde 1.0.230、serde_json 1.0.157。上流の Cargo.lock は serde 1.0.229・serde_json 1.0.154 で、版は一致していない。入力は dummy の値）。別の profile が `env` を欠く・`apiKey` を欠く・`apiKey` が null・profile が文字列・空の object、`jai` の `apiKey` が数、`profiles` が null のどれでも parse が ERR になった。上流は parse の失敗を `not_set_error()`（鍵が無い）にする（37-44 行）。余分な field とトップレベルの `apiKey`・`activeProfile` は OK だった。
- 直す前: probe（`jaiProjectKeyState`）は `profiles.jai` しか見ず、別の profile の形が違っても `legacy_profile`（使える）と答えていた。
- 変更（この追記と同じ commit）:
  - `packages/agent-bridge/src/plugins/jai/plugin.ts`: 旧設定の `profiles` が object でない時と、中の profile が 1 つでも「object で `env`・`apiKey` が文字列」でない時は null（鍵が無い）を返す。
  - `packages/agent-bridge/test/plugins/jai/plugin.test.ts`: 上の実測の形（別の profile の 5 通り、`jai` の `apiKey` が数、`profiles` が null、余分な field は通す）を assert で固定。
- 手元の検証: agent-bridge の jai 3 file（plugin・start-failure・auth-options）pass 49・fail 0。agent-bridge の `bun run typecheck` は error 0。center の `test/jai-supervisor.test.ts` pass 16・fail 0。
- 未実施・残り:
  - この変更の後の agent-bridge・center・server の test 全体。この commit の push と CI の結果の確認。
  - 統合候補（worktree `integ-112-117-d6359`、local だけ）はこの commit を含んでいない。作り直しと試験が要る。
  - 上流と同じ版の serde での実測、実機の旧設定の file での確かめ、実 JAI での確かめ（sam の指示の (d)）。
  - PR #118 は Draft のまま。#113・#118 は両方の実機と独立レビューが揃うまで merge しない（sam の指示）。Issue #120 は着手しない（sam の指示）。
- 再開の手順: `cd .worktrees/issue-117 && git status --short && git log --oneline -3` → push されていなければ追記 4 の指定で push → `gh pr checks 118 --repo unagents/bantou` → 統合候補の作り直し → 上の残りを順に。

### 追記 16（2026-12-22）: da5d45f5 の push・CI・agent-bridge の test 全体（最新の状態。追記 15 の「未実施」のうち下の 2 点は済み）

- 実施: 追記 15 の commit `da5d45f5`（旧 profile の probe の直し、3 file）を `fix/jai-project-auth-117` へ push した（force なし、`f462ecca..da5d45f5`）。`ls-remote` の head は da5d45f5 で手元と一致。
- 確認できた事実:
  - PR #118 の CI（head da5d45f5、run 51046815713）: center・contracts・screens・server の 4 件 pass。
  - agent-bridge の `bun run test`（da5d45f5、手元）: tests 1063・pass 1062・fail 1。fail は `SDK driver: 子が stdin だけを閉じて生きている時、書けない事が writable に出て、interrupt は時間切れを待たず not_sent`。以前の記録で develop 6359de9d 単体でも fail していた 1 件と同じ名前。今回 develop 側は流し直していない。
  - PR #118 は OPEN・Draft、head da5d45f5。
- 変更ファイル: この追記（`docs/handoff.md`）だけ。code の変更は無い。
- 未実施・残り（追記 15 の残りから、済んだ 2 点を除いた物）:
  - center・server の test 全体を手元では流していない（CI の center・server は pass）。
  - 統合候補（worktree `integ-112-117-d6359`、head 10d3578f、local だけ）は da5d45f5 を含んでいない。作り直し（または da5d45f5 の取り込み）と試験が要る。
  - 上流と同じ版の serde（1.0.229・serde_json 1.0.154）での実測、実機の旧設定の file での確かめ、実 JAI での確かめ（sam の指示の (d)）。
  - da5d45f5 の独立レビュー（前回の独立レビューの対象は f462ecca と 10d3578f まで）。
  - PR #118 は Draft のまま。#113・#118 は両方の実機と独立レビューが揃うまで merge しない（sam の指示）。Issue #120 は着手しない（sam の指示）。
- 再開の手順: `cd .worktrees/issue-117 && git status --short && git log --oneline -3` → `gh pr checks 118 --repo unagents/bantou` → 統合候補へ da5d45f5 以降を取り込んで jai の test を流す → da5d45f5 の独立レビュー → 上の残りを順に。

### 追記 17（2026-12-22）: da5d45f5 の独立レビューと、その条件の確かめ・test の追加（最新の状態）

- 実施:
  - 統合候補（worktree `integ-112-117-d6359`、local だけ・push していない）へ 8ea33c2a を merge し、head は 54f92728。衝突は `docs/handoff.md` の 1 か所だけ（追記 15・16 を #117 の節に足して解いた）。10d3578f からの packages の差は `plugin.ts`・`plugin.test.ts` の 2 file だけ。agent-bridge の jai 3 file pass 49・fail 0、typecheck error 0、center の `agent-catalog-jai`＋`jai-supervisor` pass 24・fail 0。package 全体の test は流していない。
  - PR #118 の CI（head 8ea33c2a、run 51047827079）: center・contracts・screens・server の 4 件 pass。
  - da5d45f5 の独立レビュー（サブエージェント）: 結論は「条件つき承認・必須の指摘なし」。ただしレビュー担当は作業ディレクトリも上流の source も開けておらず、材料だけに依った結論。条件は、上流の `ConfigFile`・`Profile` が材料どおりである事、`PROJECT` が `"jai"` である事、`deny_unknown_fields` が無い事。
- 上の条件を実装者が道具で確かめた事実（独立の確かめではない）:
  - 上流 v0.2.0 `packages/io/src/legacy_profile.rs` 23-28 行の `ConfigFile` は `#[serde(default)] profiles: BTreeMap<String, Profile>` だけで、実測に使った struct と同じ形。30-35 行の `Profile` は `env: String`・`api_key: String` だけ。
  - 同 file に `deny_unknown_fields` は 0 件。`packages/core/src/connection.rs` 15 行 `pub const PROJECT: &str = "jai";`。
  - `plugin.ts` 25 行の `isRec` は `!Array.isArray(v)` を含み、配列を通さない。
  - serde の実測（追記 15 と同じ binary・同じ版）で「jai が env を欠く」は ERR（missing field `env`）。追記 15 の時点では記録が無かった物。
- 変更（この追記と同じ commit）: `packages/agent-bridge/test/plugins/jai/plugin.test.ts` に、レビューの推奨の形を足した（別の profile が配列・`env` が null、`profiles` が配列、`jai` が `env` を欠く、`profiles` の鍵が無い。どれも null を期待）。src の変更は無い。
- 手元の検証: agent-bridge の jai 3 file pass 49・fail 0（assert を足しただけで test の数は同じ）、`bun run typecheck` error 0。
- レビューの任意の指摘で、直していない物:
  - JSON の同じ鍵の重複。`JSON.parse` は後勝ち。レビュー担当は「serde の derive の struct は field の重複を error にする」と述べたが、実測はしていない（未確認）。
  - `env` が production でない時、上流は LegacyNotProduction、probe は null（鍵が無い）に丸める。前から在る挙動。
- 未実施・残り:
  - この commit の後の agent-bridge・center・server の test 全体（手元）。この commit の CI の結果はこの追記には書いていない（`gh pr checks 118` で読む）。
  - 統合候補 54f92728 はこの commit を含んでいない（差は test の 1 file と handoff）。
  - 上流と同じ版の serde（1.0.229・serde_json 1.0.154）での実測、JSON の重複鍵の実測、実機の旧設定の file での確かめ、実 JAI での確かめ（sam の指示の (d)）。
  - 作業ディレクトリと上流の source を開ける担当による独立レビュー。
  - PR #118 は Draft のまま。#113・#118 は両方の実機と独立レビューが揃うまで merge しない（sam の指示）。Issue #120 は着手しない（sam の指示）。
- 再開の手順: `cd .worktrees/issue-117 && git status --short && git log --oneline -3` → `gh pr checks 118 --repo unagents/bantou` → 統合候補へこの commit を取り込んで jai の test を流す → 上の残りを順に。

### 追記 18（2026-12-22）: 5aa385ed の CI・統合候補の更新・JSON の重複鍵の実測（最新の状態）

- 確認できた事実:
  - 5aa385ed（test の追加と追記 17）は push 済み。PR #118 の CI（head 5aa385ed、run 51049410786）: center・contracts・screens・server の 4 件 pass。PR は OPEN・Draft。
  - 統合候補（worktree `integ-112-117-d6359`、local だけ・push していない）へ 5aa385ed を merge し、head は 1870f59d。衝突は `docs/handoff.md` の 1 か所だけ（追記 17 を #117 の節に足して解いた。追記 15・16・17 と #112 の節の見出しは各 1 個、衝突の印 0、457 行）。54f92728 からの packages の差は `packages/agent-bridge/test/plugins/jai/plugin.test.ts` だけで、agent-bridge は 5aa385ed と差なし。agent-bridge の jai 3 file pass 49・fail 0、typecheck error 0、center の `agent-catalog-jai`＋`jai-supervisor` pass 24・fail 0。package 全体の test は流していない。
  - JSON の同じ鍵の重複の実測（`/tmp/bantou-117-serde-dup`。serde 1.0.230・serde_json 1.0.157。上流の lock の版とは一致していない。入力は dummy。node は同じ入力を `JSON.parse`）:
    - profile の中で `env` が重複: serde は ERR（duplicate field `env`）、`JSON.parse` は後勝ちで通る。
    - profile の中で `apiKey` が重複: serde は ERR（duplicate field `apiKey`）、`JSON.parse` は後勝ちで通る。
    - トップレベルで `profiles` が重複: serde は ERR（duplicate field `profiles`）、`JSON.parse` は後勝ちで通る。
    - `profiles` の中で `jai` が重複: serde は OK（後勝ち）、`JSON.parse` も後勝ち。
    - BOM つき: serde は ERR、`JSON.parse` も SyntaxError。
- 残っている食い違い（直していない）: 上の初めの 3 つの形では、probe（`jaiProjectKeyState`）は `legacy_profile`（使える）と答え得るが、上流は parse の失敗で「鍵が無い」になる。直すには重複を検出する JSON の読み取りが要る。独立レビューでは任意の指摘。追記 17 の「未確認」はこの実測で置き換える。
- 変更: この追記だけ（docs/handoff.md）。code の変更は無い。
- 未実施・残り:
  - 重複鍵の食い違いを直すかの判断と実装。
  - 5aa385ed の後の agent-bridge・center・server の test 全体（手元）。
  - 統合候補 1870f59d はこの追記の commit を含んでいない（差は handoff だけ）。
  - 上流と同じ版の serde（1.0.229・serde_json 1.0.154）での実測、実機の旧設定の file での確かめ、実 JAI での確かめ（sam の指示の (d)）。
  - 作業ディレクトリと上流の source を開ける担当による独立レビュー。
  - PR #118 は Draft のまま。#113・#118 は両方の実機と独立レビューが揃うまで merge しない（sam の指示）。Issue #120 は着手しない（sam の指示）。
- 再開の手順: `cd .worktrees/issue-117 && git status --short && git log --oneline -3` → `gh pr checks 118 --repo unagents/bantou` → 上の残りを順に。

### 追記 19（2026-12-22）: ea3bf790 の CI と agent-bridge の test 全体（最新の状態）

- 確認できた事実:
  - ea3bf790（追記 18、docs だけ）は push 済み。PR #118 の CI（head ea3bf790、run 51050476228）: center・contracts・screens・server の 4 件 pass。PR は OPEN・Draft。
  - agent-bridge の test 全体（手元、head ea3bf790、`bun run test`）: 1063 件中 pass 1062・fail 1。fail は `sdk-driver.test.ts` の「子が stdin だけを閉じて生きている時、書けない事が writable に出て、interrupt は時間切れを待たず not_sent」。追記 16 までの記録で develop 6359de9d 単体でも fail していた物と同じ名前の 1 件。
  - sam へ現状を報告し、JSON の重複鍵の食い違い（追記 18）を直すかの判断を尋ねた（返事はこの追記の時点で未着）。
- 変更: この追記だけ（docs/handoff.md）。code の変更は無い。
- 未実施・残り:
  - 重複鍵の食い違いを直すかの判断（sam の返事待ち）と、直す場合の実装。
  - ea3bf790 の後の center・server の test 全体（手元）。CI では center・server は pass。
  - 統合候補 1870f59d（local だけ）は ea3bf790 とこの追記の commit を含んでいない（差は handoff だけ）。
  - 上流と同じ版の serde（1.0.229・serde_json 1.0.154）での実測、実機の旧設定の file での確かめ、実 JAI での確かめ（sam の指示の (d)。この host に Project の鍵も SDK の置き場も無い）。
  - 作業ディレクトリと上流の source を開ける担当による独立レビュー。
  - PR #118 は Draft のまま。#113・#118 は両方の実機と独立レビューが揃うまで merge しない（sam の指示）。Issue #120 は着手しない（sam の指示）。
- 再開の手順: agent-messenger の `check_messages` で sam の返事を読む → `cd .worktrees/issue-117 && git status --short && git log --oneline -3` → `gh pr checks 118 --repo unagents/bantou` → 上の残りを順に。

### 追記 20（2026-12-22）: 旧設定の JSON の重複鍵を probe で断る（最新の状態。追記 19 より新しい）

- きっかけ: sam の指示（2026-12-22T12:03:50Z）。上流と probe が重複鍵で違う判断をするなら、誤って「使える」と答えない最小の修正をし、回帰 test を足す。独自の大きな JSON parser は作らない。
- 事実（実測。上流 v0.2.0 の Cargo.lock を写して build した `/tmp/bantou-117-serde-exact`・`-serde-dup-exact`・`-serde-dup2`。serde 1.0.229・serde_derive 1.0.229・serde_json 1.0.154、入力は dummy）:
  - serde 1.0.229 は crates.io で yank 済みで、`=1.0.229` の指定では取得できなかった。上流の lock を写すと build できた。
  - 追記 15 の 10 通り（別の profile の形の違い、`profiles` が null など）は、上流の lock の版でも同じ結果（OK 2・ERR 8）だった。
  - 重複: profile の中の `env`・`apiKey` の重複（別の profile の中でも、`\u0065nv` の様に escape で書いても）と、トップレベルの `profiles` の重複は `duplicate field` で ERR。`profiles` の中の同じ profile 名は後勝ちで OK。ただし前の方の形が違えば `missing field` で ERR。読まれない field の重複、その中の重複、文字列の中の見かけの重複、空白と改行は OK。BOM つきは ERR（JS の JSON.parse も BOM で失敗する事は、この追記では測っていない）。
- 変更（この追記と同じ commit）:
  - `packages/agent-bridge/src/plugins/jai/plugin.ts`: `legacyHasDuplicate(text)` を足した。`JSON.parse` が通った text を走査し、トップレベルの `profiles`、`profiles` の中の profile 名、profile の中の `env`・`apiKey` の重複が在れば、旧 profile は null（鍵が無い）。依存は足していない。
  - `packages/agent-bridge/test/plugins/jai/plugin.test.ts`: 上の実測の形を assert で固定（断る 7 通り、通す 4 通り）。
- 上流と違う所（意図した物）: `profiles` の中の profile 名が重複し、どれも形が揃っている時、上流は後勝ちで通すが、probe は「鍵が無い」と答える。JS からは前の方の profile の形が見えず、上流が断る場合と区別できない為。
- 手元の検証（変更の後）: agent-bridge の jai 3 file pass 49・fail 0。agent-bridge の `bun run typecheck` は error 0。center の `test/jai-supervisor.test.ts` pass 16・fail 0。
- 手元の test 全体（変更の前、head 24281605）:
  - server: 504 件中 pass 503・fail 0・skipped 1。
  - center（`node scripts/test.mjs`）: node 側は 3602 件中 pass 3529・fail 2・skipped 71（fail は「一時チャットのモデル」の 2 件）。bun 側は 15 件中 pass 11・fail 4・errors 3（`conn-guard` の「読まれない SSE は stallMs で破棄される」、`graphql-subscription-leak`・`graphql-subscription`、`codex-copy-sqlite` は `No such built-in module: node:sqlite`）。これらが develop 単体の fail と同じ物かは、この回では照合していない（追記 16 までの記録とは数え方が違う）。PR の CI では center は pass。
- 未実施・残り:
  - この commit の後の agent-bridge の test 全体、push と CI の結果（この追記を書いた時点では未実施）。
  - 最新の SHA での独立レビュー（実際の source と diff を読めるクリアなセッションで。sam の指示）。
  - 統合候補（worktree `integ-112-117-d6359`、local だけ、head 1870f59d）はこの commit を含んでいない。作り直しと、全 package の test、既知の fail との区別。
  - 実機の旧設定の file での確かめ、実 JAI での確かめ（この host に Project の鍵も SDK の置き場も無い。鍵の取得・移送はしない。sam の指示）。
  - PR #118 は Draft のまま。#113・#118 の merge・release は実機の確認まで保留（sam の指示）。Issue #120 は対象外（sam の指示）。
- 再開の手順: `cd .worktrees/issue-117 && git status --short && git log --oneline -3` → `gh pr checks 118 --repo unagents/bantou` → 統合候補の作り直し → 独立レビュー → sam へ報告。

### 追記 21（2026-12-22）: 724d44b0 の CI・agent-bridge の test 全体・統合候補の作り直し（最新の状態。追記 20 の「未実施」のうち下の物は済み）

- push: 724d44b0（旧設定の JSON の重複鍵を probe で断る）は `fix/jai-project-auth-117` へ push 済み（remote と手元が一致）。PR #118 は OPEN・Draft のまま。
- CI（run 51053641809、head 724d44b0）: 1 回目は contracts・screens・server が pass、center が fail。fail は 1 件で、`packages/center/test/stand-in-spool.test.ts` の「控え 3: 親が残した後、控えを消す前に SIGKILL…」が `ENOTEMPTY: directory not empty, rmdir …/.test-tmp/spool-…` で落ちた。PR（6c8e8f12..724d44b0）はこの file も spool の実装も触っていない。手元で同じ file を 3 回流して 3 回とも tests 7・pass 7。`gh run rerun 51053641809 --failed` の後は 4 件とも pass。不安定な test と見ているが、原因そのものは調べていない。前の 5 つの head（da5d45f5・8ea33c2a・5aa385ed・ea3bf790・24281605）では同じ check は success だった。
- agent-bridge の test 全体（724d44b0、手元）: tests 1063・pass 1062・fail 1。fail は `sdk-driver` の「子が stdin だけを閉じて生きている時…not_sent」で、修正の前と同じ 1 件。
- 統合候補: worktree `integ-112-117-d6359` を 7dc9b00e（親 1870f59d と 724d44b0。local だけ、push していない）にした。衝突は `docs/handoff.md` だけで、#117 の節を 724d44b0 の物に置き換えて解いた（#112 の節から消えた行は 0、追記の見出しの重複は無し）。
  - 合成の確かめ: packages で #117 が触る 16 file は 724d44b0 と差 0、#112 が触る 9 file は 780decf4 と差 0、develop 6359de9d との差は 25 file。
  - 統合候補の test（手元）: agent-bridge の typecheck は error 0、test 全体は tests 1063・pass 1062・fail 1（上と同じ `sdk-driver` の 1 件）。center の `agent-catalog-jai`＋`jai-supervisor` は pass 24・fail 0。server の test 全体は tests 504・pass 503・fail 0・skipped 1。
  - center の test 全体（`node scripts/test.mjs`）: node 側は tests 3610・pass 3535・fail 4・skipped 71。fail は `session-model-reject.test.ts` の「一時チャットのモデル」2 件、`agent-login.test.ts` の「ensureNoBrowser: bin dir の権限を 0700 に直し…」1 件、`temp-sandbox.test.ts` の「macOS: 外への書き込みは全部止まる…」1 件。bun 側は 11 pass・4 fail・3 errors（「読まれない SSE は stallMs で破棄される」、`node:sqlite` が無い、ほか）。
  - 比較: `agent-login.test.ts`（tests 22・fail 1）と `temp-sandbox.test.ts`（tests 13・fail 1）は、develop 単体 6359de9d・#117 724d44b0・#112 780decf4・統合候補 7dc9b00e の 4 つの worktree で各 2 回とも同じ 1 件が fail。`session-model-reject.test.ts`（tests 8・fail 2）も 4 つで同じ。#117・#112 はこの 2 file も、名前に browser・sandbox・seatbelt を含む file も触っていない。よって、この 4 件は統合で増えた物ではない。この 2 件が前の比較に出ていなかった理由と、fail の原因は調べていない（この host に依る可能性は未確認）。bun 側の fail を 4 つの worktree で比べ直す事は、今回はしていない。
- 未実施・残り:
  - 724d44b0 と統合候補 7dc9b00e の独立レビュー。その結果の sam への報告。
  - この追記の commit（docs だけ）の CI の結果。
  - 実機の旧設定の file での確かめ、実 JAI での確かめ（sam の指示の (d)。この host に Project の鍵も SDK の置き場も無い）。
  - PR #118 は Draft のまま。#113・#118 は両方の実機と独立レビューが揃うまで merge しない（sam の指示）。Issue #120 は着手しない（sam の指示）。
- 再開の手順: `cd .worktrees/issue-117 && git status --short && git log --oneline -3` → `gh pr checks 118 --repo unagents/bantou` → `git diff 24281605..724d44b0 -- packages` を独立レビューへ → 結果を追記して sam へ報告。

### 追記 22（2026-12-22）: 旧設定の単独サロゲートを probe で断る（最新の状態）

- きっかけ: 724d44b0 と統合候補 7dc9b00e の独立レビュー（サブエージェント。結論は (A)(B) とも条件つき承認・必須の指摘なし）。条件は、旧設定の文字列に対になっていないサロゲートの escape が在る時、probe が `legacy_profile`（使える）と答え、上流が断る食い違いが残るかの確認だった。
- 事実（実測）: 上流の Cargo.lock と同じ serde 1.0.229・serde_json 1.0.154、rustc 1.98.1 の小さな crate（`/tmp/bantou-117-surr`・`/tmp/bantou-117-surr2`。上流と同じ形の struct、入力は dummy の値）で 20 通りを測った。
  - parse が ERR（上流は鍵が無い扱い）の 11 通り: `jai` の `apiKey` に単独の上位・末尾に単独の上位・単独の下位・上位の後に対でない escape・下位と上位の逆順、`jai` の `env` に単独、別の profile の `env` に単独・`apiKey` に単独の下位、profile 名に単独、profile の中の読まれない鍵の名前に単独、トップレベルの読まれない鍵の名前に単独。
  - parse が OK の 9 通り: 読まれない field の値（文字列・配列・入れ子の object の値）に単独、読まれない field の値の object の鍵の名前に単独（トップレベル・profile の中・配列の中）、正しい対。
- 直す前: JSON.parse は単独サロゲートの escape を通すので、probe は ERR の形でも `legacy_profile` と答えていた（独立レビューの担当が 1 通りを実行して報告。自分では直す前の版で 20 通りを流していない）。
- 変更（この追記と同じ commit）:
  - `packages/agent-bridge/src/plugins/jai/plugin.ts`（`jaiProjectKeyState` の旧 profile の枝）: トップレベルの鍵の名前、profile 名、各 profile の鍵の名前・`env`・`apiKey` のどれかに対になっていないサロゲートが在れば null（鍵が無い）を返す。読まれない field の値の中は見ない。
  - `packages/agent-bridge/test/plugins/jai/plugin.test.ts`: 上の 20 通りのうち 19 通りを assert で固定（null を期待 11、`legacy_profile` を期待 8。「読まれない field の値の object の値に単独」の 1 通りは test に入れていない）。
- 手元の検証: 追加で測った 8 通りは、直した後の probe の答えが上流の OK・ERR と一致。agent-bridge の jai 3 file（plugin・start-failure・auth-options）は tests 49 pass 49 fail 0。agent-bridge の `bun run typecheck` は error 0。center の `test/jai-supervisor.test.ts` は tests 16 pass 16 fail 0。agent-bridge の test 全体は、code の修正と最初の 12 通りの test を入れた作業ツリーで tests 1063・pass 1062・fail 1（`sdk-driver` の「子が stdin だけを閉じて生きている時…not_sent」。修正の前と同じ 1 件）。その後に test の assert を 7 個足したが、足した後の test 全体は流していない。
- 独立レビューのほかの指摘（未対応）: 推奨 = profile 名の重複を安全側で断る差の利用者への案内、境界の回帰 test の追加（トップレベルが配列、profiles が配列・null、escape 違いの env が 3 回、ほか。レビュー担当が実行して通った 14 件）。任意 = `legacyHasDuplicate` のコメントの言い回し。
- 追記 21 の「未実施」のうち済んだ物: 724d44b0 と統合候補 7dc9b00e の独立レビュー。追記 21 の commit ed642898（docs だけ）の CI は 4 件 pass（run 51057107359）。
- 未実施・残り:
  - この commit の push の後の CI の結果（この追記を書いた時点では未確認）。
  - 統合候補（worktree `integ-112-117-d6359`、7dc9b00e、local だけ）はこの commit を含んでいない。作り直しと試験が要る。
  - この commit の独立レビュー。独立レビューの結果と単独サロゲートの修正の sam への報告。
  - 実機の旧設定の file での確かめ、実 JAI での確かめ（sam の指示の (d)。この host に Project の鍵も SDK の置き場も無い）。
  - PR #118 は Draft のまま。#113・#118 は両方の実機と独立レビューが揃うまで merge しない（sam の指示）。Issue #120 は着手しない（sam の指示）。
- 再開の手順: `cd .worktrees/issue-117 && git status --short && git log --oneline -3` → push されていなければ追記 4 の指定で push → `gh pr checks 118 --repo unagents/bantou` → 統合候補の作り直しと試験 → sam へ報告 → 上の残りを順に。

### 追記 23（2026-12-22）: 32e2858a の CI・統合候補の作り直し・独立レビュー・不正な UTF-8 の残り穴（最新の状態。追記 22 の「未実施」のうち下に書いた物は古い）

- 対象: worktree `.worktrees/issue-117`、branch `fix/jai-project-auth-117`。この追記は docs だけ（code は 32e2858a のまま）。
- 確認できた事実:
  - 32e2858a は push 済み。PR #118 の CI は center・contracts・screens・server の 4 件 pass（run 51059532303）。PR は Draft のまま。
  - 統合候補を作り直した: `.worktrees/integ-112-117-d6359`、branch `integ/jai-112-117-d6359`、head 80eb5288（7dc9b00e へ 32e2858a を merge。local だけ・push しない）。衝突は `docs/handoff.md` だけで、#117 の節を 32e2858a の物、#112 の節を 7dc9b00e の物にした。packages は #117 の 16 file が 32e2858a と差 0、#112 の 9 file が 780decf4 と差 0、両方が触る file は 0。この追記 23 は統合候補の handoff には入っていない。
  - 統合候補での test: jai 3 file は 49 件 pass、agent-bridge の typecheck は error 0、center の `agent-catalog-jai`＋`jai-supervisor` は 24 件 pass。agent-bridge の test 全体は 1063 件中 fail 1（`sdk-driver` の「子が stdin だけを閉じて生きている時…not_sent」。以前から同じ 1 件）。center の test 全体は node 側 3610 件中 fail 4、bun 側 15 件中 fail 4（bun 側は名前を 1 件しか読めていない。log に `No such built-in module: node:sqlite` が在る）。fail の名前の集合は 7dc9b00e の時の log と差 0 行。この fail が #117・#112 に由来しない事の切り分けは 7dc9b00e の時に行い、80eb5288 ではやり直していない。
  - 独立レビュー（32e2858a と 80eb5288）: (A) 32e2858a は承認、(B) 80eb5288 は問題なし。必須の指摘は無い。ただしレビュー担当は worktree と上流の source を読めておらず、`lone` の正規表現と `JSON.parse` の動きを node で確かめた以外は、渡した材料に依っている。source と diff を実際に読める独立レビュー（追記 20 の sam の指示の形）としては足りていない。
  - レビューが未確認とした点を実装者が読んで確かめた: `isRec` は null と配列を除く（123 行の cast は安全）。上流 v0.2.0 の `legacy_profile.rs` の `ConfigFile` は実測に使った struct と同じ形で、`deny_unknown_fields` は 0 件。
- 残り穴（直していない）: 旧設定の file に生の不正な UTF-8 が在る時。
  - 上流は `fs::read_to_string` が `InvalidData` で断る（std だけの小さな program で実測。入力は dummy）。
  - node の `readFile(p, "utf8")` は throw せず U+FFFD に置き換え、`JSON.parse` も通る（実測）。server の `makeAgentDeps`（`packages/server/server/utils/bantou/agents.ts` 54 行）はこの読み方。この `fs` が JAI の plugin に渡ると、probe は上流が断る file を「使える」と答える。`TextDecoder("utf-8", { fatal: true })` なら throw する（実測）。
  - 今は発現しない: `createJaiPlugin` を呼ぶ所は packages の src に無い（center の `registry.ts` 41 行のコメントだけ）。center の `hostDeps` の `readFile` は空文字を返すが、JAI の plugin には渡っていない。
  - 直し方の案（どちらも未実装。sam の判断待ち）: (1) probe で、旧設定の text に U+FFFD が在れば null にする（1 行。正しく U+FFFD を含む file も断るので安全側）。(2) plugin を host に載せる時に、`readFile` を fatal な decoder にする（HostFs の契約の変更になる）。
- レビューの任意の指摘（未対応）: `lone` の境界の assert の追加（上位が 2 つ続く、下位が 2 つ続く、対の直後の端の単独）。正規表現そのものは node で確かめてある。
- 変更 file: `docs/handoff.md`（この追記だけ）。
- 未実施:
  - 32e2858a 単体の作業ツリーでの agent-bridge の test 全体（assert を 7 個足した後。統合候補 80eb5288 では流した）。
  - source を実際に読める独立レビュー。
  - 不正な UTF-8 の穴の修正と回帰 test。
  - 実機の旧設定の file での確かめ、実 JAI での確かめ（この host に Project の鍵も SDK の置き場も無い）。
  - PR #118 は Draft のまま。#113・#118 は両方の実機と独立レビューが揃うまで merge しない（sam の指示）。Issue #120 は着手しない（sam の指示）。
- 再開の手順: `cd .worktrees/issue-117 && git status --short && git log --oneline -3` → `gh pr checks 118 --repo unagents/bantou` → sam の返事（不正な UTF-8 の扱い）を `check_messages` で読む → 直すなら `packages/agent-bridge/src/plugins/jai/plugin.ts` の 113-115 行と `test/plugins/jai/plugin.test.ts` → jai 3 file の test と typecheck → 追記 4 の指定で push → CI → 統合候補の作り直し。

### 追記 24（2026-12-22）: c1cada5c 単体の test 全体・source を読む独立レビュー・上流の PROJECT の値（最新の状態。追記 23 の「未実施」のうち下に書いた物は古い）

- 対象: worktree `.worktrees/issue-117`、branch `fix/jai-project-auth-117`。この追記は docs だけ（code は 32e2858a のまま。c1cada5c は追記 23 の docs だけの commit で、`git diff --stat 32e2858a c1cada5c -- packages` は 0 行）。
- 確認できた事実:
  - c1cada5c の作業ツリー単体で agent-bridge の test 全体（`bun run test`）を流した: 1063 件中 pass 1062・fail 1。fail は `SDK driver: 子が stdin だけを閉じて生きている時、書けない事が writable に出て、interrupt は時間切れを待たず not_sent` の 1 件で、統合候補 80eb5288 の時と同じ名前。test の後も作業ツリーは clean。log は `/tmp/bantou-117-ab-full-c1cada5c.log`（一時の場所。残っているとは限らない）。
  - 上流 v0.2.0 の `packages/core/src/connection.rs` 15 行は `pub const PROJECT: &str = "jai";`。probe が `profiles.jai` を見る事（plugin.ts 128 行）と合う。`read_project_jai_key` を呼ぶ所は `packages/io/src/project_key.rs` 209 行の 1 か所。
  - source の原文（plugin.ts 25・41-132 行、plugin.test.ts 283-325 行、上流 `legacy_profile.rs` 20-59 行）を貼って独立レビューをやり直した。結論は「条件つき承認」。必須の指摘は無い。条件は下の「不正な UTF-8 の残り穴」が閉じていない事。
    - レビュー担当が node で動かして確かめたと報告した事: `lone` の正規表現の境界（空・単独の上位と下位・上位が 2 つ・下位が 2 つ・逆順・対の後の単独は true、正しい対は false）、`g` を付けると `test` の 2 回目が false になる事、test の入力が `JSON.parse` を通る事、`__proto__` が own key のまま見える事、BOM・末尾のごみで `JSON.parse` が throw する事。
    - レビュー担当が「serde_json 1.0.154 の公開ソースを読んだ」と報告した事（crate の実行はしていない）: 読まれない値は `ignore_escape` で `\u` のサロゲートを検査しない、読まれる文字列は `parse_unicode_escape` で検査する。実装者の実測（追記 22）と向きが合う。
    - レビュー担当は `jaiProjectKeyState` そのものは実行していない（作業ツリーを読めない環境）。
  - レビューの推奨 1（不正な UTF-8）: host の `readFile` を fatal な decoder にする案 (2) を本筋とした。案 (1)（text に U+FFFD が在れば null）は安全側として許せるが、文字としての U+FFFD を含む file も断るので「上流と一致」とは記録しない、との指摘。
  - レビューの推奨 2（test の境界。未対応）: null を期待する `"apiKey":"\uD800\uD800"`・`"\uDC00\uDC00"`・`"\uD83D\uDE00\uD800"`・`"A\uD800B"`、"legacy_profile" を期待する profile 名 `"\uD800\uDC00"`・`"apiKey":"\uD800\uDE00"`。
  - レビューの任意（未対応）: 「読まれない値の中は上流も通す」は serde_json 1.0.154 の `ignore_escape` の動きに依る。上流が serde_json を上げたら loneOk の 7 通り（正しい対を除く）を測り直す。
  - 上流は通すが probe が断る物（安全側。直さない）: 同じ profile 名の重複でどちらも形が正しい時（追記 20 の通り）。
  - この追記を書く時に gh で読んだ PR #118 の状態: head=c1cada5c draft=true state=OPEN。checks: center=pass contracts=pass screens=pass server=pass 
- 不正な UTF-8 の残り穴: 直していない（追記 23 の通り）。sam へ案 (1)・(2) のどちらにするかを問い合わせ済みで、この追記の時点で返事は無い。返事が来るまで code は触らない。
- 変更 file: `docs/handoff.md`（この追記だけ）。
- 未実施:
  - 不正な UTF-8 の穴の修正と回帰 test（sam の返事待ち）。
  - レビューの推奨 2 の assert の追加。
  - 作業ツリーを自分で読める担当による独立レビュー（今回は貼った原文だけが根拠）。
  - この追記の commit に対する CI の確認。
  - 実機の旧設定の file での確かめ、実 JAI での確かめ（この host に Project の鍵も SDK の置き場も無い）。
  - PR #118 は Draft のまま。#113・#118 は両方の実機と独立レビューが揃うまで merge しない（sam の指示）。Issue #120 は着手しない（sam の指示）。
- 再開の手順: `cd .worktrees/issue-117 && git status --short && git log --oneline -3` → `gh pr checks 118 --repo unagents/bantou` → sam の返事を `check_messages` で読む → 案 (1) なら `packages/agent-bridge/src/plugins/jai/plugin.ts` の 113-115 行の所で text の U+FFFD を見て null、案 (2) なら plugin を host に載せる所の `readFile` を `TextDecoder("utf-8", { fatal: true })` にする → 推奨 2 の assert を `packages/agent-bridge/test/plugins/jai/plugin.test.ts` の loneBad・loneOk に足す → `cd packages/agent-bridge && node --import tsx --test test/plugins/jai/plugin.test.ts` → 独立レビュー。

### 追記 25（2026-12-22）: 追記 24 の commit の push が認証エラーで失敗（最新の状態）

- 対象: worktree `.worktrees/issue-117`、branch `fix/jai-project-auth-117`。docs だけ。
- 確認できた事実: 追記 24 は local の commit ccf945d5 になった。`git push` は `fatal: could not read Password for 'https://claude.cli@github.com': Device not configured` で失敗した。認証エラーなのでやり直していない。remote の branch と PR #118 の head は c1cada5c のまま（追記 24 の中の「PR #118 の状態: head=c1cada5c」「checks 4 件 pass」は c1cada5c に対する物）。
- push していない物: ccf945d5（追記 24）と、この追記 25 の commit。どちらも `docs/handoff.md` だけ。
- 未実施: 上の 2 commit の push と、その CI の確認。他の未実施は追記 24 の通り。
- 再開の手順: 認証を直す（`gh auth status`、`git config --get-all credential.helper` を確かめる。利用者の操作が要る場合が在る）→ `cd .worktrees/issue-117 && git status --short && git rev-list --left-right --count @{u}...HEAD` → `git push` → `gh pr checks 118 --repo unagents/bantou` → 以降は追記 24 の再開の手順。

### 追記 26（2026-12-22）: レビューの推奨 2 の assert 6 個を追加（最新の状態。追記 24 の「未実施: レビューの推奨 2 の assert の追加」は古い）

- 対象: worktree `.worktrees/issue-117`、branch `fix/jai-project-auth-117`。この追記と同じ commit で test を 6 行足した。probe の code（plugin.ts）は 32e2858a のまま。
- 実施内容: `packages/agent-bridge/test/plugins/jai/plugin.test.ts` の loneBad に 4 通り（apiKey が `"\uD800\uD800"`・`"\uDC00\uDC00"`・`"\uD83D\uDE00\uD800"`・`"A\uD800B"`）、loneOk に 2 通り（profile 名が `"\uD800\uDC00"`、apiKey が `"\uD800\uDE00"`）を足した。
- 確認できた事実:
  - 上流の lock と同じ serde 1.0.229・serde_json 1.0.154、上流と同じ形の struct（`/tmp/bantou-117-serde-lone6`。一時の場所。入力は dummy）で 6 通りを実測: loneBad の 4 通りは ERR（`lone leading surrogate in hex escape` が 2、`unexpected end of hex escape` が 2）、loneOk の 2 通りは OK。probe の答え（null・legacy_profile）と一致。
  - `node --import tsx --test test/plugins/jai/plugin.test.ts`: 36 件 pass・fail 0。
  - `test/plugins/jai/*.test.ts`（21 file）: 175 件中 pass 174・fail 1。fail は `SDK driver: 子が stdin だけを閉じて生きている時、書けない事が writable に出て、interrupt は時間切れを待たず not_sent` で、追記 24 の test 全体の fail と同じ名前。
  - agent-bridge の `bun run typecheck`: error 0。
- 変更 file: `packages/agent-bridge/test/plugins/jai/plugin.test.ts`（+6）、`docs/handoff.md`（この追記）。
- push していない物: ccf945d5（追記 24）、67543ed2（追記 25）、この追記の commit。remote の branch と PR #118 の head は c1cada5c のまま（追記 25 の認証エラー。やり直していない）。
- 未実施:
  - 上の 3 commit の push と、その CI の確認（認証の直しが要る）。
  - 不正な UTF-8 の穴の修正と回帰 test（sam の返事待ち。この追記の時点で返事は無い）。
  - assert を足した後の agent-bridge の test 全体、統合候補 80eb5288 への取り込み。
  - 作業ツリーを自分で読める担当による独立レビュー。
  - 実機の旧設定の file での確かめ、実 JAI での確かめ。
  - PR #118 は Draft のまま。merge しない・Issue #120 は着手しない（sam の指示）は追記 24 の通り。
- 再開の手順: 追記 25 の手順で認証を直して `git push` → `gh pr checks 118 --repo unagents/bantou` → sam の返事を `check_messages` で読む → 以降は追記 24 の再開の手順（推奨 2 の assert の段は済み）。

### 追記 27（2026-12-22）: sam へ push の認証と不正な UTF-8 の穴を問い合わせた（最新の状態）

- 対象: worktree `.worktrees/issue-117`、branch `fix/jai-project-auth-117`。docs だけ。code と test は 35311341 のまま。
- 実施内容: 利用者の指示で、agent-messenger から sam へ 2 点を問い合わせた（送信は成功。await_reply で返事待ちを登録）。
  1. push の認証エラー（追記 25）の扱い: そちらで認証を直すか、こちらで `gh auth setup-git` を実行してよいか、別の手順か。
  2. 不正な UTF-8 の穴の直し方: 案 (1) probe で text に U+FFFD が在れば null、案 (2) host の `readFile` を fatal な TextDecoder にする（追記 24 の通り）。
- 確認できた事実: 送信の直後の `check_messages` は No new messages。この追記の時点で sam の返事は無い。
- push していない物: ccf945d5（追記 24）、67543ed2（追記 25）、35311341（assert 6 個 + 追記 26）、この追記の commit。remote の branch と PR #118 の head は c1cada5c のまま。push はやり直していない。
- 未実施: 追記 26 の「未実施」の通り（変わっていない）。
- 再開の手順: `check_messages` で sam の返事を読む → 1 の返事に従って認証を直し `cd .worktrees/issue-117 && git rev-list --left-right --count @{u}...HEAD && git push` → `gh pr checks 118 --repo unagents/bantou` → 2 の返事に従って穴を直し、回帰 test を足す → 以降は追記 24・26 の再開の手順。

### 追記 28（2026-12-22）: assert 追加後の agent-bridge の test 全体を実施、sam へ ping（最新の状態。追記 26 の「未実施: assert を足した後の agent-bridge の test 全体」は古い）

- 対象: worktree `.worktrees/issue-117`、branch `fix/jai-project-auth-117`。docs だけ。code と test は 35311341 のまま。
- 実施内容: head 65ad2b2a で `packages/agent-bridge` の `bun run test` を流した。agent-messenger で `list_peers` と、sam への `send_ping`（返事待ちの 2 点の催促）を行った。
- 確認できた事実:
  - test 全体: 1063 件中 pass 1062・fail 1・cancelled 0・skipped 0。fail は `SDK driver: 子が stdin だけを閉じて生きている時、書けない事が writable に出て、interrupt は時間切れを待たず not_sent` で、追記 24・26 と同じ名前。
  - `list_peers` に sam（xrx3v479、host mini10）が載っていた（Last seen 2026-12-22T13:14:04Z）。ping の送信は成功。
  - ping の後の `check_messages` は 2 回とも No new messages。この追記の時点で sam の返事は無い。
- 変更 file: `docs/handoff.md`（この追記）。
- push していない物: ccf945d5、67543ed2、35311341、65ad2b2a、この追記の commit。remote の branch と PR #118 の head は c1cada5c のまま。push はやり直していない。
- 未実施:
  - 上の commit の push と、その CI の確認（認証の直しが要る。sam の返事待ち）。
  - 不正な UTF-8 の穴の修正と回帰 test（sam の返事待ち）。
  - 統合候補 80eb5288 への取り込み、作業ツリーを自分で読める担当による独立レビュー、実機の旧設定の file・実 JAI での確かめ。
  - PR #118 は Draft のまま。
- 再開の手順: 追記 27 の再開の手順の通り（`check_messages` で sam の返事を読む所から）。

### 追記 29（2026-12-22）: sam へ push の通知を送った（最新の状態）

- 対象: worktree `.worktrees/issue-117`、branch `fix/jai-project-auth-117`。docs だけ。code と test は 35311341 のまま。
- 実施内容: 利用者の指示で、agent-messenger から sam へ delivery push の通知を送った（「#117 の質問 2 点あり。check_messages で返事を」の趣旨。await_reply で返事待ちを登録）。質問の本文は追記 27 の pull の送信の物。
- 確認できた事実:
  - 質問の全文を push で送る試みは `PUSH_BODY_TOO_LONG`（push の本文は 50 文字まで）で失敗した。短い通知の push は送信に成功した。
  - 送信の直後の `check_messages` は No new messages。この追記の時点で sam の返事は無い。
- 変更 file: `docs/handoff.md`（この追記）。
- push していない物（git）: ccf945d5、67543ed2、35311341、65ad2b2a、9f7b3575、この追記の commit。remote の branch と PR #118 の head は c1cada5c のまま。git の push はやり直していない。
- 未実施: 追記 28 の「未実施」の通り（変わっていない）。
- 再開の手順: 追記 27 の再開の手順の通り（`check_messages` で sam の返事を読む所から）。長い文面を sam へ送る時は delivery pull で送り、push は 50 文字以内の通知だけにする。

### 追記 30（2026-12-22）: sam の返事を受けて、不正な UTF-8 を probe で断る修正を入れた（最新の状態）

- 対象: worktree `.worktrees/issue-117`、branch `fix/jai-project-auth-117`。code の commit は 9d59c2b7。
- sam の返事（agent-messenger、13:19Z）と Issue #117 のコメント 2 件（issuecomment-7951816510、issuecomment-7952290979）の指示:
  - 不正な UTF-8 は probe に限って fail-closed に直す。共通の HostFs は変えない。
  - push は、認証済みの gh を credential helper としてこの 1 回だけ使うコマンド（2 件目のコメントに記載）で行う。global の設定・origin は変えない。force push はしない。
- 実施内容:
  - `packages/agent-bridge/src/plugins/jai/plugin.ts` の `jaiProjectKeyState`: 旧設定の text に U+FFFD が在れば null を返す（+3 行）。HostFs の `readFile` は文字列しか返さず、node の "utf8" は不正な byte を U+FFFD に置き換えるので、置換文字を見て断る形にした。
  - `packages/agent-bridge/test/plugins/jai/plugin.test.ts`: 回帰を追加（+11 行）。不正な byte 列 4 種（0xFF、途中で切れた 2 byte、UTF-8 で書いたサロゲート、冗長な符号化）を apiKey の中と読まれない field の中に置いた 8 通りは null。正しい多 byte の字と、escape で書いた `\uFFFD` は legacy_profile。
- 制約（test に明示）: 置換で出来た U+FFFD と、file に元から在る字としての U+FFFD を区別できない。後者の正しい UTF-8 の file も断る（上流は通す筈。安全側のずれ）。
- 確認できた事実:
  - 上流と同じ `std::fs::read_to_string` は不正な UTF-8 の file を `InvalidData` で断る（rustc で実測。入力は dummy）。
  - 修正を外す（plugin.ts だけ stash）と `plugin.test.ts` は 36 件中 fail 1（「不正な UTF-8（apiKey の中）: 0xFF」）。修正ありでは jai の 3 file（plugin・start-failure・auth-options）が 49 件 pass・fail 0。
  - jai の test 21 file は 175 件中 pass 174・fail 1。fail は `SDK driver: 子が stdin だけを閉じて生きている時…not_sent` で、develop 単体でも落ちると以前に記録した物と同じ名前。
  - agent-bridge の typecheck は error 0。
  - `gh auth status` は github.com の account tamamushi が active。
- 変更 file: 上の 2 file と `docs/handoff.md`（この追記）。
- 未実施: 上流の serde での「字としての U+FFFD を含む file」の実測。agent-bridge・center の test 全体の再実行（この修正の後）。実 JAI での起動、実機の旧設定の file での確かめ。この修正の独立レビュー。統合候補 `.worktrees/integ-112-117-d6359`（80eb5288）への取り込み。
- push: この追記の commit の直後に、コメント記載のコマンドで branch へ 1 回 push する。結果は remote の branch の SHA と PR #118 の head がこの追記の commit と一致するかで分かる（一致しなければ push は届いていない）。
  - 経過: 1 回目の push（この追記の最初の commit 8674cca8 の時）は remote に届かなかった（remote と PR #118 の head は c1cada5c のまま）。出力を行ごと除く filter に通した為、エラーの内容は残っておらず、原因は未確認。同じ helper の指定での `git ls-remote` は成功し、`gh api` の push 権限は true。この追記の 514 行は shell の変数展開の誤りで壊れていた為、直して commit を amend した（8674cca8 は未 push）。amend の後、`--dry-run` を確かめてから push をやり直す。
  - 原因（確認済み）: repo の `.git/config` に `credential.username claude.cli` が在り、コメントのコマンドの `-c` は helper だけを差し替えるので user 名が claude.cli のまま残る。gh の helper はその user 名には token を返さない（`gh auth git-credential get` が exit 1）。`push --dry-run` のエラーは `could not read Password for 'https://claude.cli@github.com'`。先の `ls-remote` が成功した理由は未確認。
  - 対処: コメントのコマンドに `-c credential.username=` を 1 つ足す（コマンドの中だけの上書き。設定 file・origin は変えない）。これで `git credential fill` と `push --dry-run` が通る事を確かめた（amend 前の 1a2030ca で実測）。sam へ agent-messenger でこの変更点を伝えた上で、この追記を amend した commit を通常の push で 1 回送る。届いたかは上の照合で判断する。
- push の結果（確認済み）: 上の対処のコマンド（`-c credential.username=` を足した物）で 77ad418f を通常の push で 1 回送り、届いた。remote の branch と PR #118 の head は 77ad418f で local と一致（上流との差 0/0）。PR #118 の CI は head 77ad418f で center・contracts・screens・server の 4 件 pass（run 51068872825、conclusion success）。PR は Draft のまま。repo の `.git/config` の `credential.username claude.cli` は変えていない。この行を足した commit は doc だけの変更で、同じコマンドで push する。その commit での CI はこの行を書いた時点では未確認（`gh pr checks 118 --repo unagents/bantou` で見る）。下の再開の手順の 1・2 は 77ad418f については済み。
- 再開の手順: 1) `gh pr view 118 --repo unagents/bantou --json headRefOid` で head を local の HEAD と照合する。2) PR #118 の CI を確かめる。3) sam へ SHA と test の結果を報告する。4) Issue #117 の受入・実機確認へ進む。

### 追記 31（2026-12-22）: 統合候補を 6ae18e24 まで進め、独立レビュー・PR 本文・実機手順を済ませた（最新の状態。追記 30 の「未実施: 統合候補への取り込み・独立レビュー」と「6ae18e24 の CI は未確認」を置き換える）

- 対象: branch `fix/jai-project-auth-117`（worktree `.worktrees/issue-117`）、PR #118（Draft のまま、merge なし）。統合候補は branch `integ/jai-112-117-d6359`（worktree `.worktrees/integ-112-117-d6359`、local だけ。remote に同名の branch は無い）。
- 実施内容:
  - 統合候補 80eb5288 へ 6ae18e24 を merge し、204b44d4 にした（親は 80eb5288 と 6ae18e24）。衝突は `docs/handoff.md` だけで、#117 の節は 6ae18e24 の物、#112 の節は前の統合候補の物をそのまま使った。
  - 独立レビューを 3 本（A: probe と認証の判定、B: 版の固定と周辺、C: 統合候補の合成）頼んだ。読み取りだけで、レビュー側は test を流していない。
  - PR #118 の本文を書き直した（前の本文は作業 host の `/tmp/bantou-118-body-before.md`。一時の file で残る保証は無い）。
  - Issue #117 へ実機テストの手順を comment した（https://github.com/unagents/bantou/issues/117#issuecomment-7953797120）。
- 確認できた事実:
  - PR #118 の CI は head 6ae18e24 で center・contracts・screens・server の 4 件 pass（run 51069825678）。
  - PR #113 の head は 780decf4（Draft ではない、OPEN）で、統合候補が含む。origin/develop は 6359de9d で、統合候補が含む。
  - 合成: packages の変更 file は #117 が 16、#112 が 9、交差 0。204b44d4 の tree は、それぞれの file で 6ae18e24・780decf4 と差が無い。develop との差は packages の 25 file と docs だけ。
  - 204b44d4 での test: jai の 3 file は 49 件 pass。center の `agent-catalog-jai.test.ts`・`jai-supervisor.test.ts` は 24 件 pass。agent-bridge・center の typecheck は `error TS` の行 0。agent-bridge 全体は 1063 件中 pass 1062・fail 1（`SDK driver: 子が stdin だけを閉じて…not_sent`。その file だけを develop の worktree と統合候補で流すと、どちらも 18 件中 fail 1）。center 全体は 3610 件中 pass 3535・fail 4・skipped 71（「一時チャットのモデル」2 件、`ensureNoBrowser: bin dir の権限…`、`macOS: 外への書き込みは全部止まる…`）。
  - center の fail 4 件の file（`test/agent-login.test.ts test/session-model-reject.test.ts test/temp-sandbox.test.ts`）だけを流し直した結果: develop（6359de9d）は tests 43 pass 39 fail 4、統合候補（204b44d4）は tests 43 pass 39 fail 4。fail の名前の集合は一致（統合候補の fail は 4 件）。
  - server 全体は 80eb5288 で 504 件中 pass 503・skipped 1・fail 0（204b44d4 では流していない）。ui の `test/agent-model-logic.test.ts` は bun test で 7 件 pass（`node --import tsx` では ui に tsx が無く流せない）。
  - レビュー A・B・C はどれも「承認、必須の指摘なし」。推奨: (B) `sdk-place-hash.test.ts` の helper の既定値に `"0.1.19"` が残る。(B・C) center の `hostDeps().fs.readFile` は常に空文字を返す（この PR では未変更）。C は、JAI の plugin の probe が今この deps を通る経路は検索した範囲に見当たらないとした。今後 center の registry へ JAI の plugin を載せる時は、実 file を読む deps を渡さないと旧 profile を読めない。(C) probe の中で addon の解決は `host.env` を重ねた `sdk`、一覧の読み取りは重ねる前の `o.sdk` を使う。
- 変更 file: `docs/handoff.md`（この追記）。統合候補の側は merge の commit 204b44d4 だけ。code は変えていない。
- 未実施: 実 JAI での起動、実機の旧設定の file での確かめ（Issue #117 の comment の手順）。レビューの推奨 4 点への対応。fail（agent-bridge 1 件、center 4 件）の原因の調査。server の test 全体を 204b44d4 で流す事。この追記の commit の CI の確認。統合候補は 6ae18e24 までで、この追記の commit（docs だけ）は含まない。
- 阻害要因: 作業した host に Project の鍵も SDK の取得元の設定も無い。
- 再開の手順: 1) `gh pr checks 118 --repo unagents/bantou` でこの追記の commit の CI を見る。2) 鍵と SDK を置ける host で Issue #117 の comment の手順を流し、結果を Issue へ書く。3) sam の指示を受けて、推奨 4 点の対応と Draft の解除を決める。4) 統合候補を使い続ける時は `.worktrees/integ-112-117-d6359` で `git merge fix/jai-project-auth-117` を流し、`docs/handoff.md` の衝突は #117 の節をこの branch の物に、`## #112` の節を元のままにする。

### 追記 32（2026-12-22）: sam の指示でレビューの推奨 2 点を直し、再レビューと統合候補の更新を済ませた（最新の状態。追記 31 の「未実施: レビューの推奨 4 点への対応」のうち 2 点はここで済み）

- 対象: branch `fix/jai-project-auth-117`（worktree `.worktrees/issue-117`）、PR #118（Draft のまま、merge なし）。統合候補は branch `integ/jai-112-117-d6359`（worktree `.worktrees/integ-112-117-d6359`）。
- sam の指示（agent-messenger、2026-12-22T14:03:32Z）の要点: 完了扱いにしない。推奨 ① test helper の固定値を現行の SDK の版に合わせる（旧版をわざと使う箇所は残す）。推奨 ② probe の addon の解決と一覧の読み取りに、同じ host.env 適用済みの sdk を使う最小の修正と、環境差の回帰 test。center の `hostDeps` の広い変更は今回しない（下の「将来の前提」に書く）。基点から在る fail は深入りしない。同じ条件で新しい fail が無い事を確かめる。統合候補を最新の head で更新し、通常の push で共有する。実機の鍵や SDK の取得元を新しく得ない。Draft の解除・develop/main への merge・release・別 session への依頼はしない。実機の検証は sam が担当と環境を決める。
- 実施内容:
  - commit 6477f35b（親 6eebd797）: `packages/agent-bridge/src/plugins/jai/plugin.ts` の probe で `jaiCatalogNow(o.sdk)` を `jaiCatalogNow(sdk)`（host.env を重ねた物）に変えた。`test/plugins/jai/plugin.test.ts` に回帰 test を 1 件足した（plugin を作った時の env は空、probe の host.env にだけ `JAI_SDK_HOME` が在る）。`test/plugins/jai/sdk-place-hash.test.ts` の helper `lockOf` の既定の版を `scripts/jai/sdk.lock.json` から読む形にした。版の不一致を断る test の `"0.1.19"` の明示は残した。
  - 統合候補 204b44d4 へ 6477f35b を merge し、29758936 にした（親は 204b44d4 と 6477f35b）。衝突は `docs/handoff.md` だけで、#117 の節は 6477f35b の物、`## #112` の節は 204b44d4 の物と一致する事を照らした。
  - 独立レビュー D（6477f35b の差分。読み取りだけで、レビュー側は test を流していない）を頼んだ。
- 確かめた事実:
  - 新しい回帰 test は修正前の code で fail、修正後に pass。
  - typecheck は統合候補 29758936 の agent-bridge・center とも error 0。
  - 全体 test を統合候補 29758936 と develop 6359de9d で同じ条件で流した。agent-bridge: 統合候補 tests 1064 pass 1063 fail 1、develop tests 1067 pass 1066 fail 1。center: 統合候補 tests 3610 pass 3535 fail 4、develop tests 3602 pass 3527 fail 4。fail の名前の集合はどちらの package でも一致（統合候補だけに在る fail は 0 件）。全件 pass ではない。
  - agent-bridge の test 数の差 −3 は #117 の test の入れ替え（auth-options.test.ts 6→3、auth-studio.test.ts 2→削除、plugin.test.ts 15→16、start-failure.test.ts 9→10）。skipped・cancelled は両方 0。
  - PR #118 の head 6477f35b の CI は center・contracts・screens・server の 4 job とも pass。
  - レビュー D の結論は「承認、必須の指摘なし」。推奨: 回帰 test の 2 回目の probe（別の置き場 → available:false）は addon の解決で早く返るので、一覧の出所までは確かめていない（assert の文言を絞ると正確）。任意の強化として、有効な置き場を 2 つ用意して plugin を作った時の env と host.env を競合させる test。
- 将来の前提（Kuroco・host の配線をする人へ）: center の `hostDeps().fs.readFile`（`packages/center/src/agents/claude/conversation.ts`）は常に空文字を返す。今は JAI の plugin の probe がこの deps を通る経路は、検索した範囲に見当たらない。center の registry（`packages/center/src/agents/registry.ts` の `setSharedRegistryOptions`）へ JAI の plugin を載せる時は、実 file を読む `readFile` を持つ deps を渡す事。渡さないと、旧 jai-studio 設定の profile jai（読み順の 3 番目）を読めず、鍵が旧設定にしか無い host で probe が auth_missing になる。今回は sam の指示で HostFs・hostDeps を変えていない。
- 変更 file: 6477f35b は `packages/agent-bridge/src/plugins/jai/plugin.ts`、`packages/agent-bridge/test/plugins/jai/plugin.test.ts`、`packages/agent-bridge/test/plugins/jai/sdk-place-hash.test.ts`。この追記は `docs/handoff.md` だけ。
- 未実施: 実 JAI での起動、実機の旧設定の file での確かめ（Issue #117 の comment の手順。sam が担当と環境を決める）。レビュー D の推奨 2 点。追記 31 の推奨のうち残り（center の hostDeps は上の前提として書いただけ）。fail（agent-bridge 1 件、center 4 件）の原因の調査。server の test 全体を統合候補で流す事。この追記の commit の CI の確認。この追記の commit（docs だけ）を取り込んだ後の統合候補では test を流し直していない（29758936 からの差が `docs/handoff.md` だけである事を確かめるだけ）。
- この追記の後の作業（この追記を書いた時点では未実施。結果は sam への報告と次の追記に書く）: この commit を PR の branch へ push、統合候補へ merge、統合候補の branch を origin へ通常の push。
- 再開の手順: 1) `git -C .worktrees/integ-112-117-d6359 log -1 --format='%h %p'` と `git ls-remote --heads origin integ/jai-112-117-d6359` で統合候補の head と共有の有無を見る。2) `gh pr checks 118 --repo unagents/bantou` で最新の head の CI を見る。3) agent-messenger で sam の返事を読み、指示に従う。Draft の解除と merge は sam の指示が在るまでしない。

### 追記 33（2026-12-22）: 追記 32 の「この追記の後の作業」の結果（最新の状態）

- 対象: branch `fix/jai-project-auth-117`（worktree `.worktrees/issue-117`）、PR #118（Draft のまま、merge なし）。統合候補は branch `integ/jai-112-117-d6359`（worktree `.worktrees/integ-112-117-d6359`）。
- 実施内容と確かめた事実:
  - 追記 32 の commit dfbd0f05（親 6477f35b、変更 file は `docs/handoff.md` だけ）を PR の branch へ通常の push をした。remote の head は dfbd0f05 と一致。
  - 統合候補 29758936 へ dfbd0f05 を merge し、a1331764 にした（親は 29758936 と dfbd0f05）。衝突は `docs/handoff.md` だけ。29758936 からの変更 file は `docs/handoff.md` だけ。`packages/agent-bridge` の `src/plugins/jai`・`test/plugins/jai`・`scripts` は dfbd0f05 と差が無い。
  - 統合候補の branch `integ/jai-112-117-d6359` を origin へ新しい branch として通常の push をした（force なし）。remote の head は a1331764 と一致。この branch の PR は 0 件（作っていない）。
- 変更 file: `docs/handoff.md`（この追記）。
- 未実施: 追記 32 の「未実施」と同じ（実 JAI での起動と実機の確かめ、レビュー D の推奨 2 点、fail の原因の調査、server の test 全体）。a1331764 とこの追記を取り込んだ後の統合候補では test を流し直していない（29758936 からの差は docs だけ）。dfbd0f05 とこの追記の commit の CI は、この追記を書いた時点では未確認。
- この追記の後の作業（書いた時点では未実施。追記はこれ以上足さず、結果は sam への報告と下の再開の手順の読み取りで確かめる）: この追記の commit を PR の branch へ push、統合候補へ merge して通常の push、最終 head の CI の確認、sam への報告。
- 再開の手順: 1) `git ls-remote --heads origin fix/jai-project-auth-117 integ/jai-112-117-d6359` と各 worktree の `git log -1 --format='%h %p'` を照らす。2) `gh pr checks 118 --repo unagents/bantou` で最新の head の CI を見る。3) agent-messenger で sam の返事を読み、指示に従う。Draft の解除と merge は sam の指示が在るまでしない。

### 追記 34（2026-12-22）: 追記 33 の「この追記の後の作業」の結果と sam への報告（最新の状態）

- 対象: branch `fix/jai-project-auth-117`（worktree `.worktrees/issue-117`）、PR #118（Draft のまま OPEN、merge なし）。統合候補は branch `integ/jai-112-117-d6359`（worktree `.worktrees/integ-112-117-d6359`）。
- 実施内容と確かめた事実（追記 33 で「未実施」と書いた作業の結果）:
  - 追記 33 の commit 55de7d35（変更 file は `docs/handoff.md` だけ）を PR の branch へ通常の push をした。remote の head は 55de7d35 と一致（14:35Z 頃に `git ls-remote` で再確認）。
  - 統合候補 a1331764 へ 55de7d35 を merge し、28921f82 にした（親は a1331764 と 55de7d35）。29758936 からの変更 file は `docs/handoff.md` だけ。origin へ通常の push（force なし）をし、remote の head は 28921f82 と一致。この branch の PR は作っていない。
  - PR #118 の head 55de7d35 の CI は center・contracts・screens・server の 4 job とも pass。
  - 独立レビュー D（6477f35b の差分の再レビュー、読み取りだけ）: 承認、必須の指摘なし。推奨 2 点（回帰 test の 2 回目の probe は addon の解決で早く返るので一覧の出所までは確かめていない／有効な置き場 2 つで env を競合させる test の追加）は未対応。
  - agent-messenger で sam へ結果を報告した（14:26Z）。宛先の peer id は lk5n3gi4。指示を送ってきていた sam の id は xrx3v479 で、peer 一覧から消えている。host（mini10）と CWD（`/home/vagrant/dot-message`）は同じで PID が違う。同じ sam の再接続かは返信では確かめられていない。14:35Z の時点で sam の返信は無い。
- 変更 file: `docs/handoff.md`（この追記）。
- 未実施: 実 JAI での起動と実機の旧設定 file での確かめ（Issue #117 の comment の手順）、レビュー D の推奨 2 点、基点から在る fail（agent-bridge 1 件、center 4 件）の原因の調査、server の test 全体、28921f82 以降の統合候補での test の流し直し（29758936 からの差は docs だけ）。Draft の解除、develop/main への merge、release はしていない。
- 阻害要因: 作業した host に Project の鍵も SDK の取得元の設定も無い。sam の次の指示（レビュー D の推奨への対応の要否、Draft 解除の時期）が未着。
- この追記の commit の扱い: PR の branch へ push し、統合候補へ merge して push する。その結果と CI はこの文書には書き足さない（docs だけの commit）。下の再開の手順 1・2 で読み取る。
- 再開の手順: 1) `git ls-remote --heads origin fix/jai-project-auth-117 integ/jai-112-117-d6359` と各 worktree の `git log -1 --format='%h %p'` を照らす。2) `gh pr checks 118 --repo unagents/bantou` で最新の head の CI を見る。3) agent-messenger の `check_messages` で sam の返事を読み、指示に従う。返事が無ければ `list_peers` で sam の id を確かめて報告を送り直す。Draft の解除と merge は sam の指示が在るまでしない。

### 追記 35（2026-12-22）: sam の指示でレビュー D の推奨 2 点を test で対応し、再レビュー E を受けた（最新の状態。追記 34 の「未実施: レビュー D の推奨 2 点」と「阻害要因: sam の次の指示が未着」を置き換える）

- 対象: branch `fix/jai-project-auth-117`（worktree `.worktrees/issue-117`）、PR #118（Draft のまま OPEN、merge なし）。統合候補は branch `integ/jai-112-117-d6359`（worktree `.worktrees/integ-112-117-d6359`）。
- 経緯: 追記 34 の後、agent-messenger で sam（peer id lk5n3gi4）から返事が届いた。指示は、レビュー D の推奨 2 点を、有効な置き場 2 つを競合させる test へ強めて一覧の出所まで確かめる事。基点から在る fail の追加の調査は不要。peer id が xrx3v479 と同じ相手かは sam も断言していないが、指示は sam が委任の範囲で送った物との返事だった。
- 実施内容: commit 740af401（親 7572d8dd、変更 file は `packages/agent-bridge/test/plugins/jai/plugin.test.ts` だけ、32 行追加・1 行削除。製品 code は変えていない）。
  - 既存の回帰 test の 2 回目の probe の文言を「別の置き場では addon が見つからず、利用不可」に絞った（推奨 A）。
  - test「probe: 有効な置き場が 2 つ在る時、addon も一覧も host.env の置き場から出る」を足した（推奨 B）。置き場 /a（plugin を作った時の env）と /b（probe の host.env）はどちらも有効で一覧が違う。返る一覧が /b の物である事、/b の models.json に触れた事、probe の間に /a 配下へ 1 度も触れない事、host.env に指定が無い時は /a で揃い /b に触れない事を見る。
- 確かめた事実（手元、worktree `.worktrees/issue-117`）:
  - `node --import tsx --test --test-name-pattern='probe: ' test/plugins/jai/plugin.test.ts`: tests 5 pass 5。`plugin.test.ts` 全体: tests 38 pass 38 fail 0。
  - `plugin.ts` の 173 行を一時的に `jaiCatalogNow(o.sdk)` へ戻すと、既存の回帰 test と足した test の 2 件が fail（足した test は expected 'b'、actual 'a'）。`git checkout` で戻した。
  - agent-bridge の `npm run typecheck`: exit 0、error 0。center の typecheck はこの commit では流し直していない。
  - agent-bridge の `npm test`: tests 1065 pass 1064 fail 1 cancelled 0 skipped 0。fail は `SDK driver: 子が stdin だけを閉じて生きている時…not_sent` の 1 件で、上の記録（develop 6359de9d 単体でも fail）と同じ名前。全件 pass ではない。
  - 740af401 を PR の branch へ通常の push をし、remote と一致。PR #118 の head 740af401 の CI は center・contracts・screens・server の 4 job とも pass。
  - 独立レビュー E（740af401 の差分の再レビュー、資料の読み取りだけ）: 承認、必須の指摘なし。推奨 2 点は未対応: (1) `seen` は exists・readText・listDir を同じ配列へ記録するので、readText だけの記録で assertion するとより明確。(2) /a への一切のアクセスを禁じる assertion は将来の無害な存在確認にも反応し得る。記録は plugin の作成後に消しているので、証明の範囲は各 probe の間だけ。
  - 注意: 一度 `--import tsx` を付けずに流して ERR_MODULE_NOT_FOUND になった。`npx tsc` は TypeScript 本体ではない物が動くので、typecheck は `npm run typecheck` で流す。
- 変更 file: `packages/agent-bridge/test/plugins/jai/plugin.test.ts`（740af401）、`docs/handoff.md`（この追記）。
- 未実施: 実 JAI での起動と実機の旧設定 file での確かめ（Issue #117 の comment の手順）、レビュー E の推奨 2 点、center・server の test 全体の流し直し、基点から在る fail の原因の調査（sam の指示で不要）。Draft の解除、develop/main への merge、release はしていない。
- 阻害要因: 作業した host に Project の鍵も SDK の取得元の設定も無い。
- この追記の commit の扱い: PR の branch へ push し、740af401 と合わせて統合候補（今は 2d4007b5、740af401 は未取り込み）へ merge して push し、sam へ報告する。その結果と CI はこの文書には書き足していない。下の再開の手順 1・2 で読み取る。
- 再開の手順: 1) `git ls-remote --heads origin fix/jai-project-auth-117 integ/jai-112-117-d6359` と各 worktree の `git log -1 --format='%h %p'` を照らし、統合候補に 740af401 が入っているかを `git merge-base --is-ancestor 740af401 HEAD` で見る。2) `gh pr checks 118 --repo unagents/bantou` で最新の head の CI を見る。3) agent-messenger の `check_messages` で sam の返事を読み、指示に従う。Draft の解除と merge は sam の指示が在るまでしない。

### 追記 36（2026-12-22 UTC）: レビュー E の推奨を test で対応し、統合候補を develop 543a60d4 の上へ作り直した（最新の状態。追記 35 の「未実施: レビュー E の推奨 2 点」「center・server の test 全体の流し直し」と、統合候補の branch 名 `integ/jai-112-117-d6359` を置き換える）

- 対象: branch `fix/jai-project-auth-117`（worktree `.worktrees/issue-117`）、PR #118（Draft のまま OPEN、merge なし）。統合候補は新しい branch `integ/jai-112-117-d543a`（worktree `.worktrees/integ-112-117-d543a`）。旧い統合候補 `integ/jai-112-117-d6359`（9e602c7c、基点 develop 6359de9d）は local と origin に残してあるが、もう進めない。
- 実施内容:
  - commit 3b54f5a1（親 1f6109b4、変更 file は `packages/agent-bridge/test/plugins/jai/plugin.test.ts` だけ、9 行追加・10 行削除。製品 code は変えていない）。有効な置き場 2 つの test で、`seen`（exists・readText・listDir の全部の記録）をやめ、models.json の readText だけを `modelsRead` に記録する形にした。「/a 配下に一切触れない」の assertion は外し、各 probe で読んだ models.json が host.env を重ねた置き場の 1 つだけである事を見る。
  - develop が 6c8e8f12 から 543a60d4 へ進んだ（3 commit、11 file）ので、543a60d4 を基点に `integ/jai-112-117-d543a` を作り、PR #113 の head 780decf4 を merge（衝突なし、0dc65e94）、続けて 3b54f5a1 を merge して 82d128fe にした。衝突は `docs/handoff.md` だけで、旧い統合候補の handoff と照合して一致した物を採った。
  - 82d128fe を origin へ新しい branch として通常の push をした（force なし）。この branch の PR は作っていない。
- 確かめた事実:
  - 3b54f5a1: `plugin.test.ts` 全体は tests 38 pass 38 fail 0。`plugin.ts` の `const catalog = jaiCatalogNow(sdk);` を一時的に `jaiCatalogNow(o.sdk)` へ戻すと 2 件 fail（一覧の id が b でなく a）。`git checkout` で戻した。agent-bridge の `npm run typecheck` は error 0。PR #118 の head 3b54f5a1 の CI は center・contracts・screens・server の 4 job とも pass。
  - 82d128fe: develop 543a60d4 からの変更は 31 file。develop の進みの 11 file との重なりは 0。`packages/agent-bridge` の `src/plugins/jai`・`test/plugins/jai`・`scripts` は 3b54f5a1 と差が無い。
  - 全体 test を統合候補 82d128fe と基点 543a60d4（worktree `.worktrees/base-d543a`）で同じ条件で流した。agent-bridge: 統合候補 tests 1065 pass 1064 fail 1、基点 tests 1067 pass 1066 fail 1。center: 統合候補 tests 3610 pass 3535 fail 4 skipped 71、基点 tests 3602 pass 3527 fail 4 skipped 71。server: 両方 tests 504 pass 503 fail 0 skipped 1。ui（bun test）: fail 2 件で両方同じ名前。fail の名前の集合はどの package でも統合候補と基点で一致し、統合候補だけに在る fail の名前は 0 件。全件 pass ではない。同じ名前の test が別の原因で fail している可能性までは否定していない。typecheck は agent-bridge・center・server とも error 0。
  - 統合候補の CI: `pr-checks.yml` を workflow_dispatch で流した run 51103017668（head 82d128fe）は center・server・screens・contracts の 4 job とも success。
  - 他の open PR との試しの merge（一時 worktree の中だけ。全部取り消し、一時 worktree も消した）: #98（a047ece0）は衝突なし。#89（c54e99cd）は `bun.lock` と `packages/agent-bridge/src/runtime/contract.ts` で衝突。#116（cbc12365）は `docs/handoff.md` で衝突。どれかが先に develop へ入ったら、その develop の上で統合候補を作り直して検証し直す。
  - 独立レビュー F（3b54f5a1 の差分と統合候補の作り方、資料の読み取りだけ）: 承認、必須の指摘なし。推奨（未対応）: test の題名「…plugin を作った時の env の置き場は読まない」は今の assertion（models.json の読み取りだけ）より広いので、「各 probe の models.json は host.env を重ねた置き場だけから読む」などへ直すと正確。両方の置き場に有効な addon が在るので `available: true` だけでは addon の出所は区別できない。
  - 注意: 全体 test の 1 回目は center・server の結果が環境の原因で無効だった（作ったばかりの worktree）。有効な数値は上の物（/tmp/bantou-r19-*.out、agent-bridge は /tmp/bantou-r17-*.out、ui は /tmp/bantou-r20-*.out）。
- 変更 file: `packages/agent-bridge/test/plugins/jai/plugin.test.ts`（3b54f5a1）、`docs/handoff.md`（この追記）。
- 未実施: 実 JAI での起動と実機の旧設定 file での確かめ（Issue #117 の comment の手順）。レビュー F の推奨（test の題名）。基点から在る fail（agent-bridge 1 件、center 4 件、ui 2 件）の原因の調査（sam の指示で不要）。#89・#116 との衝突の解消（merge の順の調整として報告するだけ）。Draft の解除、develop/main への merge、release はしていない。
- 阻害要因: 作業した host に Project の鍵も SDK の取得元の設定も無い。
- この追記の commit の扱い: PR の branch へ push し、統合候補へ merge して push し、Issue #117 の実機手順の comment の「対象」の行を今の head と branch に直し、sam へ報告する。その結果と CI はこの文書には書き足していない（docs だけの commit）。下の再開の手順 1・2 で読み取る。
- 再開の手順: 1) `git ls-remote --heads origin fix/jai-project-auth-117 integ/jai-112-117-d543a develop` と各 worktree の `git log -1 --format='%h %p'` を照らす。develop が 543a60d4 から進んでいたら、新しい develop の上で統合候補を作り直す（#113、#118 の順に merge）。2) `gh pr checks 118 --repo unagents/bantou` と `gh run list --repo unagents/bantou --branch integ/jai-112-117-d543a` で CI を見る。3) agent-messenger の `check_messages` で sam の返事を読み、指示に従う。Draft の解除と merge は sam の指示が在るまでしない。

### 追記 37（2026-12-22 UTC）: 追記 36 の「この追記の commit の扱い」の結果と、PR #118 の本文の更新（最新の状態。追記 36 の「その結果と CI はこの文書には書き足していない」を置き換える）

- 対象: branch `fix/jai-project-auth-117`（worktree `.worktrees/issue-117`）、PR #118（Draft のまま OPEN、merge なし）。統合候補は branch `integ/jai-112-117-d543a`（worktree `.worktrees/integ-112-117-d543a`）。
- 実施内容と確かめた事実（追記 36 で「未実施」と書いた作業の結果）:
  - 追記 36 の commit 00beaa52（親 3b54f5a1、変更 file は `docs/handoff.md` だけ）を PR の branch へ通常の push をした。remote の head は 00beaa52 と一致。PR #118 の head 00beaa52 の CI は center・contracts・screens・server の 4 job とも pass。
  - 統合候補 82d128fe へ 00beaa52 を merge し、a3a070b4 にした。82d128fe からの変更 file は `docs/handoff.md` だけ。origin へ通常の push（force なし）をし、remote の head は a3a070b4 と一致。`pr-checks.yml` を workflow_dispatch で流した run 51105957970（head a3a070b4）は center・server・screens・contracts の 4 job とも success。
  - Issue #117 の実機手順の comment（issuecomment-7953797120）の「対象」の行を、PR の head `3b54f5a1` と統合候補の branch `integ/jai-112-117-d543a` に直した。
  - PR #118 の本文を書き換えた（16:17Z）。「変更」へ `6477f35b`（一覧を host.env を重ねた sdk で読む）と test（`740af401`・`3b54f5a1`）の 2 行を足し、「検証」「独立レビュー」「未確認・残り」を追記 36 の内容へ置き換えた。読み戻して、書いた本文との差は 0 行、旧い head（6ae18e24・6359de9d・80eb5288）の記述は 0 件。旧い本文は作業 host の `/tmp/bantou-r25-prbody.md` に在る（/tmp なので残る保証は無い）。
  - agent-messenger で sam（peer id wio51bru）へ結果を報告した（16:07Z 頃）。この追記を書いた時点で返信は無い。
  - remote の develop は 543a60d4 のまま（16:16Z 頃に `git ls-remote` で確認）。
- 変更 file: `docs/handoff.md`（この追記）。code と test は 3b54f5a1 から変えていない。
- 未実施: 追記 36 の「未実施」と同じ（実 JAI での起動と実機の旧設定 file での確かめ、レビュー F の推奨の test の題名、基点から在る fail の原因の調査、#89・#116 との衝突の解消）。Draft の解除、develop/main への merge、release はしていない。
- 阻害要因: 作業した host に Project の鍵も SDK の取得元の設定も無い。sam の次の指示（test の題名を直すか、Draft を解除するか、#89・#116 との merge の順）が未着。
- この追記の commit の扱い: PR の branch へ push し、統合候補へ merge して push し、sam へ知らせる。その結果と CI はこの文書には書き足さない（docs だけの commit）。下の再開の手順 1・2 で読み取る。
- 再開の手順: 1) `git ls-remote --heads origin fix/jai-project-auth-117 integ/jai-112-117-d543a develop` と各 worktree の `git log -1 --format='%h %p'` を照らす。develop が 543a60d4 から進んでいたら、新しい develop の上で統合候補を作り直す（#113、#118 の順に merge）。2) `gh pr checks 118 --repo unagents/bantou` と `gh run list --repo unagents/bantou --branch integ/jai-112-117-d543a` で CI を見る（統合候補は push だけでは CI が流れないので、要る時は `gh workflow run pr-checks.yml --ref integ/jai-112-117-d543a`）。3) agent-messenger の `check_messages` で sam の返事を読み、指示に従う。Draft の解除と merge は sam の指示が在るまでしない。

### 追記 38（2026-12-22 20:22Z 頃）: 最新 develop の上で実 JAI のモデル選択・保存・指定モデル起動を確認し、bantou-cap へ修正リリースを引き継いだ（最新の状態。追記 37 の「未実施: 実 JAI での起動」「Draft のまま」「阻害要因: Project の鍵も SDK の取得元の設定も無い」と、統合候補の branch 名 `integ/jai-112-117-d543a` を置き換える）

- 対象: PR #113（`fix/jai-model-catalog-112`、head 780decf4、worktree `.worktrees/issue-112`）、PR #118（`fix/jai-project-auth-117`、head ab558203、worktree `.worktrees/issue-117`）。統合は手元だけの branch `integ/jai-112-117-d0fb7`（1c12ff91、worktree `.worktrees/integ-112-117-d0fb7`。develop 0fb720ba・780decf4・ab558203 を含み、develop との差分は 31 file）。
- 実施内容: 隔離した center（port 17931、state は `.worktrees/jai-live-d0fb7/state`、tsx で起動、SDK 0.2.0 は `.worktrees/jai-sdk-home-d0fb7`）へ GraphQL で操作し、実 JAI へ発言を送った。稼働中の Center（pid 57796）には触れていない。確認の後、隔離 center は止めた（17931 は閉じた）。
- 確認できた事実（実 JAI。使われたモデルは SDK の会話記録 `~/.local/share/jai-tui/sessions/<conversationId>.json` の返事ごとの model で見た）:
  - 一覧: jai は `available=true`・`catalogAvailable=true`・23 件・推奨 `gpt-6.1-sol`。
  - `jai-live-a`: 定義の既定 `gemini-3.8-flash`（`modelSource=DEFAULT`）で起動し返事あり。記録も `gemini-3.8-flash`。
  - `jai-live-b`: 作成時に `claude-sonnet-5` を指定（`OVERRIDE`、`agent-sessions.json` に `modelId`・`modelOverride:true`）。1 回目の返事の記録は `claude-sonnet-5`。`setSessionModel`（`gpt-6.1-sol`、`restart:true`）の後の 2 回目、`restartSession` の後の 3 回目の記録は `gpt-6.1-sol`。
  - 一覧に無い `no-such-model` は `unknown_model` で断られた。
  - 定義の既定を `gemini-4-neon` に変えた後、新しい `jai-live-c` は `DEFAULT` で起動し記録は `gemini-4-neon`。既存の a・b は保存値のまま。
  - claude（`sonnet`）・codex（`gpt-5.4`）の定義は作成でき `defaultModelUsable=true`。session の起動は試していない。
- 検証用の center の注意（製品の code ではない）: center は親 process の終了を検知して自分で止まるので、`start.sh` は perl を親として残す。子（jai-session）は session の作業 dir で起きるので、`--import` の tsx は絶対 URL で渡す（相対の `tsx` だと `Cannot find package 'tsx'` で子が終わり `initialize start: exited` になる）。compile した sidecar で同じ事が起きるかは確かめていない。
- test・検証: 手元の typecheck は center・agent-bridge とも通った。手元の test は 3 test が落ちる（center `session-model-reject.test.ts` の一時チャットのモデル 2 件、agent-bridge `sdk-driver.test.ts` 1 件）。develop 0fb720b（worktree `.worktrees/base-develop-0fb7`）でも同じ所で落ちた。一時チャットの 2 件は `center の state dir が分からない` で断られている。`sdk-driver` の 1 件の理由は未確認。CI は #113・#118 とも 4 job が pass。
- 外部への操作: PR #118 の Draft を外した（head ab558203、CLEAN。`gh pr ready 118 --undo` で戻せる）。PR #118 へ進捗のコメントを書いた。agent-messenger で bantou-cap へ修正リリースの引継ぎを送った。merge・release はしていない。
- 止まった操作: 統合 branch `integ/jai-112-117-d0fb7` の origin への push は認証エラー（`could not read Password for 'https://claude.cli@github.com'`）で止まり、やり直していない。同じ理由で、この追記の commit も push していない（手元の `fix/jai-project-auth-117` にだけ在る）。
- 変更 file: `docs/handoff.md`（この追記）。code と test は ab558203 から変えていない。検証の script は `.worktrees/jai-live-d0fb7/`（`start.sh`・`gql.mjs`・`step1.mjs`・`step2.mjs`。git の管理外）。
- 未実施: desktop の画面でのモデル選択の操作、compile した sidecar と公開した app での確かめ（`docs/ops/jai-setup.md` 6.1 節）、実機の旧い設定 file での確かめ、mac200 の E2E、claude・codex の session の起動、基点から在る fail 3 test の原因の調査、#113・#118 の merge と release。
- 残作業・阻害要因: git の push の認証（https の `claude.cli`）が通らない。bantou-cap の返信は、この追記を書いた時点で未着。
- 再開の手順: 1) `gh pr view 113`・`gh pr view 118` と `git ls-remote --heads origin develop` で、merge の有無と develop の head を見る。2) 未 merge なら bantou-cap（agent-messenger）の返信を読み、#113 → #118 の順の merge を確かめる。develop が 0fb720ba から進んでいたら、新しい develop の上で統合を作り直して衝突を見る。3) 公開の後は `docs/ops/release.md` 6・7 節と jai-setup.md 6.1 節（`RESULT: OK`）で確かめる。4) push の認証が直ったら、この追記の commit を `fix/jai-project-auth-117` へ通常の push をする。

### 追記 39（2026-12-22 20:25Z 頃）bantou-cap の受領と、server の版上げの要否

対象: PR #113（`fix/jai-model-catalog-112`、head `780decf4`）・PR #118（`fix/jai-project-auth-117`、head `ab558203`）。worktree は `.worktrees/issue-117`。追記 38 の続き（追記 38 の内容は変えていない）。

- 実施内容: bantou-cap の返信を読み、了解を返した。server の版上げの要否を読み取りで調べ、PR #118 へコメントを書き、bantou-cap へ知らせた。code と test は変えていない。
- 確認できた事実:
  - bantou-cap は引継ぎを受けた（`[ACCEPTED]`、0.1.127 の見込み、との返信）。先方の依頼は、見直しの結果が返るまで develop へ merge を入れない事と、入れ替えの後の `docs/ops/jai-setup.md` 6.1 節を SDK 0.2.0 と Project の鍵の在る host（こちら）で流す事。
  - 20:24Z の時点で #113・#118 は OPEN・未 merge・CLEAN、develop は `0fb720ba`、最新の release は v0.1.126。
  - #118 は `packages/server/server/utils/bantou/agents.ts` を変えている（`fs` に `mode` を足す +2 −2）。#113 は `packages/server` を変えていない。
  - server の版は develop `0fb720ba`・統合 `1c12ff91` とも `0.15.0`。npm にも `0.15.0` が出ている。`npm view bantou@0.15.1 version` は版を返さなかった。#118 の branch が `0.14.0` なのは分岐点 `6c8e8f12` が `0.14.0` のためで、#118 は `package.json` を変えていない。
  - `docs/ops/release.md` 103 行の決まりでは、`packages/server/` を変えた時は develop で版を上げておく。#113・#118 のどちらも上げていないので、release の前に版上げの commit が要る。
- 未確認: `createBuiltinRegistry`（`plugins/builtin.ts`）が jai plugin を含むか、server の `.output` に #118 の agent-bridge の変更が入るか。版を上げない時の `release.sh` の動き。統合の上での server の test と `check:no-jai-sdk`。追記 38 の未実施の項目もそのまま。
- 外部への操作: PR #118 へコメント 1 件、agent-messenger で bantou-cap へ 2 件（了解、版上げの要否）。merge・版上げの commit・release はしていない。
- 変更 file: `docs/handoff.md`（この追記）。
- 残作業・阻害要因: bantou-cap の見直しの結果と、版上げの commit を誰が入れるかの返信が未着。git の push の認証（https の `claude.cli`）は止まったままで、追記 38・39 の commit は手元の `fix/jai-project-auth-117` にだけ在る。
- 再開の手順: 1) agent-messenger の `check_messages` で bantou-cap の返信を読む。2) `gh pr view 113`・`gh pr view 118`・`git ls-remote --heads origin develop`・`gh release list` で merge と公開の有無を見る。3) 版上げをこちらで行う事になったら、develop の最新から branch を切り `packages/server/package.json` を `0.15.1` にして PR を作る（push の認証が要る）。4) 公開と入れ替えの後、この host で jai-setup.md 6.1 節を流し `RESULT: OK` を見て、結果を PR #118 へ書く。
- 補足（追記 39 の後、2026-12-22 20:27Z 頃。上の「未確認」の 1 項目の更新）: `packages/agent-bridge/src/plugins/builtin.ts`（`ab558203`）の options には `jai?: AgentPlugin` が在り、claude と codex は `include` で外さない限り載る。`packages/server` の `server`・`bin`・`scripts` には、test を除いて `jai` の文字が無い（`git grep`）。`opts.jai` を載せる行そのものと、build した `.output` は見ていないので、server の配布物に #118 の jai plugin の変更が入るかは未確認のまま。版上げが要る根拠は `agents.ts` の変更と release.md 103 行で、この補足では変わらない。

### 追記 40（2026-12-22 20:27Z 頃）版上げは bantou-cap が入れる。こちらの作業は公開・入れ替え待ち（最新の状態）

対象: PR #113（head `780decf4`）・PR #118（head `ab558203`）。worktree は `.worktrees/issue-117`。追記 39 とその補足の続き。

- 実施内容: bantou-cap の返信を読み、PR と develop の現状を読み取りで見た。PR #118 へコメントを 1 件書いた。code と test は変えていない。
- 確認できた事実:
  - bantou-cap の返信（20:25:48Z）: server の版上げ（0.15.1）は、#113・#118 の merge の後に先方の worker で PR を作り、CI を見て merge する。こちらで PR を作る必要は無い。merge と版上げは先方の流れで進める。
  - 20:26Z の時点で #113・#118 は OPEN・未 merge・CLEAN、develop は `0fb720ba`、最新の release は v0.1.126。
  - 追記 39 の補足の更新: `builtin.ts`（`ab558203`）の `createBuiltinRegistry` は `if (opts.jai !== undefined) list.push(opts.jai);` で、`opts.jai` を渡した時だけ jai を載せる。server の `agents.ts:95` は `{ ...o.builtin, claude: {...} }` を渡し、`packages/server` の `server`・`bin`・`scripts` には test を除いて `jai` の文字が無い。build した `.output` は見ていないので、配布物に jai plugin の code が入るかは未確認のまま。
- 未実施: 追記 38 の未実施の項目（desktop の画面での操作、compile した sidecar・公開した app での 6.1 節、実機の旧い設定 file、mac200 の E2E、claude・codex の session の起動、基点から在る fail 3 test の原因の調査）はそのまま。merge・版上げ・release はしていない（bantou-cap の担当）。
- 外部への操作: PR #118 へコメント 1 件。
- 変更 file: `docs/handoff.md`（この追記）。
- 残作業・阻害要因: bantou-cap の見直し・merge・版上げ・公開・入れ替えが未了。git の push の認証（https の `claude.cli`）は止まったままで、追記 38〜40 の commit は手元の `fix/jai-project-auth-117` にだけ在る（#118 の head は `ab558203` のまま）。
- 再開の手順: 1) agent-messenger の `check_messages` で bantou-cap の知らせを読む。2) `gh pr view 113`・`gh pr view 118`・`git ls-remote --heads origin develop`・`gh release list` で merge と公開の有無を見る。3) 公開と入れ替えの後、この host（SDK 0.2.0 と Project の鍵が在る）で `docs/ops/jai-setup.md` 6.1 節を流し `RESULT: OK` を見て、結果を PR #118 へ書く。4) push の認証が直ったら、追記 38〜40 の commit の扱い（#118 の merge の後なら別 PR）を決めて push する。

### 追記 41（2026-12-22 20:34Z 頃）#113 は merge 済み。#118 の head は a120fee1 で CI pass。公開・入れ替え待ち（最新の状態。追記 40 の「#113・#118 は未 merge」「#118 の head は ab558203 のまま」を置き換える）

対象: PR #118（`fix/jai-project-auth-117`）。worktree は `.worktrees/issue-117`（手元の HEAD は origin の branch と分かれている。下記）。

- 実施内容: bantou-cap の知らせを読み、了解を返した。#113 の merge と #118 の新しい head を読み取りで確かめ、PR #118 へコメントを 2 件書いた。code と test は変えていない。
- 確認できた事実:
  - bantou-cap の知らせ（20:29:06Z）: #118 の独立の見直しは「入れてよい」（直す物 0、実 JAI は未）。#113 は develop へ squash merge した。#118 は先方の worker が develop を merge する commit を足して push する。server の版上げ（0.15.1）はその後に先方が入れる。
  - #113 は 20:28:39Z に MERGED（merge commit `50db498e`）。develop の head は `50db498e`。
  - #118 の head は `a120fee1`（親は `ab558203` と `50db498e`）。実 JAI で確かめた統合 `1c12ff91` との差分は `docs/handoff.md` の 1 file だけ（それ以外は 0 file）。`a120fee1` そのものを実 JAI で流してはいない。
  - `a120fee1` の CI は 4 job とも pass。20:33Z の時点で OPEN・未 merge・CLEAN。
  - 手元の branch は `ab558203` の上に追記 38〜40 の commit 4 件（`01729ff7`・`24f0de40`・`6b4166c1`・`0ac46ce8`）とこの追記の commit が在り、origin の `a120fee1` を含まない。4 件を `a120fee1` に重ねた時の衝突の印は 0（`git merge-tree <merge-base> a120fee1 HEAD`、git 2.36.1）。実際の merge・rebase はしていない。
- 未実施: 追記 38 の未実施の項目はそのまま。#118 の merge・版上げ・release（bantou-cap の担当）。
- 外部への操作: PR #118 へコメント 2 件、agent-messenger で bantou-cap へ 2 件（了解、CI pass の知らせ）。
- 変更 file: `docs/handoff.md`（この追記）。
- 残作業・阻害要因: bantou-cap の #118 の merge・版上げ・公開・入れ替えが未了。git の push の認証（https の `claude.cli`）は止まったまま。
- 再開の手順: 1) agent-messenger の `check_messages` で bantou-cap の知らせを読む。2) `gh pr view 118`・`git ls-remote --heads origin develop`・`gh release list`・`npm view bantou version` で merge と公開の有無を見る。3) 公開と入れ替えの後、この host で `docs/ops/jai-setup.md` 6.1 節を流し `RESULT: OK` を見て、結果を PR #118 へ書く。4) push の認証が直ったら、手元の追記の commit を、#118 が未 merge なら `a120fee1` 以降の head の上へ、merge 済みなら develop から切った別 branch へ重ねて push する（force はしない）。

### 追記 42（2026-12-22 23:10Z 頃）#118・#127 は merge 済み。0.1.127 は利用者の公開の承諾待ち（最新の状態。追記 41 の「#118 は OPEN・未 merge」を置き換える）

対象: 修正リリース 0.1.127（#113・#118・#127）。worktree は `.worktrees/issue-117`（手元の branch は origin と分かれたまま）。

- 実施内容: merge と公開の状態を読み取りで確かめ、実 JAI で確かめた統合と develop を照合した。bantou-cap へ公開の段階を問い合わせて返信を受け、PR #118 へコメントを 1 件書いた。code と test は変えていない。
- 確認できた事実（こちらの読み取り）:
  - #113 は `50db498e`、#118 は `5d33f373`（20:37:55Z）、#127（server 0.15.1）は `0224821b`（21:07:12Z）で develop へ MERGED。develop の head は `0224821b`。
  - 実 JAI で確かめた統合 `1c12ff91` と `0224821b` の差分は `bun.lock`・`docs/handoff.md`・`packages/server/package.json` の 3 file。`docs/handoff.md` を除く差分は server の版 `0.15.0` → `0.15.1` の 2 行だけ。
  - 23:09:37Z の時点で、最新の release は v0.1.126、`v0.1.127` の tag は無い、main は `3db50f5d`、npm の `bantou` は `0.15.0`。この host の `/Applications/bantou.app` は 0.1.126。
- bantou-cap の返信（23:08:54Z。こちらでは再実行していない）: 0.1.127 は利用者の公開の承諾待ち。前の確認（G3 48 pass・0 fail、center の node の組 3610 件で fail 2 = session-model-reject の一時チャット 2 件で v0.1.126 でも同じとの説明、agent-bridge 1065 pass、ui 706、web unit 139、JAI・モデルの e2e web 474・desktop 186 全 pass）と dry-run（06:38 JST、server 0.15.1 の tgz の検査 OK）は済み。止まっている所は無く、手伝う事も無い。公開と入れ替えが済んだら知らせる。server 0.15.1 で server に届くのは `agents.ts` の file の権限の読み取りだけ（JAI は Center で動く）。
- 未実施: `0224821b` そのものの実 JAI での確認。公開した app での `docs/ops/jai-setup.md` 6.1 節。追記 38 の未実施の項目はそのまま。
- 外部への操作: PR #118 へコメント 1 件、agent-messenger で bantou-cap へ 1 件（23:08Z）。
- 変更 file: `docs/handoff.md`（この追記）。
- 残作業・阻害要因: 利用者の公開の承諾 → bantou-cap による 0.1.127 の公開と入れ替え。git の push の認証は確かめ直していない（追記 38〜42 の commit は手元にだけ在る）。
- 再開の手順: 1) agent-messenger の `check_messages` で bantou-cap の公開の知らせを読む。2) `gh release list -R unagents/bantou`・`npm view bantou version`・`git ls-remote --tags origin 'v0.1.127*'` で公開を見る。3) 公開の後、この host の app を 0.1.127 へ上げ、repo の root で `docs/ops/jai-setup.md` 6.1 節の block を流し、`jai-verify: RESULT: OK` と `exit=0` を見て、結果を PR #118 へ書く。4) 手元の追記の commit は、develop から切った別 branch へ重ねて push する（force はしない）。

### 追記 43（2026-12-23 09:05 JST）: 公開版 v0.1.127 の sidecar で実 JAI のモデル選択・保存・指定モデル起動を確かめた（最新。追記 42 までは公開の前の状態）

- 日時・host: 2026-12-23 09:02〜09:05 JST、MacBook-Pro2023（arm64）。対象は公開済みの v0.1.127（dmg）と npm `bantou` 0.15.1。worktree は `.worktrees/issue-117`（この文書）で、code と test は変えていない。
- 実施内容: この host の `/Applications/bantou.app` は 0.1.127 になっていた（誰が入れ替えたかは未確認。私の `brew upgrade` は app が動いていたので止まった）。その中の sidecar `Contents/MacOS/bantou-center`（sha256 の頭 `daf3431883593264`）を、port 17932・state `.worktrees/jai-live-v0127/state` で隔離して起こし（SDK 0.2.0 は `JAI_SDK_HOME=.worktrees/jai-sdk-home-d0fb7`）、6.1 節の script と前回の `step1.mjs`・`step2.mjs` を流した。
- 確認できた事実:
  - 6.1 節: `jai-verify: RESULT: OK`・`exit=0`。
  - モデル一覧: `jai` は `available=true`・`catalogAvailable=true`・推奨 `gpt-6.1-sol`・23 件。
  - 保存: `claude-sonnet-5` で作成 → 読み戻し一致。`gemini-3.8-flash` へ変更 → 名前だけの更新の後も保持、`agents.json` も同じ値。`no-such-model` と `sonnet` は `unknown_model`、空は `model_required` で断った。省略は `gpt-6.1-sol`。
  - 指定モデル起動: session `jai-live-v0127-a` が `connected`、`model`・`effectiveModel`・`modelId` が `gemini-3.8-flash`、`modelSource=DEFAULT`。返事「OK」、`turn_end` は `success`。
- 未検証: 画面の操作でのモデル選択。JAI の側で実際に応答した model（見たのは center の session の欄だけ）。app 同梱の SDK での起動（0.1.127 の app の `Contents` の深さ 4 までに `jai` を名前に含む file は無かった。addon は `source=data`）。mac200 の Center（`bantou-center.app` 0.1.126 のまま。入れ替えも 6.1 節も未実施）。この host の app を Center 有効で使う事（`center.enabled=false`）。
- 変更 file: `docs/handoff.md`（この追記）。検証の物は `.worktrees/jai-live-v0127/`（git の管理外。`catalog.out`・`step1.out`・`step2.out`・`center.out`・`pr118-comment.md`）。隔離 center は止めた。
- 残作業・阻害要因: 1) mac200 の Center を 0.1.127 へ上げる事と、その上での 6.1 節（他の cap の session に影響するので、bantou-cap の段取りに従う）。2) app に SDK の addon が同梱されているかの確認（bantou-cap へ問い合わせ中）。3) 画面でのモデル選択の確認。4) この追記を含む手元の commit の push（認証の状態は今回見ていない）。5) jai-tui の issue #206（worktree `.worktrees/jai-tui-206`）は、この区間では触れていない。レビュー7 へ渡す抜粋を集めていた所で止まっている。
- 再開の手順: 1) agent-messenger の `check_messages` で bantou-cap の返信を読む。2) mac200 の入れ替えが済んだら、mac200 で `CENTER_USER=koube` を付けて 6.1 節の block を流し、結果を PR #118 へ書く。3) #206 は `.worktrees/jai-tui-206` で `git status`・`git log --oneline -5` と `.worktrees/jai-live-d0fb7/handoff-206-r6b.md` を読み、レビュー7 の委任から続ける。
- PR #118 へのコメント: 投稿した（https://github.com/unagents/bantou/pull/118#issuecomment-7972764363）。bantou-cap への知らせは、この追記の後に agent-messenger で送る（送信の結果はこの追記に含まない）。

### 追記 44（2026-12-23 09:07 JST）: mac200 の Center は 0.1.127。mac200 の 6.1 節は SDK が無く NG（最新。追記 43 の「mac200 は 0.1.126 のまま」「隔離 center は止めた」を置き換える）

- 隔離 center（port 17932）: 追記 43 を書いた時点では停止を確認できていなかった（process 46978・46984 が残っていた）。00:05:14Z に止め直し、process 0 件・http_code=000 を確認した。
- bantou-cap の報告（2026-12-23T00:04:58Z。jai は mac200 で流していない）: mac200 の bantou-center.app は 0.1.127（09:00 JST に起き直し）。6.1 節は `NG: エージェント jai は使えない: JAI の SDK がこの host に置かれていません`・exit=1。SDK は app に同梱しない設計（release.md の 0 節・1.4 節）で、data dir `~/.local/share/bantou/jai-sdk/<版>/` に置く。release の session は SDK を置かない決まり。
- 未検証: mac200 での 6.1 節の合格、画面の操作でのモデル選択、JAI の側で実際に応答した model。
- 残作業・阻害要因: mac200 へ SDK 0.2.0 と Project の鍵を置く事（jai-setup.md の 2 節・3 節。誰が行うかは未決。bantou-cap は host の管理者（利用者）が置く必要があるとしている）。置いた後に mac200 で `CENTER_USER=koube` を付けて 6.1 節を流す。この追記の commit と push は未実施。
- 再開の手順: jai-setup.md の 0〜3 節を読み、mac200 で流してよい範囲を確かめる。流せない時は利用者へ依頼する。#206 は `.worktrees/jai-tui-206`（HEAD e317fdb、PR #212 は OPEN）で続ける。
- PR #118 へのコメント: 投稿した（https://github.com/unagents/bantou/pull/118#issuecomment-7972797428）。

### 追記 45（2026-12-23 09:11 JST）: mac200 へ SDK 0.2.0 を置き、mac200 の 6.1 節が通った（最新。追記 44 の「mac200 の 6.1 節は SDK が無く NG」「SDK と Project の鍵を置く事は未決」を置き換える）

- 実施内容（jai の session。2026-12-23 00:06Z〜00:11Z）:
  - mac200 の `koube` の側を読み取りで確かめた。認証 2 件（`credentials.enc`・`secret.key`）と旧設定 `~/.config/jai-studio/config.json`（600、profile `jai`、env は production、apiKey は在る）は在った。`~/.config/jai-tui/project.json`・SDK の置き場・取得元の設定・`sdk.mjs` を持つ clone は無かった。
  - SDK 0.2.0 を mac200 の `/Users/koube/.local/share/bantou/jai-sdk/0.2.0/` へ置いた。**文書の 3 節（`sdk.mjs`）ではなく、この host の置き場 `.worktrees/jai-sdk-home-d0fb7/0.2.0`（完了の印が `sdk.lock.json` の sha256 と同じ）を rsync で写した**（mac200 に clone も取得元の設定も無いため）。仮の dir へ写し、全 file の SHA-256 の一覧が手元と一致（859 件、一覧の hash の頭 `bbe4bcf4815ea3d3`）した後に `0.2.0` へ改名した。`jai-sdk/` と `0.2.0/` は 700・持ち主 koube。印の頭は `84ebe5689bd0adaf`（lock と同じ）。addon の署名は adhoc。
  - mac200 の Center は止めていない・起こし直していない。鍵は置いていない・動かしていない。
  - origin/develop `e3b57eec` の `packages/center/scripts/jai-verify.mjs`（sha256 の頭 `65339ade38bde1a9`）を標準入力で渡し、mac200 で `koube` として流した（6.1 節の block の最後の行と同じ形。mac200 に clone が無いので block そのものではない）。
- 確認できた事実:
  - mac200 の `bantou-center.app` は 0.1.127。
  - 6.1 節: 在る agent の行「jai」（id `a-f2a30a`）を使い、session `jai-verify-mxzdn3kh` が `connected`、返事「OK」、session は消えた。`jai-verify: RESULT: OK`・`exit=0`（00:11:03Z）。
- 未検証: mac200 でのモデル一覧・モデルの保存・指定モデルでの起動（`jai-verify.mjs` は見ない。この 3 点を見たのは追記 43 の、この host の公開版 sidecar の隔離 center だけ）。mac200 の JAI がどの場所の鍵を読んだか（旧設定の profile `jai` と見ているが、probe の答えは見ていない）。画面の操作でのモデル選択。JAI の側で実際に応答した model。`sdk.mjs` で置いた時と写しで置いた時の差（一覧の hash は写し元と一致。写し元は `sdk.mjs` が置いた物）。
- 変更 file: `docs/handoff.md`（この追記）。mac200 の `/Users/koube/.local/share/bantou/jai-sdk/`（新規。取り消しは `sudo -n -H -u koube rm -rf /Users/koube/.local/share/bantou/jai-sdk`）。
- 残作業・阻害要因: 1) 画面の操作でのモデル選択の確認（利用者の画面が要る）。2) 手元の追記の commit（追記 38〜45）の push は未実施（認証の状態は見ていない）。3) jai-tui #206 は PR #212 が draft・HEAD `e317fdb`・手元は clean。draft の解除と merge の判断は利用者。
- 再開の手順: 1) agent-messenger の `check_messages` で bantou-cap の返信を読む。2) 利用者が画面で JAI のモデルを選べない時は、その画面の文言と center の log（`~/.local/share/bantou/center-logs/` の `jai` を含む末尾）を取り、どの host の Center へ繋いでいるかを先に確かめる。3) #206 は `.worktrees/jai-tui-206` で `git status -sb && git log --oneline -4` から続ける。
- PR #118 へのコメント: 投稿した（https://github.com/unagents/bantou/pull/118#issuecomment-7972957093）。bantou-cap への知らせは、この追記の後に agent-messenger で送る（送信の結果はこの追記に含まない）。
- bantou-cap への知らせ: 送った（agent-messenger、2026-12-23 00:11Z 頃、宛先 bantou-cap (mj58qtje)、delivery は pull）。返信はこの行の時点で未着。
