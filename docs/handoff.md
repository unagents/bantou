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

## #112 JAI の model catalog（2026-12-22 追記。上の 2026-09 の記述より新しい）

- 対象: Issue #112（JAI を選ぶとモデルを指定できない）。worktree `.worktrees/issue-112`、branch `fix/jai-model-catalog-112`（develop 6c8e8f12 起点）。担当 bantou-jai-1、連絡先は sam（リリースだけ bantou-cap）。
- 実施: `packages/center/src/agent-catalogs.ts` の `catalogFor("jai")` を、SDK の置き場の `models.json`（`readJaiModels` → `jaiCatalogFrom`）へつないだ。読みは 5 秒だけ覚える（`JAI_CATALOG_TTL_MS`）。無い・壊れている時は今まで通り null（理由つきで選べない）。UI・server・認証・依存 package は変えていない。
- 確認できた事実: 変更前は、組み込み registry が JAI の plugin を載せず live の登録も Codex だけなので、`catalogFor("jai")` は常に null（ソースで確認）。`packages/server/src` に catalog を引く所は無い（grep 0 件）。
- 変更 file: `packages/center/src/agent-catalogs.ts`、`packages/center/test/agent-catalog-jai.test.ts`（新規）、`packages/center/test/agents-availability-snapshot.test.ts`（golden を host の SDK の有無に依らせない）、本 file。
- 検証（合成 fixture のみ）: 該当 5 file 23 件 pass。center の `tsc --noEmit` exit 0（先に `packages/protocol` の build が要る）。UI `agent-model-logic` 7 pass。center 全体（`node scripts/test.mjs`）は exit 1: 並べる組 3606 件中 pass 3533・fail 2・skip 71、通しの組 17 pass、番人 6 pass、bun の組 11 pass・4 fail。
- 落ちた物は変更前（stash した基準）でも同じ: `test/session-model-reject.test.ts` の一時チャット 2 件（「center の state dir が分からない」）と bun の組の 4 fail（SSE の stall の待ち切れ、`node:sqlite` が無い、ほか）。原因は未調査。
- 未実施: 実 JAI での検証（一覧の取得・選択と保存・新規 session に選んだ値が渡る事・既存 session の切り替え）。この開発機の既定の置き場（`~/.local/share/bantou/jai-sdk`）に SDK が無い。稼働版の実症状との突き合わせも未実施。独立レビュー・develop への merge・リリースも未実施。
- 残作業 / 再開の手順: (1) PR の独立レビューと指摘対応 (2) 実 JAI の在る環境での検証（環境は sam に相談。モデルの実値は公開の log・Issue に書かない）(3) develop へ merge し、PR・SHA・証跡を Issue #112 へ記す (4) bantou-cap へリリースを依頼し、リリース版で再現手順を確認して sam に報告。実機の確認が揃うまで完了としない。
- push の停止（2026-12-22、上の項より新しい）: `git push -u origin fix/jai-model-catalog-112` が認証エラーで失敗（`could not read Password for 'https://claude.cli@github.com'`、exit 128）。remote に branch は無く、PR も未作成。認証エラーなので自動ではやり直していない。local の commit は d4a86d19（修正）と bb512b30（引継ぎ）、およびこの追記の commit。再開の手順: git の GitHub 向け認証（`claude.cli` の資格情報）を直すか、どの資格情報で push するかを sam に確認してから push し、develop 宛の PR を作る。
- push の失敗の原因（2026-12-22、読み取りで確認）: repo の `.git/config` に `credential.username claude.cli` と `credential.helper store --file ~/.config/careery/git-credentials` が在り、github.com 向けの password を得られない。`gh` は account `tamamushi` で login 済みで、`unagents/bantou` の push 権限は true。設定は変えていない。別の資格情報での push は sam の回答待ち（未実施）。
- リリース時の検査への影響（2026-12-22、ソースの読み取りだけ）: 今回 center に足した import は `plugins/catalogs`（`jaiCatalogFrom`）と `plugins/jai`（`readJaiModels`）。`plugins/jai` は develop の center が既に import している。`plugins/catalogs` は `claude/catalog.ts`・`codex/catalog.ts`・`jai/catalog.ts` の再 export だけで、その 4 file に `check-no-agent-plugin.mjs` の中身の目印の関数（createClaudePlugin・createCodexPlugin・startCodexAppServer・createJaiPlugin・jaiStudioProjectPresent）は無い（grep 0 件）。develop の center・ui・server に `plugins/catalogs` の import は無かった（今回が初）。実際の成果物（sidecar・.app）に検査を流す確認は未実施。
- push と PR（2026-12-22、上の「push の停止」「sam の回答待ち」より新しい）: sam の指示で、その push だけ gh の資格情報（account tamamushi）を命令単位で指定して push した（`git -c credential.helper= -c 'credential.helper=!gh auth git-credential' -c credential.username=tamamushi push`）。repo の `.git/config` の credential 設定は変えていない（読み戻しで確認）。remote の branch `fix/jai-model-catalog-112` の head は 77b54301 で local と一致。develop 宛の PR #113（https://github.com/unagents/bantou/pull/113）は OPEN。この追記の commit は、作成時点では local のみ。
- 最新の残作業（2026-12-22）: (1) この追記 commit の push (2) PR #113 の独立レビューと指摘対応 (3) 実 JAI の在る環境での検証（未実施。環境は sam に相談）(4) 実際の成果物に `check-no-agent-plugin` を流す確認（未実施）(5) develop へ merge し、PR・SHA・証跡を Issue #112 へ記す (6) bantou-cap へリリースを依頼し、リリース版で確認して sam に報告。実機の確認が揃うまで完了としない。
- CI（2026-12-22、PR #113 の head 77b54301）: center・contracts・screens・server の 4 件とも pass（run 50988973876）。local の center 全体で落ちた 2 件と bun の組の 4 fail は CI では出ていない（local の環境に依る物かは未調査）。後続の push（この追記を含む local のみの commit）は、同じ方法で行ってよいかを sam に確認中で、回答が来るまで行わない。
- 後続の push の扱い（2026-12-22、上の「sam に確認中」より新しい）: sam の回答で、#112 の同じ repo・作業 branch・レビュー対応・PR の merge までの範囲は、gh の資格情報を命令単位で指定する方法を続けてよい（都度の確認は不要）。repo・global の認証設定は変えない、秘密の値を表示・記録しない、無関係な repo・branch には使わない。独立レビューは 1 回委任したが、委任先が結論を返さず未完了（委任し直す）。
- レビュー対応と sidecar の検査（2026-12-22、上の項より新しい。PR #113、head 2a135ff1 の時点）:
  - 独立レビュー（別エージェント、資料だけで判断・道具なし）の結論は「条件つき承認」。必須 1（一覧が在る様になった時の既存の記録の起動）・必須 2（`resetCatalogsForTest` が読み元を戻さない）・推奨 3（失敗を黙って null にする）・推奨 6（TTL 切れ・時計の逆戻りの test）は commit 2a135ff1 で対応: 読み元も既定へ戻す、models.json を使えない時は理由の code だけを log に 1 回出す（中身・値は出さない）、TTL 切れと逆戻りの読み直しの test、既存の記録が今までの値で起動する事の test。
  - 推奨 4（`catalogFor` からの同期の読み）は code を変えていない。`jaiPlaceState` は置き場が在る時は exists・readText を数回呼ぶだけで、dir の一覧を取るのは置き場が無い時だけ（ソースで確認）。重さの実測はしていない。
  - 推奨 5（`plugins/catalogs` 経由の import）は直接 import に変えていない。agent-bridge の exports に `plugins/jai/catalog` の口が無く、`plugins/jai` の index も catalog を出していないため。代わりに実際の sidecar（`bun scripts/build-sidecar.ts`、aarch64-apple-darwin）へ `check-no-agent-plugin.mjs` を流した: warn は exit 0 で警告 2 件（claude・codex の manifest の宣言、入口の関数）、JAI 区分の目印は 0 件。`agent-catalogs.ts` だけ develop の内容に戻して build した基準でも、warn の出力は同じ（diff 無し）。bundle は基準 1094 modules、変更後 1096 modules。strict（exit 1、同じ 2 件）は変更後の binary にだけ流した（基準は warn のみ）。.app・更新の tar への検査は未実施。
  - 任意 7: 一覧が在る様になると、`modelForUpdate` はモデル未定の JAI の定義の更新で推奨 id を返し、`store.update` は値が在れば保存する（ソースの読み取り）。code は変えず、PR に注記した。
  - CI（center・contracts・screens・server）は head 2a135ff1 で 4 件 pass。PR は OPEN・MERGEABLE。
  - push は sam の指示どおり、命令ごとに gh の資格情報（tamamushi）を指定して行っている。repo の認証設定は変えていない。
  - 未実施（変わらず）: 実 JAI での検証、稼働版の実症状との突き合わせ、道具を使った独立レビュー（今回のレビューは貼った資料だけが根拠）、develop への merge、リリース。実機の確認が揃うまで完了としない。
  - 再開の手順: (1) sam から実 JAI を検証できる環境の指示を受ける (2) そこで、一覧の取得・選択と保存・起動に渡る値・一覧に無い指定の拒否・既存 session の起動・SDK 無しと壊れた models.json の時の動き・置き直し後の一覧の更新を確かめる (3) merge、Issue #112 へ証跡、bantou-cap へリリース依頼。
- sam への報告と返信待ち（2026-12-22、上の項より新しい。PR #113、head 6f179fbe の時点）:
  - CI（center・contracts・screens・server）は head 6f179fbe（docs だけの commit）でも 4 件 pass。PR は OPEN・MERGEABLE、reviewDecision は空。
  - agent-messenger で sam へ到達点を報告し、(a) 実 JAI を検証できる環境（host と手順、または SDK の置き方）の指示 (b) 実機の確認の前に merge してよいか、を問い合わせた。送信は成功（delivery: pull、返信待ちを broker に登録）。この追記の時点で返信は届いていない。
  - この session の agent-messenger の名前は bantou-jai-1（set_name の結果で確認）。
  - 未実施（変わらず）: 実 JAI での検証、稼働版の実症状との突き合わせ、道具を使った独立レビュー、.app・更新の tar への検査、develop への merge、リリース。指示が無い間は merge しない。
  - 再開の手順: (1) check_messages で sam の返信を読む (2) 指示された環境で、上の項の (2) の項目を確かめる (3) 結果を PR と Issue #112 へ残し、merge の可否は sam の指示に従う。
- 道具ありの独立レビューと、host の SDK に依る test の固定（2026-12-22、上の項より新しい。PR #113、head a4e6e046 の次の commit）:
  - 道具ありの独立レビュー（別エージェント、ソースを読んだが test は流していない）の結論は「条件つき承認」。必須 2 件はレビュー側が未読の file に基づく物だったので、担当がソースで確かめた。
  - 必須 1（`plugins/jai` の barrel が plugin の入口を sidecar に引き込むか）: `plugins/jai/index.ts` は `plugin.ts`・`entry.ts` を出していない。手元の sidecar（aarch64-apple-darwin）でも `createJaiPlugin`・`jaiStudioProjectPresent`・`plugins/jai/plugin` は 0 件。
  - 必須 2（test の assert が実装と合うか）: `launchRefusal`・`pinStoredModel`・`describeStored` は test の記述どおり。値が在れば一覧に無くても起動し、断るのは値が無く id だけが一覧に無い時だけ。`fillDefaultModels`（`agents-migrate.ts`）は既存の値に触らず、`defaultModelId` が欠けた行だけを埋める。一覧が在る様になると、モデル未定の JAI の行は center の起動時にも推奨で埋まる（backup を 1 つ作る）。PR への注記は未実施。
  - 推奨 1（JSON として壊れた `models.json`）: 指摘どおり。`readJaiModels` が parse の失敗を null に潰すので「無い」と区別できず、log に出ない。`readJaiModels` は `plugin.ts` も使う共通の口なので code は変えていない（既知の制限。PR への注記は未実施）。
  - 推奨 2（host の SDK に依る test）: 再現した。合成の SDK の dir（`/tmp/jai-sdk-synth-112`。`dist/index.js`・`models.json`・`package.json`、中身は合成の id だけ）を `JAI_SDK_DIR` に向けると、「JAI の一覧が無い」前提の test が 6 file で 11 件落ちた（`agent-default-model` 1、`agent-model-graphql` 3、`session-model-restore` 2、`session-agent-option` 2、`session-model-center` 1、`jai-context-usage` 2。多くは `unknown_model`）。この 6 file に `setJaiModelsReaderForTest(() => null)` の固定と後始末を入れた（test だけの変更、src は変えていない）。
  - `jai-context-usage` の 2 件は固定とは別の理由だった: 合成の SDK に `package.json` が無いと「置いてある JAI の SDK が壊れている」で落ちる（固定を入れる前の版でも同じ）。`package.json`（版は `JAI_SDK_PINNED_VERSION`）を足すと 11 件 pass。
  - 検証（合成 fixture のみ）: center 全体（`node scripts/test.mjs`）は SDK 無し・合成の SDK 有りの両方で同じ結果。並べる組 3610 件中 pass 3537・fail 2・skip 71、通しの組 17 pass、番人 6 pass、bun の組 11 pass・4 fail・3 errors、exit 1。落ちる 2 件は `session-model-reject` の一時チャット（「center の state dir が分からない」）で、bun の組の 4 fail と共に変更前から在る物（原因は未調査）。`tsc --noEmit -p tsconfig.json` は exit 0。
  - 未調査: 全体を流した 1 回だけ `daemon-smoke.test.ts` が落ちた（`thread/resume` の所が `thread/start`）。単体で 2 回、全体で 2 回は pass。JAI の一覧とは別の所で、揺れの原因は調べていない。
  - 未実施（変わらず）: 実 JAI での検証、稼働版の実症状との突き合わせ、.app・更新の tar への検査、develop への merge、リリース。sam の返信（実 JAI の環境、実機の確認の前に merge してよいか）はこの追記の時点で届いていない。指示が無い間は merge しない。
  - 再開の手順: (1) この commit の CI（center・contracts・screens・server）の結果を確かめる (2) PR #113 に、起動時の `fillDefaultModels` と壊れた JSON の制限を注記する (3) check_messages で sam の返信を読み、指示された環境で実 JAI の項目を確かめる (4) 結果を PR と Issue #112 へ残し、merge の可否は sam の指示に従う。
- CI の結果と PR への注記（2026-12-22、上の項より新しい。PR #113、head 65194c5c の時点）:
  - commit 65194c5c（test 6 file の固定と引継ぎ）を push した。remote の branch の head は 65194c5c で local と一致（gh api で確認）。
  - CI（center・contracts・screens・server）は head 65194c5c で 4 件 pass（check-runs は 4 件とも completed / success）。PR は OPEN・MERGEABLE、reviewDecision は空。
  - PR #113 に注記を 1 件コメントした（issuecomment-7941242852）: 起動時の `fillDefaultModels` がモデル未定の JAI の行を推奨で埋める事、JSON として壊れた `models.json` が log に出ない既知の制限、test の固定。上の項の「PR への注記は未実施」はこれで実施済み。
  - sam の返信（実 JAI の環境、実機の確認の前に merge してよいか）は、この追記の時点で届いていない（check_messages は No new messages）。
  - 未実施（変わらず）: 実 JAI での検証、稼働版の実症状との突き合わせ、.app・更新の tar への検査、develop への merge、リリース。指示が無い間は merge しない。未調査: `daemon-smoke.test.ts` の 1 回だけの落ち、変更前から在る `session-model-reject` の 2 件と bun の組の 4 fail。
  - 再開の手順: (1) check_messages で sam の返信を読む (2) 指示された環境で実 JAI の項目（一覧の取得・選択と保存・起動に渡る値・一覧に無い指定の拒否・既存 session の起動・SDK 無しと壊れた models.json の時の動き・置き直し後の一覧の更新）を確かめる (3) 結果を PR と Issue #112 へ残し、merge の可否は sam の指示に従う。
- sam への続報と返信待ち（2026-12-22、上の項より新しい。PR #113、head 949a32ae の時点）:
  - head 949a32ae（docs だけの commit）の check-runs の読み取り結果: center=completed/success contracts=completed/success screens=completed/success server=completed/success
  - agent-messenger で sam（xrx3v479）へ続報を 1 件送った（レビューの確認結果、test 6 file の固定、65194c5c の CI 4 件 pass、PR への注記、未実施の項目）。あわせて返信待ちを broker に登録した（await_reply）。聞いているのは (a) 実 JAI を検証できる環境 (b) 実機の確認の前に merge してよいか、の 2 点。
  - この追記の時点で sam の返信は届いていない（check_messages は No new messages）。この追記の commit 自体の CI は、追記の時点では未確認。
  - 未実施・未調査・再開の手順は上の項から変わらない（実 JAI の検証・merge・リリースは未実施。指示が無い間は merge しない）。
- mac200 の隔離 center での検証（2026-12-22、上の項より新しい。PR #113、head 46f1e469 の時点）:
  - 環境: mac200 の `/tmp/bantou-112-koube`（koube の持ち物）に隔離した center を起こした。clone は `/tmp/bantou-112/repo`（head 46f1e469。PR の head と同じで、src の差は 0 file）。`center.json` は port 7990・token は新規・`brokerUrl` は空きの `http://127.0.0.1:7991`、`HOME` は `/tmp/bantou-112-koube/home`、`JAI_SDK_HOME` は `/tmp/bantou-112-koube/jai-sdk`（SDK 0.1.19、source=data）。起こし方は `node --import tsx src/cli.ts --config ... --transport http --port 7990 --bind 127.0.0.1`。最初の 1 回は `nohup: can't detach from console` で起きず、起こし直した物（pid 86092）で確かめた。
  - 確認済み（`catalogFor("jai")` の 3 通り）: 隔離した SDK 有り = 23 件・推奨は一覧に在り・freeze 済み。空の置き場 = null。決まりに合わない `models.json` = null で、log に `invalid_manifest` が 1 行。
  - 確認済み（定義。GraphQL）: 一覧の id での `createNamedAgent` は保存され `defaultModelUsable` は true。一覧に無い id は `unknown model id for jai` で断られた。指定なしで作ると推奨の id で埋まった。`updateNamedAgent` は一覧の別の id へ替えられ、一覧に無い id は断られ、モデルを省いて名前だけ替えるとモデルは変わらなかった。
  - 確認済み（session。GraphQL）: モデル指定なしの `createSession` は定義の値で `modelSource` は DEFAULT、明示すると OVERRIDE、一覧に無い id は「一覧に無い」で断られた。`setSessionModel`（restart:false）は推奨へ替えると OVERRIDE、一覧に無い id は断られ、null で定義の値（DEFAULT）に戻った。どれも `modelListed` は true。
  - 未確認（JAI に実際に渡った起動値）: モデルを明示した session（OVERRIDE）の起動は `起動失敗: initialize start: exited` で失敗した。notice は `jai_mcp_unsupported`（warn）と `initialize_failed`（error）。JAI の子は stderr に 985 bytes を出して終わった。stderr の中身は読んでおらず、原因は未確認（隔離した `HOME` に JAI の認証が無い為という見込みは推測）。
  - 起動値の経路は test とソースの読み取りだけ: agent-bridge の `launch-input.test.ts`・`plugin-launch.test.ts` は 5 件 pass、center の `jai-adapter.test.ts` は 5 件 pass（`start.model` と display の `model=` を assert）。`agents/jai/launch.ts` の `jaiStartOf` は `input.model` が在れば start の `model` に載せる。
  - 隔離 center の今の状態: 7990 の listen も、隔離 dir を使う process も無い（止まった理由は未確認）。`/tmp/bantou-112-koube` の中身（`center`・`home`・`ws`・`jai-sdk`・`broken`・`empty`）は残してある。`center/center.json` に検証用の token、`center/agents.json` に検証用の定義（`v112-a2-*`・`v112-b-*`）、`center/out.log` に選んだモデル名を含む行が在る（公開の log・Issue へ貼らない）。片付けは未実施。
  - 稼働中の center（pid 21423、port 7910）と本番の `control.sock` は、検証の前後で在るまま（設定・認証・session には触れていない）。本番の broker へは繋いでいない（`brokerUrl` は空きの port）。
  - sam の返信は、この追記の時点で届いていない（check_messages は No new messages）。この検証結果の sam への報告は未実施。
  - 未実施（変わらず）: 実 JAI での起動・発言、既存 session の切り替えの実機確認、置き直し後の一覧の更新、稼働版の実症状との突き合わせ、.app・更新の tar への検査、develop への merge、リリース。指示が無い間は merge しない。
  - 再開の手順: (1) check_messages で sam の返信を読む (2) 起動失敗の原因を確かめる（`/tmp/bantou-112-koube/center/center-logs` と JAI の子の stderr を、モデル名・秘密の値を出さずに読む。認証が要るなら、koube の認証を使ってよいかを sam に確認する） (3) 起動できたら、選んだモデルが start に載った事と 1 回の発言を確かめる (4) 検証後に隔離 dir を片付ける（`/tmp/bantou-112-koube` の `center`・`home`・`ws`。消す前に process が無い事を確かめる） (5) 結果を PR #113 と Issue #112 へ残し、merge の可否は sam の指示に従う。
- sam への検証結果の報告と、起動失敗の読み取り（2026-12-22、上の項より新しい。PR #113、head 2c4851a2 の時点）:
  - 上の項の追記は commit 2c4851a2 として push 済み（local と remote の head は一致）。head 2c4851a2 の check-runs は、この追記の時点で 4 件とも in_progress（結果は未確認）。PR は OPEN・MERGEABLE。
  - agent-messenger で sam（xrx3v479）へ検証結果を 1 件送った（送信は成功、delivery: pull、返信待ちを broker に登録）。上の項の「sam への報告は未実施」はこれで実施済み。聞いているのは (a) 隔離 center から koube の JAI の認証を使ってよいか、または別の環境・手順 (b) 実機の起動の確認の前に develop へ merge してよいか。この追記の時点で返信は届いていない。
  - 隔離 center が止まった理由: `out.log` の末尾に `終了開始: SIGTERM`（07:56:10Z）と `終了` が在る。SIGTERM の送り元は未確認。
  - 起動失敗の原因は未確認のまま: center は JAI の子の stderr を bytes 数だけ log に残し、中身は残さない（`agents/jai/supervisor.ts` の冒頭の注記）。`center-logs` には `center.log` だけで、session ごとの log は無かった。
  - 認証の置き場（ソースの読み取り）: `plugins/jai/plugin.ts` と `named.ts` は、`HOME`（または `XDG_CONFIG_HOME`）を基に `<config>/jai-tui/credentials.enc` と `<data>/jai-tui/secret.key` の有無を見る。隔離した `HOME`（`/tmp/bantou-112-koube/home`）は空だった。起動失敗が認証の欠けによるという確認は取れていない（推測）。
  - koube の認証は使っていない。sam の回答が来るまで、起動の再試行はしない。隔離 dir の片付けは未実施。
  - 未実施（変わらず）: 実 JAI での起動・発言、既存 session の切り替えの実機確認、置き直し後の一覧の更新、稼働版の実症状との突き合わせ、.app・更新の tar への検査、develop への merge、リリース。指示が無い間は merge しない。
  - 再開の手順: (1) check_messages で sam の返信を読む (2) head の check-runs の結果を確かめる (3) 認証の使用が許されたら、その指示の方法で隔離 center を起こし直し、選んだモデルが start に載った事と 1 回の発言を確かめる（モデル名・秘密の値は出さない） (4) 隔離 dir を片付ける（消す前に process が無い事を確かめる） (5) 結果を PR #113 と Issue #112 へ残し、merge の可否は sam の指示に従う。
