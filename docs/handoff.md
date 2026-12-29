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

### 追記 46（2026-12-24、BT-MCP-B、#137）: Server 側の JAI の MCP 変換と共通 SDK 型を stdio / Streamable HTTP の両対応にした（最新の状態。追記 45 までとは別の作業。親は #136、合流・後始末・配備は親担当 A）

- 対象: branch `fix/jai-mcp-server`（worktree `~/work/bantou-mcp-fix/B`、基点 `2540b03b`）。親 branch は `fix/jai-mcp-integration`（worktree `~/work/bantou-mcp-fix/A`）。commit の SHA・PR・push の成否は #137 の comment が正（この追記には書いていない）。
- 実施内容:
  - `packages/agent-bridge/src/plugins/jai/sdk-types.ts`: `JaiMcpServer` を `JaiStdioMcpServer | JaiHttpMcpServer` にした（SDK 0.2.0 の `McpStdioServerConfig`・`McpHttpServerConfig` に合わせた）。
  - `packages/agent-bridge/src/plugins/jai/common.ts`: `jaiStdioMcp` が stdio に加えて `type: "http"` の `url`・`headers` を通す。`${VAR}`・`${VAR:-default}` は url・headers の値でも展開し、default の無い未定義の参照は `unresolved`。SSE、command の無い stdio、url が文字列でない物、headers に文字列でない値の在る物、展開後に `http://`・`https://` で始まらない url は `dropped`。notice の文は名前だけ（文言を「未対応の transport・不正な定義」に替えた）。関数名 `jaiStdioMcp` は変えていない。
  - `packages/agent-bridge/test/plugins/jai/interactive-port.test.ts`: 既存の 1 件で「付かない物」の例を http から sse に替えた（http は付くようになったため）。
  - `packages/agent-bridge/test/plugins/jai/mcp-transport.test.ts`（新規。作成は委任先の軽量 model、内容は BT-MCP-B が読んで確認）: 変換の単体 7 件と、RunRequest から偽の実行子の options までの経路 1 件。
  - Center（`packages/center`）と Server（`packages/server`）の code は変えていない。
- 確認できた事実:
  - SDK 0.2.0 の `dist/types.d.ts` の `McpServerConfig` は stdio・http・disabled・sdk の 4 種で、SSE の型は無い。
  - Server の `worker.ts` は `bantou`（http、header `x-bantou-worker-id`）・extraMcp（stdio）・`openspec`（http、query `schemaSource`）を `McpServerDef[]` で `runPlugin` に渡している。変更前の `jaiStdioMcp` は stdio 以外を全部 `dropped` にしていた。
- 検証の結果（worktree B、node 24.16.0）:
  - `mcp-transport.test.ts` と `interactive-port.test.ts`: 30 件中 30 件 pass。
  - `packages/agent-bridge` の `test/plugins/jai/*.test.ts`: 185 件中 184 件 pass、1 件 fail。fail は `sdk-driver.test.ts` の「子が stdin だけを閉じて生きている時…not_sent」で、変更を stash した基点の状態でも同じ 1 件が fail した。原因は調べていない。
  - `packages/agent-bridge` の `bun run typecheck`: error の出力無し。
  - `packages/center` の `scripts/jai-sdk-check.ts`（`JAI_SDK_HOME=/tmp/bt-mcp-b/sdk` に置いた SDK 0.2.0）: 「型: ずれ無し」。
  - `packages/server` の `worker.test.ts`・`worker-pin.test.ts`: 45 件中 45 件 pass（`packages/protocol` を `bun run build` した後。build 前は変更の有無に関係なく `@agent-hand/bantou-protocol/dist/index.js` が無くて 2 file とも読み込みで fail した）。
  - 実 SDK 0.2.0（隔離の script `/tmp/bt-mcp-b/verify/verify2.mts`。`jaiStdioMcp` の結果をそのまま `sdk.query` の `mcpServers` に渡した）: `mcp__bt_http__echo_http` と `mcp__bt_stdio__echo_stdio` が各 1 回 `tool.finished`（outcome ok）、`run.completed` の text は 2 つの tool の結果。HTTP の MCP 側の記録で、url の query（`?schemaSource=...`）と header `x-bantou-worker-id` の値が全 request に届いていた。stdio 側は args・env の展開後の値が届いていた。SSE の定義は `dropped`。SDK の stderr は 0 byte。
  - 同じ script で `builtinTools: false` を付けた回（`verify.mts`）は、tool の event が 0 件、MCP の server 側の記録も 0 行で、model は tool が使えないと答えた。理由は調べていない。
- 未実施・未検証:
  - 実 SDK を `makeSession`・実行子（session-child）経由で起こした呼出（実 SDK の確認は変換の関数と `sdk.query` の直結だけ。RunRequest からの経路は偽の実行子の test だけ）。
  - 常駐の Server 本体から JAI worker を起こして `bantou` の MCP を呼ぶ実機の確認、認証 header 付きの外部 HTTP MCP。
  - `packages/agent-bridge`・`packages/server`・`packages/center` の test 全体、`test:bun`、CI。
  - `${VAR:-default}` で変数が空文字の時の扱い（test に入れていない）。
  - 親 branch `fix/jai-mcp-integration`（Center 側 `e5e92b48`）との合流後の test。
- 残作業・阻害要因: 合流、release、配備、worktree の後始末は親担当 A。`docs/handoff.md` の末尾は A の追記と衝突し得る。
- 後始末の残り: `/tmp/bt-mcp-b/`（SDK 0.2.0 の置き場と検証の script・記録。秘密値は入れていない）。worktree B の `packages/protocol/dist`（gitignore 対象の build 結果）。
- 再開の手順:
  1. #137 の comment で SHA と PR を読む。
  2. `cd ~/work/bantou-mcp-fix/B/packages/agent-bridge && node --import tsx --test --test-timeout=60000 test/plugins/jai/mcp-transport.test.ts test/plugins/jai/interactive-port.test.ts` で差分の test を流す。
  3. 親 branch へ合流した後、`packages/server` と `packages/center` の test 全体と、Server 本体から JAI worker を起こす実機の確認を行う。

### 追記 47（2026-12-24、BT-MCP-B、#137）: push と #137 への記録は済み、PR は未作成（最新の状態。追記 46 の続き）

- 対象: branch `fix/jai-mcp-server`（worktree `~/work/bantou-mcp-fix/B`）。親 branch は `fix/jai-mcp-integration`。
- 実施内容: 追記 46 の変更を commit `8c1e8f60` として origin の `fix/jai-mcp-server` へ push した。#137 へ SHA・変更・検証結果の comment を投稿した（`issuecomment-8004180811`）。agent-messenger で sam-http へ同じ内容を送った。この追記 47 は `docs/handoff.md` だけを変える commit で、SHA は #137 の後続の comment に在る。
- 確認できた事実: `git ls-remote --heads origin fix/jai-mcp-integration` の出力が空で、親 branch は origin に無かった（local は `e5e92b48`）。`gh pr list --head fix/jai-mcp-server --state all` は 0 件。
- 変更ファイル: `docs/handoff.md` だけ（code と test は追記 46 から変えていない）。
- 検証: 追記 46 の後に新しく流した test は無い。
- 未実施: 親 branch `fix/jai-mcp-integration` に対する PR の作成（base が origin に無く、作れなかった。親 branch の push は親担当 A の担当なので BT-MCP-B は行っていない）。追記 46 の「未実施・未検証」は全部そのまま残っている。
- 残作業・阻害要因: 親 branch が origin に push されるまで PR を作れない。
- 再開の手順:
  1. `git ls-remote --heads origin fix/jai-mcp-integration` で親 branch が origin に在ることを確かめる。
  2. `gh pr create --repo unagents/bantou --base fix/jai-mcp-integration --head fix/jai-mcp-server` で PR を作り、URL を #137 に書く。
  3. 追記 46 の再開の手順 2・3 へ進む。

### 追記 48（2026-12-24、BT-MCP-A、#136）: Center 側の両 transport、#137 の合流、JAI worker の許可の反映、実 SDK の受入、pack 候補まで済み。配備・CI・第三者レビューは未実施（最新の状態。追記 46・47 の「合流・PR は未」を置き換える）

- 対象: branch `fix/jai-mcp-integration`（worktree `~/work/bantou-mcp-fix/A`、基点は PR #133 の head `2540b03b`）。この追記の commit の SHA・PR・push の成否は #136 の comment が正（この追記には書いていない）。
- 実施内容（commit 順）:
  - `e5e92b48`: `packages/center/src/agents/jai/supervisor.ts` の `jaiStdioMcp` を `jaiMcpServers` に置き換え、stdio と Streamable HTTP（url・headers）の両方を SDK options の `mcpServers` へ渡す。`test/jai-mcp-transport.test.ts`（新規。作成は軽量 model へ委任、親が読み直して実行・修正）、`test/jai-supervisor.test.ts` の追従。
  - `180e49de`: #137 の `fix/jai-mcp-server`（`fe788523`）を merge。
  - `7935e35c`: Center を #137 の共通型 `JaiMcpServer` に合わせ、合流までの型合わせを外した。
  - `945ce422`: `packages/agent-bridge/src/plugins/jai/run.ts` に `jaiWorkerAllows` を足した。worker の許可の問いは、RunRequest の `permissionPolicy.allowedTools` に明示された MCP の道具（`mcp__<server>` か `mcp__<server>__<tool>`）だけを通し、`disallowedTools` が先、他は断る（#136 の comment 8004728608 の Sam 判断 案(b)）。`test/plugins/jai/plugin.test.ts` に表の test 1 件。
- 確認できた事実:
  - `945ce422` より前は worker の `decide` が全部断る作りで、実 SDK の worker では MCP の道具が `outcome=denied` になり、MCP の server 側に `tools/call` が届かなかった（`/tmp/bt-mcp-a/verify2/run1.log`）。
  - pack 候補の `bin/jai-session.mjs` は `945ce422` の前後で sha256 が同じ（許可の判定は実行子でなく plugin 側に在る）。許可の判定の正規表現を含む file は、`945ce422` の pack 候補の展開先に 1 件、その前の pack の展開先に 0 件（node_modules を除く grep）。
  - http の `${VAR}` が空文字の時、Center は「無い」扱い、Server 側（`common.ts`、#137）は空文字へ展開する。Server 側は #137 の範囲なので変えていない。
- 検証の結果（worktree A、HEAD `945ce422`）:
  - agent-bridge の `plugin.test.ts`・`mcp-transport.test.ts`・`interactive-port.test.ts`: tests 69 pass 69 fail 0。
  - center の `jai-mcp-transport.test.ts`・`jai-supervisor.test.ts`・`jai-adapter.test.ts`: tests 28 pass 28 fail 0。
  - server の `worker.test.ts`・`worker-pin.test.ts`: 45 件中 45 件 pass。
  - `bun run typecheck`: agent-bridge・center・server とも exit 0。`packages/center/scripts/jai-sdk-check.ts`（SDK 0.2.0）: 「型: ずれ無し」。
  - 実 SDK 0.2.0・cap 側（Center の supervisor、`7935e35c` の時点。`/tmp/bt-mcp-a/verify/run1.log`）: 検証用の MCP server 3 つ（`bantou` の形の HTTP、追加 stdio、query 付きの追加 HTTP）の道具が各 1 回 `isError=false`。MCP 側の記録で認証 header の一致と query の維持を確認。未解決・SSE の server は名前だけの notice。Center の code は `945ce422` で変えていない。
  - 実 SDK 0.2.0・worker 側（`serverJaiPlugin` + `945ce422` の pack 候補の実行子、`/tmp/bt-mcp-a/verify2/run4〜6.log`）: `mcp__bantou`・`mcp__bt_stdio` を許可 → HTTP（query・header 付き）と stdio の両方が実呼出まで成功。`mcp__bantou` だけ許可し stdio の道具を禁止 → HTTP だけ成功、stdio は denied。許可無し → 両方 denied、MCP 側の `tools/call` は 0 件。event・plugin の log に検証用 token は出ていない。
  - pack 候補: `/tmp/bt-mcp-a/pack2/bantou-0.15.2.tgz`（`945ce422` で `npm pack`。sha256 `e41519980dcc3ab8cc397aa89aac82cda95fc48c80976d9ca2b0a1b1c0d9c5d2`、npm の shasum `8715048072ade0885f43c81aef0dec4556466473`、544 file）。この追記の commit は pack に入っていない。
- 未実施・未検証:
  - 第三者の独立レビュー（委任を 2 回出したが、どちらも報告が出ないまま終わった。親が差分を読み直しただけ）。
  - 実物の bantou の MCP（常駐の Server・cap の daemon）への実呼出。受入の MCP は検証用の echo の server。
  - 3 package の test 全体、`test:bun`、CI。Center の `npm test` は基点でも同じ 4 件が fail する（追記の対象外、原因は未調査）。
  - release・配備・既存 host の切替。worktree の後始末。
- 残作業・阻害要因: Sam のレビューと、pack 候補の採否・配備の判断待ち。http の空文字の扱いの差を揃えるかは未決。
- 後始末の残り: `/tmp/bt-mcp-a/`（pack 候補、検証の script・記録。token は検証用の作り物）、`/tmp/bt-mcp-b/sdk`（SDK 0.2.0 の置き場）、worktree `~/work/bantou-mcp-fix/A`・`B` と管理用 repo。
- 再開の手順:
  1. #136 の comment で最終 SHA・PR・Sam の判断を読む。
  2. `cd ~/work/bantou-mcp-fix/A && git status -sb` で origin と一致している事を確かめる。
  3. 差分の test: `cd packages/agent-bridge && node --import tsx --test --test-timeout=60000 test/plugins/jai/plugin.test.ts test/plugins/jai/mcp-transport.test.ts test/plugins/jai/interactive-port.test.ts`、`cd packages/center && node --import tsx --test --test-timeout=60000 test/jai-mcp-transport.test.ts test/jai-supervisor.test.ts test/jai-adapter.test.ts`。
  4. worker の受入の再実行: `cd packages/server && JAI_SDK_DIR=/tmp/bt-mcp-b/sdk/0.2.0 BT_ALLOW='mcp__bantou,mcp__bt_stdio' BT_DENY='Bash(git clone:*)' node --import tsx /tmp/bt-mcp-a/verify2/worker-accept-pack2.mts`（`/tmp` が消えていたら script は作り直しになる）。

### 追記 49（2026-12-24、BT-MCP-A、#136）: http の空文字の環境変数を Center と同じ読み方へ揃え、pack 候補を作り直した。PR は #133 の head へ積む（最新の状態。追記 48 の「空文字の扱いは未決」と pack 候補 `pack2` を置き換える）

- 対象: branch `fix/jai-mcp-integration`（worktree `~/work/bantou-mcp-fix/A`、基点は PR #133 の head `2540b03b`）。この追記の commit の SHA・PR の番号・push の成否は #136 の comment が正（この追記には書いていない）。
- Sam の判断（#136 の comment 8005305946）: (a) #136 の PR は `fix/server-jai-worker`（#133 の head）を base にした積み重ね PR。merge・release・本番配備は含めない。(b) 独立した差分レビューは Sam が担当。(c) http の環境変数の空文字は Center の既存の結果（無い扱い、default が在れば default）へ Server を合わせる。
- 実施内容:
  - `581355c1`: `packages/agent-bridge/src/plugins/jai/common.ts` に `expandHttp` を足し、http の url・headers の `${VAR}` は空文字も無い扱いにした。default が在れば default、無ければその server は unresolved。stdio の展開は変えていない。`test/plugins/jai/mcp-transport.test.ts` に A8 を 1 件。
  - pack 候補を `581355c1` で作り直した（publish はしていない）。
- 変更ファイル（`581355c1`）: `packages/agent-bridge/src/plugins/jai/common.ts`、`packages/agent-bridge/test/plugins/jai/mcp-transport.test.ts`。
- 検証の結果（worktree A、`581355c1`）:
  - agent-bridge の `plugin.test.ts`・`mcp-transport.test.ts`・`interactive-port.test.ts`: tests 70 pass 70 fail 0。`bun run typecheck` exit 0。
  - server の `worker.test.ts`・`worker-pin.test.ts`: tests 45 pass 45 fail 0。`bun run typecheck` exit 0。
  - center の `jai-mcp-transport.test.ts`・`jai-supervisor.test.ts`・`jai-adapter.test.ts`: tests 28 pass 28 fail 0（center の typecheck はこの commit では流し直していない。center の code は変えていない）。
  - pack 候補: `/tmp/bt-mcp-a/pack3/bantou-0.15.2.tgz`（`npm pack` exit 0、sha256 `eb6dd147aaa7867ed9e1646eee53e3b29bdc270bc5b07a1995f6335729bde39d`、npm の shasum `3188e0b0dc22077cbcf875f2f6cfbf189a41b2d3`、544 file）。展開先の `.output/server/chunks/nitro/nitro.mjs` に `expandHttp` が在る（`pack2` には無い）。`bin/jai-session.mjs` の sha256 は `pack2` と同じ `5cf81b43…`。この追記の commit は pack に入っていない（docs だけの差）。
  - 実 SDK 0.2.0・worker 側（`581355c1` の plugin + `pack2` の実行子 = `pack3` と同じ sha256、`/tmp/bt-mcp-a/verify2/run7.log`）: `mcp__bantou`・`mcp__bt_stdio` を許可 → HTTP（query・header 付き）と stdio の道具が各 1 回 `isError=false`、MCP 側に `tools/call` が各 1 件、認証 header 一致。SSE の server は名前だけの notice。記録に検証用 token は 0 件。
- 未実施・未検証:
  - 許可を絞った受入・許可無しの受入（追記 48 の run5・run6）は `581355c1` では流し直していない。cap 側（Center の supervisor）の実 SDK の受入も流し直していない（center の code は `7935e35c` から変えていない）。
  - 実物の bantou の MCP（常駐の Server・cap の daemon）への実呼出。受入の MCP は検証用の echo の server。
  - 3 package の test 全体、`test:bun`、CI。Sam の独立レビューの結果。
  - release・配備・既存 host の切替。worktree の後始末。
- 残作業・阻害要因: Sam のレビューと、PR・pack 候補の採否、配備の判断待ち。
- 後始末の残り: 追記 48 と同じ（`/tmp/bt-mcp-a/`、`/tmp/bt-mcp-b/sdk`、worktree `~/work/bantou-mcp-fix/A`・`B` と管理用 repo）。
- 再開の手順:
  1. #136 の comment で最終 SHA・PR・Sam の判断を読む。
  2. `cd ~/work/bantou-mcp-fix/A && git status -sb` で origin と一致している事を確かめる。
  3. 差分の test と worker の受入は追記 48 の再開の手順 3・4 と同じ command（`/tmp` が消えていたら受入の script は作り直しになる）。
  4. レビューの指摘が在れば同じ branch に commit を積み、pack 候補を作り直す（`cd packages/server && npm pack --pack-destination <dir>`）。

### 追記 50（2026-12-24、BT-MCP-A、#136）: 独立レビューの指摘（PR #138 comment 8005496938）への対応。worker の MCP の許可の server の境目

- 対象: worktree `~/work/bantou-mcp-fix/A`、branch `fix/jai-mcp-integration`、PR #138（base `fix/server-jai-worker`）。追記 49 までの状態はそのまま（古い状態）。この追記が最新。
- 指摘: `run.ts` の `jaiWorkerAllows` が道具の名前の最初の `__` を server の境目と仮定していた。実 SDK 0.2.0 は server の名前の `__` を禁じていない（Sam のレビューの記載。私は SDK の source を読んでいない）ので、server `a__b` の道具 `mcp__a__b__c` が許可 `mcp__a` で通り得た。
- 実施（commit `ff1a32c2`）: 境目を名前の形から決めるのをやめ、その run の `RunRequest.mcpServers` の名前で決める。当たる server がちょうど 1 つの時だけ進み、0（知らない server）・2 つ以上（境目が曖昧）は断る。`disallowedTools` は先に見て、`<指定>__` で始まる道具も断る。`allowedTools` は `mcp__<server>` か道具の名前の完全一致だけ。正規表現 `MCP_TOOL` は削除。`jaiWorkerAllows` の引数に servers を追加（呼び出し元は `run.ts` の decide と test だけ）。
- 変更ファイル: `packages/agent-bridge/src/plugins/jai/run.ts`、`packages/agent-bridge/test/plugins/jai/plugin.test.ts`（表 test を差し替え: 既存の名前、同名の重複、mcpServers に無い server、`__` 入りの server、境目の曖昧、拒否優先）、`docs/handoff.md`。
- 検証（`ff1a32c2`）: agent-bridge の JAI の test 3 file（plugin・mcp-transport・interactive-port）70 pass / 0 fail。agent-bridge の typecheck exit 0。実 SDK 0.2.0 の worker 受入 1 回（検証用の echo の MCP server、許可 `mcp__bantou,mcp__bt_stdio`、`/tmp/bt-mcp-a/verify2/run8.log`）で HTTP と stdio の道具が各 1 回 isError=false、MCP 側の tools/call 2 件、記録に検証用 token 0 件。
- pack 候補（作り直し、publish なし）: `/tmp/bt-mcp-a/pack4/bantou-0.15.2.tgz`、sha256 `f8145d92f017b7106972da02d890fc1450c83e810b380163ab69e0f587d4ba49`、npm shasum `72146f32a7fd7de7b8d0c72c6b074a77c79b70d4`、544 file。`ff1a32c2` で作成。展開先の `nitro.mjs` に新しい判定（servers を受ける `jaiWorkerAllows`）が在り、旧 `MCP_TOOL` は 0 件。`bin/jai-session.mjs` の sha256 は pack3 と同じ。pack3 は置き換え。
- 未実施・未検証: `__` 入りの server 名での実 SDK の受入（表 test だけ）。許可を絞った受入・許可無しの受入・cap 側の実 SDK 受入の流し直し（`945ce422`・`7935e35c` の時点の結果のまま）。server・center の test と typecheck は `ff1a32c2` では流し直していない（どちらの code も未変更）。3 package の test 全体・`test:bun`・CI。実物の bantou の MCP への実呼出。release・配備・worktree と `/tmp` の後始末。
- 再開の手順: 1) PR #138 のレビューの追加の指摘を `gh pr view 138 --comments` で読む。2) 指摘が在れば同じ branch に積み、上の 3 file の test と agent-bridge の typecheck を流す。3) pack 候補が要れば `packages/server` で `npm pack --pack-destination <dir>` を流し、sha256 を記録する。merge・release・配備は Sam の判断。

### 追記 51（2026-12-24、BT-MCP-A、#136）: Sam の再レビュー（PR #138 comment 8005625370）への対応。境目が 1 通りに読めない道具名は無条件で断る