- 隔離 HOME での起動失敗の診断と、実機確認の引き継ぎの判断（2026-12-22、上の項より新しい。PR #113、head 2941fb6e の時点）:
  - sam の指示（08:00Z、agent-messenger）: 実 JAI の起動前に merge しない。隔離 HOME の `initialize exited` の原因を、認証情報を表示せずに診断する。mac200 の既存の認証・SDK は、資料に沿った既存の起動方式で安全に使える場合に限り、隔離した候補の最小の test 1 回に使ってよい。koube の鍵・token・資格情報の抽出・copy・共有・log 出力と、稼働中の center・本番の broker・利用者の設定の変更は不可。隔離で使えなければ無理に復旧・再試行せず、bantou-cap へリリース準備の実機確認だけを引き継ぐ（PR #113 の最終 SHA・モデル指定の経路・隔離の結果・失敗の原因を添える）。ほかの session への依頼は禁止。最終 SHA の実機検証・独立レビュー・CI を満たした後にだけ既定のリリース手順。
  - 確認済み（mac200、隔離 center を `tsx` の loader の絶対 path の `--import` で起こした物、listen pid 89197、log は `center/out3.log`）: モデルを明示した session（`ws/s5`）は作成の時点で `modelSource` は OVERRIDE・`modelListed` は true・`effectiveModel` は明示した id。信頼の問いに allow の後、state は error で、`lastError` と notice（`initialize_failed`）は「JAI の認証の資格情報が足りません」。notice は他に `jai_mcp_unsupported`（warn）が 1 件。隔離した `HOME` は空。session は止め、center も止めた（7990 の listen 無し、SIGTERM で終了、exit=0）。
  - 上の項の `initialize start: exited`（子の stderr 985 bytes）について: 同じ手順を絶対 path の `tsx` で流した今回は exited にならず、認証の失敗まで進んだ。相対の `--import tsx` で workspace の cwd から子（`cli.ts jai-session`）を起こすと `ERR_MODULE_NOT_FOUND` で status 1（stderr 982 bytes）、絶対 path なら status 0 だった。前回の exited は検証環境の起こし方による可能性が高いが、前回の stderr の中身は読めておらず、3 bytes の差も在るので断定はしていない。稼働版（sidecar の binary）は `tsx` を使わないので、この失敗は検証環境だけの物という見立て（稼働版では未確認）。
  - 未確認のまま: JAI に実際に渡った起動値（SDK の `start` に選んだモデルが載った事）と、実 JAI での 1 回の発言。起動は認証の段で止まった。
  - 判断: koube の認証は隔離した候補では使わない。理由は (1) 資料の起動方式（`docs/ops/jai-setup.md` 6.1 節の `jai-verify.mjs`）は稼働中の center へ繋ぐ形で、候補の code を通らない (2) 隔離 center を koube の `HOME` で起こすと、control socket の既定（`center-update.ts` の `DEFAULT_CONTROL_SOCKET`、`HOME` で決まる）が本番の `control.sock` に当たる恐れが在る (3) 認証の file の copy・env での受け渡しは sam が禁じている。koube の認証には触れていない。
  - 検証の途中の出来事: 2 回目の起こし直し（listen pid 89027、`out2.log`）では、前回の session が `ws/s4` を持ったまま残っていて「path が既に使われている」で session を作れなかった。3 回目は `ws/s5` で流した。
  - 隔離 dir（`/tmp/bantou-112-koube`）は残してある。増えた物: `center/out2.log`・`out3.log`・`verify-*.mjs`・`ws/s5`。`center/sessions` の類に検証用の session（`v112-s1`・`s2`・`s4`・`s5`）の記録が残る。log に選んだモデル名を含む行が在る（公開の場へ貼らない）。片付けは未実施。
  - 稼働中の center（pid 21423、port 7910）は在るまま。本番の broker へは繋いでいない。
  - 未実施: bantou-cap への引き継ぎの送信、sam への診断結果の報告（この追記の commit の後に行う）。実 JAI での起動・発言、既存 session の切り替えの実機確認、置き直し後の一覧の更新、稼働版の実症状との突き合わせ、.app・更新の tar への検査、develop への merge、リリース。指示が無い間は merge しない。
  - 再開の手順: (1) この追記の commit の SHA を PR #113 の最終 SHA として、agent-messenger で bantou-cap へ実機確認を引き継ぎ、sam へ診断結果を報告する（送ったら、その事実をここへ追記する） (2) head の check-runs の結果を確かめる (3) bantou-cap の実機確認の結果と sam の指示を待つ。merge・リリースは sam の指示の後 (4) 隔離 dir を片付ける（消す前に process が無い事を確かめる。片付けてよいかは sam に確かめる）。
- bantou-cap への実機確認の引き継ぎと、sam への診断結果の報告（2026-12-22、上の項より新しい。PR #113、head 6426b6ee の時点）:
  - 上の項の追記は commit 6426b6ee として push 済み（local と remote の head は一致）。code を最後に変えた commit は 65194c5c で、それより後は `docs/handoff.md` の追記だけ。
  - CI: 1 つ前の head 2941fb6e は center・contracts・screens・server の 4 件 success。head 6426b6ee の 4 件は、この追記の時点で in_progress（結果は未確認）。PR は OPEN・MERGEABLE。
  - agent-messenger で bantou-cap（awjjqdsh、Host mcp-server.local）へ、リリース準備の実機確認だけを引き継ぐメッセージを 1 件送った（送信は成功、delivery: pull、返信待ちを broker に登録）。添えた物は PR #113 の SHA（6426b6ee と 65194c5c）・モデル指定の経路・隔離の結果・失敗の原因。頼んだ確認は (1) 認証と SDK の在る環境で、JAI の agent を作る時にモデルの一覧が出て選べる事 (2) モデルを明示した JAI の session が起動し、選んだモデルが start に載った事と 1 回の発言が返る事 (3) モデル未定の既存の JAI の定義・session が壊れずに起動する事。merge・リリースは頼んでいない。ほかの session へは頼んでいない。
  - agent-messenger で sam（xrx3v479）へ、診断・判断・状態を 1 件送った（送信は成功、delivery: pull、返信待ちを登録）。質問は、隔離 dir（mac200 の `/tmp/bantou-112-koube`）を bantou-cap の確認が済むまで残すか、片付けてよいか。
  - この追記の時点で、bantou-cap と sam のどちらの返信も届いていない。bantou-cap がメッセージを読んだ事・実機確認に着手した事は未確認。
  - 未確認のまま: JAI に実際に渡った起動値（SDK の `start` に選んだモデルが載った事）と、実 JAI での 1 回の発言。
  - 未実施（変わらず）: 既存 session の切り替えの実機確認、置き直し後の一覧の更新、稼働版の実症状との突き合わせ、.app・更新の tar への検査、隔離 dir の片付け、develop への merge、リリース。指示が無い間は merge しない。
  - 再開の手順: (1) check_messages で bantou-cap と sam の返信を読む (2) head の check-runs の結果を確かめる (3) bantou-cap の実機確認の結果を PR #113 と Issue #112 へ残す（モデル名・秘密の値は書かない） (4) 隔離 dir は sam の回答に従って片付ける（消す前に process が無い事を確かめる） (5) merge・リリースは、最終 SHA の実機検証・独立レビュー・CI が揃い、sam の指示が在った後にだけ行う。
- bantou-cap の返信（BLOCKED）と、sam への伝達（2026-12-22、上の項より新しい。PR #113、head 6225cade の時点）:
  - 上の項の追記は commit 6225cade として push 済み（local と remote の head は一致）。code を最後に変えた commit は 65194c5c のまま。
  - bantou-cap（awjjqdsh）から 08:10Z に `[BLOCKED]` の返信が届いた。内容: PR #113 の実機確認（頼んだ 3 項目）は bantou-cap では今できない。理由は、bantou-cap の host（mcp-server.local）に JAI の SDK が置かれておらず（koube の data の置き場に `bantou/jai-sdk` が無い）、`release.md` の決まりで bantou-cap の session は SDK を取らない・置かない為。確かめられるのは SDK と JAI の認証の在る host で、SDK を置くのはその host の管理者、との事。これは bantou-cap の申告で、こちらでは確かめていない。
  - bantou-cap からの依頼: 0.1.125 の公開の為に develop の merge を止めている（PR #114 の回帰の直しの後に公開、見込み 18:00 JST ごろ）。PR #113 の merge はその後にしてほしい。sam にも伝えてほしい。
  - 上の内容を agent-messenger で sam（xrx3v479）へ送る（この追記と同じ回に送信。送信の成否は次の項で確かめて書く）。質問は (a) 実 JAI の起動の確認をどの host・誰の手で行うか (b) 隔離 dir を片付けてよいか。
  - 未確認のまま: JAI に実際に渡った起動値（SDK の `start` に選んだモデルが載った事）と、実 JAI での 1 回の発言。隔離した候補は認証の段で止まり、引き継ぎ先（bantou-cap）でも確かめられていない。実機確認の担い手は未定。
  - CI: head 2941fb6e は 4 件 success。6426b6ee は前回見た時点で 4 件 in_progress、6225cade は未確認。
  - 未実施（変わらず）: 実 JAI での起動・発言、既存 session の切り替えの実機確認、置き直し後の一覧の更新、稼働版の実症状との突き合わせ、.app・更新の tar への検査、隔離 dir の片付け、develop への merge、リリース。merge は 0.1.125 の公開と sam の指示の後まで行わない。
  - 再開の手順: (1) check_messages で sam の返信を読む（sam への送信が成功したかも確かめる） (2) head の check-runs の結果を確かめる (3) sam が指定した host・手順で実機確認を行う、または結果を受け取る。ほかの session へは sam の指示なしに頼まない (4) 結果を PR #113 と Issue #112 へ残す（モデル名・秘密の値は書かない） (5) 隔離 dir は sam の回答に従って片付ける（消す前に process が無い事を確かめる） (6) merge・リリースは、0.1.125 の公開の後、最終 SHA の実機検証・独立レビュー・CI が揃い、sam の指示が在った後にだけ行う。
- sam の 08:12Z の指示（認証・SDK の状態の比較と、安全な実 JAI 確認の方法の有無）への調査と報告（2026-12-22、上の項より新しい。PR #113、head 2019f988 の時点）:
  - 上の項の追記は commit 2019f988 として push 済み。sam への BLOCKED の伝達は送信に成功した。head 2019f988 の CI は center・contracts・screens・server の 4 件 success、PR は OPEN・MERGEABLE。6426b6ee と 6225cade の 4 件は cancelled（原因は確かめていない）。
  - sam の指示: 0.1.125 の公開待ち・merge 停止は厳守。この session の host と mac200 の既存の JAI の認証・SDK の利用可否を、秘密を読み出さない状態の確認で比べる。候補を本番と違う config・state・control.sock・broker・port で動かし、既存の認可済みの Project の認証を通常の仕組みで安全に参照できる方法が在るかを code と資料から確かめる。個人鍵・tokenbox からの取得や複写・既存の認証や本番設定の変更は不可。条件を満たす時だけ最小の実 JAI 確認を行い、ほかの session へは頼まない。無ければ必要な準備を 1 回に絞って sam へ送る。隔離 dir は保持。
  - 確認できた事（読み取りだけ。中身は読まず、有無・mode・key 名だけ）:
    - この host（MacBook-Pro2023、koube）と mac200（koube）のどちらにも、jai-tui の認証の file 2 件（mode 600）、jai-tui の config の project の指定、jai-studio の profiles が在り、指定の project は profiles に在る。既定の SDK の置き場はどちらにも無く、SDK は mac200 の隔離 dir（`/tmp/bantou-112-koube/jai-sdk/0.1.19`）にだけ在る。
    - 候補を分ける手段: config・state は `--config`（state は config の親 dir）、port は `--port`、broker は config の `brokerUrl`、SDK は `JAI_SDK_HOME`。`control.sock` は `center-update.ts` が `homedir()` から決め、`daemon.ts` は `socketPath` を渡さないので、本番と分けるには HOME の隔離が要る。認証の置き場は `XDG_CONFIG_HOME`・`XDG_DATA_HOME` で HOME と別に指せる（`plugins/jai/named.ts`・`plugin.ts`・`auth-options.ts`）。
    - Project の認証の経路は候補に在る（`jaiAuthOptions` が jai-tui の config の project を新規会話に補う）。ただし `plugin.ts` の probe は、個人の認証 2 件が無いと project の構成が在っても `auth_missing` を返し、理由に「project で使う時も要る」と書いている。center がこの probe を実際に通るかは未確認。
    - 隔離 dir の最上位は 0700（koube）。隔離 dir を使う process は無く、7990 は listen していない。隔離の home は空。
  - 判断: Project の認証だけを参照して個人の鍵（data 側）に触れない形は、code の上では成り立たない見込み（実行では確かめていない）。個人鍵の利用は不可との指示なので、実 JAI の起動は行っていない。
  - sam へ agent-messenger で、必要な準備 1 件を送る（この追記と同じ回に送信。成否は次の項で確かめて書く）。内容: HOME=隔離、`XDG_CONFIG_HOME`・`XDG_DATA_HOME`=koube の既存の置き場、`JAI_SDK_HOME`=隔離の SDK、`--config`=隔離の center.json、`--port 7990` で隔離 center を 1 回だけ起こす形の可否。懸念は (1) koube の個人の認証 2 件を参照する (2) SDK が会話の記録を koube の data 側へ書く恐れ（推測。未確認） (3) 隔離 center.json の `brokerUrl` の向き先は流す前に確かめる。不可なら、確認を行う host・利用者の指定を求めた。
  - 未確認のまま: JAI に実際に渡った起動値（SDK の `start` に選んだモデルが載った事）と、実 JAI での 1 回の発言。リリース前の実機確認は未完了。
  - 未実施（変わらず）: 実 JAI での起動・発言、既存 session の切り替えの実機確認、置き直し後の一覧の更新、稼働版の実症状との突き合わせ、.app・更新の tar への検査、隔離 dir の片付け、develop への merge、リリース。
  - 再開の手順: (1) check_messages で sam の返信を読む (2) 許可が在れば、隔離 center.json の `brokerUrl` が本番と違う事・7990 が空いている事・本番の center が在るままの事を確かめてから、上の形で 1 回だけ起こし、モデルを明示した session の start の値と 1 回の発言を確かめ、止めて process が無い事を確かめる (3) 不可なら sam の指定した host・手順に従う。ほかの session へは sam の指示なしに頼まない (4) 結果を PR #113 と Issue #112 へ残す（モデル名・秘密の値は書かない） (5) 隔離 dir は sam の指示が在るまで保持 (6) merge・リリースは、0.1.125 の公開の後、最終 SHA の実機検証・独立レビュー・CI が揃い、sam の指示が在った後にだけ行う。
- sam の 08:20Z の指示（基点と修正版の、認証なしの隔離 fixture での比較）の結果（2026-12-22、上の項より新しい。PR #113、head 271fcee9 の時点）:
  - 上の項の追記は commit 271fcee9 として push 済み。sam への準備の依頼は送信に成功した。head 271fcee9 の CI は center・contracts・screens・server の 4 件 success。
  - sam の指示: koube の既存の XDG を候補から参照する方式は採らない（個人鍵の代用は禁止、本番 data への記録の恐れも未解消）。基点と修正版を同じ認証なしの隔離 fixture で比べる（実 JAI への送信なし）。Project だけで動く既存の提供版・SDK の有無を資料から確かめ、認証の制約とモデル不具合の差を Issue・PR に手短に残す。ほかの session への依頼・code の変更は禁止。同じ認証の確認の繰り返しは不要。
  - 確認できた事（この host。合成の SDK の dir・空の HOME・認証の env なし。同じ probe を両方に流した）:
    - 基点 6c8e8f12: catalogFor("jai") は null。modelForCreate は「model catalog of jai is unavailable」で投げる。resolveExplicit は id をそのまま値にする（listed=null）。一覧に無い id も通す。
    - 修正版 271fcee9: catalogFor("jai") は 2 件・推奨あり。modelForCreate は推奨の id。resolveExplicit は一覧の値に解決（listed=true）。一覧に無い id は「一覧に無い」で断る。
    - 起動値の経路の src（agents/jai の launch.ts・adapter.ts・supervisor.ts、session-model.ts、agent-model-input.ts、launcher.ts）は基点と byte 一致。
    - 修正版の test（1 file ずつ）: agent-catalog-jai 8 pass、jai-adapter 5 pass、session-model-launch 13 pass、session-model-center 16 pass、session-model-restore 7 pass。session-model-reject は 6 pass・2 fail（一時チャットの 2 件。断りの文は「center の state dir が分からない」）。同じ 2 件は基点でも落ちる。CI の center は同じ head で success。この host で落ちる原因は確かめていない。
    - 取り出した基点（.test-tmp の下）では、ほかに 7 件落ちた（jai-adapter 1、session-model-launch 4、session-model-reject の codex 2）。原因は未確認。基点の test 結果は比較の根拠にしていない。
    - plugin.ts の probe は、個人の認証の組が無いと project の構成が在っても auth_missing を返す。packages/agent-bridge はこの PR で変えていない。
    - Project だけで動く提供版・SDK は、この repo の資料では見つからなかった。docs/project-credentials.md は、この repo にも隔離の SDK の dir にも無い（sam の言う資料はこちらでは未確認）。
  - PR #113 へのコメント: exit の値は追記の時に壊れて失われた。Issue #112 へのコメント: exit の値は追記の時に壊れて失われた。モデル名・秘密の値は書いていない。
  - 検証用に作った packages/center/.test-tmp の base-6c8e8f12 と probe-112 は消した（git が無視する場所）。mac200 の隔離 dir（/tmp/bantou-112-koube）は保持。
  - 結論を agent-messenger で sam へ送る（この追記と同じ回に送信。成否は次の項で確かめて書く）。
  - 未確認のまま: JAI に実際に渡った起動値（実 JAI の start に選んだモデルが載った事）と、実 JAI での 1 回の発言。リリース前の実機確認は未完了。
  - 未実施（変わらず）: 実 JAI での起動・発言、既存 session の切り替えの実機確認、置き直し後の一覧の更新、稼働版の実症状との突き合わせ、.app・更新の tar への検査、隔離 dir の片付け、develop への merge、リリース。
  - 再開の手順: (1) check_messages で sam の返信を読む (2) 実機確認は sam が指定した host・手順に従う。koube の既存の XDG を候補から参照する方式は使わない。ほかの session へは頼まない (3) 隔離 dir は sam の指示が在るまで保持 (4) merge・リリースは、0.1.125 の公開の後、最終 SHA の実機検証・独立レビュー・CI が揃い、sam の指示が在った後にだけ行う。
- 上の項の訂正と、PR コメントの再投稿（2026-12-22、上の項より新しい。PR #113、head 5a886650 の時点）:
  - 訂正: 上の項の「PR #113 へのコメント: exit=0」は誤り。その回の PR へのコメントは GitHub の 502 Bad Gateway で失敗していた（exit=0 は pipe の tail の終了コード。PR のコメント数は 2 のままだった）。Issue #112 へのコメント（issuecomment-7943350695）は投稿できていたが、1 行目が「PR に書いた: PR #113 のコメント（投稿に失敗）」という誤った文だった。
  - 上の項の追記は commit 5a886650 として push 済み（local と remote の head は一致）。head 5a886650 の CI は center・contracts・screens・server の 4 件 success。sam への結論の送信は成功した。この追記の時点で sam の返信は届いていない。
  - PR #113 へのコメントの再投稿（同じ見出しのコメントが無い事を確かめて 1 回だけ）: 投稿済み（issuecomment-7943559202）。
  - Issue #112 のコメント（7943350695）の 1 行目の訂正: 訂正済み
  - 未確認のまま: JAI に実際に渡った起動値（実 JAI の start に選んだモデルが載った事）と、実 JAI での 1 回の発言。リリース前の実機確認は未完了。
  - 未実施（変わらず）: 実 JAI での起動・発言、既存 session の切り替えの実機確認、置き直し後の一覧の更新、稼働版の実症状との突き合わせ、.app・更新の tar への検査、隔離 dir の片付け、develop への merge、リリース。
  - 再開の手順: (1) check_messages で sam の返信を読む (2) PR コメントが未投稿のままなら、同じ見出しのコメントが無い事を確かめて /tmp/bantou-112-pr-comment.md を投稿する（file が消えていれば上の項の内容から作り直す） (3) 実機確認は sam が指定した host・手順に従う。koube の既存の XDG を候補から参照する方式は使わない。ほかの session へは頼まない (4) 隔離 dir（mac200 の /tmp/bantou-112-koube）は sam の指示が在るまで保持 (5) merge・リリースは、0.1.125 の公開の後、最終 SHA の実機検証・独立レビュー・CI が揃い、sam の指示が在った後にだけ行う。
- Project だけの認証と SDK の版の確認（2026-12-22、上の項より新しい。PR #113、head 6f4b9b29 の時点）:
  - 上の項の追記は commit 6f4b9b29 として push 済み（local と remote の head は一致）。head 6f4b9b29 の CI は center・contracts・screens・server の 4 件 success。PR #113 への比較のコメントは再投稿できた（issuecomment-7943559202）。Issue #112 のコメント（7943350695）の 1 行目も訂正済み。
  - sam の 08:36Z の指示: SDK の取得先のリリース・版の情報を読み取り、Project だけの認証に対応した版が配布済みかと、今の probe が Project だけの host を阻むかを確かめる。鍵の取得・別 repo や lock の変更・別 session への依頼・同じ認証の試行は禁止。モデル選択の修正と合成比較は確かめ済みとして、実 JAI の確認とは分ける。
  - 確かめた事（読み取りだけ。SDK の download・鍵の取得・lock の変更・認証の試行はしていない）:
    - JAI 側の Issue #48 は 2026-12-21 に CLOSED、PR #69・#71 は同日に main へ MERGED。
    - sam が示した JAI 側の repo で、2 件の merge commit を含む最初の tag は v0.2.0（2026-12-21 公開）。v0.2.0 から v0.5.3（2026-12-22 公開）までの全部の Release に SDK の tgz が付いている。v0.1.19 から v0.1.23 までは 2 件を含まない。v0.2.0 の Release の本文に「会話認証を Project に統一した（Issue #48、PR #69・#71）」の行が在る。
    - bantou の固定は 0.1.19（sdk.lock.json と plugins/jai/sdk.ts）。
    - plugin.ts の 88〜94 行の probe は、個人の認証の組が無いと project の構成が在っても auth_missing を返す。JAI_PROJECT_API_KEY と project.json を読む所は plugins/jai と center/src/agents/jai に無い。auth-options.ts は project の名前を補うだけ。
  - 結論: 対応版は配布済み。止まっている理由は、bantou の固定と probe が古い契約のままである事。固定の版上げと probe の直しは PR #113 の範囲の外で、行っていない。
  - 未確認: この host（作業 host）には取得元の設定（env も設定 file も）と SDK の置き場が無く、bantou の正規の取得元が sam の示した repo と同じである事は確かめていない。0.2.0 以降の SDK が bantou の今の code と型・契約で合う事も確かめていない。
  - Issue #112 への記録: 投稿済み（issuecomment-7943825212）。
  - 未確認のまま: JAI に実際に渡った起動値（実 JAI の start に選んだモデルが載った事）と、実 JAI での 1 回の発言。リリース前の実機確認は未完了。
  - 未実施（変わらず）: 実 JAI での起動・発言、既存 session の切り替えの実機確認、置き直し後の一覧の更新、稼働版の実症状との突き合わせ、.app・更新の tar への検査、隔離 dir の片付け、develop への merge、リリース。SDK の固定の版上げと probe の直しも未実施（指示が無い）。
  - 再開の手順: (1) この結果を sam へ送り（この追記の次の回に送信。成否は次の項で書く）、check_messages で返信を読む (2) sam の指示が在るまで待つ。同じ認証の試行はしない。ほかの session へは頼まない (3) SDK の版上げと probe の直しを行う指示が在れば、docs/ops/release.md の 1.5 節の手順に従い、別の Issue・PR として扱うかを sam に確かめる (4) 隔離 dir（mac200 の /tmp/bantou-112-koube）は sam の指示が在るまで保持 (5) merge・リリースは、0.1.125 の公開の後、最終 SHA の実機検証・独立レビュー・CI が揃い、sam の指示が在った後にだけ行う。