- 対象: worktree `~/work/bantou-mcp-fix/A`、branch `fix/jai-mcp-integration`、PR #138（base `fix/server-jai-worker`）。追記 50 の「境目を mcpServers の名前で決める」判定は古い状態で、この追記の判定に置き換わった。この追記が最新。
- 指摘: SDK v0.2.0 の `packages/sdk/host/src/host.rs` 315–320 が host の設定の MCP と request の MCP を merge する（Sam の再レビューの記載。私は SDK の source を読んでいない）。RunRequest の外の server が在り得るので、RunRequest の名前だけでは境目の曖昧さを消せない。
- 実施（commit `fb98a4ed`）: `jaiWorkerAllows` は、入口の `mcp__` の後に `__` がちょうど 1 つで両側が空でない名前だけを扱う。`__` が 2 つ以上・`___` のように重なる名前は、許可が在っても無条件で断る。読めた server がその run の `RunRequest.mcpServers` の名前に無ければ断る（維持）。`disallowedTools` が先（維持）。`allowedTools` は `mcp__<server>` か道具の名前の完全一致だけ（維持）。SDK・global の設定は変更していない。
- 影響: 名前に `__` の入る server、および名前に `__` の入る道具は、worker では許可できない（`mcp__bantou__<tool>` のような通常の名前は維持）。
- 変更ファイル: `packages/agent-bridge/src/plugins/jai/run.ts`、`packages/agent-bridge/test/plugins/jai/plugin.test.ts`（表 test: 曖昧な名前の許可を期待していた行を拒否へ直し、`___`・空の server・空の道具・拒否優先の行を追加）、`docs/handoff.md`。
- 検証（`fb98a4ed`）: agent-bridge の JAI の test 3 file（plugin・mcp-transport・interactive-port）70 pass / 0 fail。agent-bridge の typecheck exit 0。実 SDK の受入は流し直していない（Sam の指示で追加の実 API・CI は不要）。
- pack 候補（作り直し、publish なし）: `/tmp/bt-mcp-a/pack5/bantou-0.15.2.tgz`、sha256 `e1276eadf8acdb0ca0590b4aa3104e38dd13dd8d64f16e163157b99422480b19`、npm shasum `1ddaa5b46f45d3ad0da6136f245fc8f16bc79eac`、544 file。`fb98a4ed` で作成。展開先の `nitro.mjs` の `jaiWorkerAllows` が新しい判定で、旧い `owners.length` は 0 件。`bin/jai-session.mjs` の sha256 は pack4 と同じ。pack4 は置き換え。
- 未実施・未検証: `fb98a4ed` での実 SDK の worker 受入（直近の実呼出の結果は `ff1a32c2` の run8 のもの）。server・center の test と typecheck の流し直し（どちらの code も未変更）。3 package の test 全体・`test:bun`・CI。実物の bantou の MCP への実呼出。merge・release・配備・worktree と `/tmp` の後始末。
- 再開の手順: 1) PR #138 の追加の指摘を `gh pr view 138 --comments` で読む。2) 指摘が在れば同じ branch に積み、上の 3 file の test と agent-bridge の typecheck を流す。3) pack 候補が要れば `packages/server` で `npm pack --pack-destination <dir>` を流し、sha256 を記録する。merge・release・配備は Sam の判断。

### 追記 52（2026-12-24、BT-MCP-A、#136）: Sam の受領で BT-MCP-A の担当分を終了

- 対象: worktree `~/work/bantou-mcp-fix/A`、branch `fix/jai-mcp-integration`、PR #138（base `fix/server-jai-worker`）。code の状態は追記 51 のまま（最後の code の commit は `fb98a4ed`）。この追記が最新。
- 確認できた事実: Sam（sam-http）から agent-messenger で「PR138再レビュー可。候補受領、終了可。公開・配備は別工程。」を受領（message_id 810811、2026-12-23T19:21:37Z）。この時点の PR #138 の head は `90da0911`、state は OPEN。
- 実施: この追記だけ（`docs/handoff.md`）。code・test・pack 候補は変更していない。この追記の commit で PR #138 の head は `90da0911` から 1 つ進む（差分は `docs/handoff.md` だけ）。
- pack 候補（受領済み、publish なし）: `/tmp/bt-mcp-a/pack5/bantou-0.15.2.tgz`、sha256 `e1276eadf8acdb0ca0590b4aa3104e38dd13dd8d64f16e163157b99422480b19`。`fb98a4ed` で作成。`/tmp` の中なので、再起動などで消えたら `packages/server` で `npm pack --pack-destination <dir>` で作り直す（sha256 は変わり得る）。
- 未実施・未検証（追記 51 から変わらず）: `fb98a4ed` での実 SDK の worker 受入（直近の実呼出の結果は `ff1a32c2` の run8）。server・center の test と typecheck の流し直し。3 package の test 全体・`test:bun`・CI。実物の bantou の MCP への実呼出。PR #138 の merge。公開（npm publish）・release・配備（Sam の言う別工程）。worktree `~/work/bantou-mcp-fix` と `/tmp/bt-mcp-a` の後始末。
- 再開の手順: 1) `gh pr view 138 --repo unagents/bantou --json state,headRefOid` と `--comments` で PR の状態と追加の指摘を読む。2) 指摘が在れば同じ branch に積み、agent-bridge の JAI の test 3 file と typecheck を流す。3) merge・公開・配備は Sam の判断と別工程の手順に従う。

## Issue #139: Linux Center の常駐起動と指定実機への配備（jai-LC-A、2026-12-23 20:10 UTC 時点。未完了・B の成果待ちで中断）

- 担当と場所: 親 #139 = jai-LC-A、配布・systemd #141 = jai-LC-B、実機の事前調査 #140 = jai-LC-C。指示元は sam-http。作業場所は JAI TUI の起動 CWD の `.scratch/center-linux/`（管理 repo、worktree `A` = `feat/center-linux-lock`、worktree `B` = `feat/center-linux-dist`、`probe/`・`out/`・`notes/`）。基点は PR #138 の head `b1e7aebb`。
- 実施（項目 1）: `packages/center/src/state-lock.ts` に Linux の分岐を追加（open(2) の後に flock(2) LOCK_EX|LOCK_NB を `bun:ffi` で呼ぶ。PID file は作らない。Linux の Node は invalid = 終了 78。Darwin の O_EXLOCK は維持）。test は `packages/center/test/state-lock.test.ts`（変更）と `state-lock-linux.test.ts`（新規）。commit `ecdfc802`、origin の `feat/center-linux-lock` へ push 済み。
- 確認できた事実:
  - state 排他の probe（Docker、Linux aarch64、Bun 1.3.13、glibc と musl）: 同時は busy、別 state は取得、SIGTERM・SIGKILL の後に再取得、symlink・無い dir・file は invalid、compile 済み binary でも同じ。
  - test file: Linux の Node 24 + Bun 1.3.13 で `state-lock-linux.test.ts` 4 pass / 0 fail。macOS で state-lock の 2 file 5 pass / 0 fail。center の typecheck は `packages/protocol` を build した後で exit 0。
  - center 本体（`bun-linux-arm64` 向け compile、network 無しの container、uid 1000、`--service --transport http --bind 127.0.0.1`）: token 無しの POST /mcp は 401、token つきの initialize は 200、同じ state・別 port は 73、別 state・同じ port は 73、SIGTERM は 0、PATH が空は 78、root は 78。
  - `/etc/machine-id`（無ければ `/var/lib/dbus/machine-id`）が読めないと終了 1 で起動しない（既存の仕様。変更していない）。
  - x64 向けの cross-compile（`--target=bun-linux-x64`）は通る。
  - 記録: #139 の comment 8006741613・8006963428・8007020098。x64 の実機での state 排他の probe と、center の test 全体（macOS）の結果は 8006963428 を見る。
- 未実施・未検証: Linux x64 での center 本体の実起動。broker・Server・Desktop との接続。B の成果の合流（B は worktree に未 commit の作業が在り、origin に未 push）。版を埋めた固定版 binary。指定実機への配備と受入。CI。PR の作成。
- 阻害要因: B の branch `feat/center-linux-dist` が origin に無い。
- 配備の条件（Sam の指示）: 既存 Server を保持、別 unit、非 root、既存の鍵を保持、退避と rollback を用意、Center だけを配備。初回の本番 session は利用者が立ち上げる（cap の自動生成なし）。publish・main への merge・OS の再起動はしない。接続情報と秘密は公開 Issue に書かない。実機の調査結果と不変条件・中止条件は LC-C が messenger で共有済み（#140）。
- 再開の手順:
  1. `git -C .scratch/center-linux/A fetch origin` で `origin/feat/center-linux-dist` の有無を見る。在れば B の差分を読み、`feat/center-linux-lock` へ合流して typecheck と center の test を流す。
  2. B の build script で版を埋めた x64 の binary を作り、hash を記録する。
  3. 指定実機で、配備の前に LC-C の不変条件を照合してから、B の手順で stage・switch・unit の配置を行い、起動・73・78・停止・rollback を確かめる。既存 Server の MainPID・NRestarts が変わったら即停止して Sam へ報告する。
  4. 結果を #139 に記録し、この節を更新して Sam へ報告する。

## Issue #204: Linux Center の更新 script の二段 recover（BP-C、2026-12-29。未完了。commit 前の状態）

- 対象: worktree `.scratch/bpc-204-compose/wt-rel`、branch `release/center-update-204`、HEAD c0c33ae1 の上の未 commit の変更。
- 実施内容:
  - `packages/center/linux/update-center-linux.sh` に `recover-pre` / `recover-post` を追加した。`recover-pre` は supervisord が起きる前に呼ばれ、`.bantou-center.prev` が在る時だけ、`recover-pending`（戻す binary の hash）を先に置いてから prev を `bantou-center` へ戻し、state を `rolling_back` にする。戻せなければ `rollback_failed` で exit 1。`recover-post` は印が在る時だけ、Running と hash を確かめて `rolled_back` / `rollback_failed`（exit 1）を書き、印を消す。別の更新が lock を持つ時は両方 exit 0。
  - `packages/center/linux/bantou-center.service.in` に `ExecStartPre`（recover-pre）と `ExecStartPost`（recover-post）を足した。
  - `packages/center/linux/center-linux.sh`、`packages/center/scripts/build-linux.ts` を、更新の script を `<bin-dir>` へ置く経路に合わせて変えた。
  - docs: `docs/ops/center-linux.md`（unit 設定表・置く物の表・host 上の配置）、`docs/ops/update-contract.md`（誰がいつ呼ぶか・確認の範囲）。
- 変更 file（この節の作業分）: 上の 4 file と docs 2 file、`packages/center/linux/test/update-center-linux.test.mjs`、`packages/center/test/linux-dist.test.ts`、`docs/handoff.md`。
- 検証（2026-12-29、macOS）:
  - `bash -n` は `update-center-linux.sh`・`center-linux.sh` とも通る。
  - `packages/center` で `node --test linux/test/update-center-linux.test.mjs`: tests 19、pass 19、fail 0（fake の supervisord）。
  - `packages/center` で `bun test test/linux-dist.test.ts`: 7 pass、0 fail。
- 未実施・未検証: 実物の systemd の unit からの `recover-pre` / `recover-post` の呼び出し（203 の非 root の unit での実証）。この変更を載せた後の center の test 全体と typecheck。CI。commit・push・PR。
- 制約: develop への merge と Issue の Close は禁止（sam-http、message 818225）。
- 再開の手順:
  1. `git -C .scratch/bpc-204-compose/wt-rel status --short` で未 commit の有無を見る。残っていれば上の 2 つの test を流してから commit する。
  2. center の test 全体と typecheck を流す。
  3. 203 の実機で、unit を render して置き、更新を途中で止めた状態から起動し、`rolled_back` になる事と、起動しない時に unit が失敗する事を確かめる。
  4. 結果を #204 に記録し、この節を更新して sam-http へ報告する。