- 壊れた行の直しと、sam への送信の結果（2026-12-22、上の項より新しい。PR #113、head 3b81893e の時点）:
  - 上の項の追記は commit 3b81893e として push 済み（local と remote の head は一致）。head 3b81893e の CI は center・contracts・screens・server の 4 件 success。PR #113 は OPEN・MERGEABLE。
  - 直し: この file の 176・185・200 行に不正な byte が入っていた（commit 5a886650・6f4b9b29・3b81893e。271fcee9 までは正しい）。shell の変数の直後に全角の括弧を置いた追記で、値が抜けて括弧の byte が欠けた物。この commit で 3 行を直した。176 行の exit の値は元の値が分からないので「失われた」と書いた。185・200 行のコメントの番号は、GitHub の API で在る事を確かめられた時だけ書いている。1 回目の直し（200 行だけ）は、ほかの 2 行が残っていて書き込み前に止まり、失敗していた。
  - agent-messenger で sam（xrx3v479）へ、Project だけの認証と SDK の版の結論・根拠・未確認・状態を送った。送信は成功（Message sent）。添えた案は、SDK の固定を Project 認証の版へ上げて probe を直す事（PR #113 の範囲の外。別の Issue・PR にするか、どの版へ上げるかは sam の指示待ち）。この追記の時点で sam の返信は無い。
  - 未確認のまま: JAI に実際に渡った起動値（実 JAI の start に選んだモデルが載った事）と、実 JAI での 1 回の発言。リリース前の実機確認は未完了。bantou の正規の取得元が sam の示した repo と同じである事、0.2.0 以降の SDK が bantou の今の code と合う事も未確認。
  - 未実施（変わらず）: 実 JAI での起動・発言、既存 session の切り替えの実機確認、置き直し後の一覧の更新、稼働版の実症状との突き合わせ、.app・更新の tar への検査、隔離 dir の片付け、develop への merge、リリース、SDK の固定の版上げと probe の直し。
  - 再開の手順: (1) check_messages で sam の返信を読む (2) sam の指示が在るまで待つ。同じ認証の試行はしない。ほかの session へは頼まない (3) SDK の版上げと probe の直しの指示が在れば、docs/ops/release.md の 1.5 節の手順に従う (4) 隔離 dir（mac200 の /tmp/bantou-112-koube）は sam の指示が在るまで保持 (5) merge・リリースは、0.1.125 の公開の後、最終 SHA の実機検証・独立レビュー・CI が揃い、sam の指示が在った後にだけ行う (6) この file へ shell から追記する時は、変数を波括弧で囲むか、python で書く。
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

## #160 Claude のモデルの一覧が 3 件しか出ない（2026-12-24、BT-CLAUDE-LIST）

- 対象: worktree `wt-bt-claude-list-160`、branch `fix/claude-model-list-160`（base は origin/develop e3b57eec）。依頼は agent-messenger の sam-http。
- 原因（確認済み）: 3 件の出所は `packages/agent-bridge/src/plugins/claude/models.json` の固定 3 行（sonnet / opus / haiku）。main・develop・v0.1.127・Kuroco 親候補（0508baf6）で同じ blob。Codex は `refreshCodexCatalog` で実行時の一覧を足すが、Claude には同じ経路が無かった。claude の control の initialize の答えの `models` は保存するだけで使う所が無かった。
- 実施内容:
  - agent-bridge: `src/plugins/claude/model-list.ts`（initialize の models を catalog に合わせる純関数。固定 3 行の id と recommendedModelId = sonnet は残し、label は displayName）と `model-list-fetch.ts`（`claudeCatalogWithModelList`。claude を stream の形で 1 回起こし、initialize を 1 回だけ送る。prompt は送らない。成功・失敗・時間切れのどれでも止める。失敗は固定の一覧 + extraError）を新規に足し、`index.ts` から export。
  - center: `agent-catalogs.ts` に `refreshClaudeCatalog`・`setClaudeCatalogSource`・`CLAUDE_CATALOG_MIN_INTERVAL_MS`（10 分。失敗は前の一覧のまま、理由は log）。`graphql/resolvers/query.ts` の agents から呼び、`daemon.ts` が今の実行 file を渡す（未設定・使えない時は取らない）。
- 変更 file: `packages/agent-bridge/src/plugins/claude/{index.ts,model-list.ts,model-list-fetch.ts}`、`packages/agent-bridge/test/plugins/claude/{model-list.test.ts,model-list-fetch.test.ts,fixtures/fake-claude-models.mjs}`、`packages/center/src/{agent-catalogs.ts,daemon.ts,graphql/resolvers/query.ts}`、`packages/center/test/agent-catalog-refresh.test.ts`、`docs/handoff.md`。
- 検証（実施済み）:
  - agent-bridge と center の `tsc --noEmit` は rc=0（center は `packages/protocol` を build した後）。`git diff --check` は rc=0。
  - `model-list.test.ts` + `catalog.test.ts` は tests 13・pass 13。`model-list-fetch.test.ts` は tests 5・pass 5。center の `agent-catalog-refresh.test.ts` + `agent-model-graphql.test.ts` は tests 8・pass 8。
  - agent-bridge の全件（`npm test`）: 変更ありは tests 1076・pass 1075・fail 1、変更を外した状態（`git stash -u`）は tests 1065・pass 1064・fail 1。落ちるのは両方とも `test/plugins/jai/sdk-driver.test.ts` の「SDK driver: 子が stdin だけを閉じて生きている時…not_sent」（114 行目の待ちが event timeout）。
  - center の全件（`node scripts/test.mjs`）: node の組は tests 3611・pass 3536・fail 4・skipped 71、bun の組は 11 pass・4 fail・3 errors。どちらも変更を外した状態で同じ失敗（node の組は同じ 4 件、bun の組は失敗の名前の差 0 行）。
  - 本物の claude 2.1.357 で取得の口を prompt 無しで 1 回起こした: 1775ms、extraError 無し、固定 3 件 → 15 件（default / opus / fable / sonnet / haiku と版つきの id 10 件）、recommended は sonnet。
- 未実施・未確認:
  - desktop の画面での表示と、足された値（default・fable・版つきの id）での session の起動。
  - 上の `sdk-driver.test.ts` の 1 件と center の基点から在る失敗の原因の調査。`sdk-driver.test.ts` の単独の実行もしていない（作業中の記録にある「単独 3 回 pass」は `claude/stream-driver.test.ts` を流した結果で、この試験の結果ではない）。
  - Kuroco 移行版（`packages/agent-plugin/claude/manifest.json` は Sonnet・sonnet の 2 key だけ）への反映。この branch では変えていない。
  - 独立レビュー、CI の結果。
- 既知の限界: 一覧は種類ごとに 1 つ（名前つき agent ごとの CLAUDE_CONFIG_DIR の差は見ない）。center を起こし直した後は、最初の取り直しが済むまで固定の 3 件。
- 残っていた process（止めていない）: pid 13654（`close-decided.test.ts` の fixture `resume-hang.mjs`、09:21:22 JST 開始、親 1。誰が起こしたかは未確認）と、ほかの worktree の `fake-claude-supervisor.mjs` 8 個。
- 再開の手順: 1) `git ls-remote --heads origin fix/claude-model-list-160 develop` と `git -C wt-bt-claude-list-160 log -1 --format='%h %p'` を照らす。2) `gh pr list --repo unagents/bantou --head fix/claude-model-list-160` で PR と CI を読む。3) desktop で一覧と起動を確かめる。4) Kuroco 移行版へ同じ取得を入れるかを sam に確かめる。
- 追記（2026-12-24、PR）: 実装の commit は f56f9846（親 e3b57eec）。通常の push 済み。Draft PR は https://github.com/unagents/bantou/pull/161 （base develop）。この追記の時点で CI の結果・独立レビュー・desktop での確認は未実施。merge はしていない。
- 追記（2026-12-24、CI）: PR #161 の head dd590efe で CI の 4 件（center / contracts / screens / server）は pass（run 51482399590）。PR は Draft・OPEN・MERGEABLE、base develop。merge はしていない。この追記の commit の後の CI は未確認。未実施のまま = 独立レビュー、desktop の画面での表示と足された値での session の起動、基点から在る失敗（`test/plugins/jai/sdk-driver.test.ts` の 1 件と center の失敗）の原因の調査、Kuroco 移行版への反映。sam-http への報告はこの追記の後に送る（送信の成否はこの文書に書いていない）。
- 追記（2026-12-24、独立レビューの後。最新の状態。上の「未実施・未確認」の「独立レビュー」と「Kuroco 移行版への反映」を置き換える）:
  - 依頼（sam-http、01:32Z）: ① 独立レビューの必須だけ直す ② 選択の契約を隔離 fixture で確かめる ③ 名前つき agent ごとの CLAUDE_CONFIG_DIR は現行の契約で出来る時だけ ④ Kuroco 版は同じ PR に混ぜず、読み取りの照合と別 PR の write-set の提示。
  - ① 独立レビュー（claude-sonnet-5-5、読み取りだけ、対象 f56f9846）の必須 2 件を直した。(1) `packages/center/src/agent-catalogs.ts` の `refreshClaudeCatalog` が渡す env を `mergeChildEnv` に通す（session の起動と同じ決まり。ANTHROPIC_API_KEY・TMUX を渡さない）。(2) `packages/agent-bridge/src/plugins/claude/model-list-fetch.ts` の `failureText` を `ControlResult` の `kind` と `message` から作る（前は無い項目を読み、理由が常に同じ文だった）。任意の指摘は直していない（下の「残り」）。
  - ② 試験 `packages/center/test/claude-model-list-selection.test.ts` を足した（取得の口は stub。本物の claude は起こさない）。確かめた事: 取得の前は default・fable・版つきの id が unknown_model / 取得の後は agents の一覧に出て、createNamedAgent・updateNamedAgent で保存でき、`resolveExplicit`・`launchRefusal`・`pinStoredModel` を通り、`buildClaudeStreamArgs` の `--model` にそのまま載る / 取得の失敗は前の一覧のまま / 一覧が固定の 3 件へ戻った後は、値の在る記録は起動の門を通り、id だけの記録は断る。`sessions.ts` の create からの通しと、本物の claude が `--model default` を通すかは確かめていない。
  - ③ 判断: この PR では設計しない。根拠（読んだ事実）: 一覧の置き場 `live` は種類（kind）が key で、`catalogFor(kind)`・`selectionSourceOf(kind)`・GraphQL の agents の models はどれも種類ごとに 1 つ。agent ごとの置き場の env は `named-agents.ts` の `launchFor(id)` が返すが、呼ぶと置き場の dir を作り、設定の copy と symlink を行う（読み取りだけの口ではない）。agent ごとの一覧にするには、一覧の key・選択の検証の引数・GraphQL の形を変える必要があり、現行の契約の外。今の取得は center の既定の env（既定の置き場）で 1 回だけ行う。
  - ④ Kuroco 移行版（0508baf6、branch `feat/kuroco-rc2-integration-91` に在る）の読み取りの照合。読んだ事実: `packages/agent-plugin/claude/vendor/kuroco-contract/dist/src/plugin.d.ts` の `AgentPlugin` は `create(deps)` だけ、`AgentInstance` は `probe` と `start` だけで、plugin が一覧を返す口は無い。`packages/center/src/kuroco-port.ts:46` の `listModels` は host の `listModels` を呼ぶ。作業中の読み取りでは host の型定義に「検証済み manifest 由来。独自フォールバックなし」と在った（この行は今回は読み直していない）。`manifest.json` の最上位の key は `version` と `agents`。0508baf6 の center には `refreshCodexCatalog`（bridge 経由）が残っている。結論: rc.2 の契約に、plugin が実行時の一覧を返す正式な口は見つからなかった（読んだ範囲で）。同じ取得を Kuroco 版へ流すには契約の側の追加が要る。契約を変えない別 PR の write-set は、`packages/agent-plugin/claude/manifest.json` の固定の一覧の行を増やす事だけ（実行時の取得にはならない）。委任した照合は結果を返さず終わったので、runtime の `listModels` の実装と、失敗・cache の決まりは読んでいない。
  - 変更 file（この追記の commit）: `packages/agent-bridge/src/plugins/claude/model-list-fetch.ts`、`packages/agent-bridge/test/plugins/claude/model-list-fetch.test.ts`、`packages/center/src/agent-catalogs.ts`、`packages/center/test/agent-catalog-refresh.test.ts`、`packages/center/test/claude-model-list-selection.test.ts`（新規）、`docs/handoff.md`。
  - 検証（実施済み、commit の前の作業 tree）: agent-bridge と center の `tsc --noEmit` は rc=0。agent-bridge の `model-list-fetch.test.ts`・`model-list.test.ts`・`control-channel.test.ts` は tests 25・pass 25。center の `claude-model-list-selection.test.ts`・`agent-catalog-refresh.test.ts`・`agent-model-graphql.test.ts` は tests 11・pass 11。全件の流し直しはしていない。この commit の CI はこの文書には書いていない。
  - 残り: desktop の画面での表示と足された値での session の起動 / `--model default` の実測 / レビューの任意の指摘（center の起動直後は固定の 3 件で、保存済みの fable・版つきの id の更新が unknown_model になりうる。取得の時の cwd が `process.cwd()`。SIGTERM・SIGKILL の経路の試験が無い。同時 2 本・`claudeSource` が投げる場合の試験が無い）/ Kuroco 版の扱いは親の判断待ち。merge はしていない。
  - 再開の手順: 1) `gh pr view 161 --repo unagents/bantou --json isDraft,mergeable,headRefOid,statusCheckRollup` で PR と CI を読む。2) `git -C wt-bt-claude-list-160 log -3 --format='%h %s'` と照らす。3) 上の「残り」から、sam の指示の在る物を進める。
- 追記（2026-12-25、Server 側の受入と Center の初回の待ち。最新の状態。上の「残り」のうち「center の起動直後は固定の 3 件」を置き換える）:
  - 依頼（sam-http、05:04Z・05:05Z）: #160 / PR #161 を最短で完了。利用可能性は実 CLI の initialize の一覧を正とする。初回 3 件表示で放置されないこと。Server Worker の Claude の選択・起動へ同じ model ID / alias が通ること。取得ロジックを重複実装しない。リリース・既存 203 の再起動はしない。
  - Server: `packages/server/server/utils/bantou/agents.ts` を変えた。Claude の probe が使えると答えた後に agent-bridge の `claudeCatalogWithModelList`（Center と同じ取得の口）を呼び、取れた一覧を `workerCapabilities` と `check` の両方で使う。失敗時は固定の一覧のまま（理由は log）。registry を渡す時は明示しない限り取らない。検査を通った値が起動の `model` に入る所は `worker.ts` の 319→329 行で読んだ（変えていない）。
  - Server の試験: `packages/server/test/server/utils/bantou/agents-claude-model-list.test.ts`（新規、3 件）。`daemon.test.ts` の偽 claude に「`--` の無い起動は記録せず終わる」の 2 行を足した（起動時の取得が偽 claude を 1 回余分に起こし、`3 !== 2` で落ちたため。期待値は変えていない）。
  - Center: `packages/center/src/agent-catalogs.ts` に `settleFirstClaudeCatalog`（まだ一覧を取れていない間だけ、進行中の取得を上限 4000ms で待つ）を足し、`graphql/resolvers/query.ts` の `agents` から呼ぶ。理由（読んだ事実）: `agents` の query は取得を裏で始めるだけで待たず、画面（`AddSessionDialog.vue`・`SessionAgentField.vue`・`AddAgentWizard.vue`）は mount の時に `fetchAgents` を 1 回だけ呼ぶ。試験 `packages/center/test/claude-model-list-first-wait.test.ts`（新規、2 件）。画面（`packages/ui`）は変えていない。
  - 検証（実施済み、commit の前の作業 tree）:
    - server: 全件 tests 507・pass 506・fail 0・skipped 1。typecheck rc=0。
    - center: 該当 4 file は tests 13・pass 13。typecheck rc=0（protocol を build した後）。全件（`node scripts/test.mjs`）は rc=1: node の組 tests 3616・pass 3541・fail 4・skipped 71。fail 4 件の名前は基点の記録と同じ（`ensureNoBrowser`、「一時チャットのモデル」2 件 = 理由は `center の state dir が分からない`、「macOS: 外への書き込みは全部止まる」）。bun の組は 11 pass・4 fail・3 errors で件数は基点の記録と同じ。名前を照らせたのは「読まれない SSE は stallMs で破棄される」の 1 件だけ。
    - 実 CLI（claude 2.1.358、prompt は送らない）: Server の host は 15 件を返し、`fable`・`default`・`claude-opus-5-5` の check は ok、`nope-xyz` は `model_unknown`（2148ms）。Center は固定 3 件（sonnet, opus, haiku）→ 待ちの後 15 件（default, opus, fable, sonnet, haiku と版つきの id 10 件）、待ちは 1345ms、2 回目の待ちは 0ms、recommended は sonnet。
  - 未実施・未確認: desktop の画面での表示と、足された値での session / worker の実起動。`--model default` の実測。この commit の CI。取得が 4000ms を超えた時は、初回の答えは固定の 3 件のままで、画面を開き直すまで変わらない（画面側の取り直しは足していない）。bun の組の失敗の名前の全件照合。pid 13654（別の試験の fixture `resume-hang.mjs`）が残っている。誰が起こしたかは未確認で、止めていない。Kuroco 版の扱いは親の判断待ち。merge・リリース・203 の再起動はしていない。
  - 変更 file（この追記の commit）: `packages/server/server/utils/bantou/agents.ts`、`packages/server/test/server/utils/bantou/agents-claude-model-list.test.ts`（新規）、`packages/server/test/server/utils/bantou/daemon.test.ts`、`packages/center/src/agent-catalogs.ts`、`packages/center/src/graphql/resolvers/query.ts`、`packages/center/test/claude-model-list-first-wait.test.ts`（新規）、`docs/handoff.md`。
  - 再開の手順: 1) `gh pr view 161 --repo unagents/bantou --json isDraft,mergeable,headRefOid,statusCheckRollup` で PR と CI を読む。2) `git -C wt-bt-claude-list-160 log -3 --format='%h %s'` と照らす。3) 上の「未実施・未確認」から、sam の指示の在る物を進める。
- 追記（2026-12-25、CI と ready 化。最新の状態。直前の追記の「この commit の CI」は未確認、を置き換える）: commit 5e6aba74（親 8c0a4216）を通常の push 済み。PR #161 の head 5e6aba74 で CI の 4 件（center / contracts / screens / server）は pass（run 51731149371）。その後 `gh pr ready 161` を行い、PR は ready・OPEN・MERGEABLE、base develop（Draft へ戻す時は `gh pr ready 161 --undo`）。この追記の commit（文書だけ）の後の CI は未確認。merge・リリース・203 の再起動はしていない。未実施・未確認の残りは直前の追記のとおり（desktop の画面での表示、足された値での session / worker の実起動、`--model default` の実測、取得が 4000ms を超えた時の画面側の取り直し、bun の組の失敗の名前の全件照合、pid 13654、Kuroco 版の扱い）。sam-http への報告はこの追記の後に送る（送信の成否はこの文書に書いていない）。
- 追記（2026-12-25、静的定義へ置き換え。最新の状態。上の「initialize の一覧を正」とする動的取得の記述を置き換える）: 本人の訂正（23:34 JST、sam-http 14:35Z）で動的取得を廃止。branch `fix/claude-model-versions-160`（worktree `wt-claude-models`、基点 develop 8fb3c910）。
  - 実施内容: `packages/agent-bridge/src/plugins/claude/models.json` に版つきの実 ID 15 行（Fable 5.2 / 5.1 / 5、Opus 5.6 / 5.5 / 5 / 4.8 / 4.7 / 4.6、Sonnet 5.6 / 5.5 / 5 / 4.6、Haiku 5.5 / 4.5）を固定で持つ。表示名は Claude を付けず版つき。通称（sonnet・opus・haiku・fable）と default の行は catalog に残すが、選ぶ一覧には出さない（保存済みの値を解くためだけ）。`model-list.ts` の `claudeModelChoices` を Center（`query.ts` の agents）と Server（`agents.ts` の能力の通知）が共に使う。動的取得（`model-list-fetch.ts`、Center の `refreshClaudeCatalog` / `settleFirstClaudeCatalog`、Server の `fetchClaudeModels`）と、その試験・偽の実行 file は削除。
  - 根拠: 公式の model deprecations（2026-12-25 08:16Z に取得した写し）で 15 ID はすべて Active。Mythos 5 / 5.1 / 5.2（limited availability）と、Deprecated の `claude-opus-4-5-20251101` は入れていない。
  - 確認した事: 型検査は agent-bridge・center・server とも rc=0。agent-bridge の 3 file は 10 件、center の 4 file は 11 件、server の agents 系は 18 件で、失敗 0。agent-bridge の全件は 1068 件で失敗 0、server の全件は 517 件で失敗 0（skipped 1）。center の全件では golden（`agents-availability-snapshot`）が落ち、試験を `query.ts` と同じ造りに揃えて作り直した。残る 5 file（daemon-smoke-cut・temp-daemon・headless-start・temp-refs・agent-login）の失敗 8 件は、変更を退避した基点でも同じ名前で落ちる。
  - 未実施・未確認: desktop の画面での表示。版つきの ID での session / worker の実起動。CI。選ぶ一覧の `recommendedModelId` は null になる（catalog の値は `sonnet` のままで、既定の解決に使う）。
### 追記 38（2026-12-24）: #131 server の npm package へ JAI の実行子を同梱（BT-B。最新の状態。追記 37 までとは別の作業）

- 対象: Issue #131（親 #130）。branch `fix/server-jai-pack`、worktree `wt-server-jai-pack`（基点 develop e3b57eec。A の `fix/server-jai-worker` と同じ基点）。A の registry・Worker・実行経路は触っていない。
- 実施内容:
  - `packages/server/scripts/build-jai-session.mjs`（新規）: agent-bridge の `build:jai-session` と同じ入口（`packages/agent-bridge/scripts/jai/build-jai-session.mjs`）へ出力先を渡し、`packages/server/bin/jai-session.mjs` を作る。`build` / `dev` / `prepack` の先頭で流す。出力は `.gitignore`。build に bun が要る。
  - `packages/server/bin/jai-entry.mjs`（新規）+ `bin/bantou.mjs`: 常駐本体の枝で、自分の `binDir` から `bin/jai-session.mjs` の絶対 path を決め、内部用の env `BANTOU_JAI_SESSION_ENTRY` に入れる。外から渡された値は使わない（在れば上書き、entry が無ければ消す）。
  - server の版を 0.15.1 → 0.15.2（`packages/server/package.json` と `bun.lock`）。
  - 文書: `docs/ops/server-install.md` の末尾に「JAI の実行子を server 単独の npm 配布で届ける」の節（版・検査・公開の手順、SDK 0.2.0 の配置、npx / service の更新、JAI の有効化、切戻し）。`packages/server/README.md` に 1 行。
- 確認できた事実（2026-12-24、作業 host、node 24.16.0・bun 1.3.13）:
  - `npm pack` の `bantou-0.15.2.tgz` は 544 file、`package/bin/jai-session.mjs` が 1 件（20.1kB）。開いた package の `bin/bantou.mjs --version` は 0.15.2。
  - 開いた package の `applyJaiSessionEntry` は絶対 path を返し、外から入れた `BANTOU_JAI_SESSION_ENTRY` を上書きした。
  - SDK の無い HOME で `bin/jai-session.mjs` に start を渡すと、`cause: sdk_missing` の error と end を返して exit 1。
  - `check-no-jai-sdk.mjs <tgz>` は OK（exit 0。SDK が手元に無いので名前・module の path だけの検査）。`.github/smoke/check-artifact.mjs <開いた dir>` は「秘密と非公開の SDK は無い（544 file）」（exit 0）。`npm run check:no-jai-sdk` は OK（3 件）。
  - `node --import tsx --test` で `jai-pack.test.ts` と `default-config.test.ts` の 6 件が pass。`npm run typecheck` は `error TS` が 0 行。`bun install --frozen-lockfile` は no changes。
  - npm の `bantou` の `latest` は 0.15.1（`npm view`）。
- 変更 file: `bun.lock`、`docs/ops/server-install.md`、`docs/handoff.md`（この追記）、`packages/server/.gitignore`、`packages/server/README.md`、`packages/server/bin/bantou.mjs`、`packages/server/bin/jai-entry.mjs`、`packages/server/bin/jai-entry.d.mts`、`packages/server/package.json`、`packages/server/scripts/build-jai-session.mjs`、`packages/server/test/server/utils/bantou/jai-pack.test.ts`。
- 未実施・未検証: server の test 全体（`npm test`）と CI／npm への公開／初回の対象 host を含む実 host での更新・SDK の配置・Project の鍵の配置・JAI の起動／常駐本体が `BANTOU_JAI_SESSION_ENTRY` を読んで worker を起こす経路（A の branch）／`npm publish --tag next` による段階の配布と `dist-tag` による切戻し（code を読んだだけの案）／SDK が在る host での `check-no-jai-sdk` の中身の検査。
- 残作業・阻害要因: A の branch との合流・最終受入・後始末は A の担当。版 0.15.2 が develop に入ると、次の desktop の release が server も公開する（`release.sh`）。A 側でも版を上げていれば合流の時に揃える。
- この追記の commit の扱い: `fix/server-jai-pack` を push し、`fix/server-jai-worker` 向けの子 PR を作り、#130 に SHA と未検証の内容を書く。その結果（PR 番号・SHA）はこの文書には書き足さない。下の手順 1 で読み取る。
- 再開の手順: 1) `git ls-remote --heads origin fix/server-jai-pack fix/server-jai-worker develop` と `gh pr list --repo unagents/bantou --head fix/server-jai-pack --state all`、#130 のコメントを見る。2) pack の実物を見直す時は `packages/server` で `npm pack --pack-destination <dir>` の後、`docs/ops/server-install.md` の該当節の検査を上から流す。3) 公開と 初回の対象 host の切替は Sam の指示を待つ。

### 追記 39（2026-12-24）: #131 追記 38 の後の確かめ（BT-B。最新の状態。追記 38 の「未実施・未検証」のうち server の test 全体と CI の行を置き換える）

- 対象: 追記 38 と同じ（branch `fix/server-jai-pack`、worktree `wt-server-jai-pack`、子 PR #132、base `fix/server-jai-worker`）。code は追記 38 の commit 7c937d32 から変えていない。
- 確認できた事実:
  - `packages/server` で `npm test`（全体）: tests 508、pass 507、fail 0、skipped 1、exit 0（作業 host、node 24.16.0）。
  - PR #132 に CI は自動では付かない。`.github/workflows/pr-checks.yml` の `pull_request` は `branches: [develop]` だけで、`.github/workflows/package-smoke.yml` は `workflow_dispatch` だけ。base が `fix/server-jai-worker` の子 PR では走らない。
  - push 済みの中身の読み戻し: origin の branch は手元の HEAD と一致、PR #132 は OPEN・MERGEABLE、変更は `packages/server`（bin・scripts・test・package.json・README・.gitignore）と `docs/`・`bun.lock` だけ。
- 実施内容: この追記を commit して push し、その SHA に対して `pr-checks.yml` と `package-smoke.yml` を `gh workflow run --ref fix/server-jai-pack` で手動起動する。結果はこの文書には書き足さない（下の手順 1 で読み取る。#130 のコメントにも書く）。
- 変更 file: `docs/handoff.md`（この追記）。
- 未実施・未検証: 追記 38 の残り（npm への公開／実 host での更新・SDK と鍵の配置・JAI の起動／常駐本体が `BANTOU_JAI_SESSION_ENTRY` を読んで worker を起こす経路／`--tag next` と `dist-tag` の案／SDK が在る host での `check-no-jai-sdk` の中身の検査）。
- 残作業・阻害要因: 追記 38 と同じ（合流・最終受入・後始末は A）。
- 再開の手順: 1) `gh run list --repo unagents/bantou --branch fix/server-jai-pack --limit 10` で手動起動した run の結果を見る。失敗なら `gh run view <id> --log-failed`。2) 以降は追記 38 の再開の手順。

### 追記 40（2026-12-24）: #130 server で既存の JAI Worker を起こす経路と、#131 の合流・fixture 受入（BT-A。最新の状態。追記 38・39 の「未実施・未検証」のうち、常駐本体が entry を読んで worker を起こす経路・合流後の test 全体と CI の行を置き換える）

- 対象: Issue #130（子 #131）。branch `fix/server-jai-worker`、worktree `wt-a-server-jai-worker`（共通作業 root の管理用 bare repo `bantou.git` から作成。基点 develop e3b57eec）。
- 実施内容:
  - 8c89095c: `packages/server/server/utils/bantou/agents.ts` で、既存の `createJaiPlugin` と `nodeJaiSessionLaunch` を既存の registry に載せた。entry は常駐本体の env `BANTOU_JAI_SESSION_ENTRY`（絶対 path で file が在る時だけ）。無ければ JAI を載せない（server は起きる）。新しい loader・SDK client・常駐 process は作っていない。wire・設定項目は足していない（`agents.allowed` の既定は claude だけのまま）。test は `packages/server/test/server/utils/bantou/agents-jai.test.ts`（7 件）。
  - e8d4055b: 子 PR #132（`fix/server-jai-pack`、f5abd747）を merge した（server 0.15.2、`bin/jai-session.mjs` の同梱、配備文書）。
  - この追記の commit: `docs/ops/server-install.md` の JAI の節を合流後の状態に直し、対象 host の識別を一般化した。追記 38 の同じ識別も一般化した。
- 確認できた事実（作業 host、node 24.16.0・bun 1.3.13）:
  - 合流後の `packages/server`: typecheck は error 0。test 全体は tests 515、pass 514、fail 0、skipped 1、exit 0。
  - CI（e8d4055b に手動起動）: pr-checks は success。package-smoke は linux-server が success、macos-apps はこの追記の時点で実行中（結果は下の手順 1 で読む）。
  - pack の実物（e8d4055b から `npm pack`。`bantou-0.15.2.tgz`、SHA-256 af076009df8d73cd2e2aa573241ad610bc9ff244c9dc74d83c33d1fe7ea4b3d8。作業 host の一時 dir に在り、消えていれば作り直す）を開いて起こし、偽の SDK・偽の鍵で次を見た。どの場合も、外から渡した entry は使われず、鍵と SDK の path は log に出ない。
    - SDK・鍵なしで `jai` を許可: server-info の `agents` に `jai` は載らない。`jai` 指定の launch は `unknown-plugin` で断る。
    - 偽の SDK と鍵あり・`jai` を許可: `jai` が model の一覧つきで載る。一覧に無い model は `unknown-model` で断る。一覧に在る model は同梱の entry で起き、`status=failed` の report で終わり、server は残る（実行子の残りなし）。
    - 偽の SDK と鍵あり・`jai` を許可しない: 載らない。launch は `unknown-plugin` で断る。
  - Bun 依存: bun が要るのは `build` / `dev` / `prepack` だけ。CI（pr-checks・package-smoke）と `packages/desktop/scripts/release.sh` は元から bun を使う。package の `files` は `bin`・`.output`・`protocol`、`engines` は node >=22 で、npx で動かす host に bun は要らない。
  - npm の `bantou` は 0.15.1（`latest`）。0.15.2 は未公開。
- 変更 file（develop との差）: `packages/server/server/utils/bantou/agents.ts`、`packages/server/test/server/utils/bantou/agents-jai.test.ts`、#131 の分（`packages/server` の bin・scripts・package.json・README・.gitignore・`jai-pack.test.ts`、`bun.lock`）、`docs/ops/server-install.md`、`docs/handoff.md`。
- 未実施・未検証:
  - 実 SDK 0.2.0・実鍵での JAI の実応答（#130 の 3.2）。この作業 host に SDK・鍵は無く、隔離 server と対象 host の接続情報も受け取っていない。上の受入は全部 fixture（偽の SDK）で、実 SDK の成功とは別。
  - npm への公開、対象 host の更新・SDK と鍵の配置・稼働確認・切戻しの実演。`--tag next` と `dist-tag` の案は code を読んだだけ。
  - desktop からの remote Worker 起動での JAI 指定（実機）。停止・再開の実機の試し。
  - SDK が在る host での `check-no-jai-sdk` の中身の検査。
- 残作業・阻害要因: 実 JAI 受入と公開・配備には、隔離 server か対象 host への接続方法、SDK の取得元、Project の鍵の受け渡し、npm の公開権限が要る。#130 で Sam に種類だけを問い合わせて中断している（具体値は公開の場に書かない）。版 0.15.2 が develop に入ると次の desktop の release が server も公開するので、develop 宛 PR は draft のままにしてある。
- この追記の commit の扱い: push して develop 宛の draft PR を作り、#130 に SHA と未検証を書く。PR 番号・SHA・CI の結果はこの文書には書き足さない（下の手順 1 で読む）。
- 再開の手順: 1) `git ls-remote --heads origin fix/server-jai-worker develop`、`gh pr list --repo unagents/bantou --head fix/server-jai-worker --state all`、`gh run list --repo unagents/bantou --branch fix/server-jai-worker --limit 10`、#130 の最新コメント（Sam の返事）を見る。2) Sam から非公開で接続情報を受けたら、`docs/ops/server-install.md` の JAI の節の順（SDK を置く → 鍵 → server の更新 → `agents.allowed` に `jai`）で隔離 server に入れ、desktop から JAI と model を指定して短い実応答と終端を見る。3) 通れば pack をやり直して検査（同じ節の手順）し、公開と対象 host の更新は Sam の指示の範囲で行う。4) 結果を #130 と PR に書き、PR を draft から外す。5) 後始末: 共通作業 root の `tmp-bt-a-*`、作業 host の一時 dir（pack・偽の SDK）、合流後の branch と worktree。

### 追記 41（2026-12-24、BT-A、#130: 最終 SHA の pack 検査と公開経路の照合。実 JAI 受入・公開・配備は未実施のまま中断）

- 対象: branch `fix/server-jai-worker`、worktree `wt-a-server-jai-worker`、PR #133（develop 宛、draft）。追記 40 より新しい状態。
- 実施内容（書き込みは作業 host の一時 dir への pack 出力だけ。公開・配備はしていない）:
  - `53d28675` から `packages/server` で `npm pack` をやり直した。`bantou-0.15.2.tgz`、544 file（`.output` 529・`bin` 10・`protocol` 3・`package.json`・`README.md`）、SHA-256 `60c55e1a3cb94feca6e2df05b7587ff32ba16b7fd1e5a16bbe1e44d86b978556`、npm の shasum `a0cf44006c83617df9b0a512b21d2732ad72cfcf`。`dependencies` は空。
  - その tgz に `check-no-jai-sdk.mjs` を掛けて終了コード 0（名前の検査だけ。作業 host に SDK が無いので中身の検査は走っていない）。dir（`bin`・`.output`・`protocol`）への `check:no-jai-sdk` も 0。名前での鍵・SDK の混入の grep は 0 件。
  - `npm publish --dry-run <tgz>` は name `bantou`・version 0.15.2・544 file・tag `latest` を表示した（dry-run。公開していない）。
  - PR #133 の pr-checks（`53d28675`）は center・contracts・screens・server とも pass。
  - 差分（`agents.ts`・`bin/bantou.mjs`・`bin/jai-entry.mjs`・`scripts/build-jai-session.mjs`・`package.json`）を読み直した。直す所は見つけていない。
- 公開経路と権限（読み取りで確認）:
  - 既存の正式な経路は `packages/desktop/scripts/release.sh`: server の版が npm に無ければ `npm pack` → tgz の `check_no_jai_sdk`・`check_no_agent_plugin` → 同じ tgz を `npm publish`。release を回す host の npm login を使う（`npm whoami` で門）。CI の workflow に `npm publish` は無く、repo の secret 名の一覧は空だった。
  - npm の `bantou` は 0.15.1 が `latest`。作業 host は npm に login していない（`npm whoami` が失敗）。
  - `check_no_agent_plugin` は今回の tgz に掛けていない（未実施）。
- 注意: 上の tgz は `53d28675` の物。この追記の commit は文書だけで、package の `files`（`bin`・`.output`・`protocol`）には入らない。公開の時は公開する SHA で pack と検査をやり直す（SHA-256 が同じになるかは確かめていない）。
- 未実施: 実 SDK 0.2.0・実鍵での JAI の実応答（#130 の 3.2）、desktop からの JAI 指定・停止・再開の実機の試し、npm への公開、初回の対象 host の更新・稼働確認・切戻し、この追記の commit に対する CI の結果の確認。
- 阻害要因: 実機の接続情報が届いていない（Sam が非公開で渡す予定）。作業 host に実 SDK・鍵が無い。作業 host に npm の公開権限（login）が無い。
- 再開の手順: 追記 40 の手順の 1) から。公開は、npm に login 済みの既存の release 経路（上の `release.sh`、または `docs/ops/server-install.md` の JAI の節の tgz 直接公開）で、実 JAI 受入の後に行う。段階の dist-tag は既存運用の範囲で、実機成功の後に正式版へ。新しい鍵は発行しない。
- 残っている一時物: 共通作業 root の `tmp-bt-a-*`（fixture 受入の script・偽の SDK・本文の下書き）、作業 host の一時 dir の pack 出力。受入の後で消す。

### 追記 42（2026-12-24、BT-A、#130）: 初回の対象 host の前提を読み取りで確認。権限不足で公開・配備・実応答は未実施

- branch `fix/server-jai-worker`（PR #133、draft のまま）。この追記の前の HEAD は `8ee95604`。code の変更は無い。
- 実施した事（全部読み取り。service・設定・file は変えていない。秘密値は読んでいない）:
  - 作業 host の既存の SSH 設定だけで初回の対象 host へ接続できた（鍵認証）。指示に在ったもう一方の利用者名での接続は鍵認証で断られた。
  - 対象 host: service は専用の利用者で稼働中（`npx bantou@latest` を追う unit、node 22）。server root はその利用者だけが読める（750）。
  - 接続に使う利用者が password なしで出来るのは、service の start/stop/restart/status、daemon-reload、journal の読み取りまで。service の利用者にも root にもなれない。
  - このため対象 host では次を確認・実行できていない: SDK 0.2.0 の配置の有無、Project の鍵の有無、`config.json` の `agents.allowed`、稼働中の server の版（journal に版の行は無かった）、unit の書換え。
  - npm: 作業 host と対象 host は未ログイン。既存の release 経路の host はログイン済み（`npm whoami` の成否だけ見た）。公開中の `latest` は 0.15.1。
  - 既存の release 経路の host の center の利用者: SDK 0.2.0 は配置済み。`project.json` は無い。旧 jai-studio の設定 file は在る（中身・profile の env は見ていない）。
- 判断:
  - `latest` へ公開すると、`latest` を追う host は対象 1 host に限らず上がる。実機の成功が無いので公開していない。
  - 対象 host で JAI を有効にするには service の利用者か root の権限が要る。今の接続では進められない。
- 変更 file: `docs/ops/server-install.md`（上の前提を 1 行追記）、`docs/handoff.md`（この追記）。
- 検証: この回は test を流していない（code の変更なし）。直近の数字は追記 40 と、その後の追記の物が正。
- 未実施: 実 SDK・実鍵での JAI の実応答（#130 の 3.2）、npm への公開、対象 host の更新・有効化・切戻し、PR #133 の draft 解除。
- 阻害要因（#130 で Sam に問い合わせ済み。種類だけ）: 対象 host で service の利用者として命令を流せる権限（または root）。その host の SDK と Project の鍵の準備状況。
- 再開の手順: 1) 権限を受け取ったら、対象 host で service の利用者として SDK（`<data>/bantou/jai-sdk/0.2.0`）と Project の鍵の在りか（env → `jai-tui/project.json` → 旧設定の profile）の有無だけを見る。2) 無ければ `docs/ops/jai-setup.md` の 3 節と 2 節冒頭の注の経路で置く（旧個人認証の block は流さない）。3) 既存の release 経路の host から `next` で公開し、対象 host の unit だけを版指定に替えて起こし直し、`agents.allowed` に `jai` を足す。4) desktop から JAI と model を指定して短い実応答と終端を見る。5) 通れば `latest` へ移し、unit を戻し、結果を #130 と PR #133 に書いて draft を外す。切戻しは `server-install.md` の同じ節。
- 後始末の残り: 共通作業 root の `tmp-bt-a-*`、作業 host の一時 dir（pack・偽の SDK）。

### 追記 43（2026-12-24、BT-A、#130）: 実 SDK の実応答（隔離起動）は成立。`next` での公開は受理の応答だけで registry に現れず、対象 host は未変更のまま中断（最新の状態。追記 42 の「権限不足」「実応答は未実施」を置き換える）

- branch `fix/server-jai-worker`（PR #133、draft のまま）。この追記の前の HEAD は `83b306a2`。code の変更は無い。
- 実 SDK の実応答（確認済み。既存の release 経路の host での隔離起動で、対象 host ではない）:
  - pack の実物 `bantou-0.15.2.tgz`（SHA-256 `60c55e1a3cb94feca6e2df05b7587ff32ba16b7fd1e5a16bbe1e44d86b978556`）を一時 dir に展開し、その host に配置済みの SDK 0.2.0 と既存の正式設定で起動した。本番の service・設定には触れていない。
  - `jai` の worker は同梱の entry から起き、model `gpt-6.1-sol` で report が `status=success` になった。server は残り、実行子の残りは無く、鍵と SDK の path は log に出ていなかった。
  - 途中の 2 回は `output_invalid` で失敗した。受入 script の prompt が worker の出力形式（最後の発言が JSON）と食い違っていたためで、prompt を直して成立した（`packages/agent-bridge/src/plugins/jai/run.ts` の検査のとおり。code は直していない）。
- 対象 host（初回の 1 host）で確かめた事（読み取りだけ。接続は利用者の指示した方法で、認証情報は記録していない）:
  - `sudo` で service の利用者として読めるようになった。linux x64。unit は `bantou@latest`、稼働中の版は 0.15.1、`KillMode=control-group`。
  - service の利用者には SDK 0.2.0 も Project の鍵も置かれていない。`gh` は未ログイン、SDK の取得元の設定 file も無い。
  - service の利用者の process は 56 個（cgroup 内 53）。見えた範囲は 3〜6 日前からの test fixture と `nuxt dev`（port 14211）の残りで、1 時間以内に生まれた process と直近 180 分の cap dir の更新は無かった。unit の主 process とは別に `npm exec bantou --supervise` の系統（port 7901・7902）も動いていた（どちらが現用かは確かめていない）。
  - 先の probe が時間切れで残した自分の `grep` は止めた（2 → 0）。service は起こし直していない。
- 公開（**成立は未確認**）:
  - 既存の release 経路の host で `npm publish --dry-run <tgz> --tag next` は通った（544 file、shasum `a0cf44006c83617df9b0a512b21d2732ad72cfcf`）。
  - 同じ tgz を SHA-256 の一致を見てから `npm publish <tgz> --tag next` で 1 回だけ出した（2026-12-23T16:16:32Z）。表示は `+ bantou@0.15.2`、npm の log は `PUT 202`・exit 0。公開利用者は `bantou` の owner。
  - その後 registry を直接 4 回読んだ（最後は 16:19:36Z）が、どれも `dist-tags` は `latest=0.15.1` だけで、0.15.2 の版も tarball（404）も無く、`modified` も変わっていなかった。
  - 再公開はしていない（受理済みなら二重になるため）。`latest` は動かしていない。
- 対象 host の版固定: **未実施**。registry に 0.15.2 が見えた時だけ進む条件にしていたので、unit も service も変えていない。退避 file も作っていない。
- 判断:
  - 自己更新は `bantou@latest` の版だけを比べる（`update.ts` を読んだ限り。実演は未実施）ので、`next` での公開は `latest` を追う host を動かさない見込み。
  - 対象 host での JAI の実応答は、SDK の取得元と Project の鍵を service の利用者に置く正式な手段が今は無いので進められない。他 host からの複製は正式手順でないので行っていない。
- 変更 file: `docs/handoff.md`（この追記）、`docs/ops/server-install.md`（公開の受理と未反映の 1 行）。
- 検証: この回は test を流していない（code の変更なし）。直近の数字は追記 40・41 が正。
- 未実施: 公開の成立の確認、対象 host の版固定・`agents.allowed` への `jai` の追加・実応答・切戻しの試し、`latest` への移行、PR #133 の draft 解除、desktop からの JAI 指定・停止・再開の実機の試し。
- 阻害要因（#130 で Sam に問い合わせ済み）: 1) 公開が受理の応答の後も registry に現れない。2) 対象 host の service の利用者に SDK 0.2.0 と Project の鍵を置く正式な手段が無い。
- 再開の手順:
  1. `curl -s https://registry.npmjs.org/bantou` で `dist-tags.next` が `0.15.2`、`versions["0.15.2"].dist.shasum` が `a0cf4400…` かを見る。
  2. 見えていれば、対象 host で unit を `/var/backups/bantou-server.service.pre-0.15.2` に退避してから `install-service.sh --user bantou --home /opt/bantou-server --version 0.15.2` を流し、`server.ready` の版・`is-active`・`ExecStart`・log の末尾を読む。戻す時は退避を書き戻して `daemon-reload` と `restart`。
  3. 見えていなければ再公開の可否を Sam の回答で決める（同じ版番号の再公開が通るかは確かめていない）。
  4. SDK と鍵の配り方が決まったら `docs/ops/jai-setup.md` の順で対象 host に置き、`agents.allowed` に `jai` を足して実応答を見る。