- 最新の状態（2026-12-29。この節の見出しと「対象」の「commit 前」「未 commit」、および「未実施」のうち commit を置き換える）: `release/center-update-204` に local commit 済み（c0c33ae1 の直上の 1 commit。SHA は `git log -n 1` で見る）。この commit は 36 file で、この節の二段 recover の分に加え、worktree に残っていた #204 の未 commit の変更も含む（内訳は `git show --stat HEAD`）。upstream は未設定で、push・PR は未実施。実機の systemd での実証、center の test 全体と typecheck、CI も未実施のまま。
- 最新の状態 2（2026-12-29。上の「最新の状態」の「local commit 済み」「push・PR は未実施」を置き換える。見出しの「commit 前の状態」も古い）: `release/center-update-204` を通常 push し（force なし）、`release/server-0.15.4` 宛ての draft PR #255（https://github.com/unagents/bantou/pull/255）を出した。PR 作成時の head は 31ab7dcd（f1e076e9 の上に、#204 の範囲外だった docs/ops/server-install.md を base c0c33ae1 の内容へ戻す commit）で、その上にこの追記の commit が載る。
  - 検証: CI と同じ手順（`.github/ci/check.sh center`）で typecheck rc=0（f1e076e9 で実施。31ab7dcd 以降は docs だけの変更で、再実施していない）。test は rc=1 で、落ちる test の名前は HEAD（f1e076e9）と base（c0c33ae1）で同じ 12 件（HEAD だけ 0、base だけ 0）。独立レビュー（読み取りのみ）は、秘密の混入・署名検証の省略・tauri.conf.json の改変は見当たらないと報告した。
  - 未実施: 実 systemd の host での recover-pre / recover-post の実証。GitHub Actions（pr-checks.yml は develop 宛ての PR だけで起動するため、#255 では自動では走らない）。
  - 203（vagrant@192.168.1.203、proA1706）の現状（読み取りだけで確認）: linger=yes、user systemd は degraded、`~/bpc-204-it` は無い（supervisord の実物も無い）。稼働中の center（/opt/bantou/center/.local/opt/bantou-center/current）には触れていない。
  - 制約: develop への merge と Issue の Close は禁止（sam-http の指示）。#255 は draft のまま。
  - 次に再開する手順: (1) sam-http の指示を check_messages で確かめる。(2) 実証の指示があれば、203 の稼働中の center とは別の場所（例 `~/bpc-204-it`）に BIN_DIR / STATE_DIR / supervisord を置き、user unit で recover-pre → supervisord → recover-post を流して status.json と終了コードを証跡に残す。(3) 結果を #255 とこの節に記録して sam-http へ報告する。
- 最新の状態 3（2026-12-29。上の「最新の状態 2」の「未実施: 実 systemd の host での recover-pre / recover-post の実証」と「203 の現状」を置き換える）: 203（vagrant@192.168.1.203）の実 systemd で実測した。user unit `bpc-204-it-center`（enable なし）、場所は `~/bpc-204-it/sd1`、supervisord は実物、center は代わりの script。証跡は作業ディレクトリの `.scratch/bpc-204-compose/evidence-203-sd2/run.out`（165 行、repo の外）。
  - A（通常の起動）: 成功。
  - B（`.bantou-center.prev` が残った状態からの起動）: `recover-pre` が前の binary へ戻し、`recover-post` が 3 秒後に `rolled_back` を書いた。unit は active、`recover-pending` と prev は残らない。
  - C（戻した binary が終了 1）: `recover-post` が 60 秒後に `rollback_failed` を書き、ExecStartPost は status=1、`systemctl --user start` は rc=1。ここまでは雛形の注記どおり。
  - C で見つかった食い違い（未修正）: `Restart=on-failure` の 2 回目の起動（nrestarts=1）では、center が exit status 1 のまま unit が active になった。原因は `update-center-linux.sh` の `recover-post` が結果を書いた後に `recover-pending` を消す事で、2 回目は印が無く、何も確かめずに 0 で終わる。`status.json` は `rollback_failed` のまま残る。雛形の注記「確かめられなければ unit は失敗」は 1 回目にだけ当てはまる。直すか（例: `rollback_failed` の間は起こし直しでも失敗させる、または注記と docs を実際の動きへ合わせる）は未決定で、sam-http に尋ねる。
  - 実測後の 203: unit `bpc-204-it-center` は inactive / disabled。unit file（`~/.config/systemd/user`）と `~/bpc-204-it` は残してある（未削除）。以前の実測の `~/bpc-204-it2` とその supervisord（pid 2711504）も残っている。稼働中の center（pid 2437618）は実測の前後で同じ pid。
  - 検証の未実施: この追記は docs だけで、test・typecheck は再実施していない。GitHub Actions は #255 では走っていない。
  - 制約: develop への merge と Issue の Close は禁止（sam-http の指示）。#255 は draft のまま。
  - 次に再開する手順: (1) check_messages で sam-http の返事（C の食い違いを直すか、203 の残りを消すか）を確かめる。(2) 直す指示なら `recover-post` と test（`linux/test/update-center-linux.test.mjs`）を変え、`run-sd2.sh` の C を 203 で流し直す。(3) 消す指示なら 203 で unit file と `~/bpc-204-it` を消し、`systemctl --user daemon-reload` を行う。
- 最新の状態 4（2026-12-29。上の「最新の状態 3」の「C で見つかった食い違い（未修正）」「直すかは未決定」「次に再開する手順」を置き換える）: sam-http の指示（`rollback_failed` の間は `recover-pending` を残し、unit の起こし直しの度に `recover-post` が確かめ直して unit を失敗させる）で直した。
  - 変更: `packages/center/linux/update-center-linux.sh` の `recover-post` は、確かめられた時（`rolled_back`）にだけ `recover-pending` を消す。前回が `rollback_failed` の確かめ直しは待ちの上限を `RETRY_TIMEOUT=10` 秒に縮める（60 秒のままだと 1 回が約 65 秒になり、雛形の `StartLimitIntervalSec=300` / `StartLimitBurst=5` に掛からず起こし直しが止まらないため）。雛形の unit の値は変えていない。`packages/center/linux/test/update-center-linux.test.mjs` に、確かめ直しが失敗し続ける事と、center が Running になれば `rolled_back` で印が消える事の確認を足した。
  - test: `packages/center` で `node --test linux/test/update-center-linux.test.mjs` は 19 pass / 0 fail。
  - 203 の実 systemd での再実測（user unit `bpc-204-it-center`、`~/bpc-204-it/sd1`、証跡は 203 の `~/bpc-204-it/evidence/sd4/run.out` 226 行。測った script の sha256 はこの commit の物と一致）:
    - A（通常の起動）: start は rc=0、`recover-pending` 無し。
    - B（prev が残った状態からの起動）: start は rc=0（4 秒）、binary は旧へ戻り、`recover-pending` と prev は残らない。
    - C（戻した binary が終了 1）: start は rc=1（60 秒）、`status.json` は `rollback_failed`、`recover-pending` は残る。起こし直しは約 10 秒ごとに失敗し、nrestarts=5 で止まった（journal に `Start request repeated too quickly`）。unit は failed のまま、その後 80 秒の観測で変化なし。center が起きていないまま unit が active になる動きは出なかった。
  - 実測後の 203: unit `bpc-204-it-center` は inactive / disabled、`~/bpc-204-it/sd1` の process は 0 件。unit file（`~/.config/systemd/user`）と `~/bpc-204-it` は残してある（消してよいかは未回答）。`~/bpc-204-it2` とその supervisord（pid 2711504）も残っている。稼働中の center（pid 2437618）は実測の前後で同じ pid。
  - 未実施・未検証: typecheck と他の test は再実施していない。GitHub Actions は #255 では走っていない。第三者レビューは未実施。203 の後片付けは未実施。start-limit で止まった後に手で復旧する手順（`systemctl reset-failed` など）は docs に書いていない。
  - 制約: develop への merge と Issue の Close は禁止（sam-http の指示）。#255 は draft のまま。
  - 次に再開する手順: (1) `git log -n 1` と remote の `release/center-update-204` が同じ commit かを見る（違えば通常 push。force は使わない）。(2) check_messages で sam-http の返事（レビュー、203 の残りを消すか）を確かめる。(3) 消す指示なら 203 で unit file と `~/bpc-204-it` を消し、`systemctl --user daemon-reload` を行う。
- 最新の状態 5（2026-12-29。上の「最新の状態 4」の「実測後の 203」のうち unit file と `~/bpc-204-it` の記述、「未実施・未検証」の「203 の後片付けは未実施」「手で復旧する手順は docs に書いていない」、「次に再開する手順」を置き換える）: 203 の隔離 unit で実 binary の起動を確かめ、隔離 unit と `~/bpc-204-it` を撤収し、復旧手順を docs に書いた。
  - 実 binary の起動（203、user unit `bpc-204-it-center`、`~/bpc-204-it/sd1`、127.0.0.1:27910）: 実 binary 0.1.127 が起動し、`internal-token` を Bearer にした `/mcp` の `initialize` は 200（serverInfo は bantou-center 0.2.0）、`center-version.json` の appVersion は 0.1.127、NRestarts=0、token 無しの `/mcp` は 401。`center.json` には token が無く、それを使った 1 回目の `initialize` は 401 だった。
  - 1 回目の start の失敗: 02:02:09 の fixture が残した `recover-pending`（fixture binary の hash）を、実 binary へ入れ替えた後に `recover-post` が照合し、`rollback_failed`（from 0.0.1 → to 0.0.2）を書いて ExecStartPost が status 1 で終わった。隔離 dir の掃除漏れで、`recover-pending`・`status.json`・`lock`・`.cap.*` を消して `reset-failed` と `start` を流すと active になった。
  - 証跡: 作業ディレクトリの `.scratch/bpc-204-compose/evidence-203-it`（`real-run1` が失敗時の `center-update/` と journal、`real-run2` が起動後）と `evidence-203-acc-real`。撤収前に 203 の 25 file すべてが手元と hash 一致する事を確かめた。git には入れていない。
  - 撤収後の 203: unit は正規停止（stop_rc=0）、unit file 削除、`daemon-reload`、`~/bpc-204-it` 削除。bpc-204 の unit 0、process 0、27910 の待受 0。稼働中の center（pid 2437618、起動 12-28 18:25:18）と他 unit は撤収前と同じ。df は使用 325661268 KB / 空き 126667256 KB（72%）。`~/bpc-204-build-597ef5ad`（744M。bundle・src tar・bun-cache など）は残してある。「最新の状態 4」に書いた `~/bpc-204-it2` とその supervisord（pid 2711504）の今の状態は、この追記の時点で読み直していない。
  - 変更: `docs/ops/center-linux.md` に「起こし直しの上限で止まった後の復旧（#204）」を追記（commit a772a0dc）。確かめた範囲は 203 の user unit と隔離 dir だけで、`recover-pending` だけを消す形と system unit（`/opt/bantou`）では確かめていない（同節に明記）。
  - 未実施・未検証: この追記と a772a0dc は docs だけで、typecheck と test は再実施していない。delta review（第三者レビュー）は未実施。GitHub Actions は #255 では走っていない。bare 版・署名・Latest 経路は実測していない。`~/bpc-204-build-597ef5ad` と `~/bpc-204-it2` の後片付けは未実施。
  - 制約: develop への merge と Issue の Close は禁止（sam-http の指示）。#255 は draft のまま。
  - 次に再開する手順: (1) `.scratch/bpc-204-compose/wt-rel` で `git status -sb` を見て、`release/center-update-204` が origin より進んでいれば通常 push する（force は使わない）。(2) check_messages で sam-http の指示を確かめ、結果（実 binary の起動、撤収、復旧手順の追記）を報告する。(3) 指示があれば 203 の `~/bpc-204-build-597ef5ad` と `~/bpc-204-it2` を読み取りで確かめてから消す。(4) delta review と typecheck を行い、結果を #255 とこの節に記録する。