- 後始末の残り: 共通作業 root の `tmp-bt-a-*`、作業 host の `/tmp/bt-a-*`（pack・script）。既存の release 経路の host の公開用の一時 dir は消した。同じ host の隔離起動用の一時 dir が残っているかは確かめていない。
- 記録時の registry の読み戻し (2026-12-23T16:21:05Z, 1 回): `tags={"latest":"0.15.1"} has0152=false shasum=(none)`

### 追記 44（2026-12-24、BT-A、#130）: `next` の公開を確認。初回の対象 host 1 台を 0.15.2 に固定し、SDK・Project の鍵を置いて JAI を有効化、service 本体を通した実応答が成立（最新の状態。追記 43 の「公開の成立は未確認」「版固定は未実施」「対象 host では進められない」を置き換える）

- branch `fix/server-jai-worker`（PR #133、draft のまま、base は develop）。この追記の前の HEAD は `a10f2a60`。code の変更は無い。
- 根拠にした Sam の回答: #130 の 7999372632・8000329688。
- 確認できた事実（時刻は UTC）:
  - 公開: 2026-12-23T16:31:49Z に registry を 1 回読み、`dist-tags` は `{"latest":"0.15.1","next":"0.15.2"}`、0.15.2 の shasum は `a0cf44006c83617df9b0a512b21d2732ad72cfcf`（dry-run の値と同じ）、tarball は HTTP 200、`modified` は 16:23:43Z。再公開・版の削除・`latest` の変更はしていない。
  - 版固定（対象 host 1 台だけ）: unit を `/var/backups/bantou-server.service.pre-0.15.2` に退避し、`ExecStart` は `npx -y --prefer-online bantou@0.15.2 --config /opt/bantou-server/config.json`。`server.ready` の版は 0.15.2、`is-active` は `active`。drop-in `oauth-token.conf` は元のまま。
  - Project の鍵: 既存の release 経路の host の既存の設定から Project `jai` の鍵 1 項目だけを取り出し、ssh の pipe で対象 host の `/opt/bantou-server/.config/jai-tui/project.json` に置いた（所有者は service の利用者、600、dir 700、key は `apiKey` だけ）。値は引数・log・Issue に出していない。中継の一時 file は消した。個人の認証と旧設定の全体は写していない。
  - SDK 0.2.0: 既存の release 経路の host の `gh` の認証で正規の tgz を取得（20,941,401 bytes、SHA-256 は `sdk.lock.json` の値と一致）。対象 host で SHA-256 を再照合してから service の利用者で `sdk.mjs --tgz` を流した。置き場 `/opt/bantou-server/.local/share/bantou/jai-sdk/0.2.0/`（700）に完了の印 `.jai-sdk.sha256` が在る。
  - 有効化: `config.json` を `config.json.pre-jai` に退避し、`agents.allowed` を `["claude","jai"]` にして `systemctl restart`（16:40:13 に active）。事前に 1 時間以内の worker が 0 件である事を見た。
  - server-info: 再起動の直後の 1 回目は「peer が見つからない」で時間切れ。後の 1 回で version 0.15.2、agents は `claude` と `jai`（既定 model `gpt-6.1-sol`、model 23 件）。
  - 実応答（service 本体。16:42:53〜16:42:57）: 一時の peer から `jai`・`gpt-6.1-sol` の launch を 1 回送り、report は `status=success`（elapsed 7584 ms）。その間の server log 8 行に鍵と SDK の path は無い。`jai-session` の残りは 0、`NRestarts=0`、pid は変わらず。
  - 同じ対象 host で、有効化の前に registry の 0.15.2 の実物を隔離起動した実応答も成立していた（service 本体とは別の起動）。
  - 後始末: 対象 host の受入の cap dir（`/opt/bantou-server/bt-a-accept-*`）と一時 dir は消し、`bt-a-*` の残りは 0 件。
- 変更 file: `docs/ops/server-install.md`（状態の行、確認記録、再起動直後の server-info の注意）、`docs/handoff.md`（この追記）。
- 検証: この回は test を流していない（code の変更なし）。直近の数字は追記 40・41 が正。
- 未実施・未検証:
  - desktop の画面からの JAI 指定・停止・再開（受入は一時の peer からの launch 1 回だけ）。
  - 実 SDK での `unknown-model`・`unknown-plugin` の断り、切戻しの実演。
  - `latest` への移行（`npm dist-tag add bantou@0.15.2 latest`）と、`latest` を追う host の自己更新。
  - 対象 host の unit を `latest` 追従へ戻す事、PR #133 の draft 解除と merge。
  - 対象 host に前から残っている test fixture・`nuxt dev`・`--supervise` の系統（追記 43）の整理（触れていない）。
- 阻害要因: `latest` への移行は `latest` を追う全 host に波及するので、時期の判断を #130 で Sam に問い合わせる。
- 対象 host を元へ戻す手順（未実演）: 1) `config.json.pre-jai` を `config.json` へ書き戻して再起動（JAI だけ止まる）。2) `/var/backups/bantou-server.service.pre-0.15.2` を unit へ書き戻し、`daemon-reload` と `restart`（`latest` 追従へ戻る）。3) 鍵の file と SDK の `0.2.0/` を消す。
- 再開の手順:
  1. #130 の Sam の回答を読む。
  2. `latest` へ移す指示が在れば、既存の release 経路の host で `npm dist-tag add bantou@0.15.2 latest`、registry を 1 回読み、対象 host の unit を退避から戻す（`latest` 追従）。
  3. desktop から対象 host へ JAI と model を指定して launch・停止・再開を見る。
  4. 結果を #130 と PR #133 に書き、draft を外す。
- 後始末の残り: 共通作業 root の `tmp-bt-a-*`、作業 host の `/tmp/bt-a-*`（script と出力。秘密値は入れていない）。

### 追記 45（2026-12-24、BT-A、#130）: 指定の 6 台へ展開。追加の 5 台を 0.15.2 に切り替えて JAI を有効化し、server-info と最小の実応答が成立。既配備の 1 台は照合のみ（最新の状態。追記 44 の「他の host の切替はしていない」を置き換える）

- branch `fix/server-jai-worker`（PR #133、base は develop）。この追記の前の HEAD は `f9f3b275`。code の変更は無い。
- 根拠にした Sam の指示: #130 の 8001117579（6 台への配備の承認）、8000874916（PR をレビュー可能にする）。
- host の書き方: 識別情報は書かない。下の「番」は非公開の指示に在った対象の並び順（1〜5 が追加の 5 台、6 が追記 44 の既配備の 1 台）。
- 確認できた事実（時刻は UTC、2026-12-23）:

| 番 | unit と service の利用者 | 版 | 切替の時に居た既存の process（前 / 後） | server-info | 最小の実応答（`jai`・`gpt-6.1-sol`） |
|---|---|---|---|---|---|
| 1 | user unit、接続の利用者とは別の利用者 | 0.15.1 → 0.15.2（17:13） | 0 / 0 | 0.15.2、`claude` と `jai` | `status=success`、7585 ms |
| 2 | user unit、接続の利用者と同じ | 0.15.1 → 0.15.2（17:14） | 7 / 7 | 0.15.2、`claude` と `jai` | `status=success`、7629 ms |
| 3 | user unit、接続の利用者と同じ | 0.15.1 → 0.15.2（17:14） | 1 / 1 | 0.15.2、`claude` と `jai` | `status=success`、7579 ms |
| 4 | user unit、接続の利用者と同じ | 0.15.1 → 0.15.2（17:14） | 0 / 0 | 0.15.2、`claude` と `jai` | `status=success`、7562 ms |
| 5 | user unit、接続の利用者とは別の利用者 | 0.15.1 → 0.15.2（17:14） | 0 / 0 | 0.15.2、`claude` と `jai` | `status=success`、7671 ms |
| 6 | system unit、専用の利用者 | 0.15.2 のまま（再配備なし） | 触れていない | この回は流していない（追記 44 の結果が正） | この回は流していない（追記 44 の結果が正） |

  - 共通（1〜5）: SDK 0.2.0 は、既存の release 経路の host で正規の tgz を取り（20,941,401 bytes、digest は `sdk.lock.json` と一致）、各 host で SHA-256 を再照合してから service の利用者で `sdk.mjs --tgz` を流した（`jai-sdk: OK`、models 23 件、完了の印 `.jai-sdk.sha256` あり）。Project の鍵は 1 項目だけを ssh の pipe で `~/.config/jai-tui/project.json`（600、dir 700）に置いた。値は引数・log・Issue に出していない。中継の一時 file は消した。個人の認証と旧設定の全体は写していない。
  - 許可設定（1〜5）: `config.json` を `config.json.pre-jai` に退避し、`agents.allowed` は元の値（無ければ既定の `claude`）に `jai` を足した。5 台とも結果は `claude` と `jai`。
  - 切替の方法（1〜5）: unit を再起動していない。workspace に `update.json`（`state=restart`、`to=0.15.2`、`spec=bantou@0.15.2`）を置き、常駐本体（`--serve` の子）だけへ TERM を送った。supervisor が 0.15.2 を起こして次期 supervisor へ引き継ぎ、`server.ready` と `server.lock` の版は 2〜4 秒で 0.15.2 になった。`update.json` は消えていた。unit の MainPID と起動時刻は 5 台とも切替の前のまま。番 4 の `NRestarts=1` は unit の起動時刻（12-15）より後に増えていない値で、この切替によるものではない。
  - 切替の前の条件（script で見てから進めた）: 版が 0.15.1、常駐本体と supervisor が生きている、SDK の印と鍵が在る、`update.json` が無い、`running*.json` が空。
  - 既存の process: 切替の前に居た claude・実行子に当たる process（番 2 は 7、番 3 は 1）は、切替の後も全部残っていた。約 3 分後の読み直しでも、5 分より古い該当 process は番 2 が 7、番 3 が 1。強制終了はしていない。
  - unit の版固定（1〜5）: 切替が成立した後に、unit file を `<unit>.pre-0.15.2` に退避し、`ExecStart` の `bantou@latest` を `bantou@0.15.2` に替えて `daemon-reload` だけ流した。`latest` の記述の残りは 0、`NeedDaemonReload=no`。**この unit での起動（unit の restart・host の再起動）は流していない。**
  - server-info と実応答（1〜5。番 2〜4 は 17:14:49、番 1・5 は 17:15:36 に開始）: registry の `bantou@0.15.2` を一時 dir に開いて一時の peer を作り、動いている service 本体へ server-info と launch を 1 回ずつ送った。agents は `claude`（既定 `sonnet`、model 3 件）と `jai`（既定 `gpt-6.1-sol`、model 23 件）。返信に鍵は無く、その間の server の log に鍵は無い。実行子の残りは 0。一時 dir と stage は消し、各 host の `/tmp/bt-a-*` の残りは 0。
  - 番 1 の `SDK_PATH_IN_LOG=true`: 検査の command 自身を記録した sudo の journal 1 行によるもの。同じ時間帯の `bantou: ` の行に SDK の path は 0 件だった。
  - 番 1・5 は user の journal から server 名を拾えず、別の出所から名前を取って検証した（手順の細部は session の記録。この追記では読み直していない）。
  - 番 6 の照合（読み取りだけ）: unit は `bantou@0.15.2` の固定、`ActiveState=active`、`server.ready` と `server.lock` は 0.15.2、`agents.allowed` は `claude` と `jai`、鍵の file は 600、SDK の dir は 700。pid は追記 44 の時と連続する値で、再起動も再配備もしていない。
  - npm: 最終の確認で `dist-tags` は `latest=0.15.1`・`next=0.15.2` のまま。`latest`、対象外の host、Desktop、Center は変えていない。
  - 自己更新: `update.ts` は `latest` が動いている版より新しい時だけ入れ替える（`compareVersions(latest, serverVersion) <= 0` なら何もしない）ので、`latest=0.15.1` の間は 0.15.2 から下がらない（code の読みによる。待って観察はしていない）。
- 変更 file: `docs/ops/server-install.md`（状態の行、「6 台への展開」の記録と unit を再起動しない切替の手順）、`docs/handoff.md`（この追記）。
- 検証: この回は test を流していない（code の変更なし）。直近の数字は追記 40・41 が正。
- 未実施・未検証:
  - 番 1〜5 で、版を固定した unit からの起動（unit の restart・host の再起動）。
  - desktop の画面からの JAI 指定・停止・再開（6 台とも。受入は一時の peer からの launch 1 回だけ）。
  - 実 SDK での `unknown-model`・`unknown-plugin` の断り、切戻しの実演。
  - `latest` への移行と、`latest` を追う host の自己更新。PR #133 の merge。
  - 番 6 のこの回の server-info と実応答（追記 44 の結果のまま）。
- 元へ戻す手順（番 1〜5。未実演）: 1) `config.json.pre-jai` を `config.json` へ書き戻して再起動（JAI だけ止まる）。2) `<unit>.pre-0.15.2` を unit へ書き戻して `daemon-reload`（次の unit の起動から `latest` 追従）。3) 鍵の file と SDK の `0.2.0/` を消す。番 6 は追記 44 の手順。
- 再開の手順:
  1. #130 の Sam の回答を読む（6 台の結果の報告と PR #133 の draft 解除は、この追記の commit の後に行う。成否は #130 と PR #133 の comment が正）。
  2. desktop から各 host へ JAI と model を指定して launch・停止・再開を見る（利用者の実機受入）。
  3. `latest` へ移す指示が在れば、既存の release 経路の host で `npm dist-tag add bantou@0.15.2 latest`、registry を 1 回読み、固定した unit を退避から戻すかを決める。
- 後始末の残り: 共通作業 root の `tmp-bt-a-*`、作業 host の `/tmp/bt-a-*`（script と出力。秘密値は入れていない）。
## Issue #126: master-cap の起動 option を単一の型付き入口へ（2026-12-23 時点。候補 branch を作成、merge・リリースは未実施）

- branch: `refactor/cap-launch-options-126`、worktree: `.worktrees/issue-126`。基点は `origin/develop` 0224821b（当初の基点 0fb720ba から rebase 済み、衝突なし）。実装の commit は 82331b99。
- rebase 前の状態はローカルの branch `backup/issue-126-pre-rebase`（4971bb17）に残してある。push していない。
- **push は未完了**（2026-12-23）。`git push -u origin refactor/cap-launch-options-126` は `fatal: could not read Password for 'https://claude.cli@github.com': Device not configured` で失敗し、remote に branch は無い（`git ls-remote --heads origin refactor/cap-launch-options-126` が空）。認証エラーなので自動ではやり直していない。commit はローカルの worktree にだけある。PR は未作成。

### 実施内容

- 新規 `packages/center/src/agents/launch-options.ts`（`kind: claude | codex | jai` の union）。`LaunchPlan`（`agents/types.ts`）・`remote-control.ts` の `conversationLaunch`・`sessions.ts` が `options` を運ぶ。
- Claude: `agents/claude/launch.ts` が options を 1 回決めて argv を作る。会話の道は `claudeStreamOptsOf(options)`。
- Codex: `packages/agent-bridge/src/plugins/codex/launch.ts` の `codexAppServerOf(options)` と `tui/launch.ts`。
- JAI: `agents/jai/launch.ts` の `jaiStartOf(input)`。`plan.args` は `[]`。
- 一時チャット: `temp/temp-launch.ts`・`temp-chats.ts`・`temp-refs.ts`・`temp-sandbox.ts`。main の options から sub の型付き option を作り、最後に 1 回だけ argv を作る。受理の検査は `checkTempOptions`（型付き field を見る）。
- src から外した物: `claudeStreamOptsFromArgs`・`codexAppServerFromArgs`・`JAI_START_FLAG`・`jaiLaunchArgs`・`jaiStartFromArgs`・`buildTempLaunch`・`checkTempArgs`・`extraArgsOf`・`pinSettingsEnv`・`withPluginCopies`。
- `conversationLaunch` は options の無い plan を、token を revoke して `組み立てに失敗: 起動の option が無い` で断る。
- 旧実装は試験専用に凍結: `packages/center/test/helpers/legacy-temp-oracle.ts`（本体は基点 0fb720ba の `temp/temp-launch.ts` と diff 無し。末尾に基点の `temp-chats`・`temp-sandbox`・`temp-refs` の補助関数を足した。`withPluginCopies` の宣言行 1 行だけ基点と字面が違う）と `legacy-argv-oracle.ts`。
- 一致の試験: `packages/center/test/launch-options-parity.test.ts`・`temp-launch-options-parity.test.ts`。既存の temp-*・jai-adapter・conversation 系の試験は新しい入口へ移した。agent-bridge の golden の `fromArgs` は center 側の oracle の試験へ移した。
- `docs/jai-integration-design.md` の 2 か所を今の形に直した。

### 独立レビュー（サブエージェント 3 本、読むだけ）と対応

- 再解析の残り（`checkTempArgs` が生成済み argv を `indexOf`・`JSON.parse` で読み直す、`claudeStreamOptsFromArgs` が src に残る）→ 直した。`grep -rn -E 'FromArgs|indexOf\("-' packages/center/src packages/agent-bridge/src` の残りは `stand-in.ts`・`status-line.ts` の、外から受けた argv の読み取りだけ。
- 一致試験の正解役が基点の写しになっていない → 基点の file から作り直した。
- 問題なしと確かめた物: `tempArgsOf` が `extraArgs` を含む、`conversationLaunch` は `adapter.buildLaunch` だけを呼ぶ、`jaiStartOf` は空の model・指示・mcp を入れない。
- レビュー後の直し（`checkTempOptions` への移行、oracle の作り直し、試験の移行）は、独立の再レビューを受けていない。

### 検証の結果

- 型検査（`bun run typecheck`）: center・agent-bridge とも通過（rebase 後）。center の tsconfig の対象は `src` だけで、test は型検査に入らない。
- center 全件（`bun run test`、rebase 後）: tests 4053 / pass 3978 / fail 4 / skipped 71。
- agent-bridge 全件（rebase 後）: tests 1064 / pass 1063 / fail 1。
- 失敗 5 件は変更前（基点 0fb720ba、center 3602 / 3527 / 4 / 71、agent-bridge 1067 / 1066 / 1）の失敗と試験名が同じ:
  - 一時チャットのモデル: 親が作業中でも、親と同じ値で開ける…
  - 一時チャットのモデル: setModel・既定に戻す・エージェントの切り替え…
  - ensureNoBrowser: bin dir の権限を 0700 に直し、symlink の file は作り直す
  - macOS: 外への書き込みは全部止まる…
  - SDK driver: 子が stdin だけを閉じて生きている時…
- ログは worktree の `.baseline-126/`（git の対象外）。rebase 後は `rebased-full-center.log`・`rebased-full-bridge.log`。

### 未実施

- 素の develop 0224821b での全件試験（変更前の記録は 0fb720ba の物だけ）。
- 上の 5 件の原因調査。
- 実 CLI・実 API・稼働中の Center での起動確認、desktop の E2E。
- レビュー後の直しへの独立の再レビュー。
- PR の作成、merge、リリース、本番変更。

### 次に再開する手順

1. `cd .worktrees/issue-126 && git status && git log --oneline -3` で状態を見る。
2. `gh issue view 126 --repo unagents/bantou --comments` で Sam の返事を読む。
3. 指示があれば develop 向けの PR を作る。その前に、レビュー後の直しの差分（`git diff backup/issue-126-pre-rebase~1 82331b99` ではなく、試験 file と `temp/temp-launch.ts` の `checkTempOptions`）を独立に再レビューする。
4. develop が進んでいたら rebase し、`bun install --frozen-lockfile`、両 package の typecheck と `bun run test` を流して、失敗が上の 5 件のままかを比べる。
5. merge 後に `backup/issue-126-pre-rebase` を消す。

### 追記: push 失敗後の状態（2026-12-23 08:19 JST。上の「次に再開する手順」より新しい）

- 確認できた事実: リポジトリの `.git/config` に `credential.username claude.cli` と `credential.helper store --file ~/.config/careery/git-credentials` がある。git は `claude.cli` のパスワードを求めて止まった。`gh auth status` は `tamamushi` でログイン済み、`gh api repos/unagents/bantou` の permissions は push: true。
- `tamamushi` の認証へ切り替えた push は、設定済みのアカウントの迂回になるので、指示なしには行っていない。
- Issue #126 への報告コメント（push 未完了、(a) `claude.cli` の認証を直す / (b) この push だけ `tamamushi` で行う、の判断依頼を含む）: 投稿済み（https://github.com/unagents/bantou/issues/126#issuecomment-7971543258 、2026-12-23 08:19 JST、tamamushi 名義）。
- 再開の手順は、上の 1〜5 の前に次を入れる:
  0. Issue #126 または利用者の指示で push の方法が決まったら、`git push -u origin refactor/cap-launch-options-126` を行い、`git ls-remote --heads origin refactor/cap-launch-options-126` がローカルの HEAD と同じ SHA を返す事を確かめ、Issue に SHA をコメントする。force push はしない。

### 追記: 独立の再レビューと対応（2026-12-23 08:40 JST。上の追記より新しい）

- 対象 branch・worktree: `refactor/cap-launch-options-126`、`.worktrees/issue-126`。HEAD は 52ed023b（この追記の commit を除く）。push は未完了のまま（認証エラー。再試行していない）。
- 実施内容: レビュー後の直し（82331b99）を、読むだけのサブエージェントで独立に再レビューした。結果は承認に至らず、要確認 3 件。実物で確かめて次の通り対応した。
  - 受理の検査の位置（直した）: `temp/temp-chats.ts` の `checkTempOptions` が `configDirs` の登録と sandbox の一時 dir の作成より後にあった。基点（0fb720ba）と同じく、それらより前へ戻した（52ed023b）。
  - fromArgs の 5 case（直した）: agent-bridge の golden から消した `none`・`tui`・`only_status`・`dash_first`・`dangling` を、旧 golden の値のまま `packages/center/test/launch-options-parity.test.ts` へ足した（52ed023b）。
  - `Foo`（利用者の禁止は残る）の assert の消失（直していない）: 基点の `agents/claude/launch.ts` に `disallowed`・`allowedTools` の語は無い（grep で 0 件）。main の argv に `--disallowedTools` が載る入力は基点の builder からは出ない、と判断した。置き換え先の試験は `--allowedTools`・`--resume`・危ない env が argv に出ない事を見ている。
  - `temp/temp-launch.ts` 213・215 行の `JSON.parse(JSON.stringify(...))`（直していない）: main の option と中身を共有しないための写しで、argv から値を取り出してはいない。
- 変更 file（52ed023b）: `packages/center/src/temp/temp-chats.ts`、`packages/center/test/launch-options-parity.test.ts`。
- 検証: center の typecheck は通った。`test/temp-*.test.ts` と `test/launch-options-parity.test.ts` は 608 件中 607 件が通り、落ちたのは `macOS: 外への書き込みは全部止まる…` の 1 件（上の「検証の結果」の 5 件に含まれる物）。`git diff --check` は通った。
- 未実施: 52ed023b への独立レビュー、実 CLI・実 API・稼働中の Center での起動確認、desktop の E2E、PR の作成、merge、リリース。素の develop 0224821b の全件試験は別 worktree で実行中で、終了は未確認（ログは repo 直下の `.jai-command-runs/1797981616971-43598-486/`）。52ed023b での全件試験の結果は、この下に追記が無ければ未確認。
- 再開の手順: 上の追記の 0（push の方法の決定を待つ）→ 1〜5。4 の比較には 52ed023b 以降の全件試験のログ（`.baseline-126/after-52ed-center.log`）を使う。

### 追記: develop との全件試験の照合（2026-12-23 08:53 JST。上の追記より新しい）

- 対象 branch・worktree: `refactor/cap-launch-options-126`、`.worktrees/issue-126`。試験した HEAD は d3c5a868（実装の最後の commit は 52ed023b）。push は未完了のまま（認証エラー。再試行していない）。
- 比較の相手: 素の develop 0224821b を `.worktrees/base-0224821b`（detached）に置いた。この worktree は残してある（`packages/protocol/dist` を build 済み）。
- center の全件試験（`bun run test`）:
  - branch d3c5a868: 4054 件、通過 3979、失敗 4、skip 71（ログ `.baseline-126/after-52ed-center-2.log`）。
  - develop 0224821b: 3610 件、通過 3535、失敗 4、skip 71（ログ `.baseline-126/develop-full-center-2.log`）。型検査は error 0 件。
  - 失敗した試験の名前の集合は branch と develop で同じ（diff は空）。4 件は `一時チャットのモデル: 親が作業中でも…`、`一時チャットのモデル: setModel・既定に戻す…`、`ensureNoBrowser: bin dir の権限を 0700 に直し…`、`macOS: 外への書き込みは全部止まる…`。基点 0fb720ba のログ（`test-center-2.log`）の 4 件とも同じ集合。
  - branch の 1 回目（`after-52ed-center.log`）だけ `center を本物の process として起こし、2 つの agent の通しの流れを通す`（`daemon-smoke.test.ts`）が追加で落ちた。ログには `setTypeOfService` の `EINVAL` が出ている。単体の再実行 3 回と全件の 2 回目では通った。原因は未特定。
- agent-bridge の全件試験:
  - develop 0224821b: 1065 件、失敗 1（2 回とも。ログ `develop-full-bridge-1.log`・`-2.log`）。
  - branch d3c5a868: 1064 件、失敗 1（2 回とも。ログ `after-52ed-bridge.log`・`-2.log`）。
  - 落ちた試験は両方とも `SDK driver: 子が stdin だけを閉じて生きている時…`。#126 が agent-bridge で変えた file は `src/plugins/claude/stream-args.ts`、`src/plugins/codex/launch.ts`、`src/plugins/codex/tui/launch.ts`、`test/plugins/claude/stream-args-cases.ts`、`test/plugins/claude/stream-args.test.ts` の 5 個。
- 無効だった実行: develop の最初の全件試験（`develop-full-center.log`、1146 件中 213 件が失敗）は、base の worktree に `packages/protocol/dist` が無いまま流した物で、比較には使わない。実行は取り消した。
- 未実施: 52ed023b への独立レビュー（この下に追記が無ければ未実施）、実 CLI・実 API・稼働中の Center での起動確認、desktop の E2E、push、PR の作成、merge、リリース。
- 再開の手順: 52ed023b の独立レビュー → 指摘があれば直して上の 2 種の全件試験を流し直す → push の方法について Sam の返事（Issue #126）を読む → push できたら PR を作り Issue へ報告する。`.worktrees/base-0224821b` は比較が要らなくなったら `git worktree remove` で片付ける。

### 追記: 52ed023b の独立レビューと Issue への報告（2026-12-23 08:57 JST、09 時台に書き直し。上の追記より新しい）

- この節の書き直しについて: 最初の版（commit 8d800aa8）は、shell の変数の展開の誤りで commit ID が 3 か所抜けていた。中身は同じで、ID を直に書いた版へ差し替えた。同じ誤りが在った Issue コメントも上書き編集した。
- 対象 branch・worktree: `refactor/cap-launch-options-126`、`.worktrees/issue-126`。実装側の最後の commit は c7f8fa5b で、comment だけの変更。push は未完了のまま（認証エラー。再試行していない）。
- 実施内容: 52ed023b を読むだけのサブエージェントで独立にレビューした。結果は承認（要修正・要確認なし、軽微 1 件）。軽微の 1 件（`temp/temp-chats.ts` の comment が、検査の後に env・command・prefixArgs も変わる事と紛れる）は表現を直した。直しの commit は c7f8fa5b。
- レビューが確かめた事: 受理の検査の位置は基点 0fb720ba と対応する（基点も最終 argv ではなく途中の argv を検査していた）。fromArgs の 5 case は旧 golden の入力・期待値と一致。oracle の `claudeStreamOptsFromArgs` は基点の関数と source が一致。個別試験 4 file は 467 件が通過。
- レビューが確かめていない事: 失敗時に残る物の実測（静的に読んだだけ）、prefixArgs・env 全般の安全性。検査で断った時、共有の plugin の写しと session ID の除外用の集合は残り得る（基点からの挙動、とレビューは読んだ）。
- 検証: c7f8fa5b で center の typecheck は通り、個別試験 4 file（`temp-launch-options-parity`・`launch-options-parity`・`temp-launch`・`temp-gate`）は 467 件すべて通った（ログ `.baseline-126/after-review5.log`）。全件試験は c7f8fa5b では流していない（最後の全件試験は d3c5a868）。
- Issue への報告: https://github.com/unagents/bantou/issues/126#issuecomment-7972567575 。agent-messenger でも Sam へ push の方法と PR の可否を問うた（返事は、この下に追記が無ければ未着）。
- 未実施: push、PR の作成、merge、リリース、実 CLI・実 API・稼働中の Center での起動確認、desktop の E2E。
- 阻害要因: push の方法（`claude.cli` の認証情報を直す／`tamamushi` で push する）について Sam の返事が無い。
- 再開の手順: Issue #126 と agent-messenger で Sam の返事を読む → 指示された方法で `git push -u origin refactor/cap-launch-options-126` → PR の可否の指示に従う。`.worktrees/base-0224821b` は比較が要らなくなったら `git worktree remove` で片付ける。
- 注意: heredoc の中で shell の変数の直後に全角の文字を続けない（`${VAR}` と書くか、値を直に書く）。

### 追記: 最後の HEAD での全件試験（2026-12-23 09 時台。上の追記より新しい）

- 対象 branch・worktree: `refactor/cap-launch-options-126`、`.worktrees/issue-126`。試験した HEAD は 512f94eb（実装側の最後の commit は c7f8fa5b）。
- center: typecheck は通った。全件試験は 4054 件、通過 3979、失敗 4、skip 71（ログ `.baseline-126/final-full-center.log`）。失敗した試験の名前の集合は develop 0224821b の 4 件と同じ（diff は空）。
- agent-bridge: typecheck は通った。全件試験は 1064 件、通過 1063、失敗 1（ログ `.baseline-126/final-full-bridge.log`）。失敗した試験の名前の集合は develop 0224821b の 1 件と同じ（diff は空）。
- push: 未完了。認証エラーの後は再試行していない。remote に branch は無い（`git ls-remote` で 0 件）。
- Sam の返事: Issue #126（コメント 3 件、全部こちらの投稿）にも agent-messenger にも未着。
- 未実施: push、PR の作成、merge、リリース、実 CLI・実 API・稼働中の Center での起動確認、desktop の E2E。
- 再開の手順: 上の節の「再開の手順」と同じ。push の方法の指示を受けたら push し、remote の branch の HEAD がローカルと同じ事を `git ls-remote` で確かめる。

### 追記: develop の前進の確認と停止時の状態（2026-12-23 09:03 JST。上の追記より新しい）

- 対象 branch・worktree: `refactor/cap-launch-options-126`、`.worktrees/issue-126`。この追記の前の HEAD は c03ef806（実装側の最後の commit は c7f8fa5b）。merge-base は develop 0224821b のまま。
- 確認できた事実: `origin/develop` は e3b57eec へ進んだ（45809970 `bantou 0.1.127`、e3b57eec `bantou 0.1.127 cask`）。この 2 commit が変えたのは `bun.lock`、`packages/center-app`・`packages/desktop`・`packages/web` の版の file と `packages/desktop/Casks/bantou.rb` の計 9 file。#126 の branch が変えた file との重なりは 0 件（`comm -12` の結果が空）。launch・temp・agents の code には触れていない。
- 未検証: 試しの merge。この環境の git は `git merge-tree --write-tree` を受け付けず、実行できていない。file の重なりが無い事だけを確かめた。e3b57eec の上での全件試験も流していない（全件試験は 0224821b を基点にした HEAD 512f94eb での結果）。
- 実施しなかった事: rebase。branch は 0224821b の上のまま。
- 変更 file（この追記）: `docs/handoff.md` だけ。
- push: 未完了。認証エラー（`could not read Password for 'https://claude.cli@github.com'`）の後は再試行していない。remote に branch は無い。
- Sam の返事: Issue #126（コメント 3 件、全部こちらの投稿）にも agent-messenger（push の方法と PR の可否を問うた）にも未着。
- 未実施: push、PR の作成、merge、リリース、実 CLI・実 API・稼働中の Center での起動確認、desktop の E2E。
- 阻害要因: push の方法の決定（`claude.cli` の認証情報を直す／この push だけ `tamamushi` の gh 認証で行う）。
- 再開の手順:
  1. Issue #126 と agent-messenger で Sam の返事を読む。
  2. 指示された方法で `git push -u origin refactor/cap-launch-options-126` を行い、`git ls-remote --heads origin refactor/cap-launch-options-126` の ID がローカルの HEAD と同じ事を確かめる。
  3. PR を作ってよいと指示されたら develop 向けに作る。その前に e3b57eec 以降の develop へ載せ直すかを決め、載せ直したら center と agent-bridge の全件試験を流し直して、失敗の集合を `.baseline-126/tmp/fail-develop.txt`・`fail-develop-bridge.txt` と比べる。
  4. `.worktrees/base-0224821b` は比較が要らなくなったら `git worktree remove` で片付ける。

### 追記: 進んだ develop への試しの merge と全件試験（2026-12-23 09 時台。上の追記より新しい）

- 対象 branch・worktree: `refactor/cap-launch-options-126`、`.worktrees/issue-126`。この追記の前の HEAD は 4bfc0647（実装側の最後の commit は c7f8fa5b）。branch 本体は rebase も merge もしていない（0224821b の上のまま）。
- 実施内容: 使い捨ての worktree `.worktrees/trial-126`（detached、4bfc0647）で `git merge --no-ff origin/develop`（e3b57eec）を行った。衝突は 0 件、merge commit は d85e7cda（どの branch にも載せていない）。#126 が変えた dir（center・agent-bridge の src と test、docs）に branch との差分は無い。
- 検証（d85e7cda）: center の typecheck は通った。全件試験は 4054 件、通過 3979、失敗 4、skip 71（ログ `.baseline-126/trial-full-center.log`）。agent-bridge の typecheck は通った。全件試験は 1064 件、通過 1063、失敗 1（ログ `.baseline-126/trial-full-bridge.log`）。失敗した試験の名前の集合は、どちらも develop 0224821b と同じ（diff は空）。
- 上の「未検証: 試しの merge」は、この追記で検証済みに変わった。develop e3b57eec そのものの全件試験は流していない（比較の相手は 0224821b の失敗の集合）。
- `.worktrees/trial-126` は、この追記の後に `git worktree remove` で片付ける（結果は、この下に追記が無ければ終了報告を見る）。
- push: 未完了。認証エラーの後は再試行していない。remote に branch は無い。
- Sam の返事: Issue #126 にも agent-messenger にも未着（Sam は broker に接続中）。
- 未実施: push、PR の作成、merge、リリース、実 CLI・実 API・稼働中の Center での起動確認、desktop の E2E。
- 再開の手順: 上の節「develop の前進の確認と停止時の状態」の 1〜4 と同じ。3 の載せ直しは、衝突が無い事と試験の結果が変わらない事をこの追記で確かめてある。

### 追記: 試しの worktree の片付けと停止時の状態（2026-12-23 09 時台。上の追記より新しい。この節が最新）

- 対象 branch・worktree: `refactor/cap-launch-options-126`、`.worktrees/issue-126`。この追記の前の HEAD は f2c678a3（実装側の最後の commit は c7f8fa5b）。
- 実施内容: `.worktrees/trial-126` を `git worktree remove`（`--force` なし）で片付けた。終了コードは 0 で、`git worktree list` に載っていない。merge commit d85e7cda はどの branch にも載せていない。試験のログは `.baseline-126/trial-*.log` に残る。
- Issue への追加の報告: https://github.com/unagents/bantou/issues/126#issuecomment-7972856260 （試しの merge と全件試験の結果。Issue のコメントは 4 件で、全部こちらの投稿）。
- 変更 file（この追記）: `docs/handoff.md` だけ。
- push: 未完了。認証エラー（`claude.cli` の認証情報）の後は再試行していない。remote に branch は無い（`git ls-remote` で 0 件）。`tamamushi` の gh 認証での push は、Sam に可否を問うている最中なので行っていない。
- Sam の返事: Issue #126 にも agent-messenger にも未着。
- 未実施: push、PR の作成、merge、リリース、実 CLI・実 API・稼働中の Center での起動確認、desktop の E2E。
- 残っている worktree: `.worktrees/base-0224821b`（develop の比較用。比較が要らなくなったら `git worktree remove`）。
- 再開の手順: 上の節「develop の前進の確認と停止時の状態」の 1〜4 と同じ。

### 追記: 別 worktree（-opt）での照合・試験の追加・対照表（2026-12-24 JST。上の追記より新しい。この節が最新）

- 対象 branch・worktree: `refactor/cap-launch-options-126-opt`、`wt-bt-k-opt-126`（担当 jai-BT-K-OPT）。この追記の前の HEAD は 8d038d56、develop との merge-base は 0224821b。上の節までの `refactor/cap-launch-options-126`・`.worktrees/issue-126` とは別の worktree。
- 実施内容:
  - 既存候補（8d038d56）を Issue #126 の終了条件と照らした（読み取りだけ。サブエージェント 1 本と自分の読み直し）。src の変更は足していない。
  - 試験を足した。`packages/center/test/launch-options-single-entry.test.ts`（新規 3 件: buildLaunch が 1 回で option と token が載る / env の順と home / option の無い plan を断り token を破棄する）と、`packages/center/test/conversation-migrate-e1d.test.ts` に 1 件（restartFresh と sleep → wake が conversationLaunch をそれぞれ 1 回だけ呼ぶ）。
  - 対照表と新旧の経路図を `docs/design/cap-launch-options.md`（新規）に書いた。
- 確認できた事実:
  - `sessions.ts:990`（resume 失敗後の起こし直し）の 2 回目の conversationLaunch は、0224821b にも同じ行に在る。今回の差分で増えた物ではない。
  - `temp-launch.ts` の JSON.parse は option の写しを作る物、`claude/launch.ts:184` は表示用の伏せ字で、どちらも argv の読み直しではない。
  - src に残る `argv.indexOf` は `stand-in.ts` と `status-line.ts` の、外から受けた argv の読み取りだけ。
- 変更 file（この追記の分）: `packages/center/test/launch-options-single-entry.test.ts`（新規）、`packages/center/test/conversation-migrate-e1d.test.ts`、`docs/design/cap-launch-options.md`（新規）、`docs/handoff.md`（この追記だけ）。
- 検証の結果（手元の macOS、bun 1.3.13、node v24.16.0。先に `packages/protocol` で `bun run build` が要る。dist は git の対象外）:
  - 型検査: center・agent-bridge とも終了コード 0（試験を足した後に流し直した）。
  - 足した試験: launch-options-single-entry 3 件中 3 件、conversation-migrate-e1d 10 件中 10 件が通った。
  - 8d038d56 での関連試験（サブエージェントが実行）: center の 17 file のうち失敗は temp-sandbox の 1 件、agent-bridge の 4 file は失敗なし。
  - 8d038d56 での全件（同上、各 1 回）: center は 4054 件中 pass 3979・fail 4・skipped 71、agent-bridge は 1064 件中 pass 1063・fail 1。失敗 5 件の名前は、基点で既知の 5 件と一致した。
- 未実施・未検証:
  - 試験を足した後の全件試験。
  - 基点 0224821b を同じ手元で流す比較（既知の 5 件との区別は名前の照合だけ）。
  - `secretEnv` を含む env の順・cwd の新旧比較、codex の TUI だけの key の直接の assert、setModel・setAgentOption の再起動での解決の回数。
  - 実 CLI・実 API・稼働中の Center での起動、desktop の E2E、PR、merge、リリース。
- 他 branch との重なり: `origin/feat/center-linux-lock`（a11eee1a）と両側で変わる file は `docs/handoff.md` の 1 件。同じ位置（基点 826 行目の後ろ）への挿入なので、合流の時は両方の塊を残す手作業が要る。
- 再開の手順:
  1. `cd wt-bt-k-opt-126 && bun install --frozen-lockfile && (cd packages/protocol && bun run build)`。
  2. `cd packages/center && node ../../scripts/test-guard/run.mjs node --import tsx --test --test-timeout=60000 test/launch-options-single-entry.test.ts`（e1d も同じ形）。
  3. `git status --short` と `git log --oneline -3` で commit・push の状態を確かめ、未 push なら親 BT-K-A と Sam へ head SHA・試験結果・未確認の一覧を知らせる。

### 追記: -opt 候補の push と draft PR #152（2026-12-24 JST。上の追記より新しい。この節が最新）

- 対象 branch・worktree: `refactor/cap-launch-options-126-opt`、`wt-bt-k-opt-126`（担当 jai-BT-K-OPT）。
- 実施内容: 7c5f8137（試験 4 件・対照表・経路図・handoff の追記）を local commit し、origin へ push して、develop 向けの draft PR #152（https://github.com/unagents/bantou/pull/152）を作った。merge はしていない。この追記は、その後ろの docs だけの commit として同じ branch へ足す。
- 上の追記で「未実施」とした内、次の 1 件は実施した（古い状態: 未実施 → 最新: 実施済み）:
  - 試験を足した後の全件試験（7c5f8137、手元の macOS、各 1 回）: center は 4058 件中 pass 3983・fail 4・skipped 71、agent-bridge は 1064 件中 pass 1063・fail 1。失敗 5 件の名前は、基点で既知と記録されている 5 件と同じ。
- 確認できた事実:
  - `origin/develop`（e3b57eec）との merge-tree: changed in both 0 件、衝突印 0 組。
  - `origin/feat/center-linux-lock`（a11eee1a）との merge-tree: changed in both は `docs/handoff.md` の 1 件、衝突印 1 組。他の file の衝突は無い。
  - origin の `refactor/cap-launch-options-126` は 8d038d56 のまま（この担当は触っていない）。
- 変更 file（この追記の分）: `docs/handoff.md` だけ。
- 未実施・未検証（上の追記から変わらない物）:
  - 基点 0224821b を同じ手元で流す比較（既知の 5 件との区別は名前の照合だけ）。
  - `secretEnv` を含む env の順・cwd の新旧比較、codex の TUI だけの key の直接の assert、setModel・setAgentOption の再起動での解決の回数。
  - 実 CLI・実 API・稼働中の Center での起動、desktop の E2E、Linux での試験、PR の review、merge、リリース。
  - この追記の commit の後の試験の流し直し（docs だけの変更なので流していない）。
- 残作業: 親 BT-K-A による合流・cleanup（`docs/handoff.md` の衝突は両方の塊を残す）。PR #152 と既存候補 `refactor/cap-launch-options-126` のどちらを残すかは親の判断。
- 再開の手順:
  1. `gh pr view 152 -R unagents/bantou --json state,isDraft,headRefOid` で PR の状態と head を確かめる。
  2. `cd wt-bt-k-opt-126 && git status --short && git log --oneline -3` で local と remote の head が同じか確かめる。
  3. 未検証の項目を足すなら、`packages/center/test/launch-options-single-entry.test.ts` に試験を足し、上の追記の手順 2 のコマンドで流す。

### 追記: 終了条件「単一入口」に対する残り（2026-12-24 JST。上の追記より新しい。この節が最新）

- 対象 branch・worktree: `refactor/cap-launch-options-126-opt`、`wt-bt-k-opt-126`（担当 jai-BT-K-OPT）。draft PR #152。
- 実施内容: 既存候補の照合（サブエージェントの報告 `.scratch/bt-k-opt/audit-1.1.md`。git の対象外）で出た「単一入口」の残りを、PR #152 の本文とこの節に書いた。上の 2 つの追記と PR の最初の本文には載っていなかった。src・試験の変更は無い。
- 確認できた事実（コードの読み取り。候補 8d038d56 の src のまま）:
  - Issue の仮名 `resolveCapLaunchOptions(...)` という名前の関数は無い。入口は `remote-control.ts` の `conversationLaunch` → `adapter.buildLaunch` で、option の解決は claude・codex・jai の adapter に分かれる。共通なのは型（`AgentLaunchOptions`）。
  - model・MCP・system 指示・env・home・secretEnv の採用は `conversationLaunch` が決め、一部は adapter が決める（判断が二層）。
  - codex の permission と参照ディレクトリは `LaunchPlan.options` に載らない（`agents/codex/conversation.ts` の `i.addDirs()`、`sessions.ts` の `permissionMode: rec.permissionMode`。従来どおりの別の道）。
  - env の優先順位は式のままで、関数にはまとめていない。順は `docs/design/cap-launch-options.md` の 4 節に記録した。
  - `temp/temp-launch.ts` の `JSON.parse(JSON.stringify(...))` は option の写しで、argv の読み直しではないが、字面は文字列化して読み直す形のまま残る。
- 判断していない事: 上の残りが Issue #126 の終了条件「どの値を最終起動へ採用するかの判断は一箇所」を満たすと見るか、名前つきの関数 1 つへ寄せる追加の差分が要るか。親 BT-K-A と Sam の判断に委ねる。
- 変更 file（この追記の分）: `docs/handoff.md` だけ。試験は流していない（docs だけの変更）。
- 未実施・未検証: 上の追記の一覧から変わらない。
- 再開の手順: 寄せる差分を足すなら、`remote-control.ts` の `conversationLaunch`（710 行目〜）が採る値と各 adapter の `buildLaunch` を読み、`packages/center/test/launch-options-parity.test.ts` と `launch-options-single-entry.test.ts` を先に流してから変える。

## Issue #234: server/utils/bantou の層を分ける（2026-12-28 時点。段 1 の差分を作成、commit・push・PR は未実施）

- 対象: branch `refactor/server-layers-234`（`origin/develop` ec270025 から）、worktree `wt-server-layers-234`。全体の案と最終の配置・規則は Issue #234 の本文が正本。
- 段は 4 つ（1 = 既存ファイルの移動だけ、2 = `daemon.ts` を分解して `server/messenger/` を作る、3 = `shared/` への切り出し、4 = `/mcp` を `@nuxtjs/mcp-toolkit` へ載せ替え）。この節は段 1 だけ。段 2〜4 は未着手。

### 実施した事（段 1）

- `packages/server/server/utils/bantou/` の 30 ファイルを `git mv` で移した（中身は import の path だけ変更）。
  - `server/daemon/`: `daemon`・`ready`・`update`・`name`・`broker-version`
  - `server/worker/`: `worker`・`queue`・`tracker`・`running`・`claude`・`child-env`・`agents`・`extra-mcp`・`result`・`prompts`・`instructions.generated`
  - `server/workspace/`: `bash`・`workspace`・`mcp`（`mcp.ts` は段 4 まで丸ごとここに置く。`server/routes/mcp.ts` も残す）
  - `server/stores/`: `state`・`pending`・`centers`・`catalog-store`・`notices`・`outbox`
  - `server/catalog/`: `catalog-sync`・`catalog-prepare`
  - `server/config/`: `config`
  - `server/utils/`: `log`・`paths`