- 最新の状態 6（2026-12-29。上の「最新の状態 5」の「未実施・未検証」のうち typecheck・test・delta review・「bare 版・署名・Latest 経路は実測していない」、および「次に再開する手順」を置き換える）: HEAD d0005cb3（追記前。origin と一致）で typecheck と linux の test を流し直し、既存 release と配布契約（`docs/ops/update-contract.md` 8.8・8.9）を読み取りだけで照合して sam-http へ報告した。code の変更は無い。
  - 検証: `packages/center` の typecheck は protocol の build 後に rc=0、error 0 件（build 前は `@agent-hand/bantou-protocol` を解決できず error 39 件）。`node --test linux/test/update-center-linux.test.mjs` は 19 pass / 0 fail。delta（`rollback_failed` の間は印を残す、確かめ直しの待ち 10 秒、その test）は差分を自分で読んだだけで、第三者レビューは未実施のまま。
  - 照合で確認できた事実（release への書き込みはしていない）:
    1. 取得先: Linux の更新は `releases/latest` の `tag_name` を版として読む。現在の latest は `v0.1.127` で、その資産に `manifest.json`・`manifest.json.sig` は無い（`latest.json` の platforms は `darwin-aarch64` だけ）。契約 8.8 では asset 不在は fail closed。
    2. 署名: `center-v0.1.127-jaisdk0102.5` と `.6` の資産は binary・`manifest.json`・`SHA256SUMS` の 3 点で、`manifest.json.sig` が無い。
    3. manifest の項目名: 既存 `.6` は `appVersion`・`serverVersion`・`bunVersion`・`commit`・`dirty`・`files[]`（`name`・`arch`・`bunTarget`・`sha256`・`bytes`）。契約 8.9 と `build-linux.ts` の出力（`version`、`files[].os`・`filename`・`size`）と一致しない。
    4. 版の形: `build-linux.ts` は `X.Y.Z` 以外の版では成果物を作らない。`packages/desktop/package.json` は `0.1.127-jaisdk0102.6`、`packages/center/package.json` は `0.2.0`。tag も `center-v…` で bare `X.Y.Z` ではない。
    5. 公開手順: `packages/desktop/scripts/release.sh` は Linux 向け Center の成果物（`manifest.json`・`.sig`）を作らず upload もしない。載るのは dmg・`bantou.app.tar.gz`・その sig・`latest.json`。`docs/ops/update-linux-artifacts.md` 4 章（既存の正式 release への upload）は「未実行」のまま。
  - 報告: 上の内容を agent-messenger で sam-http（p7e45uq8）へ pull で送信済み。(a) bare `X.Y.Z` の正式 release に署名付き manifest を載せる手順を `release.sh` に組み込む、(b) 既存の `v0.1.127` へ手動 upload する、のどちらで進めるかの指示を求めた。返事は未着。
  - 未実施・未検証: 正式 release への Linux 成果物の作成・署名・upload。実 release を取得先にした Linux 実更新の E2E。第三者レビュー。GitHub Actions は #255 では走っていない。`~/bpc-204-build-597ef5ad` と `~/bpc-204-it2` の後片付けは状態 5 の記述から変えていない。
  - 注意: この mac には `timeout` コマンドが無い（`sh: timeout: command not found`）。`timeout` を付けた検索は実行されず、空の結果は「該当なし」の根拠にならない。上限は道具側の timeout で付ける。
  - 制約: develop への merge と Issue の Close は禁止（sam-http の指示）。#255 は draft のまま。指示があるまで release への書き込みはしない。
  - 次に再開する手順: (1) `.scratch/bpc-204-compose/wt-rel` で `git status -sb` を見て origin と同じ commit かを確かめる（進んでいれば通常 push。force は使わない）。(2) check_messages で sam-http の返事（(a) か (b) か）を確かめる。(3) (a) なら `release.sh` と `docs/ops/release.md`・`update-linux-artifacts.md` に Linux 成果物の build・署名・upload を足し、test を流す。(b) なら upload の前に対象 release・file・hash を sam-http に示して承認を得る。(4) 結果をこの節に追記して sam-http へ報告する。
- 最新の状態 7（2026-12-29。上の「最新の状態 6」の「報告」「未実施・未検証」のうち署名に関する部分と「次に再開する手順」を置き換える）: HEAD d0005cb3（追記前。origin と一致、未 commit なし）で、隔離 test-key による manifest の署名と検証を実測した。コードの変更は無い。
  - 実測（書き込みは作業ディレクトリの `.scratch/bpc-204-compose` の中だけ。git には入れていない）:
    1. test-key: `.scratch/bpc-204-compose/testkey` に作成（`test.key`・`test.key.pub`、password は空）。本番鍵ではない。
    2. 署名: `test/fixtures/update-signing/manifest.json` を `.scratch/bpc-204-compose/sign-out` へ複製し、`scripts/sign-manifest.mjs <dir> --pubkey <pub>`（`TAURI_SIGNING_PRIVATE_KEY_PATH`・`TAURI_SIGNING_PRIVATE_KEY_PASSWORD`・`TAURI_BIN` を指定）で rc=0。`manifest.json.sig` は 400 bytes。
    3. 検証（`node --import tsx scripts/verify-updater.mjs <pub> <file> <sig>`）: 正しい公開鍵は rc=0（keyid・file 署名・trusted comment すべて ok）。別の公開鍵（fixture の `updater-fixture.key.pub`）は rc=1（keyid 不一致）。`version` を書き換えた manifest は rc=1（file 署名 NG）。
    4. test: `node --test linux/test/update-center-linux.test.mjs` は 19 pass / 0 fail。更新まわりの既存 test は 80 件 pass（この session の前半で実施。この追記の時点では流し直していない）。
  - 確認できた事実: `0.1.128` は tag・release とも未使用（確認した時点）。`build-linux.ts` は `X.Y.Z` 以外の版では成果物を作らず、`packages/desktop/package.json` は `0.1.127-jaisdk0102.6` のまま。
  - 未実施・未検証: 署名したのは fixture を複製した manifest で、`build-linux.ts` による正規 manifest の生成は実測していない。本番鍵での署名、公開 release への Linux 成果物の upload、実 release を取得先にした Linux 実更新の E2E、第三者レビューは未実施。GitHub Actions は #255 では走っていない。`~/bpc-204-build-597ef5ad` と `~/bpc-204-it2` の後片付けは状態 5 の記述から変えていない。
  - 報告: 上の内容と実配布の残条件を agent-messenger で sam-http（p7e45uq8）へ pull で送信済み。残条件は (a) desktop の版を bare `X.Y.Z` にする、(b) その版で `build-linux.ts` → 本番鍵で `sign-manifest.mjs`、(c) `releases/latest` になる release に Linux binary・`manifest.json`・`manifest.json.sig` を載せる、(d) 既存 center-v release 2 件はそのままでは更新元にならない。(a)〜(c) を進めてよいかの指示を求めた。返事は未着。
  - 制約: develop への merge と Issue の Close は禁止（sam-http の指示）。#255 は draft のまま。指示があるまで版の変更、release・tag への書き込みはしない。
  - 次に再開する手順: (1) `.scratch/bpc-204-compose/wt-rel` で `git status -sb` を見て origin と同じ commit かを確かめる（進んでいれば通常 push。force は使わない）。(2) check_messages で sam-http の返事を確かめる。(3) 進めてよい指示なら、版を bare `X.Y.Z` にした上で `bun scripts/build-linux.ts --outdir <scratch>` で正規 manifest を作り、まず test-key で署名と検証を実測してから、本番鍵と release への upload は指示された範囲だけ行う。(4) 指示が無ければ release には書き込まず、結果を sam-http へ報告する。
- 最新の状態 8（2026-12-29。上の「最新の状態 7」の「未実施・未検証」のうち「`build-linux.ts` による正規 manifest の生成は実測していない」と「次に再開する手順」を置き換える）: sam-http の承認（2026-12-29T02:45:35Z。(a) 隔離候補版 0.1.128 への最小版上げ、(b) 203 での正規 build・隔離 test-key 署名・実 Center の更新/復旧検証。(c) `releases/latest` の変更と公開 tag/asset は不可、本番鍵での署名は不可）の範囲で、203 の隔離環境で入れ替えと recover を実測した。`release/center-update-204` のコードの変更は無い（この追記は docs だけ）。
  - 候補 branch: `candidate/center-update-204-0.1.128`（worktree は作業ディレクトリの `.scratch/bpc-204-compose/wt-cand`、HEAD 286e0982、版 0.1.128）。commit は local だけで、upstream は無く push していない。
  - 203 の正規 build（`vagrant@192.168.1.203` の `~/bpc-204-cand/out`）: `build-linux.ts` で成功。commit 286e0982、bun 1.3.9、dirty false、manifest の sha は 66aac027…、`SHA256SUMS` は一致。公開鍵は書き換えず `tauri.conf.json` のまま build した。`bun install` は `BUN_TMPDIR` と `BUN_INSTALL_CACHE_DIR` を `~/bpc-204-cand` の中へ向けて成功した（既定では AccessDenied。原因は未特定）。
  - test-key 署名（mac、`.scratch/bpc-204-compose/sign-203`）: 203 で作った manifest に署名し、正しい公開鍵は rc=0、改ざんした manifest は rc=1。別の公開鍵での検証は、この 203 build 分では未実施。
  - 入れ替え（203、隔離 dir `~/bpc-204-cand/it`、user unit `bpc-204-it-center`、`update-center-linux.sh` の apply、0.1.127 → 0.1.128）: `A_start_rc=0`、`B_apply_rc=0`（5 秒）、`status.json` は `succeeded`（`to` 0.1.128）、center の実行 file の sha は 3ad697bf… から a4b209cd… に替わり、`center-version.json` の appVersion は 0.1.128。`status.json` の `from` は空だった。`from` は state dir の `version` file から読まれ（408 行）、この file は成功した更新が初めて書く（627 行）ため。`/health` と `/version` は apply の前後とも 404 だった（証跡 `run.log` の記録どおり）。
  - recover（同じ隔離環境）: `.bantou-center.bak` を `.bantou-center.prev` に改名、`status.json` を `verifying`、`version` file を証跡 dir へ退避して unit を起動した。`R_start_rc=0`（4 秒）、`is_active=active`、`status.json` は `rolled_back`、target の sha は旧 binary 3ad697bf… と一致、起動 log の app 版は 0.1.127。`.prev`・`recover-pending`・`lock` は残らず、`version` file は無いまま。この状態は手で組んだもので、apply を実際に途中で殺してはいない。
  - 前回（状態 4 の頃の acc-real）の start-post 失敗の原因: 隔離 state dir に `recover-pending` が残り、`recover-post` が exit 1 で終わっていた。
  - 証跡（作業ディレクトリの `.scratch/bpc-204-compose`。git には入れていない）: `evidence-203-acc-cand/run.log`（98 行）、`evidence-203-rec-cand`（`run.log` の sha は fbbb551f… で 203 と一致、`rec-cand.sh`、実測前の `status.json`・`log`・`version`）、`sign-203`、作業メモ `NEXT.md`。
  - 実測後の 203: unit `bpc-204-it-center` は inactive（stop_rc=0）。`~/bpc-204-cand`（build 成果物、隔離 dir、`acc-cand.sh`、`rec-cand.sh`）と unit file は残してある。稼働中の center（pid 2437618）は実測の前後で同じ pid。`~/bpc-204-build-597ef5ad` と `~/bpc-204-it2` は状態 5 の記述から変えておらず、今回は確かめ直していない。
  - 未実施・未検証: 取得段（実 Center の取得先は `releases/latest` 固定で、env での差し替え口は無い。(c) が不可のあいだ実測できない）。203 で build した binary は公開鍵を書き換えていないので、その binary による test-key 署名の検証は確かめていない。本番鍵での署名、公開 release への upload、実 release を取得先にした Linux 実更新の E2E、第三者レビュー、候補 branch の push と PR、203 の `~/bpc-204-cand` と unit file の片付け。typecheck と test はこの追記の時点では流し直していない。GitHub Actions は #255 では走っていない。
  - 制約: develop への merge と Issue の Close は禁止（sam-http、2026-12-28T19:23Z）。#255 は draft のまま。`releases/latest`・公開 tag/asset への書き込みと本番鍵の使用はしない。Linux の正式 build は 203 だけで行う。
  - 次に再開する手順: (1) `.scratch/bpc-204-compose/wt-rel` で `git status -sb` を見て origin と同じ commit かを確かめる（進んでいれば通常 push。force は使わない）。(2) check_messages で sam-http の指示を確かめ、上の実測結果と残条件（取得段は (c) 待ち）を報告する。(3) 指示があれば候補 branch を push する、または 203 の `~/bpc-204-cand` と unit file `~/.config/systemd/user/bpc-204-it-center.service` を読み取りで確かめてから消し `systemctl --user daemon-reload` を行う。(4) (c) が承認されたら取得段を含む E2E を組む。