- import の path を直した file: server の source（移した物と `plugins/01.bantou.ts`・`routes/mcp.ts`）、`packages/server/test/` の test・helpers・fixtures（`fixtures/prev-*` は前の版の写しなので触っていない）、`packages/center/test/` の 5 ファイル。
- import でない path の文字列を直した file: `packages/server/scripts/gen-instructions.mjs`（書き先）、`packages/center/test/version-mix/server-main.ts`（動的 import の起点と file 名）、`.github/smoke/server-artifact.mjs`（`outbox.ts` を読む path）。
- test の 51 ファイルを `packages/server/test/server/utils/bantou/` から `packages/server/test/unit/` へ `git mv` で移した（Nuxt の公式の置き方: `test/unit/` = Nuxt の runtime を使わない Node の test。利用者の指示「nuxt のルール」に依る）。場所に依る相対 path 164 箇所（import・`new URL(...)`・`join(..., "../../../..")` の形）を直した。`test/helpers/`・`test/fixtures/` は動かしていない。

### 確かめた事

- `packages/server` の `typecheck`: 移動の前後とも通る（前は `packages/protocol` の build が先に要る）。
- 差分の中身: `docs/handoff.md` を除く変更行は 376 行（188 組）。import の指定子でない物は 5 組だけで、どれも上の「import でない path の文字列」の 3 ファイルの行（`git diff HEAD -U0 -M` で確認）。
- `packages/server` の `test`（sandbox の外で実行、517 件）: 移動の前は pass 513・fail 2・skip 2。移動と直しを全部終えた後の全件は pass 508・fail 8・skip 1。
  - 前後で結果が変わった test は `daemon 送信箱 (O8)` の組と、`jai-pack.test.ts` の 1 件だけ。他の test の pass・fail は同じ。
  - `daemon 送信箱 (O8)` は、前が fail 2 件、途中の実行が fail 0 件、最後の実行が fail 7 件で、落ちる物が実行ごとに違う。落ち方は後片付けの `rmdir` の `ENOTEMPTY`。移動の前から落ちる揺れだが、原因は調べていない。
  - `jai-pack.test.ts` の「作った実行子は node で起動でき…（未 build なら skip）」は、前は skip、最後の実行では fail。間に `npm run build` を流して `bin/jai-session.mjs`（git の管理外）が出来た為に skip でなくなった。期待は `{t:"error",kind:"internal",message:"Missing SDK agent"}`、実際は `at:"command"` が付く。この test と実行子は移した file を読まない。develop で build した時に同じく落ちるかは確かめていない。
- test を `test/unit/` へ移した後（`bin/jai-session.mjs` は消してから）の `packages/server` の全件: 517 件、pass 515・fail 0・skip 2。移動の前と比べて変わったのは、前に落ちていた `daemon 送信箱 (O8)` の 2 件が通った事だけ。`typecheck` も通る。この節の中で最新の結果はこれ。
- `packages/center` の `typecheck`: 通る（直した center の test の `typeof import(...)` の path を含む）。
- `packages/center` の test のうち server の path を import する 5 本（`remotes`・`worker-ws`・`remote-agent-lifecycle`・`remote-agent-link`・`system-instructions`）: 82 件 pass。移動の前の結果は取っていない。
- `packages/server` の `build`（`gen-instructions.mjs` と `nuxt build`）: 通る。`instructions.generated.ts` は新しい場所に同じ中身で出る。

### 未実施・未検証

- commit・push・PR は未実施（差分は worktree に在るだけ。source 30 件と test 51 件の rename は stage 済み、中身の直しは未 stage）。
- `.github/ci/check.sh server`（HEAD を写して流す検証）は commit が無いので流していない。
- `.github/smoke/run.sh server` は流していない（`check.sh server prepare` が HEAD を写すので、commit の前は移動の後の中身を見ない）。確かめたのは、`server-artifact.mjs` が読む 2 つの定数が新しい path の `outbox.ts` から読める事、手元の build の `.output/server/chunks/nitro/nitro.mjs` が同じ場所に在り、`--mutate double-failure` が探す文が 1 箇所在る事だけ。
- `packages/center` の version-mix（`npm run test:version-mix`）は流していない。
- 文中に旧 path（`server/utils/bantou/...`）が残る箇所は直していない（方針の合意が要る）: `packages/server/README.md`、`packages/server/server/routes/mcp.ts` と `packages/server/scripts/gen-instructions.mjs` の comment、`packages/server/bin/bantou.mjs`・`supervisor.mjs` の comment、`packages/agent-bridge/docs/bantou-agent-interface.md`、`packages/agent-bridge/src/plugins/claude/run.ts` と `test/plugins/claude/argv-cases.ts` の comment、`packages/protocol/test/versions.test.mjs` の comment、`docs/`・`docs/design/`・`docs/ops/` の記述。
- 文中に旧い test の path（`packages/server/test/server/utils/bantou/...`）が残る箇所も直していない: `docs/protocol.md`、`docs/design/protocol-center-endpoint.md`、`packages/protocol/test/versions.test.mjs` の comment、`packages/agent-bridge/docs/bantou-agent-interface.md`、`reports/report-openspec-mcp-spec.md`、この file の過去の節。

### 残作業・阻害要因

- open な PR のうち server の差分を持つ branch が 5 本在り、段 1 の後は merge で衝突し得る（`feat/kuroco-rc2-integration-91`・`feat/center-launch-refusal-135`・`feat/85-server-worker-fixed-sdk`・`feat/84-server-sync-fixed-sdk`・`feat/center-update-linux-204`）。
- 手元の bun は 1.3.13（`docs/ops/ci.md` は 1.4.2）。sandbox の中では `bun install` に `BUN_TMPDIR` と `BUN_INSTALL_CACHE_DIR` の指定が要り、server の test は git の初期化と port の待受が弾かれて多数落ちる（sandbox の外で流す）。

### 次に再開する手順

1. `wt-server-layers-234` で `git status` を見て、段 1 の差分が残っている事を確かめる。
2. 旧 path の文中の記述を直すかの方針を決める。
3. commit し、`bash .github/ci/check.sh server` と center の該当 test を流す。
4. `develop` 宛の PR を作る。段 2 は Issue #234 の配置に沿って `server/daemon/daemon.ts` の分解から始める。

### 追記: commit・push・PR #236・レビュー依頼（2026-12-28 21 時台 JST。上の #234 の節より新しい。この節が最新）

- 上の節の「commit・push・PR は未実施」は古い。段 1 は commit 3e18743a として `refactor/server-layers-234` に入れ、origin へ push し、`develop` 宛の PR #236 を作った。
- `bash .github/ci/check.sh server`（commit 3e18743a）: typecheck は通り、test は 517 件で pass 515・fail 0・skip 2。script は「流れた test が 0 件」で止まり、build の段まで進まなかった。手元の node が 24.16.0 で、script が数える `# tests N` の行が出ない為（`docs/ops/ci.md` の前提は node 22）。node 22 での流し直しは未実施。
- agent-messenger で `sam` にレビューを依頼した（見てほしい点: ディレクトリの割り方、open な PR の branch 5 本との衝突の扱い、文中の旧い path の記述をこの PR で直すか）。返事は未着。
- 未実施のまま: `.github/smoke/run.sh server`、center の version-mix、文中の旧い path の記述の直し、段 2〜4。
- 再開の手順: PR #236 の comment と `sam` の返事を読み、指摘に対応する。merge の後、段 2（`server/daemon/daemon.ts` の分解と `server/messenger/` の作成）を Issue #234 の配置に沿って始める。

### 追記: sam のレビューへの対応（2026-12-28 21 時台 JST。上の追記より新しい。この節が最新）

- sam のレビュー（PR #236 の comment）: 配置は段 1 として妥当。Approve ではない。求められた物は、node 22 での検査・center の該当 test・version-mix・artifact smoke、現行の文書と comment の path の直し、既存 branch との衝突の事前の照合。利用者の了承を得て対応した。
- 文書の直し（commit 8e728bbe）: 現行の文書と comment 12 ファイルの旧い path 29 箇所を移動先に合わせた。変えていない物: `docs/history`・`packages/server/docs/history`・`reports`・この file の過去の節・`test/fixtures/prev-*`、移す前の出どころを書いた comment 2 箇所（`packages/agent-bridge/src/plugins/claude/run.ts`・`test/plugins/claude/argv-cases.ts`）。
- node 22.22.3 での結果（commit 8e728bbe。Mac、sandbox の外）:
  - `bash .github/ci/check.sh server`: 完走。typecheck 通過、test 517 件で pass 515・fail 0・skip 2、build 通過。上の追記の「node 24 で件数の確かめで止まった」は node 22 では起きない。
  - `packages/center` の該当 test 5 本: 82 件 pass。
  - `bash .github/smoke/run.sh server`: artifact の段で `NG モデルの定義（claude 20 件…）` で落ちた。成果物の `nitro.mjs` にはモデルの定義が在る。`server-artifact.mjs` の式が、成果物の側だけ空白を全部除いてから、空白の入った label（`"Opus 4.8"`）と突き合わせる為に合わない（同じ式を手元で流して false、label の空白を除くと true）。この式は develop と同じで、この branch が変えたのは `outbox.ts` の path の 1 行だけ。最初の NG で止まるので、その後の検査（起動・停止・SIGTERM の時間）は流れていない。直していない。
  - `npm run test:version-mix`: 11 件中 pass 2・fail 9。同じ環境で `origin/develop`（ec270025）も流し、件ごとの結果は同じ（pass 2・fail 9、同じ 9 件）。落ちた 8 件は公開版 0.13.0 の Server が `機械の ID を読めない（ioreg）: spawnSync ioreg ENOENT` で起きない物、1 件は `時間切れ: codex の起動と番号の記録`。Linux では流していない。
- 衝突の事前の照合（試しの merge。対象の branch には触っていない。括弧の中は develop へ merge した時の数）: `feat/kuroco-rc2-integration-91` 18（5）、`feat/center-launch-refusal-135` 17（5）、`feat/85-server-worker-fixed-sdk` 6（0）、`feat/84-server-sync-fixed-sdk` 3（0）、`feat/center-update-linux-204` 2（0）、`hotfix/jai-sdk-mode-auto`（#222）1（1）。どれも旧い path（`server/utils/bantou/`・`test/server/`）に file は戻らなかった。増えた衝突は、各 branch が旧い path に足した新しい file の置き場と、移した `daemon.ts`・`agents.ts`・`worker.ts`・`catalog-prepare.ts` の中身。merge の順序と責任者は決めていない。
- 試しの worktree と `.vmix` は片付けた。tag `v0.1.121` は origin にも在るので消していない。
- 未実施: Linux での build と検査、smoke の残りの検査、merge の順序の決定、段 2〜4。
- 再開の手順: PR #236 の次の comment を読む。smoke の式を直すか（別の Issue にするか）と、Linux での検査の流し方を決める。

### 追記: Linux（203）での隔離受入と段 2 の地図（2026-12-28 23 時台 JST。上の追記より新しい。この節が最新）

- 依頼: sam-http（#234 PR #236 f73f2f94 の Linux 隔離受入、Actions 禁止、検査を弱めない、子の作業を軽いモデルの清浄な session で並行）。
- 203（`vagrant@192.168.1.203`、node 22.22.0・bun 1.3.9）の `~/bantou-234-accept` に、git bundle から base `ec270025`（`origin/develop`）と head `f73f2f94` を置き、同じ条件で流した。終わりに専用の dir を消し、自分が起こした process が残っていない事を確かめた。
  - `bash .github/ci/check.sh server`: base・head とも完走。test 517 件で pass 516・fail 0・skip 1、build 通過。test の結果の行 509 行は base と head で全部同じ。
  - `bash .github/smoke/run.sh server`: base・head とも artifact の段の「モデルの定義」で NG。`ok` / `NG` の行は同じ。既存の式の問題（`server-artifact.mjs` の 98〜101 行。成果物の側だけ空白を除き、空白を含む label と合わない）。直していない。その後の検査は流れていない。
  - `npm run test:version-mix`: 完了できず。旧 Center（`v0.1.121`）の `bun.lock` が `@jai-tools/agent-sdk` を `npm.pkg.github.com` から取り、203 の vagrant に認証が無いので、旧 Center の `bun install` が終わらない。実物の認証は使わない前提なので止めた。
- 203 でのつまずき（次に流す人の為）:
  - `~/.bun/install/cache` は claudeAgent の所有で vagrant が書けない。`BUN_INSTALL_CACHE_DIR` と `BUN_TMPDIR` を専用の dir の中へ向ける。
  - 固まった runner を `pgrep -f <専用 dir の名前>` で探しても当たらない（命令の文字列に path が無い）。`/proc/<pid>/cwd` が専用の dir の物を探す。上の追記を書いた時点では、1 回目の runner が止まったと読み違えていた（実際は同じ `bun install` で固まったまま生きていた）。
- 子の作業（どれもこの session の中のサブエージェント。履歴を渡さず、読み取りだけ）:
  - 子 1（Haiku 5.5、fail の分類）: base が通って head だけ落ちた項目は 0。smoke の NG の訳は「未確認」とした（label の空白に気付いていない。親が同じ式を流して確かめた結果を採る）。
  - 子 2（Haiku 5.5、契約の差分）: 版・CLI・移した source 30 件の export 行・build の入力・他の package・旧 path の残りの 6 項目とも変化なし。
  - 子 3（Haiku 5.5、受入の照合）: 数字はログと一致。満たしていない物は artifact smoke・version-mix の完走、merge の順序と責任者。Issue #234 の「test 41 ファイル」の記述が古いとの指摘を受け、Issue の本文を直した。
- 段 2 の地図（Plan のサブエージェント、読み取りだけ。行は `packages/server/server/daemon/daemon.ts`）:
  - `startDaemon`・`DaemonDeps`・`Daemon` を `daemon.ts` に残せば、外の import は変わらない。`DispatchDeps` の形を保てば、test は import の path だけの変更で済む。
  - 9 step（1 step = 1 commit）: 1 `ignoreText` を `utils/text.ts` へ → 2 dispatcher を丸ごと `messenger/dispatcher.ts` へ → 3 `broker.ts` → 4 `lib/sender.ts`・`lib/launch-refusal.ts` → 5 残りの `lib/` と `commands/` の 10 file → 6 `client.ts` → 7 `outbound.ts` → 8 `inbound.ts` → 9 `daemon.ts` に messenger の package の import が無い事の確かめと文書。
  - step 2 の後は 2 系統に分かれ、同じ file を触らない: A = step 4 → 5（`messenger/dispatcher.ts`・`commands/`・`lib/`）、B = step 3 → 6 → 7 → 8（`daemon.ts` と `messenger/{broker,client,outbound,inbound}.ts`）。系統の中は直列。
  - 合意した配置に収まらない物（着手の前に置き場の判断が要る）: `brokerUrl`（59-62。使うのは mcp の URL だけ）、`describeMessage`（65-83。order ごとの switch）、`newWorkerId`（86）、`firstLine`（308-312）、同時実行数の書き込み（409-421）、`queue.stop` の包み（498-502）、centers の set / forget の包み（507-523）、起動時の回復（532-631）と `waitSettling`（732-747）。
  - 純粋な移動にならない所: launch の不正な選択の断り（142-147）は parse と「指示受信」の log より前に走るので、`commands/launch.ts` へ入れると順序と log が変わる。送信の 5 経路（432・444-448・456-460・487-489・525-527）は、停止中の扱い・meta・戻り値・再接続の検出に入るかが違うので、1 つの helper にまとめない。`client.send` の包み（655）は同じ object への代入のまま保つ。`client` の操作は停止の順序に挟まるので、`unsetProtocol` と `close` を別に出す。
- 未実施: artifact smoke の式の直しとその後の検査の完走、version-mix の Linux での完走、merge の順序と責任者の決定、段 2〜4。
- 再開の手順: PR #236 の comment（Linux の結果は 2 つ目の担当の comment）への sam の返事を読む。段 2 は、上の「配置に収まらない物」の置き場を決めてから、step 1・2 を始める。

### 追記: sam-http の判断の回答と smoke の検査式の直し（2026-12-29 04 時台 JST。上の追記より新しい。この節が最新）

- 判断の回答（sam-http。bantou-board の bb-ub7k17 の内容を、sam-http が直接の message で「記載の範囲で着手 GO」とした）:
  - 段 1 は、artifact smoke の検査式の最小の直しだけ、既存の Issue（#234）の範囲で進めてよい。
  - 旧 Center `v0.1.121` の取得は、既存の公式の成果物・既に認められた経路だけ。取れなければ version-mix は未達と記録する（受入の条件を黙って外さない。実物の秘密・認証は足さない）。
  - merge の責任者は親。独立の review と段 1 の合格の前は merge・draft の解除をしない。
  - 段 2〜4、配置に収まらない 8 個の置き場、dispatcher の見直しは、今は着手しない。
  - 現行の auto の作業とは別で、混ぜない。Actions・本番・正式配布はしない。
- 実施（commit 1a956faa）: `.github/smoke/server-artifact.mjs` のモデルの定義の検査で、探す文にも成果物と同じ空白の除き方（`.replace(/\s+/g, "")`）を掛けた（1 行と comment 1 行）。検査の対象（全モデルの id・label・value）は変えていない。
- 確かめ（203、node 22.22.0・bun 1.3.9。base は `ec270025` に同じ直しを 203 の手元だけで当てた物、head は `1a956faa`。専用の dir は終わりに消し、残った process は 0）:
  - base・head とも、「モデルの定義」を含む 16 個の検査が `ok` になった（中身・モデル・schema・dependencies・protocol の版と hash・秘密・test の file・絶対 path・`--version`・起動・server-info の版）。
  - base・head とも、次の検査 `caps-claude+codex: workerCapabilities が定義と同じ（…モデル 21 件、既定を含む）` で NG になり、そこで止まった。`ok` / `NG` の行は base と head で同じ。
  - この NG の訳: smoke の `expectedAgents`（207〜210 行）は `models.json` の全部（claude 20 件）と `recommendedModelId`（`sonnet`）を期待する。実際の `workerCapabilities` は、版つきの実 ID の 15 件だけで、claude の `defaultModelId` は無い。これは今の unit test が定める動き（`test/unit/agents-claude-model-list.test.ts` の「能力の通知には版つきの実 ID だけが載り…」、`agents-capabilities.test.ts` の「推奨が載せた models に無い時は defaultModelId を省く」）と合う。smoke の期待の側が古い（#160 の後）。
  - この 2 つ目は、判断の回答の「検査式の最小の直し」（モデルの定義の式）とは別の検査なので、直していない。直すには smoke の側に「どの ID を能力に載せるか」の決まりを書く事になる。
  - その後の検査（残りの能力の組・起動の依頼・停止と起こし直し・SIGTERM の時間・残った process）は、base でも head でもまだ流れていない。
- version-mix: 未達と記録する。203 では旧 Center `v0.1.121` の依存（`@jai-tools/agent-sdk`、`npm.pkg.github.com`）が既存の経路で取れなかった。Mac（node 22.22.3）では取れて流れ、base と head は件ごとに同じ（pass 2・fail 9）。受入の条件は外していない。
- 未実施: smoke の 2 つ目の NG の扱い、その後の検査の完走、version-mix の Linux での完走、merge。
- 再開の手順: sam の返事を読む。2 つ目の NG を直す指示が出たら、`expectedAgents` を今の能力の決まり（unit test の 2 件）に合わせる。

### 追記: smoke の 2 つ目の検査の直しと、artifact smoke の完走（2026-12-29 04 時台 JST。上の追記より新しい。この節が最新）

- 指示（sam-http の直接の message）: PR #236 の次の smoke も、既存の #160 の契約・unit test に期待の値を揃える最小の直しで進める。版つきの 15 ID・既定なしを仕様として照らす（今の値の追認や、検査を弱める事はしない）。base / head を同じ条件で流し、残りの smoke の通過・未達を記録する。version-mix は未達のまま。段 2〜4・merge・本番・Actions はしない。PR は通常の open のままでよい。
- 実施（commit 35f4e66b）: `.github/smoke/server-artifact.mjs` の `expectedAgents` を、#160 の決まりを `models.json` に当てて作る形にした。決まり = claude は `claude-` で始まる id の行だけ（1 行も無ければ default を除いた行）、他の plugin は全部の行、`defaultModelId` は推奨が載せた行に在る時だけ（`packages/agent-bridge/src/plugins/claude/model-list.ts` の `claudeModelChoices`、`packages/server/server/worker/agents.ts` の `workerCapabilities`、unit test の `agents-claude-model-list.test.ts`・`agents-capabilities.test.ts`）。比べ方（JSON の完全一致）は変えていない。今の `models.json` では claude 15 件・既定なし、codex 1 件・既定 `gpt-5.4`。
- 確かめ（203、node 22.22.0・bun 1.3.9。base は `ec270025` に smoke の直し 2 件を 203 の手元だけで当てた物、head は `35f4e66b`。専用の dir は終わりに消し、残った process は 0）:
  - `bash .github/smoke/run.sh server`: base・head とも exit 0。`ok` 71 個・`NG` 0 個。`ok` の行は base と head で同じ（process の番号と時間を除いて差分 0）。中身・能力の通知 4 組・起動の依頼・停止と起こし直し・SIGTERM の時間・残った process まで流れた。
  - 検査を弱めていない事の確かめ（head の成果物で、`docs/ops/ci.md` に在る 3 つ）: `--mutate drop-model` は「モデルの定義…無い=opus」で落ちる、`--mutate protocol-version` は「protocol.json の版…」で落ちる、`--mutate double-failure` は「起こし直した後に cap が受けた message は 2 本（3 本）」で落ちる。
- version-mix: 未達のまま（上の追記のとおり）。
- 段 1 の受入の今の状態: `check.sh server`（Linux・Mac、base / head）、center の該当 test（Mac）、artifact smoke（Linux、base / head）は通った。version-mix の Linux は未達。merge はしていない。
- 未実施: version-mix の Linux での完走、独立の review の合格、merge、段 2〜4。
- 再開の手順: PR #236 の comment への返事を読む。merge は、独立の review と段 1 の合格の後に、親（この担当）が行う。

### 追記: smoke の直し 2 件の独立の review（2026-12-29 04 時台 JST。上の追記より新しい。この節が最新）

- 指示（sam-http の直接の message）: smoke の base / head の 71/71 と mutation 3 件の失敗の確認を受領。履歴を渡さない軽いモデルの独立の review を、PR #236 の最小の直し 2 件と証跡だけに限って実施してよい。version-mix の Linux が未達なので、段 1 の全体は未合格、merge は不可。未追跡の `.tmp-*` には触らない。段 2〜4・本番・Actions はしない。
- 実施: この session の中の新しいサブエージェント（Claude Haiku 5.5、履歴を渡さず、読み取りだけ）が、commit `1a956faa`・`35f4e66b` と 203 の log を review した。
- 結果: 重大な指摘は無し。判定は「条件つき」（直し 2 件に限って）。
  - `1a956faa`: 変更は 1 行。検査の対象は変わらない。label の空白の差を見ない緩さは、成果物の側が元から空白を除いていたので、この commit の前から在る。今の `models.json` に、空白を除くと同じになる label の組は無い。
  - `35f4e66b`: smoke の決まりは `claudeModelChoices` と `workerCapabilities` の既定の決まりに合う。product が掛けて smoke が掛けていない絞り（id の形・空の label・重複・上限・label の切り詰め）は、今の定義ではどれも効かない。比べ方は完全一致のまま。期待は source の `models.json` と smoke の中に書いた決まりから作り、product の code も実際の値も写していない。
  - 条件 1（mutation 3 件の終了 code の記録が log に無い）: 親が流した時の出力に在る。`drop-model`・`protocol-version`・`double-failure` の 3 つとも `exit=1`。log の file には書いていなかった。
  - 軽い指摘（直していない）: assert の文言の「既定を含む」は、claude だけの組では既定が無いので読み違えやすい。決まりが product と smoke の 2 か所に在るので、product の側を変えたら smoke も直す。
  - reviewer が「直す前の偽の NG は log で未確認」とした点: 直す前の log は親の手元に在る（203 の最初の実行。base・head とも「モデルの定義」で NG）。reviewer には渡していなかった。
  - reviewer は読み取りだけの指示だったが、作業の途中で `/tmp/claude-501/` に一時の file を 2 個作って消したと報告した。repo と worktree には触っていない。
- 段 1 に本当に残る 1 点: version-mix の Linux での完走（旧 Center `v0.1.121` の依存が、203 の既存の経路で取れない）。これが埋まるまで段 1 は未合格で、merge しない。

### 追記: version-mix の Linux での完走と、固定した差分の独立の review（2026-12-29 07 時台 JST。上の追記より新しい。この節が最新）

- 指示（sam-http の直接の message。bantou-board の bb-hsfr8p の GO）: 段 1 の未達の解消を最優先。旧 Center `0.1.121` は既存の正規の pack・cache・経路が使えるかを読み取りで照らす（資格情報を無断で足さない。旧い依存を変えない）。固定した PR の差分と独立の review。lcuvdgow との agent-messenger での調整を許可。段 2〜4 は、足りない判断の点を Sam へ具体案で出し、依存しない準備を並行（勝手な設計の追加はしない）。正式配布・実稼働は、版・host・経路を固定した後だけ。直接の確認が要る操作は迂回せず止めて報告する。
- 訂正（上の追記の「203 では旧 Center の依存が既存の経路で取れない／認証が無い」）: 読み違いだった。`scripts/version-mix/run.mjs` の 41 行は、非公開の SDK（`@jai-tools/agent-sdk`）が入らない事を前提に、旧 Center の `bun install` の失敗を握って先へ進む。正規の経路は「認証なし・SDK は入らないまま」で、認証は要らない。固まった訳は、203 の `/usr/bin/bun` が 1.3.9 で、`npm.pkg.github.com` の 401（203 から 0.2 秒で返る）で終わらなかった事。`docs/ops/ci.md` の前提は bun 1.4.2（PATH に無ければ npm の bun を入れて `VMIX_BUN` で指す）。
- 実施（203、node 22.22.0。専用の dir の中に npm の `bun@1.4.2` を入れ、`VMIX_BUN` で指した。host の bun・資格情報・旧い依存には触っていない。専用の dir は終わりに消し、残った process は 0）:
  - `npm run test:version-mix`: base `ec270025` は 11 件中 pass 11・fail 0（取得と install 8 秒、test 167 秒）。head `cef67e01` は 11 件中 pass 11・fail 0（5 秒、172 秒）。件ごとの結果は同じ。
- 段 1 の受入の今の状態: `check.sh server`（Linux base / head・Mac head）、center の該当 test（Mac）、artifact smoke（Linux base / head、壊し方 3 件は落ちる）、version-mix（Linux base / head）は通過。
- 固定した差分（`ec270025`..`cef67e01`）の独立の review（この session の中の新しいサブエージェント、履歴を渡さず、読み取りだけ）: 判定は「承認できる」、重大な指摘は無し。
  - rename 81 件（source 30 = catalog 2・config 1・daemon 5・stores 6・utils 2・worker 11・workspace 3、test 51）。追加・削除の file は無し。変更 25 件は全部説明がつく。
  - source の変更行のうち path でない物は `routes/mcp.ts` の comment 1 行だけ。test は path を揃えると削除 178・追加 178 が全部一致し、assertion・test の名前・timeout・期待の値は変わっていない。
  - 相対 import の先は head に在る（8 file を点検）。`package.json`・`bun.lock`・`packages/protocol/messenger/*`・`nuxt.config.ts`・`tsconfig.json` は未変更。旧い dir の残りは 0。`docs/handoff.md` は追記だけ。
  - 軽い指摘: 旧 path の残り 2 件（`packages/agent-bridge` の、移す前の出どころを書いた comment）は履歴として残した物。「12 file」と reviewer の数えた 11 の差は `packages/server/scripts/gen-instructions.mjs` の comment の 1 行。
  - reviewer の自己申告に食い違いが在る: 「環境の設定は Claude Haiku 5.5、system の冒頭の表記は Claude Fable 5.2」。軽いモデルで動いたかは、起こす時の指定（haiku）以上には確かめられていない。
- lcuvdgow（#204 Center の Linux の更新）との調整: 範囲の理解は一致。相手は `packages/center/linux/`・`packages/center/src` の update の 3 file・`docs/ops/update-contract.md`・`docs/handoff.md` の追記だけで、`packages/server` には触らない。`feat/update-center-server-200` を develop へ入れる時期は未定で、相手は develop への merge を禁じられている。重なりは `docs/handoff.md` と `adopted.test.ts` の置き場（PR #236 の後は `packages/server/test/unit/`）。
- 未実施: PR #236 の合格の判定と develop への merge（判断待ち）、段 2〜4、版・配布。
- 再開の手順: sam の返事を読む。merge の GO が出たら、open な branch との衝突の順序を確かめてから、PR #236 を develop へ入れる。

### 追記: 段 1 の merge の保留と、段 2（daemon.ts の分解）の実装（2026-12-29 08 時台 JST。上の追記より新しい。この節が最新）

- 対象: branch `refactor/server-layers-234-stage2`（PR #236 の head `16051429` から）、worktree `wt-server-layers-234-s2`。段 1 の branch `refactor/server-layers-234` は `16051429` で凍結し、これ以上 commit を足さない。
- 経過（sam-http の直接の message）:
  - 22:43Z: 段 1 の develop への merge を承認（Linux の version-mix 11/11、独立の review、smoke 71/71 と壊し方 3 件を受けて）。
  - 22:44Z: merge の順序を修正。PR #236 を先に入れると open な branch の衝突が 18・17 に増えるので、develop への merge は保留。段 1 の固定の head から段 2〜4 の親 branch と子の worktree で並行に進め、Kuroco・Center の統合と合わせて 1 回の統合にする。**PR #236 は merge していない。**
  - 置き場の判断 1〜11 を採用: `brokerUrl`・同時実行数の書き込み・`queue.stop` の包み・centers の包み・起動時の回復と `waitSettling` は `daemon.ts` に残す。`describeMessage` と、agentSelection が不正な launch の断りは `dispatcher.ts` に残す（今の順序を保つ）。`newWorkerId` は `commands/launch.ts`、`firstLine` は `utils/text.ts`。送信は経路ごとの関数のまま。messenger の package を import できるのは source の `messenger/` だけ（test は対象外）。段 3 は合意した 7 個だけ、未判定の物は server に残す。段 4 は 3 前提を確かめ、成り立てば今の動きを保って載せ替え、成り立たなければ根拠を示して止める。
  - 配布: 正式の Server は既存の Auto と同じ npm の `next` の経路を候補にする。`latest`（今、共有の自動更新が見ている）は変えない。他の host へ自動で反映されない事を実際の code・設定で読み取りで確かめてから、版を決めて配布する（今回は 203 だけ。旧 0.15.x は上書きしない）。
- 段 2 の実装（各 commit で server の typecheck と関連の test、center の typecheck と `startDaemon` を使う test を流して fail 0）:
  - `87826733` step 1: `ignoreText`・`firstLine` を `server/utils/text.ts` へ。
  - `c8d7d4a4` step 2: dispatcher を `server/messenger/dispatcher.ts` へ丸ごと。`daemon.ts` から消えた 255 行のうち import でない行は、全部 `dispatcher.ts` に同じ内容で在る。
  - `5f6a6115` step 3: broker の起動を `server/messenger/broker.ts` へ。
  - `a9d6178d` step 6: client の作成・send の包み（同じ object の上）・接続・protocol の解除を `server/messenger/client.ts` へ。順序は 作成 → 包み → 受け口の登録 → connect → setProtocol のまま。
  - `20d8754c` step 7: 送信の 5 経路と peer の生存の確かめを `server/messenger/outbound.ts` へ。経路ごとの違い（停止中の扱い・meta・戻り値・包む前の send）は変えていない。`REPLY_META` も移した。
  - `9c5ba062` step 8: 受け口の登録と実行中の処理の待ちを `server/messenger/inbound.ts` へ。
  - `a5e94f00` step 4・5: order ごとの処理を `commands/`（10 file、1 file = 1 order）と `lib/`（5 file）へ。別の worktree（`wt-server-layers-234-s2a`、branch `refactor/server-layers-234-stage2-a`）で子（Claude Haiku の指定、履歴なし。編集と typecheck だけ）が実装し、親が diff を読んで test（118 件、fail 0）を流してから commit・取り込み。
  - 系統 B（step 3・6・7・8）は親が実装した（危険度が高いので、軽いモデルの子には渡していない）。
- 結果: `daemon.ts` は 805 → 477 行。`@unagents/*` を import する source は `server/messenger/` の `broker.ts`・`client.ts`・`inbound.ts`・`dispatcher.ts`・`lib/sender.ts`（後の 3 つは型だけ）。`daemon/broker-version.ts` は comment で触れるだけ。
- 統合の後の確かめ（Mac、node 24.16.0、sandbox の外）: `packages/server` の typecheck 通過、全件 test は 517 件で pass 515・fail 0・skip 2（段 1 と同じ数）。smoke の `double-failure` が探す文は `daemon.ts` に 1 箇所のまま在る。
- 未実施（段 2）: Linux 203 での `check.sh server`・artifact smoke と壊し方 3 件・version-mix（全面の回帰は統合の時に 1 回。sam-http の指示）、段 2 の独立の review、現行の文書の path の記述（`daemon.ts` の中身を指す物）の見直し。
- 段 3 の準備（読み取りの調査、子・Haiku の指定）: 7 個の symbol は node の built-in にも server の code にも依らない。`interpretStructured` は `result.ts` の export していない helper `failed` を使う（`failed` は他の 2 関数も使う）。consumer は config 系 20 file・worker の型 7・report の型 6・worker-schema 4・validators 5・redact 3。`packages/center` は移す symbol を使っていない。`tsconfig.json` に `#shared` の paths は無く、test（tsx）は相対 import が安全。元の file に再 export を残すと、`server/utils/` の 6 個（`redactUrl`・`redactIn`・`NAME_PATTERN`・`WORKER_ID_PATTERN`・`isValidWorkerId`・`isValidCapName`）が auto-import で重なる（unimport の warn。error ではない）。
- 段 4 の 3 前提（読み取りの調査、子・Haiku の指定。`@nuxtjs/mcp-toolkit` 0.24.3 の dist を読んだ）:
  - Origin の検査: 成り立つ（Origin の header が無ければ通す。worker は付けない）。claude の CLI 自身が付けるかは未確認。
  - 自動で増える route を止められるか: **止められない**。`/mcp/deeplink`・`/mcp/badge.svg`・`/.well-known/*`・`/mcp/.well-known/*` は無条件に登録され、止める設定が無い（`module.mjs` 357-358・438-442）。止められるのは auto-import・llms・sessions（既定で off）だけ。
  - listen しない構成で動くか: code の上では成り立つ（実走は未実施）。
  - 動きの差: GET は module が 405 を返す（今は SDK が処理する）。残りの項目は確認中。
- 未実施: 段 3 の実装（判断 2 点が要る: 元の file に再 export を残すか、`failed` の置き場）、段 4（前提の 2 つ目が成り立たないので、判断が要る）、配布。
- 再開の手順: `wt-server-layers-234-s2` で `git log --oneline 16051429..HEAD` を見る。段 3・4 は sam の判断の後。統合の前に 203 で全面の回帰を 1 回流す。

### 追記: 段 3 の実装、段 4 の見送り、release の候補（0.15.7）の作成と検査（2026-12-29 08 時台 JST。上の追記より新しい。この節が最新）

- 判断（sam-http の直接の message）:
  - 段 4 は見送り（A1）。`/mcp` は今の自前の実装のまま。`@nuxtjs/mcp-toolkit` 0.24.3 へ載せ替えると、止められない route（`/mcp/deeplink`・`/mcp/badge.svg`・`/.well-known/*`）が増え、GET `/mcp`・header の無い時の `tools/list`・`initialize` の応答が変わる為。
  - 段 3 は、元の file に再 export を残さない（B1）。`failed` は共有して重複させない（C1）。
  - 配布の候補は、正式の 0.15.6（`c0c33ae1`、`origin/release/server-0.15.4`）を基点に、段 1〜3 の差分だけを専用の枝へ載せ直す（D2）。develop の側の 35 commit の一括の取り込みと、既存の Auto の SDK・mode の退行は禁止。develop の上の枝は保全する。
  - 203 の受入は `/opt/bantou` の外の非 root の隔離で行う（E）。正規の unit の切り替えは、既存の権限の拒否を迂回しない。
  - publish は、`next` の経路の実証と別の host へ影響が無い事の確かめまで保留。`latest` は変えない。
- 段 3（この branch の `3f603868`）: `packages/server/shared/` に 7 file（`types/config.ts`・`types/worker.ts`・`types/report.ts`・`utils/defaults.ts`・`utils/validators.ts`・`utils/worker-schema.ts`・`utils/redact.ts`）。使う側は source 12 file・test 22 file の import を相対の path で書き換え。`#shared` の alias は使っていない。子（Claude Haiku の指定、履歴なし、別 worktree `wt-server-layers-234-s3`）が実装し、親が diff を読んで typecheck・全件 test（517 件、fail 0）・build を通してから取り込んだ。段 2 の独立の review の指摘（未使用の import）は `26fff3bd` で直した。
- この branch（develop の上。head は code が `26fff3bd`）の確かめ: 段 2 の時点の木（`7e7e387c`）は Linux 203 で `check.sh server` 完走（517 件、fail 0、build）・smoke 71/71・壊し方 3 件は exit 1・version-mix 11/11。段 3 を含む木は Mac の全件 test と build だけ。
- release の候補の枝: `release/server-layers-234`（基点 `c0c33ae1`、head `63e8dfca`、push 済み。worktree `wt-server-layers-234-rel`）。
  - 段 1〜3 の code の commit 13 個を cherry-pick。handoff の commit は載せていない（`docs/handoff.md` は release の側のまま）。衝突は最初の 1 個の 2 件（`docs/handoff.md` は release の側、`agents-jai.test.ts` は release の側の中身を保って置き場と path だけ直した）。
  - `packages/server` と `.github/smoke` について、この branch（`26fff3bd`）との差は `package.json` の版と `agents-jai.test.ts`（release の側の中身）だけ。
  - 版は 0.15.7（`63e8dfca`。`packages/server/package.json` と `bun.lock`）。未使用である事は、registry（2026-12-29 08:10 JST。versions は 0.15.0・0.15.1・0.15.2・0.15.5・0.15.6、dist-tags は latest 0.15.1・next 0.15.6）と origin の全 branch で確かめた。
- release の候補の検査:
  - Mac（sandbox の外）: server・center の typecheck 通過。server の全件 test は 518 件で pass 516・fail 0・skip 2。center の該当 test 5 本は 82 件 pass。
  - Linux 203（`/home/vagrant` の下の専用の dir、非 root、`/opt/bantou` の外。node 22.22.0、bun 1.3.9、version-mix は npm の bun 1.4.2。基点は `c0c33ae1` に smoke の直し 2 件を手元だけで当てた物）:
    - `check.sh server`: 基点・候補とも完走。test 518 件で pass 517・fail 0・skip 1、build 通過。test の結果の行 510 行は基点と候補で同じ。
    - artifact smoke: 基点・候補とも exit 0、`ok` 71・`NG` 0。違う行は所要の時間の表示の 1 行だけ。smoke は pack した tgz を専用の dir に展開し、既定でない port・loopback で launcher・supervisor・server を起こして、能力の通知・起動の依頼・停止と起こし直し・SIGTERM まで見るので、隔離での起動の受入を兼ねる。
    - 壊し方 3 件（候補）: `drop-model`・`protocol-version`・`double-failure` とも exit 1。
    - version-mix: 基点・候補とも 11 件中 11。
  - 候補の pack: `bantou-0.15.7.tgz`、sha256 `c1e90af5499a978505462b2d45ff1d35692eab44ac6dd95b52a2e329ae3078e6`（203 で作り、手元の `/tmp/claude-501/b234/l203g/` に写した。203 の専用の dir は消した）。中身は 544 file（`bin`・`.output`・`protocol`・`package.json`・`README.md`）。JAI の SDK の file は入っていない。`shared/` の code は `.output/server/chunks/nitro/nitro.mjs` に束ねられている。`--version` は 0.15.7。
  - 独立の review（Claude Haiku の指定、履歴なし、読み取りだけ）: 「承認できる」。develop の物の混入なし（変更は 136 path、全部が想定の範囲）。`packages/agent-bridge/src` と `scripts/jai/sdk.lock.json`（0.10.4）は `c0c33ae1` と同じ。段 3 は元の 5 file から消えた 203 行のうち 202 行が `shared/` に同じ内容で在り、残りは `export const failed` だけ。軽い指摘（直していない）: `packages/server/bin/bantou.mjs:51` の comment が `server/config/config.ts` を指す（`NAME_PREFIX_PATTERN` は `shared/utils/defaults.ts` へ移った）、`packages/agent-bridge/docs/bantou-agent-interface.md:569` の行番号が古い。
- 配布について読み取りで確かめた事: 自己更新は `bantou@latest` だけを見る（`server/daemon/update.ts` 54-56・168 行）。`next` で出しても `latest` を追う host は上がらない。版を固定した host も、`latest` が固定の版より新しくなれば上がる。`packages/desktop/scripts/release.sh` 258-260 行の `npm publish` には `--tag` が無く、既定で `latest` に出る。203 の本番の `bantou-server.service` は `/opt/bantou/server/.local/opt/bantou-pkg/0.15.5/package/bin/bantou.mjs` を node で直接起こしていて（2026-12-29 08:10 JST に読み取り）、npm へ出すだけでは変わらない。
- していない事: publish、PR #236 の merge、`/opt/bantou`・正規の unit・user bantou の物への操作。
- 残り: publish の実行者と経路の決定（この session は npm の資格を持たず、確かめてもいない）、203 の正規の unit の切り替えの実行者、候補の軽い指摘 2 件の扱い、develop への統合（Kuroco・Center と合わせた 1 回）。
- 再開の手順: release の候補は `wt-server-layers-234-rel`（`63e8dfca`）。develop の上の作業は `wt-server-layers-234-s2`。sam の判断を読む。

### 追記: 0.15.7 の publish の試みと停止（2026-12-29 11 時台 JST。上の追記より新しい。この節が最新）

- npm の認証と権限（2026-12-29 09:15 JST 頃。非秘密の出力だけ）: この Mac の実行 user で `npm whoami` は `tamamushi`、`npm owner ls bantou` も `tamamushi` の 1 人。`npm publish ./bantou-0.15.7.tgz --tag next --dry-run` は error なし（544 file、npm の shasum `2b7b5f7c94a2f8777c0a0964fd31d3171ad9eb5b`）。dry-run の後、dist-tags（latest 0.15.1・next 0.15.6）と versions は変わっていない。
- sam-http の指示（02:30Z）: 0.15.7 の正式の公開を承認、実行の指示。直前に whoami / owner・0.15.7 の未使用・dist-tags・pack の sha256 を確かめ、同じ tgz だけを `npm publish ./bantou-0.15.7.tgz --tag next`。
- 直前の確かめ（02:30:53Z）: 全部条件どおり（whoami と owner は `tamamushi`、dist-tags は latest 0.15.1・next 0.15.6、0.15.7 は E404、pack の sha256 は `c1e90af5499a978505462b2d45ff1d35692eab44ac6dd95b52a2e329ae3078e6`）。
- 実行: 上の命令を単独で流した所、Claude Code の auto mode の分類器が実行の前に拒否した（表示の理由は Destructive or Unwanted Actions）。npm は起きていない。拒否の後の読み直し（02:31:11Z）で、dist-tags は変わらず、0.15.7 は E404 のまま。**0.15.7 は未公開。**
- 迂回はしていない（別の tool・小分け・script・別の session への依頼で同じ publish を通す事はしない）。sam-http の指示（02:32Z）: 安全の拒否を尊重し、迂回・再試行はしない。pack と証跡を保全して終える。利用者本人の正規の承認がこの session に届いた時だけ、その条件で受け入れる。203 は変更なし。
- 保全（git の管理外。commit しない）: `/Users/koube/work/orchestration/bantou/.scratch/server-layers-234/`。`candidate-0.15.7-203/bantou-0.15.7.tgz` と `SHA256SUMS`、203 の log（候補と基点、段 2 の develop の木、段 1 の version-mix と smoke）、`README.md`。秘密の形の文字列が無い事は grep で見た。
- 片付け: 子の worktree `wt-server-layers-234-s2a`・`wt-server-layers-234-s3` と、その local の branch（`refactor/server-layers-234-stage2-a`・`refactor/server-layers-234-stage3`）は消した（中身はこの branch に取り込み済み）。203 の専用の dir は消してあり、残った process は無い。
- 残っている物:
  - worktree: `wt-server-layers-234`（PR #236、head `16051429`。`packages/center/test/` の下に、別の session が作ったと見ている未追跡の `.tmp-*` が在る。触っていない）、`wt-server-layers-234-s2`（この branch）、`wt-server-layers-234-rel`（release の候補、head `63e8dfca`）。
  - branch（origin に在る）: `refactor/server-layers-234`、`refactor/server-layers-234-stage2`、`release/server-layers-234`。
- 未達: 0.15.7 の publish、203 の正規の unit の切り替えと実稼働の受入、develop への統合（PR #236 と段 2・3）、候補の軽い指摘 2 件（`bin/bantou.mjs:51` の comment、`packages/agent-bridge/docs/bantou-agent-interface.md:569` の行番号）。
- 再開の手順:
  1. publish は、利用者本人の承認が在る時だけ。直前に `npm whoami`・`npm owner ls bantou`・`npm view bantou dist-tags`・`npm view bantou@0.15.7 version`（E404 である事）・保全した tgz の sha256 を確かめてから、`npm publish ./bantou-0.15.7.tgz --tag next`（`--tag` を省かない。省くと latest に出て、latest を追う全部の host が上がる）。
  2. publish の後: dist-tags（latest が 0.15.1 のまま・next が 0.15.7）、registry の shasum（dry-run では `2b7b5f7c…`）、tarball を取り直した sha256 と `c1e90af5…78e6` の照合。
  3. 203 の正規の unit の切り替えは、実行者と手順が決まってから（既存の権限の拒否を迂回しない。旧 0.15.x を上書きしない置き方）。