- 最新の状態 9（2026-12-29。上の「最新の状態 8」の「未実施・未検証」のうち候補 branch の push・203 build 分の別鍵での検証・203 の片付け、および「次に再開する手順」を置き換える）: sam-http の指示 (1)〜(3) に沿って、候補 branch の push、203 での生命確認・取得段の試験・署名の検証、203 の撤収まで行った。対象 branch は `release/center-update-204`（worktree `.scratch/bpc-204-compose/wt-rel`）と `candidate/center-update-204-0.1.128`（worktree `.scratch/bpc-204-compose/wt-cand`、HEAD 286e0982）。
  - 候補 branch: `origin/candidate/center-update-204-0.1.128` は 286e0982ae0b8d9ad34f1555b2dc7818358e0c05（`git ls-remote` で確認）。`0.1.128` を含む tag は origin に 0 件。develop への merge と Close は行っていない（sam-http の指示で禁止）。
  - 生命確認（203 の隔離 dir `~/bpc-204-cand/it`、unit `bpc-204-it-center`）: A 旧版 0.1.127 起動 / B `update-center-linux.sh apply` で 0.1.128 へ入れ替え後 / C verifying で止まった状態を手で作って起動（recover）後の 3 段とも、Bearer 付き `/mcp` initialize が 200、token 無しが 401、GraphQL `centerVersion` が 0.1.127 → 0.1.128 → 0.1.127。center の実行 file の sha は A 3ad697bf… / B a4b209cd… / C 3ad697bf… で target と一致。`B_apply_rc=0`（6 秒）、`C_start_rc=0`（4 秒）。証跡は `.scratch/bpc-204-compose/evidence-203-live-cand`（`run.log` の sha は 203 と一致、token らしき文字列は 0 行）。
  - 取得段: 203 の clean な checkout（286e0982、node v22.22.0）で `test/update-fetch.test.ts` と `test/update-verify*.test.ts` を実行し 19 件すべて pass（`test_rc=0`、fail 0、`dirty_after=0`）。証跡は `evidence-203-fetch-cand`。これは注入した偽 fetch と試験内で作る使い捨て鍵による試験で、公開 `releases/latest` からの実取得は実測していない。
  - 署名: 署名は mac で test-key により作成し、203 では公開鍵による検証だけを行った。対象は 203 build の `manifest.json`（sha 66aac027…）。正鍵 rc=0（`file_signature_ok` true）/ 正鍵 + 改ざん manifest rc=1 / 別鍵（`test/fixtures/update-signing/updater-fixture.key.pub`）rc=1（`keyid_match` false）。証跡は `evidence-203-sign-cand`。本番鍵での署名は行っていない。
  - 203 の撤収: 実 binary 2 本・manifest・`SHA256SUMS` は mac の `.scratch/bpc-204-compose/out-203` へ、証跡は `evidence-203-*` へ持ち帰ったうえで、`~/bpc-204-cand` と unit file `~/.config/systemd/user/bpc-204-it-center.service` を削除した。撤収後の読み取りで、`~/bpc-204-cand` は無い、unit file は無い、`LoadState=not-found`、`~/bpc-204-*` は 0 件、既存 center pid 2437618（2026-12-28 18:25:18 起動）は稼働中のまま。
  - 未実施・未検証: 公開 `releases/latest` からの実取得（(c) の扱いの指示待ち）。本番鍵での署名と公開。apply を実際に途中で kill しての recover（C は手で組んだ状態）。arm64 binary の起動（203 で動かしたのは x64 だけ）。PR の状態はこの追記では確認していない。
  - 次に再開する手順: (1) `.scratch/bpc-204-compose/wt-rel` で `git status -sb` を見て origin と同じ commit かを確かめる（進んでいれば通常 push。force は使わない）。(2) check_messages で sam-http の指示を確かめる。(3) 取得段の実測は (c) の扱いの指示が出てから行う。203 の隔離環境は撤収済みなので、再実測には build からのやり直しが要る（`BUN_TMPDIR` / `BUN_INSTALL_CACHE_DIR` を作業 dir 内へ向ける）。(4) develop への merge・Close・tag・公開は指示があるまで行わない。
- 最新の状態 10（2026-12-29。「最新の状態 9」は有効なまま。その後の調査だけを足す）: sam-http の新指示（Center 0.1.128 の正式配布を再開。203 の既承認の updater 署名経路が既存の B の証跡から認識できる場合だけ、候補 286e0982 の正規 manifest 署名・公開鍵検証へ進む。新規の秘密探索・読取・移送は禁止、Mac 正式署名への転換なし）を受け、既存記録の読み取りだけを行った。署名・tag・publish・203 への操作は行っていない。
  - 読んだ範囲（文書の該当行だけ。鍵 file・`.env`・秘密値は対象外、203 には接続していない）: (a) `release/center-update-204`（7bef22fc）と `origin/develop`（ec270025）の `docs`・`AGENTS.md`・`desktop/AGENTS.md`。(b) 共通作業 root の `handoff/`（15 file）と `pack-out-bt-b/`（10 file）の md / txt / log / json。(c) `bantou.git` の refs/heads・refs/remotes 317 件すべての `docs`・`AGENTS.md`・`desktop/AGENTS.md`（150 件と 167 件の 2 回に分けて検索）。
  - 結果: 指示に在る識別子 `Sentinel_88f9d3a6`・`Sentinel_4f441a82` は (a)(b)(c) のどこにも 0 件。「updater 鍵を 203 へ配備」「203 / vagrant での `TAURI_SIGNING_PRIVATE_KEY`・`bantou-updater`」に当たる行も 0 件。`origin/develop` の `docs/handoff.md` に 2026-12-25・12-26 の日付で 鍵 / 署名 / updater を含む行は 0 件。`handoff/` で 鍵 と 203 が同じ行に在ったのは `tmp-81-parent-integration-handoff.md` の「鍵・Mac 正式 build は変えない」という定型文だけ。
  - 記録に在る署名経路は Mac だけ: `origin/develop` の `docs/ops/release.md:20`（release は updater の鍵 `~/.tauri/bantou-updater.key` と署名の証明書が揃った Mac で流す）、`docs/jai-integration-handoff.md:117`（mac200 の koube・claude-cli に `~/.tauri/bantou-updater.key` が在る）。
  - 判断: 203 の配備先・正規の署名入口・権限・公開 fingerprint は、読める既存記録からは確認できなかった。指示の条件（203 の既承認経路が認識される場合だけ進む）を満たさないので、正規 manifest 署名へは進んでいない。Mac 正式署名への転換も行っていない。
  - 未実施・未検証: 203 上に鍵が実在するかの確認（新規の秘密探索に当たるので行っていない）。B の session の記録そのものの確認（この session からは読めない）。正式 tag / publish が他 host へ波及するかの調査。203 への正規の手動 stage / 適用経路の確認。
  - 次に再開する手順: (1) check_messages で sam-http の返答を確かめる。(2) B の証跡（配備先の path、署名の入口となる script / 手順、公開 fingerprint）が示されたら、その公開 fingerprint と repository の公開鍵が一致するかを読み取りで確かめてから、候補 286e0982 の manifest 署名と公開鍵検証へ進む。203 の隔離環境は撤収済み、実 binary と manifest は mac の `.scratch/bpc-204-compose/out-203` に在る。(3) tag / publish の前に、他 host への波及の有無と最小安全案を報告する。(4) develop への merge・Close・latest の差替えは指示があるまで行わない。
- 最新の状態 11（2026-12-29。「最新の状態 9」「最新の状態 10」は有効なまま。B からの共有だけを足す）: B（`jai-203-sam-3`）から agent-messenger で共有を受けた（2026-12-29T04:51:59Z、sam-http の指示による共有とのこと）。この session では B の記録を直接読んでおらず、以下は B の報告内容である。
  - B の結論: 2026-12-26 01:20 の独立照合（203 updater 鍵配備済）について、updater 署名の正規 203 経路・公開 fingerprint・配備 / 利用権限は sam-3 の session 記録からは追跡できない（記録なし）。
  - B が挙げた根拠: sam-3 の session 開始は 12/26 02:31 JST で 01:20 の照合は記録の外。引継ぎ 2 本（`handoff-jai-294.md` / `handoff-bantou-81.md`）に該当の記載なし。`Sentinel_4f441a82` を含む file は sam-3 配下に無い。履歴の「updater鍵」「非輸出」「4f441a82」は 0 件、「bantou-updater」は turn 1-1500 で 0 件。唯一の関連記載は `packages/desktop/scripts/release-preflight.sh`（`$HOME/.tauri/bantou-updater.key` の有無だけを見る。release を流す Mac 側の前提で、203 経路の記載ではない）。
  - B が未確認とした点: 履歴の「updater」58 turn 一致・「配備済」27 turn 一致は先頭ページのみ読了。当時の照合の担当 session は不明。
  - 判断: 203 の既承認署名経路は、この session の調査（最新の状態 10）でも B の共有でも確認できていない。正規 manifest 署名・tag・publish・203 への操作・Mac 正式署名への転換は行っていない。
  - 次に再開する手順: 「最新の状態 10」の手順のまま。check_messages で sam-http の指示を確かめ、203 の配備先 path・署名の入口・公開 fingerprint が示された場合だけ署名へ進む。
- 最新の状態 12（2026-12-29。「最新の状態 9」〜「最新の状態 11」は有効なまま。B からの 2 通目の共有だけを足す。「最新の状態 10」の「未実施・未検証」のうち「203 上に鍵が実在するかの確認」は、B の報告により下記の範囲で置き換える）: B（`jai-203-sam-3`）から agent-messenger で 2 通目の共有を受けた（2026-12-29T04:53:23Z。sam-http の 04:52:47Z の指示により 1 回のみ実施したとのこと）。この session では 203 に接続しておらず、以下は B の報告内容である。
  - B の実測: 対象は `$HOME/.tauri/bantou-updater.key` の一点。実行 user=vagrant、host=proA1706、通常権限。exists=yes / symlink=no / regular file=yes / owner=vagrant / group=vagrant / mode=600 / 実行 user から読み取り可（`test -r`）=yes。実施したのは `stat` と `test -e/-L/-f/-r` のみ。
  - B が未実施・未確認とした点: 内容・鍵値・環境変数の読取、公開 fingerprint、署名実行、探索（find / grep）、昇格、他 user の HOME、本番変更。
  - 判断: 203 に鍵 file が在ることは B の報告で分かったが、その鍵が repository の公開鍵と対になるか（公開 fingerprint）、署名の正規の入口となる script / 手順、配備と利用の承認の記録は、引き続き確認できていない。sam-http から署名へ進む指示も受けていない。正規 manifest 署名・tag・publish・203 への操作・Mac 正式署名への転換は行っていない。
  - 次に再開する手順: (1) check_messages で sam-http の指示を確かめる。(2) 署名へ進む指示が出た場合は、指示された入口と範囲だけで行い、署名後に repository の公開鍵で検証して一致を確かめる（不一致なら公開へ進まない）。対象の実 binary と manifest は mac の `.scratch/bpc-204-compose/out-203` に在り、203 の隔離環境は撤収済み。(3) tag / publish の前に他 host への波及と最小安全案を報告する。(4) develop への merge・Close・latest の差替えは指示があるまで行わない。
- 最新の状態 13（2026-12-29。sam-http の 04:53:42Z の指示「203 の既存鍵で候補 286e0982 の manifest に署名し、固定公開鍵で検証。同時に bare v0.1.128 の配布と 203 限定 stage/適用の波及確認」に対する結果。上の状態の「次に再開する手順」をこの項で置き換える）: 203 での正式署名は未実行（停止）。対象 branch は `release/center-update-204`（worktree `.scratch/bpc-204-compose/wt-rel`）と `candidate/center-update-204-0.1.128`（worktree `.scratch/bpc-204-compose/wt-cand`、HEAD 286e0982）。
  - 停止の理由（203 を読み取りだけで確認）: `tauri` CLI が `~/.cargo/bin/cargo-tauri`、`~/.cargo/bin/tauri`、`~/.bun/bin/tauri`、`~/.local/bin/tauri`、`/usr/local/bin/tauri` のどこにも無い。`cargo` は無い。npm と bun の global にも `@tauri-apps/cli` は無い（`npm`、`npx` は `/usr/bin` に在る）。鍵の password 用の環境変数は未設定。指示の停止条件「password 未確定」に当たるので署名していない。鍵 file は開いていない。CLI の導入、Mac 署名への転換、鍵の読取・転送・変更はしていない。
  - 署名 CLI の入力契約（候補 286e0982 の `docs/ops/update-linux-artifacts.md` 2 章と `packages/center/scripts/sign-manifest.mjs`）: `npm run sign:manifest -- <出力dir> --pubkey <公開鍵file>`。`tauri signer sign` を使う。環境変数は `TAURI_SIGNING_PRIVATE_KEY_PATH` または `TAURI_SIGNING_PRIVATE_KEY`、`TAURI_SIGNING_PRIVATE_KEY_PASSWORD`、`TAURI_BIN`（既定 `tauri`）。`dirty` が true の manifest には署名しない。署名後に `--pubkey` で検証し、失敗なら署名を消して止まる。
  - repository が固定する物: `@tauri-apps/cli` は 2.11.4（`packages/center-app/package.json`、`packages/desktop/package.json`、`bun.lock`）。固定公開鍵は `packages/desktop/src-tauri/tauri.conf.json` の `plugins.updater.pubkey`。
  - password についての既存記録: `docs/history/20261029-0600-desktop-updater/task.md` 17 行は、Mac の `~/.tauri/bantou-updater.key` を「パスワード無し」と記す。`packages/desktop/scripts/release.sh` 191 行と `packages/desktop/CLAUDE.md` 65 行は `TAURI_SIGNING_PRIVATE_KEY_PASSWORD=""` で署名 build する。203 の鍵がこの Mac の鍵と同じ物かは未確認。
  - release 仕様の読み取り結果（実行はしていない）: `docs/ops/update-linux-artifacts.md` 4 章は「release は新しく作らず、既にある正式 release に asset を足す」「asset は 5 件、同じ 1 回の `--arch all` の出力から」「`--clobber` は使わない」と記し、この 4 章の手順は文書上「未実行」。desktop の updater の endpoint は `releases/latest/download/latest.json`、mac の center-app は `releases/latest` の tag と `bantou_<版>_aarch64.dmg` を見る（`docs/design/center-update-button.md` 72・106・111 行、`docs/ops/update-contract.md` 231・233 行）。従って Linux の 5 件だけを載せた v0.1.128 が `releases/latest` になると、mac 側が読む `latest.json` と dmg がその release に無い状態になる。これは文書からの推定で、実測していない。
  - 未実施・未検証: 203 の正式鍵での署名と固定公開鍵での検証。manifest と配布 asset の sha 照合（署名後の分）。v0.1.128 の release 作成・asset の upload・読み戻し。203 限定の stage と apply。Linux 側の取得段が `releases/latest` と tag 指定のどちらを読むかの確認。203 の鍵と Mac の鍵の同一性。
  - 阻害要因: (a) 203 に署名 CLI が無い。(b) 203 の鍵の password の有無が確定していない。どちらも sam-http の判断待ち。
  - 次に再開する手順: (1) check_messages で sam-http の判断を確かめる。(2) 許可が出たら、203 の専用隔離 dir に候補 286e0982 を clean に checkout し、固定版 2.11.4 の CLI をその dir 内だけに入れる（global には入れない）。mac の `.scratch/bpc-204-compose/out-203` の binary 2 本・`manifest.json`・`SHA256SUMS` を戻し、`TAURI_SIGNING_PRIVATE_KEY_PATH=$HOME/.tauri/bantou-updater.key` と指示された password の値で `sign:manifest` を 1 回実行する。固定公開鍵は `tauri.conf.json` の pubkey を base64 から戻した file を使う。(3) `verify-updater.mjs` と `sha256sum -c SHA256SUMS` が共に 0 の時だけ先へ進む。不一致なら止めて報告する。(4) release の作り方（既存 release へ足すか、latest にしない v0.1.128 を作るか）は指示を受けてから行う。既存 latest、他 host、develop への merge、Close は指示があるまで触らない。
- 最新の状態 14（2026-12-29T05:03Z。「最新の状態 13」の「203 での正式署名は未実行（停止）」は古い状態で、この項で置き換える。それ以外の項は有効なまま）: 203 の既存鍵で候補 286e0982 の `manifest.json` に 1 回だけ署名し、固定公開鍵で検証できた。対象 branch は `release/center-update-204`（worktree は mac の `.scratch/bpc-204-compose/wt-rel`）、候補は `candidate/center-update-204-0.1.128`（worktree `wt-cand`、dirty 0）。
  - 実施内容: mac の `.scratch/bpc-204-compose/out-203/manifest.json`（sha256 `66aac027bab3c3ec5e0043b85bf11822724e5bf649997a3d84f0148179ac8375`）を 203（host proA1706、user vagrant）の `~/bpc-204-sign/work` へ送り、送付後の sha 一致を確かめた。`~/bpc-204-sign/cli` の `tauri-cli 2.11.4`（global には入れていない）で `tauri signer sign` を実行した。鍵は `~/.tauri/bantou-updater.key` を `TAURI_SIGNING_PRIVATE_KEY_PATH` で path 指定しただけで、中身の読取・転送はしていない。password は空。試行前に `~/bpc-204-sign/work/ATTEMPTED` を置き、再試行できないようにしてある。
  - 確認できた事実: `sign_rc=0`、stderr 0 行。署名は 400 byte、sha256 の先頭 `89601eb7d367a9b0`（203 と mac で一致）。署名後も manifest の sha は不変。203 の `~/.tauri/bantou-updater.key.pub` と固定公開鍵（`packages/desktop/src-tauri/tauri.conf.json` の `plugins.updater.pubkey`）は sha256 の先頭 `95f1364956f32de9` で一致。
  - 検証結果（mac、`packages/center/scripts/verify-updater.mjs`、固定公開鍵）: 正規の manifest は rc=0（`keyid_match` / `file_signature_ok` / `trusted_comment_ok` すべて true、trusted comment は `timestamp:1798520590 file:manifest.json`）。改ざん manifest（`sign-203/tampered.json`）は `file_signature_ok:false`、rc=1。
  - 証跡（repository の外、mac）: `.scratch/bpc-204-compose/sign-203-prod/`（`manifest.json`、`manifest.json.sig`、`fixed.pub`、`remote.sha`、`result.txt`）。変更ファイルはこの `docs/handoff.md` だけ。
  - 未実施・未検証: v0.1.128 の release への asset 配置と読み戻し、tag、`releases/latest` からの実取得、203 限定の stage と apply、既存 center の更新、develop への merge と Close、203 の `~/bpc-204-sign` の片付け、203 の鍵と Mac の鍵の同一性（公開鍵 file と固定公開鍵の一致、および署名の検証成功までは確認済み）、arm64 の起動、apply 途中 kill の recover。
  - 残作業・阻害要因: 公開へ進むかは sam-http の指示待ち。署名は 1 回限りの指示なので、manifest を作り直す場合は再署名の指示が要る。
  - 次に再開する手順: (1) check_messages で sam-http の指示を確かめる。(2) 公開の指示が出たら、`docs/ops/update-linux-artifacts.md` 4 章に従い、`out-203` の binary 2 本・`manifest.json`・`SHA256SUMS` と `sign-203-prod/manifest.json.sig` の 5 件の sha を照合してから配置する（`--clobber` は使わない）。(3) 指示が無い限り develop merge / Close / tag / 公開 / 203 の片付けは行わない。
- 最新の状態 15（2026-12-29。sam-http の 05:05:17Z の指示「署名済み manifest と正規 5 asset を再ビルド・再署名なしで、非 latest の独立版 v0.1.128 として配布し、公式再取得・署名検証・全 SHA・tag source 一致を確認。203 のみ実切替の既存権限と rollback を確認（稼働中断・権限変更が必要なら実行しない）。release 完了後に 203 専用 CLI・作業 dir を撤収。未達で Close しない」に対する結果。状態 14 の「未実施・未検証」のうち release・tag・203 の片付けの行と「次に再開する手順」をこの項で置き換える）: v0.1.128 の公開と検証は成立。203 への反映は未実施（権限不足で停止）。対象 branch は `release/center-update-204`、候補は `candidate/center-update-204-0.1.128` の `286e0982ae0b8d9ad34f1555b2dc7818358e0c05`。
  - 実施内容（公開）: 公開前に、手元の manifest の sha、署名の sha、`SHA256SUMS` と binary の一致、候補 commit、release と tag `v0.1.128` が未使用であることを確かめた。`gh release create v0.1.128 --target 286e0982… --draft --latest=false` で draft を作り 5 asset を upload し、asset の名前と大きさが手元と一致することを読み戻してから `gh release edit --draft=false --latest=false` で公開した（2026-12-29T05:09:16Z に開始）。再ビルド・再署名はしていない。`--clobber` は使っていない。
  - 確認できた事実（公開）: release は `https://github.com/unagents/bantou/releases/tag/v0.1.128`、draft=false、prerelease=false、asset 5 件（`bantou-center-0.1.128-linux-x64`、`bantou-center-0.1.128-linux-arm64`、`manifest.json`、`manifest.json.sig`、`SHA256SUMS`）。tag `v0.1.128` は commit `286e0982…` を指す。`releases/latest` は `v0.1.127` のまま。候補 commit に対する 05:00Z 以降の Actions の run は 0 件。
  - 検証結果（公開、mac）: 公開 URL から認証なしの curl で 5 asset を再取得し、5 件すべての sha256 が手元の stage と一致。`SHA256SUMS` の照合は binary 2 本とも OK。`manifest.json` の sha256 は `66aac027bab3c3ec5e0043b85bf11822724e5bf649997a3d84f0148179ac8375`、manifest 内の sha は binary 2 本と一致。`packages/center/scripts/verify-updater.mjs` と固定公開鍵（sha256 の先頭 `95f1364956f32de9`）で、再取得した manifest と署名は `file_signature_ok=true`、`trusted_comment_ok=true`、rc=0。
  - 実施内容と結果（203 の撤収）: 203（proA1706 / vagrant）の `~/bpc-204-sign`（`cli` と `work`、19M）を、203 側の `manifest.json` と `manifest.json.sig` の sha が mac の保全分（`sign-203-prod/`）と一致し、公開分の署名とも一致することを確かめてから削除した（05:12:39Z、`rm_rc=0`、`~/bpc-204*` の残りは 0）。`~/.tauri/bantou-updater.key` と `.pub` は残っている。global の `tauri` は無い。削除の前後で `bantou-center.service` は MainPID 2437618、active、NRestarts 0 のまま。
  - 203 への反映（未実施。読み取りだけで停止）: 稼働中の center は user `bantou` の system unit `bantou-center.service` で、配置は `/opt/bantou/center/.local/opt/bantou-center/current/`。`bantou` では ssh できず、`vagrant` は `sudo -n` が通らず（rc=1）、`/opt/bantou/center` を読めない。`packages/center/src/update-fetch.ts` は `releases/latest` を読むので、非 latest で公開した v0.1.128 は既存の自動取得の対象にならない。`packages/center/linux/update-center-linux.sh` の既定の配置（`<bin-dir>/bantou-center` と supervisord）は稼働中の配置と別。切替には権限の変更と center の停止が要るため、指示どおり実行していない。203 の center、`/opt/bantou`、他 host には触れていない。
  - 証跡（repository の外、mac）: `.scratch/bpc-204-compose/publish-128/`（`result.txt`、`local.sha`、`refetch.sha`、`local.sizes`、`remote.sizes`、`notes.md`、`stage/`、`refetch/`）と `sign-203-prod/`。変更ファイルはこの `docs/handoff.md` だけ。
  - 未実施・未検証: 203 の既存 center の v0.1.128 への切替と rollback の実確認、`releases/latest` 経由の実取得（v0.1.128 は latest ではない）、arm64 の起動、apply 途中 kill の recover、develop への merge と Close、203 の鍵と Mac の鍵の同一性。
  - 残作業・阻害要因: 203 の反映には user `bantou` での操作権限（sudo または `bantou` の ssh）と、center の停止を伴う切替の許可、非 latest の版を取得させる入口の決定（手動配置か、latest 化か）が要る。いずれも sam-http の判断待ち。release は公開済みなので、作り直す場合は別の版番号が要る。
  - 次に再開する手順: (1) check_messages で sam-http の指示を確かめる。(2) 203 反映の指示と権限が出たら、公開 URL から 5 asset を取得して sha と署名を検証し、`docs/ops/center-server.md` と `docs/ops/center-linux.md` の手順で、現行 `current` の退避先を確かめてから 203 だけ切り替える。(3) 指示が無い限り develop への merge、Close、latest の変更、他 host への展開はしない。
- 最新の状態 16（2026-12-29T05:17Z。「最新の状態 15」の「203 への反映（未実施）」のうち、受渡物の準備だけをこの項で進めた。切替そのものは引き続き未実施。それ以外の項は有効なまま）: sam-http の指示（検証済み 5 asset の通常手渡しと stage 準備のみ、作業 dir は必要な証跡だけ残す）に従い、203 に受渡 dir を新規に作った。対象 branch は `release/center-update-204`（worktree は mac の `.scratch/bpc-204-compose/wt-rel`）。
  - 実施内容: 公開 URL から再取得して検証済みの 5 asset（`publish-128/refetch/`）に、固定公開鍵 `updater.pub`、`verify/scripts/verify-updater.mjs`、`verify/src/update-signature.ts`（候補 286e0982 の物）を加えた 8 file を、203（proA1706 / vagrant）の `/var/tmp/bantou-center-handoff-0.1.128` へ tar で送った。203 側で既存の `/var/tmp/jai-center-handoff-0102.4/center-linux.sh` を複写し、`HANDOFF.SHA256` を作った。dir は新規作成（既に在れば中止する作りで、既存 dir は上書きしていない）。
  - 確認できた事実: 203 の受渡 dir は file 10 件（8 file + `center-linux.sh` + `HANDOFF.SHA256`）、203M。owner は vagrant、dir と実行 file は 0750、他の file は 0640、ACL は `user:bantou` に dir と実行 file は r-x、他の file は r--、other は権限なし。`center-linux.sh` は既存の物と同一（sha256 `5688c4d77b599e6583fa96bfc16fa59d518859e4cd0fd6043c17a33316e6b030`）で、入口は render / stage / switch / rollback / status。
  - 検証結果: mac の stage と 203 の 8 file の sha256 は、並びを揃えた比較で全件一致（最初の比較は sort の並び順の違いで不一致と出たが、差は `SHA256SUMS` の行位置だけだった）。203 上で `SHA256SUMS` の照合は binary 2 本とも OK。203 の node v22.22.0 で `verify-updater.mjs` は rc=0（`keyid_match` / `file_signature_ok` / `trusted_comment_ok` すべて true）。作業の前後で center は `MainPID=2437618`、`NRestarts=0`、`ActiveState=active` のまま。
  - 証跡（repository の外、mac）: `.scratch/bpc-204-compose/handoff-128/`、`handoff-128.result.txt`、`handoff-128.local.sorted`、`handoff-128.remote.sorted`。変更ファイルはこの `docs/handoff.md` だけ。
  - 未実施・未検証: `center-linux.sh stage` / `switch` / `rollback` の実行、user `bantou` で受渡 dir を実際に読めるかの確認（vagrant は `sudo -n` が通らず、ACL の設定値を読んだだけ）、center の再起動と v0.1.128 での起動、`releases/latest` 経由の実取得、arm64 の起動、develop への merge と Close。
  - 残作業・阻害要因: stage と switch は user `bantou` の権限を持つ者（親または sam 側）が行う。切替は center の停止を伴うので、その許可が要る。develop merge と Close は禁止の指示のまま。
  - 次に再開する手順: (1) check_messages で sam-http の指示を確かめる。(2) 切替の担当者は 203 で `cd /var/tmp/bantou-center-handoff-0.1.128 && sha256sum -c HANDOFF.SHA256` と `node verify/scripts/verify-updater.mjs updater.pub manifest.json manifest.json.sig` を通してから、`center-linux.sh status` で現行を控え、`stage --binary bantou-center-0.1.128-linux-x64 --version 0.1.128 --sha256 a4b209cd4c3201d66697ff2e84b2eb2bced77d10a7b280a90464a0b53736d5a1`、`switch --version 0.1.128` の順に進める（`--prefix` は現行の配置に合わせて確かめる。未検証）。戻すときは `rollback`。(3) 切替が済んだら受渡 dir の扱いを sam-http に確かめる。
- 最新の状態 17（2026-12-29T05:45Z。この項が最新。「最新の状態 15」「16」の「203 への反映・切替は未実施」は古い状態で、切替は下記のとおり別の担当者が実施済み）: 203 の本番 center は v0.1.128 へ切り替わった。切替は BP-C ではなく cap 側が行い、BP-C はこの項の記録だけを行った。対象 branch は `release/center-update-204`（worktree は mac の `.scratch/bpc-204-compose/wt-rel`）。
  - sam-http から受けた報告（2026-12-29T05:42Z の message。BP-C は自分では確かめていない）: 14:38 JST に current の switch が EXIT 0（本人が cap へ直接指示）。14:40:26 JST に center を再起動、rc 0、PID 2950896、active、restart 0。appVersion 0.1.128、SDK 0.10.4。6 cap の設定と会話 ID は 6/6、鍵エラー 0。14:41:29〜40 JST に JAI3 cap の agent-messenger / superbash / minecraft の各実タスクが完了。Server は 0.15.5 のまま。
  - BP-C が読み取りで確かめた事実（05:43Z、vagrant@203）: `bantou-center.service` は MainPID=2950896、ExecMainStartTimestamp=2026-12-29 05:40:26 UTC、NRestarts=0、active。受渡 dir `/var/tmp/bantou-center-handoff-0.1.128` は残っており、`HANDOFF.SHA256` の 9 件はすべて OK。release `v0.1.128` は draft=false、asset 5 本、latest は `v0.1.127` のまま。Issue #204 は OPEN、PR #255 は OPEN の draft（base `release/server-0.15.4`）。
  - 実稼働させた手段の区別: 203 の本番で実際に使われたのは、既存の `center-linux.sh` による手動の stage / switch と systemd の再起動。#204 で実装した Go supervisord 経由の自動更新（二段 recover）は、先の隔離環境での実証にとどまり、本番 203 では動かしていない。両者を同じ「更新できた」として扱わない。
  - 未実施・未検証（#204 の残条件）: `releases/latest` 経由の実取得（v0.1.128 は latest ではない）、本番での自動更新の経路の実行、本番での rollback の実行、arm64 binary の起動、develop への merge、Issue の Close。appVersion・SDK・cap の動作は sam-http の報告であり、BP-C は未確認。
  - 変更ファイル: `docs/handoff.md`（この項の追記のみ）。main / develop は変更していない。既存の release、203 の状態・backup・signer、他の worktree にも触れていない。再ビルドと署名もしていない。
  - 残作業・阻害要因: 受渡 dir は、cap から「受渡 dir は未使用」「既存の rollback script は保全済み」の確認が来るまで残す（sam-http の指示）。撤収は指示を受けてから行う。Issue #204 は未達の条件が残るので OPEN のままにする。
  - 次に再開する手順: (1) check_messages で sam-http の指示を確かめる。(2) 撤収の指示が来たら、203 で `/var/tmp/bantou-center-handoff-0.1.128` だけを対象に、center の PID と NRestarts が変わらないことを前後で確かめて片付ける。(3) 残条件（latest 経由の取得、develop merge、Close）は指示があるまで着手しない。
- 最新の状態 18（2026-12-29T05:46Z。この項が最新。「最新の状態 17」の「受渡 dir は残す」「撤収は指示を受けてから行う」は古い状態で、撤収は下記のとおり実施済み。それ以外の項は有効なまま）: sam-http の撤収指示を受け、203 の受渡 dir `/var/tmp/bantou-center-handoff-0.1.128` を片付けた。対象 branch は `release/center-update-204`（worktree は mac の `.scratch/bpc-204-compose/wt-rel`）。
  - 実施内容: vagrant@203 で、受渡 dir だけを対象に削除した（05:46:00Z）。削除前に使用中の process が無いこと（`precheck=ok in_use=0`）を確かめた。
  - 確認できた事実（mac の `.scratch/bpc-204-compose/record-128/remove.log`）: `rm_rc=0`、`exists_after=no`。center は削除の前後とも MainPID=2950896、NRestarts=0、active で変化なし。`/var/tmp` の他の受渡 dir（`bantou-handoff-0.15.4`、`jai-center-handoff-0102.3`、`jai-center-handoff-0102.4`）は前後で同じ 3 件が残っている。空き容量は 125G から 126G。
  - 証跡: mac の `.scratch/bpc-204-compose/record-128/`（`remove.log`、`REMOVED`、`HANDOFF.SHA256.from203`、`comment.md`、`COMMENTED`）。`COMMENTED` は 05:43:52Z で、`comment.md`（状態 17 の内容の要約）を投稿した時刻の控え。
  - 変更ファイル: `docs/handoff.md`（この項の追記のみ）。main / develop、release `v0.1.128`、203 の center・backup・signer・他の受渡 dir、他の worktree には触れていない。再ビルドと署名もしていない。
  - 未実施・未検証（#204 の残条件。状態 17 から変わらない）: `releases/latest` 経由の実取得（v0.1.128 は latest ではない）、本番での自動更新の経路の実行、本番での rollback の実行、arm64 binary の起動、develop への merge、Issue の Close。
  - 残作業・阻害要因: Issue #204 と PR #255 は、既存の自動更新の条件が未達のため OPEN のまま（sam-http の指示）。mac の `.scratch/bpc-204-compose` は証跡として残している。
  - 次に再開する手順: (1) check_messages で sam-http の指示を確かめる。(2) 残条件は指示があるまで着手しない。着手する場合は、まず `releases/latest` を v0.1.128 へ向けてよいかの判断を sam-http に仰ぐ。(3) develop merge と Close は指示が出るまで行わない。
