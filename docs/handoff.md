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

## Issue #139: Linux Center の常駐起動と指定実機への配備（jai-LC-A、2026-12-23 20:10 UTC 時点。古い状態。最新は下の「2026-12-23 20:20 UTC 時点」の節）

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

## Issue #139: 合流と指定実機への配備・受入（jai-LC-A、2026-12-23 20:20 UTC 時点。PR 作成の前の状態。最新は下の「PR #142」の節。配備と単体の受入は済み、Desktop・Server との接続は未検証）

- 上の節の「未実施」のうち、B の成果の合流・版を埋めた x64 binary・指定実機への配備と単体の受入は実施した。上の節の「阻害要因」は解消した。
- 合流: `feat/center-linux-lock` に `feat/center-linux-dist`（`7a7d858c`）を merge した `53b74acc`（origin へ push 済み）。重なる file は無し。
- 合流後の検証（作業 Mac）: center の typecheck は exit 0。`linux-dist`・`state-lock`・`state-lock-linux` の 3 file は 15 件中 10 pass・5 skip・0 fail（skip の内訳は未確認）。center の test 全体は exit 1（node 側 3626 件中 4 fail で、名前は #136 の基点で落ちていた 4 件と同じ。bun 側は 4 fail・3 errors で、基点でも落ちるかは未確認）。`scripts/test.mjs` は引数を見ず、常に全体を流す。
- binary: `npm run build:linux -- --arch x64`、`bantou-center-0.1.127-linux-x64`、sha256 `4131b2e7aab348d6fb9e664afdc1d67523d9cb451bac2a914669ef4304f0b327`、commit `53b74acc`、dirty=false。置き場は worktree `A` の `packages/center/dist-bin/linux/`（git 管理外）。
- 配備の形（指定実機、Linux x86_64）: sudo を使わず、既存の一般 user の user unit `bantou-center.service`（linger 有効、enabled）。`center-linux.sh` の stage・switch・render を使い、render の出力から `User=`・`Group=` を外し、`WantedBy=default.target` に変えた。置き場は home の下の `.local/opt/bantou-center`（binary）、`.local/state/bantou-center`（state、700。`center.json` は 600）、`.local/share/bantou-center/workspace`、`.config/systemd/user/bantou-center.service`。待ち受けは loopback。接続先・port・token は公開の場に書かない（config は実機の `center.json`、流した script と log は作業 Mac の `.scratch/center-linux/notes/deploy-203.sh`・`out/deploy-203.log`・`out/accept-203.log`）。
- 受入で確認できた事実（実機）: 起動して active/running（log の版は 0.1.127）。token 無しの initialize は 401、token つきは 200、tools/list は 200、`session_list` は 200 で `[]`。同じ state・別 port は終了 73。MainPID に `kill -9` の後は NRestarts=1 で active に戻る。stop は終了 0 で process も listen も残らない。start の後は 401 と 200。既存 Server の unit は前後で MainPID・NRestarts=0 が変わっていない。転送用の一時置き場は削除済み。
- 未実施・未検証: Desktop・Server とこの Center の接続（Center は実機の loopback の broker に登録しているが、作業 Mac の session の broker の peer 一覧には出ていない。broker の指定がこれで正しいかは未確認）。実機での rollback（版が 1 つ）と終了 78。system unit（専用 user、`/opt`・`/var/lib`）での配備。OS の再起動の後の自動起動。CI。PR の作成。
- 記録: #139 の comment（合流と配備・受入）。Sam へ messenger で報告。
- 取り消し方（実機、その user で）: `systemctl --user disable --now bantou-center` → unit file を消して `systemctl --user daemon-reload` → 上の専用 dir を削除。
- 再開の手順:
  1. Sam の返答を読む（broker の指定、user unit のままで良いか、PR を作るか）。
  2. broker の指定を変える時は、実機の `center.json` の `brokerUrl` を直して `systemctl --user restart bantou-center`。既存 Server の MainPID・NRestarts を前後で照合する。
  3. 利用者が初回の本番 session を立ち上げた後、Desktop からの接続を確かめる（cap の自動生成はしない）。
  4. 結果を #139 に記録し、この節を更新する。

## Issue #139: PR #142 の作成と Sam の判断（jai-LC-A、2026-12-23 20:20 UTC 時点。古い状態。最新は「2026-12-23 20:30 UTC 時点」の節。ネットワーク設定の確認待ちで中断）

- 対象 branch・worktree: `feat/center-linux-lock`、作業 Mac の `.scratch/center-linux/A`。
- 実施: PR #142 を作成した（base は PR #138 の head branch `fix/jai-mcp-integration`、作成時の head は `e0257a72`。この追記の commit で head は進む）。#139 に判断と現状の comment を追加した。
- Sam の判断（上の節の「再開の手順 1」への返答）: 配備の形は sudo を使わない一般 user の user unit で確定し、system unit へは移さない。PR は作成可で、main・develop への merge は禁止。broker・待ち受けの設定は利用者の確認中で、変更しない。追加の CI 反復はしない。
- 確認できた事実（PR 作成の後、実機は読み取りだけ）: 既存 Server の unit は MainPID・NRestarts=0 が前回と同じ。Center の unit は active/running・enabled・NRestarts=0。state dir は 700、`center.json` は 600。token 無しの POST は 401。
- 既知 fail の扱い: 上の節の test 結果のまま。この PR では直していない。bun 側の 4 fail・3 errors が基点でも落ちるかは未確認。
- 変更 file（この節の分）: `docs/handoff.md` だけ。
- 未実施・未検証: Desktop・Server とこの Center の接続、実機での rollback と終了 78、OS 再起動の後の自動起動、CI、PR #142 のレビュー。
- 阻害要因: broker・待ち受けの設定が利用者の確認中。
- 再開の手順:
  1. Sam からネットワーク設定の結論を受け取る。変える時は上の節の「再開の手順 2」に従い、既存 Server の MainPID・NRestarts を前後で照合する。
  2. 利用者が初回の本番 session を立ち上げた後、Desktop からの接続を確かめる（cap の自動生成はしない）。
  3. PR #142 のレビューの指摘に対応する。main・develop へは merge しない。
  4. 結果を #139 に記録し、この節を更新する。

## Issue #139: 共通 broker への切り替えと LAN 経由の受入（jai-LC-A、2026-12-23 20:30 UTC 時点。最新。Desktop の実接続と Tailscale 経由は未検証）

- 対象: branch `feat/center-linux-lock`、worktree は作業 Mac の `.scratch/center-linux/A`。code の変更は無い（実機の設定だけ）。
- 実施（指定実機、Center の user unit だけ）: `center.json` の `brokerUrl` を実機の loopback の broker から共通 broker に変えた。user unit の `--bind` を loopback から実機の LAN address に変え、Center の unit だけ再起動した。token・port・state は変えていない。上の節の「待ち受けは loopback」は古い。
- 退避: 変更前の `center.json` と unit file は実機の `~/.local/state/bantou-center-backup-20261223T202543Z`（700、`center.json` は 600）。自動の書き戻しは発動していない。
- 確認できた事実: Center は active/running で待ち受けは LAN address（loopback の同じ port は応答しない）。作業 Mac から LAN 経由で、token 無しは 401、token つきの initialize は 200、tools/list は 200（22 個）、`session_list`・`remote_list` は 200 で `[]`、`center_info` は 200。共通 broker の peer 一覧に Center が出た。Center の `server_list` は 200 で 6 件（指定実機の既存 Server を含む）。既存 Server の unit は前後で MainPID・NRestarts=0 が変わっていない。実機の loopback の broker と共通 broker は別物（id と版が違う）。
- 未実施・未検証: Tailscale 経由の接続（実機の tailscale は daemon が active だが「Logged out」、tailnet に実機の LAN を広告する node も無い。再ログインには認証が要るので変更していない）。Desktop からの実接続、利用者による初回の本番 session、JAI/Claude の実行。実機での版の rollback と終了 78、OS 再起動の後の自動起動、CI。
- 記録: #139 の comment（共通 broker への切り替えと LAN 経由の受入）。流した log は作業 Mac の `.scratch/center-linux/out/rebind-203.log`。接続先・port・token は公開の場に書かない（実機の `center.json`）。
- 取り消し方（実機、その user で）: 退避 dir の 2 file を元の場所へ書き戻し、`systemctl --user daemon-reload` → `systemctl --user restart bantou-center`。配備ごと消す手順は上の節のまま。
- 再開の手順:
  1. Sam の返答を読む（Tailscale の再ログインを誰がするか、Desktop の接続の確かめ方）。
  2. Tailscale を使う時は、実機の再ログインの後に tailnet の address で token 無し 401・token つき 200 を確かめる。`--bind` を変える時は退避してから Center の unit だけ再起動し、既存 Server の MainPID・NRestarts を前後で照合する。
  3. 利用者が初回の本番 session を立ち上げた後、Desktop からの接続を確かめる（cap の自動生成はしない）。
  4. 結果を #139 に記録し、この節を更新する。

## 指定実機の skillhub の有無の確認（jai-LC-A、2026-12-23 20:45 UTC 時点。読み取りのみ。#139 の最新状態は上の「2026-12-23 20:30 UTC 時点」の節のまま）

- 依頼: Sam 経由で、指定実機に skillhub（Go の MCP/REST・WebUI、通常 8080）が既に入っているかの確認。インストール・設定変更・起動はしていない。変更した file は無い（この追記だけ）。
- 確認できた事実: system・user とも skillhub・skillserver の名前の unit・unit file は無い。同名の process は 0 件。8080 の待ち受けは無い。3000 の待ち受けは `openspec-mcp`。PATH に該当の binary は無く、`/opt`・`/srv`・`/usr/local`・home の深さ 3 までに該当名の配備 dir は無い。docker・podman・go は入っていない。`skillvol-agent.service` は別物で待ち受けも無い。
- 痕跡: `~/.claude/projects` に、既存 Server の cap が skillhub という名前の dir で作業した履歴が 56 件ある。その作業 dir 自体は `~/work` と `/opt/bantou-server` の深さ 5 までには残っていない。
- 未確認: それより深い階層、他の user の home、その user で読めない所。
- 記録: Sam へ messenger で回答。残作業は無い（導入の指示が来た時は別の作業として扱う）。

## 指定実機の Skillvol のマウント先の確認（jai-LC-A、2026-12-23 20:55 UTC 時点。読み取りのみ。#139 の最新状態は上の「2026-12-23 20:30 UTC 時点」の節のまま）

- 依頼: Sam 経由で、指定実機の `/opt/bantou/.claude/skills`（Skillvol のマウント先として登録したパス）の読み取り確認。mkdir・mount/unmount・chmod・sudo・設定修正・再起動はしていない。変更した file は無い（この追記だけ）。
- 確認できた事実: パスは存在しない。`/opt` は root:root の 755 で、その下の `/opt/bantou` が No such file or directory（親から無い）。findmnt は対象パスそのものも、それを含むマウントも空。FUSE 系は `fusectl` だけで、`/opt` 配下のマウントは無い。`skillvol-agent.service` は user unit で、接続に使った一般 user で動いており active/running。その log に `EACCES: permission denied, mkdir '/opt/bantou/.claude/skills'` が 5 秒おきに出ている（取得した 100 行中 93 行が該当パス）。既存 Server の unit の User は `bantou`、cwd は `/opt/bantou-server`。
- 未確認: skill dir の名前と SKILL.md の有無（パスが無いので照合できない）。Skillvol 側の登録内容。登録したパスが意図どおりか。
- 記録: Sam へ messenger で回答。残作業は無い（修正の指示が来た時は別の作業として扱う）。

## Issue #139: 指定実機の Tailscale の再ログイン用 URL の受け渡し（jai-LC-A、2026-12-23 21:00 UTC 時点。古い状態。最新は下の「2026-12-23 21:10 UTC 時点」の節。broker と LAN 経由の受入は上の「2026-12-23 20:30 UTC 時点」の節のまま）

- 依頼: Sam 経由で、指定実機の Tailscale を既存の tailnet へ再ログインするための認証 URL を発行して非公開で返す事。認証は本人が行う。auth key・route 広告・ACL・Funnel・他のサービスの変更はしない。
- 実施内容: 実機の tailscale の状態と prefs を読み取った。認証 URL は tailscaled が既に出していたので、`tailscale up` は実行していない。実機での変更は無い。URL は Sam へ messenger で返した（この文書と Issue には書かない）。
- 確認できた事実: tailscaled は active/running、BackendState は NeedsLogin、tailnet の address は無い。prefs は route 広告・tag・exit node・SSH とも無し、OperatorUser も無し。Health に「last login error: register request: unexpected end of JSON input」と、coordination server へ接続できない旨が出ている。既存 Server と Center の unit は前後で MainPID・NRestarts=0 が変わっていない。
- 変更ファイル: この追記だけ。log は作業 Mac の `.scratch/center-linux/out/ts-login-203.log`（URL を含むので公開しない）。
- 未実施・未検証: 本人の認証。その URL で認証が通るか。認証後に Tailscale の address 宛ての接続が通るか（Center は実機の LAN address に bind している）。Desktop からの実接続、利用者による初回の本番 session。
- 再開の手順:
  1. Sam から認証完了の連絡を受けたら、実機で `tailscale status` を読み、address が付いた事を確かめる。
  2. URL が無効だった時は、実機の一般 user で flag なしの `tailscale up` を打って新しい URL を取る。権限で拒否されたら、必要な command（`sudo tailscale up`）だけを Sam へ報告し、実行しない。
  3. 作業 Mac から Tailscale の address 宛てに token 無し 401・token つき 200 を確かめる。通らない時は `--bind` の変更が要るかを Sam に確かめ、変える時は退避してから Center の unit だけ再起動し、既存 Server の MainPID・NRestarts を前後で照合する。
  4. 結果を #139 に記録し、この節を更新する。

## 指定実機の Skillvol のマウント先の再確認・新しい指定先（jai-LC-A、2026-12-23 21:05 UTC 時点。読み取りのみ。上の「Skillvol のマウント先の確認」の節は旧い指定先の結果。#139 の最新状態は「Tailscale の再ログイン用 URL の受け渡し」の節のまま）

- 依頼: Sam 経由で、指定先を `/opt/bantou-server/.claude/skills` に変えた後の読み取り確認。設定変更・sudo・mkdir・マウント操作・再起動はしていない。変更した file は無い（この追記だけ）。
- 確認できた事実: マウントされていない（FUSE 系は `fusectl` だけで、mountinfo に `/opt/` 配下のマウントは無い）。`/opt/bantou-server` は存在し、`bantou:bantou` の 750。接続に使った一般 user は `bantou` group に入っておらず、`.claude` 以下は Permission denied。`skillvol-agent.service`（その一般 user で実行、再起動なし）の log は、20:52:56 UTC までが旧い指定先、20:53:01 UTC からが新しい指定先で、どちらも `EACCES: permission denied, mkdir` が 5 秒おきに出ている。既存 Server と Center の unit は MainPID・NRestarts=0 が変わっていない。
- 旧い指定先との差: 旧は親 dir が存在しない。新は親 dir は在るが、別 user の 750 で agent の実行 user が入れない。
- 未確認: `.claude/skills` が在るか、直下の skill 名と SKILL.md の有無（その一般 user からは見えない）。`bantou` user からの読み取り（sudo が要るので試していない）。Skillvol 側の登録内容。
- 記録: Sam へ messenger で回答。残作業は無い（修正の指示が来た時は別の作業として扱う）。

## Issue #139: 指定実機の Tailscale 経由の到達性の確認（jai-LC-A、2026-12-23 21:10 UTC 時点。古い状態。最新は下の「待ち受けを LAN・Tailscale 両対応へ変更」の節）

- 依頼: Sam 経由で、本人の認証の後の Tailscale の状態、作業 Mac からの Tailscale 経由の到達性、Center の認証つき MCP 接続の確認。route 広告・ACL・権限・サービスの変更はしない。
- 実施内容: 実機と作業 Mac で読み取りと接続の試行だけを行った。実機での変更は無い。変更した file はこの追記だけ。log は作業 Mac の `.scratch/center-linux/out/ts-reach-203.log`（address を含むので公開しない）。
- 確認できた事実: 実機の Tailscale は BackendState が Running で、tailnet の address が付いた。prefs は route 広告・tag・exit node・SSH とも無しのまま。作業 Mac から tailscale ping・ICMP は通り、TCP 22 は open。Center の port は Tailscale の address 宛てで接続できない（token 無し・token つきとも HTTP 000）。実機自身からの Tailscale address 宛ても 000。unit の ExecStart は `--bind` に LAN の address を 1 つ指定していて、Center の MCP の listen はその address だけ。既存 Server と Center の unit は前後で MainPID・NRestarts=0 が変わっていない。
- source の読み取り（grep だけ。`args.ts` の全文は未読）: `--bind` は `http.listen(opts.port, opts.bind)` に渡る。wildcard（`0.0.0.0`・`::`）の扱いは `http.ts` と `center-endpoint.ts` に有る。
- Sam へ出した案（どれも未実行）: (1) unit の `--bind` を `0.0.0.0` に変えて Center の unit だけ restart（推奨。全 interface で待ち受ける事になる。WAN 直結の interface の有無と firewall は未確認）。(2) Tailscale の address に差し替え（LAN が止まる）。(3) 複数 address の待ち受けを code で足す（binary の作り直しと再配備）。(4) Tailscale 側の中継を足す（Tailscale の設定変更、sudo が要る可能性）。
- 未実施・未検証: 待ち受けの変更。Tailscale 経由の 401・200。wildcard bind の実機での動作。Desktop からの実接続、利用者による初回の本番 session。
- 再開の手順:
  1. Sam の返答を読む（どの案にするか。2026-12-23 20:55 UTC の指示では、別のネットワーク変更はまだしない）。
  2. 案 (1) の時: 実機の unit file を退避 → ExecStart の `--bind` を変更 → `systemctl --user daemon-reload` → `systemctl --user restart bantou-center` → 作業 Mac から LAN と Tailscale の両方の address で token 無し 401・token つき 200 を確かめる → 既存 Server の MainPID・NRestarts を前後で照合する。戻す時は退避した unit file を戻して同じ手順で restart。
  3. 結果と Desktop の設定方法を Sam へ返し、#139 に記録して、この節を更新する（address・port・token は公開の場に書かない）。

## Issue #139: 待ち受けを LAN・Tailscale 両対応へ変更（jai-LC-A、変更の実施は 2026-12-23 20:59 UTC。古い状態（待ち受けの変更は有効のまま。最新は下の「初回の鍵配布エラーの原因確認」の節）。両経路の受入は済み、Desktop の実接続と初回の本番 session は未検証）

- 注記: 上の節の見出しの時刻はおおよその値。この節の変更は実機の退避 file の名前の時刻（2026-12-23 20:59 UTC）に行った。
- 依頼: Sam 経由で、利用者が「LAN・Tailscale 両対応を許可」と明示で承認。Center の unit の `--bind` だけを `0.0.0.0` に変え、Center だけ restart し、両経路で受入する。ACL・route 広告・Funnel・外部公開・他のサービスの変更はしない。
- 事前確認（実機、読み取り）: IPv4 の interface は loopback・LAN（private）・Tailscale の 3 つだけで、公開 address は 0 件。Tailscale の serve・funnel の設定は無し。LAN の interface に global の IPv6 address が有る。
- 実施内容: 実機の Center の user unit の ExecStart の `--bind` を 1 行だけ `0.0.0.0` に変更（diff は 1 行の置き換え）。変更前の unit file は同じ dir に `bantou-center.service.bak-bind-20261223T205954Z` の名前で退避。`systemctl --user daemon-reload` と Center の unit だけ restart。repo で変更した file はこの追記だけ。log は作業 Mac の `.scratch/center-linux/out/bind-pre-203.log`・`bind-apply-203.log`・`bind-accept.log`（address を含むので公開しない）。
- 確認できた事実: restart の後、Center は active/running・NRestarts=0 で、MCP の listen は IPv4 の wildcard だけ（IPv6 側の listen は出ていない）。log に broker への再登録が出ている。作業 Mac から LAN 経由と Tailscale 経由の両方で、token 無しの initialize は 401、token つきは 200、tools/list は 200（22 件）、session_list は 200 で 0 件、server_list は 200 で 6 件。既存 Server の unit と、同じ実機の別タスクの user unit（skillvol-agent）は、前後で MainPID・NRestarts=0 が変わっていない。token は実機の `center.json`（600）に有り、出力していない。
- 別件の読み取り（skillvol-agent を Server の user 側へ切り替える依頼の事前調査。変更は無し、未完了）: 実機の一般 user では password 無しの sudo が通らない。Server の home は一般 user から中が読めない。agent の log には Server の home の下の skills の dir の作成で permission denied が続いている。Server の user への既存鍵での SSH は拒否された（publickey,password。2026-12-23 21:01 UTC に結果を回収）。切り替えは未実施。
- Sam への報告（2026-12-23 21:01 UTC ごろ、agent-messenger）: 待ち受けの変更と受入の結果、skillvol-agent の切り替えが未実施であることと阻害要因（sudo 不可、Server の home が読めない、Server の user への SSH 拒否）を送信済み。切り替えの経路（sudo か、Server の user での実行か）は Sam の指示待ち。
- 未実施・未検証: Desktop からの実接続、利用者による初回の本番 session。実機の firewall の設定の読み取り。実機での rollback（版が 1 つ）と終了 78、OS 再起動の後の自動起動、CI。skillvol-agent の切り替え。
- 戻し方（実機、その user で）: 退避した unit file を元の名前へ書き戻す → `systemctl --user daemon-reload` → `systemctl --user restart bantou-center` → 既存 Server の MainPID・NRestarts を前後で照合する。
- 再開の手順:
  1. Sam の返答を読む（Desktop の接続の結果、skillvol-agent の切り替えの進め方）。
  2. 利用者が初回の本番 session を立ち上げた後、Center の session_list と Desktop の表示を確かめる（cap の自動生成はしない）。
  3. skillvol-agent の切り替えは、sudo の経路か Server の user での実行の経路が決まってから。現行の一般 user の unit は止めない。
  4. 結果を #139 に記録し、この節を更新する（address・port・token は公開の場に書かない）。

## Issue #139: Desktop の初回の鍵配布エラーの原因確認（jai-LC-A、2026-12-23 21:08 UTC ごろ。古い状態（原因の記載は有効。修正は下の「keyRanges の設定と LAN からの鍵配布の確認」の節で実施済み）。読み取りのみ）

- 依頼: Sam から、実機の Center に Desktop をつなぐと「keyRanges の範囲外」と出る件の原因確認のみ。設定変更・再起動・範囲の拡張はしない。skillvol-agent は別件で保留。
- 実施内容（すべて読み取り）: source の判定の箇所、実機の config の key 一覧・unit・listen・log、作業 Mac の経路ごとの送信元を照合した。repo で変更した file はこの追記だけ。実機は変更していない。
- 確認できた事実:
  - 実機の `center.json` に `keyRanges` の項目が無い（key は `brokerUrl`・`logDir`・`port`・`token`・`workspace`、mode 600）。
  - 既定は空で、空・無しなら鍵を渡さない（`packages/center/src/config.ts:109`、`daemon.ts:679`）。判定は `http.ts` の `handleKeyIssue` で、接続元の address が範囲に入る時だけ鍵を発行し、範囲外で Authorization 無しは 403。`http.ts`・`client-keys.ts`・`config.ts` は v0.1.127（実機の版）と作業 branch の間で差分なし。
  - 鍵配布の endpoint は `POST /auth/key` で、MCP と同じ HTTP server・同じ port（listen は 1 つ）。
  - 作業 Mac の送信元は LAN 経由と Tailscale 経由で別の address になり、実機の log の接続元と一致する（NAT による書き換えは無い）。
  - 実機の log（待ち受け変更の restart 以降）: `/auth/key` の 403 が LAN 側の接続元から 8 件・Tailscale 側の接続元から 3 件、「鍵を渡さない」が同じ 11 件、「鍵を渡した」は直近 6 時間で 0 件。`/graphql` の 401 が 77 件・43 件。Desktop の要求は実機に届いている（宛先の誤りではない）。
  - `docs/ops/center-linux.md` に `keyRanges` の記載が無い（資料の抜け。未修正）。
- 原因: `keyRanges` が未設定のため、どの接続元にも鍵を渡さない。Desktop の文言の「LAN の IP でつなぎ直す」は範囲が設定済みの前提で、今の実機では LAN でも通らない。
- 修正案（どちらも未実施。Sam へ 2026-12-23 21:08 UTC ごろ agent-messenger で報告済み、選択は指示待ち）:
  - 案 A: `center.json` に `keyRanges` を 1 項目足し（その Mac の LAN の address 1 つ、または LAN の subnet の CIDR）、Center だけ restart する（起動時に読む）。
  - 案 B: 設定変更・再起動なしで、Desktop の設定の bearer 欄に `center.json` の `token` を入れる。`/mcp` では token つき 200 を確認済みだが、Desktop の `/graphql` で token が通る事は未検証。
- Desktop の接続先: 設定で「center を起動する」を OFF にし、「server の center に接続」の IP に実機の address（LAN か Tailscale）を入れ、port は空（既定）。`/mcp` の URL は MCP client 用で、Desktop の欄には入れない。
- 未実施・未検証: 修正の適用、適用の後の鍵の受け取りと Desktop の表示、鍵を受け取った後に Tailscale の address へ替えて入れる事（Desktop の文言の記載のみ）。前の節の未検証の項目もそのまま残る。
- 再開の手順:
  1. Sam の返答を読む（案 A か案 B か）。
  2. 案 A なら: `center.json` を退避 → `keyRanges` を足す → Center だけ restart → log に「鍵を渡した」が出る事と Desktop の表示を確かめ、既存 Server の MainPID・NRestarts を前後で照合する。
  3. 結果を #139 に記録し、この節を更新する（address・port・token は公開の場に書かない）。

## Issue #139: keyRanges の設定と LAN からの鍵配布の確認（jai-LC-A、実施は 2026-12-23 21:12 UTC。最新。設定反映・LAN の鍵配布・他サービス不変は確認済み、Desktop の画面は未確認）

- 依頼: Sam の再開指示（本人が「LAN 全体を許可」を明示承認）。実機の Center の `center.json` に `keyRanges` だけを LAN の subnet の CIDR（/24）1 項目で設定し、Center の user unit だけ restart する。VPN の範囲は足さない。skillvol-agent は保留のまま。
- 実施内容:
  - 変更前の `center.json` を同じ directory に `center.json.bak-keyranges-20261223T211200Z`（mode 600）で退避した。
  - `center.json` に `keyRanges` を 1 項目足した。既存の項目（`brokerUrl`・`logDir`・`port`・`token`・`workspace`）は書き込みの後に同一である事を照合した。mode 600 と ACL も同一。
  - Center の user unit だけ restart した（21:12:00 UTC）。unit の file は変えていない（待ち受けは前の節のまま）。
- 確認できた事実:
  - restart の後、Center は active・NRestarts 0 で、待ち受けは前と同じ。起動 log に error は 0 件。
  - 作業 Mac の LAN から credential 無し・body 無しの `POST /auth/key` が 200（種類 desktop、`cache-control: no-store`）。実機の log に「鍵を渡した」が出た。
  - その鍵で `/graphql` が 200（鍵無しは 401）、`servers` は 6 件で errors 無し。`/mcp` の initialize が 200（鍵無しは 401）で、開いた session は DELETE で閉じた（200）。
  - Tailscale 経由の `POST /auth/key` は 403 のまま（範囲に足していない。鍵は出ない）。
  - 他の unit（host-agent・openspec-mcp・skillvol-agent・superbash・bantou-server）は MainPID・NRestarts が前後で同一。
  - 試験の鍵は 1 本だけ発行し、process の memory 内で使って破棄した（表示・保存・転送なし）。Center に鍵の失効の機能が無いので、実機の `client-keys.json` に hash の記録が 1 件残る。
  - 試験より前の 21:12:22 UTC に、作業 Mac の LAN の接続元へ desktop の鍵が 1 本発行された（`client-keys.json` は計 2 件）。それ以降、その接続元からの `/graphql` の 401 は試験の 1 件だけ（それ以前は約 4 秒ごとに 401）。実 Desktop が自動で鍵を受け取ったと推定するが、Desktop の画面は確認していない。実 Desktop の設定・保存済みの状態はこちらから操作していない。
- 変更ファイル: 実機は `center.json`（1 項目の追加）と退避 file の追加だけ。repo はこの追記だけ。
- 未実施・未検証: Desktop の画面での表示、鍵を受け取った後に Tailscale の address へ替えてつなぐ事、初回の本番 session、firewall 設定の読み取り、OS 再起動後の自動起動、`docs/ops/center-linux.md` への `keyRanges` の記載（資料の抜けのまま）、skillvol-agent の切り替え（保留）。
- 戻し方: 退避 file を `center.json` へ戻し、Center の user unit だけ restart する。発行済みの鍵は `client-keys.json` に残る（失効の機能は無い）。
- 再開の手順:
  1. 本人が LAN 経由で Desktop をつなぎ直した結果を Sam から受け取る。
  2. 表示が直らなければ、実機の log で「鍵を渡した」と `/graphql` の status を接続元ごとに読む。
  3. 結果を #139 に記録し、この節を更新する（address・port・token は公開の場に書かない）。

## Issue #139 追記: Desktop で codex・JAI が選べない原因の調査（jai-LC-A、2026-12-23 21:40 UTC、読み取りのみ。上の節より新しい）

- 対象: branch `feat/center-linux-lock`、worktree `.scratch/center-linux/A`、PR #142。実機は読み取りだけ（install・認証・設定・unit・他サービスは未変更。Center は MainPID・NRestarts が調査の前後で同一）。
- 依頼（Sam 経由の本人報告）: 203 の Desktop で codex も JAI も無いと表示される。
- 確認できた事実（codex）:
  - Center の unit の PATH（`~/.local/bin`・`/usr/local/bin`・`/usr/bin`・`/bin`）にも login shell にも `codex` の実行 file が無い。実機の探索（深さ 6）でも見つからない。`~/.codex` も無い（login 未実施）。
  - Center は codex を「設定の path > PATH > login shell」で探し、無ければ選べないと答える（`packages/agent-bridge/src/plugins/codex/path.ts`）。最小の版は 0.174.0。
  - npm の registry から見える `@openai/codex` は 0.180.0。node 22・npm 10 が在る。npm の global の prefix は一般 user では書けない。`~/.local/bin` は書けて、unit の PATH に入っている。
- 確認できた事実（JAI）:
  - Center の user の置き場 `~/.local/share/bantou/jai-sdk/` が無い。Center の環境に `JAI_SDK_DIR`・`JAI_SDK_HOME`・`XDG_DATA_HOME` は無い。SDK は binary に入らない仕様で、実機の binary の固定の版は 0.2.0。
  - 取得元の設定（env `BANTOU_JAI_SDK_REPO`・`~/.config/bantou/jai-sdk-source`）がどちらも無い。`gh` は在り認証済みだが、SDK の Release を読めるかは未確認。
  - Project の鍵も無い（env `JAI_PROJECT_API_KEY` 無し、`~/.config/jai-tui/project.json` 無し）。SDK を置いても、鍵を置くまで起動は認証の理由で断られる。
- 確認できた事実（Server との差）:
  - Server（npm `bantou` 0.15.2）は別の user・別の HOME で動く。SDK の置き場の決め方と固定の版（0.2.0）は Center と同じだが、置き場は HOME ごとなので Server の user の置き場を Center は見ない。
  - Server の user の home・process の環境は一般 user から読めない（sudo 不可）。Server 側に SDK・鍵が置いてあるかは未確認。
- 原因（二者とも設置の抜け。Center の code・経路の誤りではない）:
  - codex: 実行 file が実機に無い。
  - JAI: Center の user の置き場に SDK が無い。加えて Project の鍵が無い。
- 未確認: Desktop の画面の理由の文（直近 24 時間の Center の log に codex・JAI の行は 0 件で、log からは理由を読めていない。原因は source と実機の状態からの判断）。
- 最短の復旧（未実施。本人の承認の後に、Center の user で行う。sudo・Center の restart・unit の変更は要らない見込み）:
  1. codex: `npm install -g --prefix ~/.local @openai/codex` で `~/.local/bin/codex` を置き、`codex --version` が 0.174.0 以上である事を見る。`codex login --device-auth` は本人が行う。
  2. JAI の SDK: `sdk.mjs` と `sdk.lock.json` の 2 file を実機へ置き、取得元（`owner/name`。管理者から受け取る）を設定して `node sdk.mjs`。または手元の tgz を `--tgz` で渡す。`node sdk.mjs check` で確かめる（`docs/ops/jai-setup.md` の 3 節）。
  3. JAI の鍵: `~/.config/jai-tui/project.json`（mode 600）を本人が置く。
  4. Desktop で agent の一覧を開き直す（一覧の入口で確かめ直すので、restart は不要の見込み。未検証）。
- 変更ファイル: repo はこの追記だけ。実機は無し。
- 残作業・阻害要因: 上の 1〜4 は承認待ち。SDK の取得元の値と Project の鍵は本人・管理者からしか得られない。skillvol-agent の切り替えは別件で保留のまま。`docs/ops/center-linux.md` に codex・JAI の設置手順と `keyRanges` の記載が無い（資料の抜け）。
- 再開の手順: Sam の指示を `check_messages` で読む。承認された項目だけを上の順で行い、項目ごとに `codex --version`・`sdk.mjs check`・Desktop の一覧で確かめ、#139 とこの節を更新する。

## Issue #139 追記: session 追加画面の遅さの切り分け（jai-LC-A、2026-12-23 22:40 UTC 頃、読み取りのみ。上の節より新しい）

- 対象: branch `feat/center-linux-lock`、worktree `.scratch/center-linux/A`、PR #142。実機の設定・unit・data は変えていない。新しい鍵も発行していない。
- 結論: 原因は未特定。Center 側の照会と LAN の往復では遅さを再現できなかった。Desktop 側（画面の中の処理）は未測定。
- 確認できた事実:
  - 追加画面（`packages/ui/components/AddSessionDialog.vue`）が `onMounted` で出す照会は `agents`（`fetchKindModels`・`fetchAgents`）、`namedAgents`（`readAgents`）、`centerInfo`（`sessionPathHints`）。`serverMaxParallel` の呼び出し元は設定画面の `ServerMaxParallelSection.vue` だけ。
  - 実機の loopback で各 3 回測った所要: `agents` 2〜6 ms、`namedAgents` 1〜7 ms、`centerInfo` 1〜28 ms、`servers` 3〜7 ms、`serverMaxParallel` 928〜1006 ms。全て status 200・errors 無し。
  - `agents` の答えは claude が使える、codex・jai が使えない（前の節の調査と同じ）。
  - 作業 Mac から実機への LAN の往復（鍵無しの `/graphql`、401 応答まで）は 5 回とも 2〜3 ms。
  - `agents` の resolver は確かめの答えを最大 6 秒待つ作り（`settleProbesForList`、`PROBE_TIMEOUT_MS` = `CODEX_VERSION_TIMEOUT_MS` + 1000）。ただし実測では待っていない。restart 以降の log に codex・jai・確かめに触れる行は 0 件。
  - server-info の往復は 0.8〜1.8 秒で、応答の無い指示は 0 件。
  - Center の log の接続数は 21:22 UTC に 19 本、21:32 UTC に 26 本（1 つの接続元が 18 → 25）。増えた理由は未調査。
  - 名前つきの agent は 1 件（claude、path 指定無し）。unit は `--service` つきで起動している。
  - 測定の前後で Center の MainPID・NRestarts は同一（active、NRestarts 0）。
- 変更ファイル: repo はこの追記だけ。実機は無し。
- 未実施・未検証: Desktop の画面での所要の計測（どの照会・どの処理で待つか）、Desktop 側の `centerConnection`・`targetKey` の所要、接続数が増える理由、log の 21:29:39 → 21:29:45 UTC の約 6.6 秒の空きの理由。長い test は指示により行っていない。
- 残作業・阻害要因: 遅さの再現条件（どの操作から何秒か）が手元に無い。Desktop の画面はこちらから操作できない。codex・JAI の設置、skillvol-agent の切り替えは前の節のまま承認待ち・保留。
- 再開の手順:
  1. Sam から、遅い操作と体感の秒数、その時刻を受け取る。
  2. その時刻の実機の log で、接続元ごとの `/graphql` の行と接続数を読む。
  3. Desktop の開発者 tool の network 欄で、追加画面を開いた時の各照会の所要を見る（本人か Desktop を操作できる担当）。
  4. 結果を #139 に記録し、この節を更新する（address・port・token は公開の場に書かない）。

## Issue #139 追記: 実機への Codex・JAI SDK の設置（jai-LC-A、2026-12-23 21:41〜21:44 UTC、Sam 経由の本人承認による。上の節より新しい）

- 対象: branch `feat/center-linux-lock`、worktree `.scratch/center-linux/A`、PR #142。実機は Center を動かす利用者の HOME の下だけを変えた。
- 実施内容:
  - Codex: `npm install -g --prefix ~/.local @openai/codex@0.180.0`。出来た物は `~/.local/lib/node_modules/@openai/codex` と `~/.local/bin/codex`（symlink）。
  - JAI SDK 0.2.0: 作業 Mac に残っていた正規の tgz（20,941,401 bytes、SHA-256 が `sdk.lock.json` と一致）と `sdk.mjs`・`sdk.lock.json` を実機の一時 dir へ写し、実機の側で SHA-256 を再照合してから `node sdk.mjs --tgz` を流した。一時 dir は消した。
- 確認できた事実:
  - Center と同じ PATH で `codex --version` は `codex-cli 0.180.0`。Center の log に `codex 実行ファイル: ~/.local/bin/codex (source=PATH version=0.180.0)`。
  - `sdk.mjs` は `jai-sdk: OK（0.2.0 を置いた。zod は registry から。models 23 件）`、`check` は `OK（0.2.0 を置いてある）`。置き場 `~/.local/share/bantou/jai-sdk/0.2.0/`（700）に完了の印が在り、固定の値と一致。addon は linux-x64 と linux-arm64 が在る。Center の log に `JAI の SDK: addon=…/jai-addon.linux-x64.node (source=data version=0.2.0)`。
  - Center の `agents` の答え（設置の後）: claude は使える（model 3 件）、codex は使える（model 13 件、勧め `gpt-5.4`）、jai は使える（model 23 件、勧め `gpt-6.1-sol`）。status 200・errors 無し。
  - 設置の前後で Center の MainPID・NRestarts は同一（active、NRestarts 0）。Center の起こし直しはしていない。unit・Center の設定・data は変えていない。
  - 認証の file: `~/.codex/auth.json` は無い。`~/.config/jai-tui/project.json` は無い。どちらも置いていない（鍵は写していない、新しい鍵も発行していない）。
- 変更ファイル: repo はこの追記だけ。実機は上の 2 か所（Codex の package と symlink、JAI SDK の置き場）。
- 未実施・未検証: codex・jai の session を実際に起こして応答が返る事（認証の file が無いので、起動または最初の応答で失敗する見込みだが確かめていない）。Desktop の追加画面での見え方。追加画面の遅さの原因（前の節のまま未特定）。長い test は指示により行っていない。
- 残作業・阻害要因: Codex の認証と JAI の Project の鍵を実機に置くかは本人の判断待ち。skillvol-agent の切り替えは保留。
- 戻し方: Codex は `npm uninstall -g --prefix ~/.local @openai/codex`。JAI SDK は `rm -rf ~/.local/share/bantou/jai-sdk/0.2.0`。どちらも Center の起こし直しは要らない。
- 再開の手順:
  1. Sam から認証を置く可否と方法を受け取る（鍵の値は引数・log・Issue に出さない）。
  2. 置いた後、codex・jai の session を 1 件ずつ起こし、応答が返る事を見る。
  3. Desktop の追加画面で 3 種が選べる事と、開くまでの所要を見る。
  4. 結果を #139 に記録し、この節を更新する。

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

### 追記: 終了条件「単一入口」に対する残り（2026-12-24 JST。上の追記より新しい。下に更に新しい追記が在る）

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

## #83 管理 UI・採用の rc.2 接続差分（jai-BT-K-UI、2026-12-23 UTC 時点・作業中）

- worktree `wt-bt-k-ui-83`、branch `feat/83-rc2-admin-ui`、親 `feat/kuroco-rc2-integration-91` の 36cb3753 から分岐。この追記の時点で code の変更は無い（未実装）。
- 指示元: Sam（agent-messenger、2026-12-23T23:13:20Z）。write-set は plugin-catalog-*.ts・kuroco-port.ts・official-plugin-declarations.ts・graphql・center-client・UI・web+desktop e2e。daemon.ts、#84 の catalog-sync/remotes/server-link/protocol/server catalog-*、#126/#135 の起動部、配布資産は触らない。
- 項 1（差分棚卸し）で確認できた事実:
  - PR 95・97・99・100 は develop に merge 済みで、対象 file は worktree に在る（再実装しない）。
  - 入っている `@kuroco/contract`・`@kuroco/runtime` はどちらも 0.1.0-rc.2。
  - Center の `kuroco-port.ts` は準備側の口（`inspectSource`・`preparePlugin`・`listModels`）だけを使う。`loadAgent`・`createAgent` を Center の src から呼ぶ所は grep で見つからなかった。
  - rc.2 の利用側（`@kuroco/runtime` の `sdk.d.ts`）: `AgentInfo = { models: readonly { key, value }[]; defaultModel: ModelKey }`。`kuroco.agents` は管理用 manifest を毎回読む照会（import はしない）。`createAgent(name, options)` は key ごとの生成関数を返す。
  - rc.2 の contract `asset.d.ts`: `AssetModel { key, value }`。「key は表示名を兼ねる参照キーで一意。value は実モデル名で重複してよい」。
  - Center の GraphQL `AgentPluginEntry.models`（JSON）・center-client・UI（`agent-plugin-util.ts` の `AgentPluginModels`・`modelsLabel`）・e2e の mock は `{ id, displayName, default? }` の形のまま。ここが model key 対応の差分。
- 未実施: 差分の実装、試験、PR、親 BT-K-A と Sam への報告。
- 再開手順: `kuroco-port.ts` に SDK の `AgentInfo` を受ける変換を置き、GraphQL・center-client・UI の model を key・value・既定に対応させ、center と ui の試験を足して `bun test` で確かめる。

### #83 の最新状態（2026-12-23T23:27Z 時点。上の「code の変更は無い」は古い状態）

- 実施内容: 利用側（Kuroco SDK）の台帳照会を、登録（loadAgent）・起動（createAgent）から分けた読むだけの口として足した。
  - `packages/center/src/kuroco-port.ts`: `createKurocoAgentLedger(sdk)`。`sdk.agents` だけを読み、SDK の `AgentInfo`（`models: { key, value }[]`・`defaultModel`）を形を変えずに返す。無い名前は null。
  - `packages/center/src/plugin-catalog-admin.ts`: 任意の `agentModels(pluginId)` を受け、一覧の各行に `agentModels` を出す。照会の失敗はその行だけ null にして log に出し、一覧は止めない。
  - GraphQL `AgentPluginEntry.agentModels: JSON`、center-client と ui の型・取得欄、ui の `modelsLabel`（台帳に在れば key を表示名に、value が違えば併記、`defaultModel` の key に既定の印）。既存の `models`（準備側の `id`・`displayName`・`default`）は残した。
- 変更 file: `packages/center/src/kuroco-port.ts`・`plugin-catalog-admin.ts`・`graphql/schema-types.ts`、`packages/center/test/plugin-catalog-admin.test.ts`、`packages/center-client/src/agent-plugins.ts`、`packages/ui/api/agent-plugin-docs.ts`・`agent-plugin-util.ts`、`packages/ui/components/AgentPluginsSection.vue`、`packages/ui/test/agent-plugins.test.ts`、`docs/handoff.md`。
- 検証の結果:
  - center `plugin-catalog-admin`・`-distribution`・`-update` の試験: 53 件 pass・fail 0（#83 の台帳照会の試験 3 件を含む）。
  - center `plugin-catalog-real-kuroco`・`-store`・`-bootstrap` の試験: 22 件 pass・fail 0。
  - center・center-client の typecheck: 終了コード 0。
  - ui `bun test test`: 704 pass・2 fail。失敗は `operations > each calls the api and takes the answer` と `per-server sync status (#84) > loads next to the catalog; ...`。変更を stash で退避した状態でも同じ 2 件が落ちた（原因は未調査）。
- 未実施・未検証:
  - `daemon.ts` で `createPluginCatalogAdmin` に `agentModels` を渡す結線（親だけが触る file）。結線するまで `agentModels` は常に null。
  - pluginId から SDK のエージェント名への対応（渡す側が決める。未決定）。
  - 登録時の `loadAgent` の実接続（#82）。Center の src から `loadAgent`・`createAgent` を呼ぶ所は今も無い。
  - desktop・web の e2e、center の試験全体（`bun run test`）、e2e の mock への `agentModels` の追加。
  - Issue #83 の項 3 の fixture のうち、再起動・同一版での設定 rev 変更・取得失敗での既存採用維持は、この差分では新しい試験を足していない（既存の試験の pass だけを確認）。
- 再開手順: 親が `daemon.ts` で `createKurocoAgentLedger(configure 済みの kuroco)` を名前の対応つきで `agentModels` に渡す。その後 `packages/desktop/e2e/mock/bantou.ts`・`packages/web/e2e/stack.ts` の行に `agentModels` を足して e2e を流す。ui の既存の失敗 2 件は別件として原因を調べる。

### #83 の追記（2026-12-23T23:28Z 時点。親 branch が進んだ件）

- 確認できた事実: 親 `feat/kuroco-rc2-integration-91` の remote の先頭は 36cb3753 から bb07e6dd へ早送りで進んでいた（4 commit: 9ab607c7・805b9abb・c4ac2cfe・bb07e6dd）。進んだ分の file は `packages/agent-bridge/src/kuroco/sdk.ts`・`packages/center/src/daemon.ts`・`packages/center/src/kuroco-sdk.ts`・`packages/server/server/utils/bantou/daemon.ts` とその試験・文書で、#83 の変更 file との重なりは無い（`comm -12` で 0 件）。
- この branch の base は 36cb3753 のまま（rebase していない）。bb07e6dd の上での試験は未実施。
- 親の bb07e6dd は Center の起動時に kuroco SDK を設定する（commit の題による。中身は未読）。`agentModels` の結線はこの設定の後に置く想定だが、未確認。

### #83 の追記（2026-12-23T23:29Z 時点。PR を出した後の状態）

- PR: https://github.com/unagents/bantou/pull/156 （`feat/83-rc2-admin-ui` → `feat/kuroco-rc2-integration-91`、OPEN、作成直後の確認で MERGEABLE）。code の commit は b7f33b27（base 36cb3753）。この追記は docs だけの後続 commit。
- 未実施のまま: PR の review・merge、bb07e6dd の上での試験、上の「未実施・未検証」の各項目。
- 再開手順: PR #156 の review の結果を見る。親が merge した後に `daemon.ts` の結線と e2e の mock への `agentModels` の追加を進める。
### 追記: #126 残条件の独立修正（env の採用順・codex の許可と参照フォルダの特性試験）（2026-12-24 JST。上の追記より新しい。下に更に新しい追記が在る）

- 対象 branch・worktree: `refactor/cap-launch-options-126-resolver`、`wt-bt-k-opt-126r`（担当 jai-BT-K-OPT）。親固定は `feat/kuroco-rc2-integration-91` e12ff870（PR #152 合流済）。draft PR #154（https://github.com/unagents/bantou/pull/154 、base は `feat/kuroco-rc2-integration-91`）。この追記の前の HEAD は 87876976。上の 3 つの追記（`refactor/cap-launch-options-126-opt`・PR #152）は古い状態の記録。
- 依頼（Sam、2026-12-23T22:59Z）: #126 の残条件の独立修正。write set は `packages/center/src/agents/**`、`center/src/conversation/*launch*`、`agent-bridge/src/plugins/codex/**` と対応する試験だけ。
- 実施内容:
  - env の採用順と、codex の許可・参照フォルダの運び方を、旧基点 0224821b からの差分と今のコードで照らした（読み取り）。
  - 現状の挙動を固定する特性試験を 5 件足した（`packages/center/test/launch-options-env-precedence.test.ts`。commit 14557fef・87876976）。src は変えていない。
  - branch を origin へ新規に push し、draft PR #154 を作った。merge はしていない。
- 確認できた事実（試験の実行結果）:
  - codex: center の env < configEnv < home.env < secretEnv。
  - jai: center の env < configEnv < secretEnv。home.env は plan.env に載らない。
  - claude: center の env < configEnv < secretEnv。
  - codex: MCP の定義から center が起こした変数（`BANTOU_CODEX_SECRET_<n>`）は、同じ名前の secretEnv より後に載る（`tui/launch.ts` の `{ ...baseEnv, ...home.env, ...secretEnv, ...mcpEnv }`）。
  - codex の TUI の argv は `--add-dir <dir>` と固定の `-s workspace-write -a on-request`。`plan.options` の key は `kind`・`config` だけ（model 無しの時）。
- 確認できた事実（コードの読み取り）:
  - codex の会話の道は、許可を `ConversationCreateInput.permissionMode` → `codexPermissionOf`（`agent-bridge/src/plugins/codex/interactive.ts` 126 行目）、参照フォルダを `addDirs()` → `writableRoots`（`center/src/agents/codex/conversation.ts` 33・75 行目）で運ぶ。供給元は `sessions.ts` 743・746 行目（write set の外）。
  - 旧基点 0224821b からの codex の差は、`codexAppServerFromArgs`（argv の読み直し）が `CodexLaunchOptions` + `codexAppServerOf` に替わった事。
  - `setModel` は `sessions.ts` 2705 行目、`setAgentOption` は 2822 行目。`AgentOptionSpec[]` を持つ agent は jai だけで鍵は `model` の 1 つ、その `model` を `setAgentOption` は断る。現行コードに `setAgentOption` が成功する経路は見つからなかった。
- 判断:
  - codex の許可・参照フォルダを共通型（`AgentLaunchOptions`）へ載せる src の修正は入れなかった。供給元の `sessions.ts`・`remote-control.ts` が write set の外で、会話の道は既存の試験（`conversation-codex-supervisor.test.ts` 236・263 行目、`agent-bridge/test/plugins/codex/interactive.test.ts` 483 行目）が固定している。要否は親 BT-K-A・Sam の判断に委ねる。
  - env の順は部品ごとに違う（home.env を載せるのは codex だけ）が、揃えていない（挙動維持）。
- 変更 file: `packages/center/test/launch-options-env-precedence.test.ts`（新規、96 行）、`docs/handoff.md`（この追記）。
- 検証の結果（macOS、`wt-bt-k-opt-126r`。log は `.scratch/bt-k-opt/logs/`、git の対象外）:
  - `test/launch-options-env-precedence.test.ts`: tests 5・pass 5・fail 0・skipped 0（87876976 の中身）。
  - center の `bun run typecheck`: 終了コード 0。
  - agent-bridge の `test/plugins/codex` の試験: tests 192・pass 192・fail 0。
  - center の関係する試験 9 file（env-precedence・parity・single-entry・conversation-codex-supervisor・agents-codex-launch・session-agent-option・session-model-restart・session-model-launch・session-model-single-gate）: tests 109・pass 97・fail 0・skipped 12。5 件目の試験を足す前（14557fef）の実行。
- 未実施・未検証:
  - 「最終値の採用を一箇所にする」src の変更（入口は `remote-control.ts` の `conversationLaunch` → `adapter.buildLaunch` のまま）。
  - 設定の再起動・`setModel` の起こし直しの新しい試験（既存の `session-model-*.test.ts` を流しただけ。端末の道の skip は既存）。`setAgentOption` が成功する時の試験（対象の経路が無い）。
  - 親 #135 が置換する経路との重なりの確認（#135 の差分は読んでいない）。
  - center・agent-bridge の全件試験、agent-bridge の型検査、実 CLI・実 API、desktop の E2E、Linux、PR #154 の CI の結果の確認、この追記の commit の後の試験の流し直し（docs だけの変更）。
- 残作業: 親 BT-K-A による PR #154 の合流・後始末（`docs/handoff.md` の衝突は両方の塊を残す）。共通型へ載せる修正・一箇所化の要否の判断。
- 再開の手順:
  1. `gh pr view 154 -R unagents/bantou --json state,isDraft,headRefOid,statusCheckRollup` で PR の状態と CI を確かめる。
  2. `cd wt-bt-k-opt-126r && git status --short && git log --oneline -4` で local と remote の head が同じか確かめる。
  3. 試験を流す: `cd packages/center && node ../../scripts/test-guard/run.mjs node --import tsx --test --test-timeout=60000 test/launch-options-env-precedence.test.ts`（先に `bun install --frozen-lockfile` と `packages/protocol` の `bun run build`）。
  4. 共通型へ載せるなら、`agent-bridge/src/plugins/codex/launch.ts` の `CodexLaunchOptions` と `center/src/agents/codex/conversation.ts` を変える前に、上の 5 件目の試験（option の key）を新しい形へ書き換える。供給元 `sessions.ts` の変更は write set の持ち主と調整する。

### 追記: #126 codex の許可・参照フォルダを型付きの option へ載せた（2026-12-24 JST。上の追記より新しい。下に更に新しい追記が在る）

- 対象 branch・worktree: `refactor/cap-launch-options-126-resolver`、`wt-bt-k-opt-126r`（担当 jai-BT-K-OPT）。draft PR #154（base は `feat/kuroco-rc2-integration-91`）。この追記の前の HEAD は 877f7853。src と試験の commit は 81ced3eb。
- 依頼（Sam、2026-12-23T23:09Z）: `sessions.ts`・`remote-control.ts` の起動オプション採用と共通型の供給箇所に限って write set を追加で承認。既存挙動を維持した単一の型付き resolve 入口を実際の起動経路に通し、Codex の permission・addDirs も確定型へ。最小差分で PR #154 に載せる。
- 実施内容:
  - `CodexLaunchOptions`（`agent-bridge/src/plugins/codex/launch.ts`）に `permissionMode?`・`addDirs?` を足した。
  - `tui/launch.ts` の `TuiLaunchInput` に `permissionMode?` を足し、`buildCodexArgs` が返す option に `permissionMode`（在る時）と `addDirs`（常に。無ければ空の配列）を載せた。TUI の argv（固定の `-s workspace-write -a on-request` と `--add-dir`）は変えていない。
  - `center/src/agents/codex/conversation.ts` は、型付きの option に値が在ればそれを使い、無ければ今までどおり `i.permissionMode`・`i.addDirs()` を使う。
  - 試験: `launch-options-env-precedence.test.ts` の 5 件目を「option に許可と参照フォルダが載る」へ書き換えた。`conversation-codex-supervisor.test.ts` に 2 件足した（option に在る時はそれを使う・無い時は呼び手の値）。
- 確認できた事実（コードの読み取り）:
  - center の `buildCodexLaunch` は `LaunchInput` をそのまま bridge へ渡すので、`permissionMode` は option まで届く。
  - `e.project` は `toProject(rec)` で作られ、`permissionMode` は `rec.permissionMode` の写し。参照フォルダは起動の組み立て・会話の道とも `composeAddDirs(common, rec.settings)` が元。
  - option の `addDirs`・`permissionMode` を読む src は `center/src/agents/codex/conversation.ts` の 35・36 行目だけ。
- 検証の結果（macOS、`wt-bt-k-opt-126r`、commit 前の同じ中身の作業 tree。log は `.scratch/bt-k-opt/logs/` の r5・r6、git の対象外）:
  - center・agent-bridge の `bun run typecheck`: どちらも終了コード 0。
  - agent-bridge の `test/plugins/codex` 全体: tests 192・pass 192・fail 0・skipped 0。
  - center の関係する 11 file（env-precedence・parity・single-entry・conversation-codex-supervisor・conversation-codex-sessions-x4・agents-codex-launch・agent-conversation・session-agent-option・session-model-restart・session-model-launch・session-model-single-gate）: tests 183・pass 171・fail 0・skipped 12。
- 未実施・未検証（完了ではない）:
  - `sessions.ts`・`remote-control.ts` は変えていない（追加で承認された write set は未使用）。入口は `conversationLaunch` → `adapter.buildLaunch` のままで、名前つきの関数 1 つへ寄せる変更はしていない。`sessions.ts` は今も `permissionMode: rec.permissionMode` と `addDirs` を `ConversationCreateInput` に渡す（option が無い時の予備として残した）。
  - 実際の起動経路で、option の値と呼び手の値（`rec.permissionMode`・`i.addDirs()`）がどの時点でも同じになるかは、読み取りで見ただけで、端から端までの試験は無い。`setAddDirs` と会話の作成の時点がずれた時の差は未確認。
  - 設定の再起動・`setModel`・`setAgentOption` の新しい試験、親 #135 が置換する経路との重なりの確認、center・agent-bridge の全件試験、実 CLI・実 API、desktop の E2E、Linux、PR #154 の CI の結果の確認。
- 残作業: 親 BT-K-A による PR #154 の合流・後始末。`conversationLaunch` を名前つきの入口へ寄せる差分の要否の判断（Sam・親）。
- 再開の手順:
  1. `gh pr view 154 -R unagents/bantou --json state,isDraft,headRefOid,statusCheckRollup` で PR と CI を確かめる。
  2. `cd wt-bt-k-opt-126r && git status --short && git log --oneline -4`。
  3. 入口を寄せるなら `remote-control.ts` の `conversationLaunch`（710 行目〜）と `sessions.ts` 736〜750 行目を読み、上の 11 file の試験を先に流してから変える。予備の道（`i.permissionMode`・`i.addDirs()`）を消すなら、起動の組み立てを通らない試験の `setup` を先に直す。

### 追記: #126 単一入口の試験の追加と、参照フォルダの供給元の読み取り（2026-12-24 JST。上の追記より新しい。下に更に新しい追記が在る）

- 対象 branch・worktree: `refactor/cap-launch-options-126-resolver`、`wt-bt-k-opt-126r`（担当 jai-BT-K-OPT）。draft PR #154。この追記の前の HEAD は c73beb1e。試験の commit は f5a6ba31。src は変えていない。
- 実施内容: `packages/center/test/launch-options-single-entry.test.ts` に 1 件足した。実物の `createRemoteControlSupervisor` で `conversationLaunch` を 2 回呼び、間に `setAddDirs` を挟んで、結果の option の `addDirs` が写した今の値に、`permissionMode` が project の値になる事を確かめる。
- 確認できた事実（コードの読み取り。試験ではない）:
  - `e.addDirs` を書くのは `remote-control.ts` の `setAddDirs`（839 行目）と `add` だけ。`setAddDirs` の呼び手は `sessions.ts` の 2339・2403 行目の 2 か所で、どちらも `rec.settings`・`common` を書いた直後に `composeAddDirs` の値を渡す。保存に失敗した時は `setAddDirs` の前で throw する。
  - `rec.settings` を書く残りの 3 か所（`sessions.ts` 1147・1663・1700 行目）が書き換えるのは `mcpServers`・`memory`。
  - `supervisor.add(` の呼び手は grep で 8 か所（1901・2090・2283・2522・2584・3231・3286・3318 行目）で、どれも `addOpts(rec)` を渡す。`addOpts` は `instrOpt` 経由で `composeAddDirs` の値を載せる。
  - `conversationFactoryFor(` の呼び手は `sessions.ts` 732 行目の 1 か所。一時チャット（`temp/temp-chats.ts` 277 行目）は自前で `permissionPolicy` を組む。
- 検証の結果（macOS、commit 前の同じ中身の作業 tree。log は `.scratch/bt-k-opt/logs/` の r7、git の対象外）:
  - center の `bun run typecheck`: 終了コード 0。
  - center の 8 file（single-entry・env-precedence・parity・conversation-codex-supervisor・conversation-codex-sessions-x4・conversation-codex-launch-args・agents-codex-launch・agent-conversation）: tests 148・pass 148・fail 0・skipped 0。
- 未実施・未検証（完了ではない）:
  - `sessions.ts`・`remote-control.ts` は変えていない（Sam が 2026-12-23T23:09Z に追加で承認した write set は未使用）。入口は `conversationLaunch` → `adapter.buildLaunch` のままで、名前つきの関数 1 つへ寄せる変更はしていない。`sessions.ts` は今も `permissionMode: rec.permissionMode` と `addDirs` を `ConversationCreateInput` に渡す（option が無い時の予備）。
  - `rec.settings`・`common` と `e.addDirs` がずれない事は上の読み取りだけで、session manager と実物の supervisor を両方通した試験は無い。`rec.permissionMode` を作成の後に書き換える道が無い事も grep の範囲でしか見ていない。
  - 設定の再起動・`setModel`・`setAgentOption` の新しい試験、親 #135 が置換する経路との重なりの確認、center・agent-bridge の全件試験、実 CLI・実 API、desktop の E2E、Linux、PR #154 の CI の結果の確認。
- 残作業: `conversationLaunch` を名前つきの入口へ寄せる差分の要否の判断（Sam・親 BT-K-A）。親による PR #154 の合流・後始末。
- 再開の手順:
  1. `gh pr view 154 -R unagents/bantou --json state,isDraft,headRefOid,statusCheckRollup` で PR と CI を確かめる。
  2. `cd wt-bt-k-opt-126r && git status --short && git log --oneline -5`。
  3. 入口を寄せるなら `remote-control.ts` の `conversationLaunch`（710 行目〜）と `sessions.ts` 732〜756 行目を読み、上の 8 file の試験を先に流してから変える。

### 追記: #126 起動の値の解決を resolveCapLaunchOptions へ寄せた（2026-12-24 JST。上の追記より新しい。この節が最新）

- 対象 branch・worktree: `refactor/cap-launch-options-126-resolver`、`wt-bt-k-opt-126r`（担当 jai-BT-K-OPT）。draft PR #154。この追記の前の HEAD は 1a02e7db。src・試験の commit は 0febc9cf。Sam（sam-http）の 2026-12-23T23:21Z の指示（同じ PR #154 に残差分を入れる。別の並行 resolver や管理 class は作らない）による。
- 実施内容:
  - `packages/center/src/remote-control.ts`: `conversationLaunch` の本体を `resolveCapLaunchOptions` に改名した（710 行目付近）。supervisor の口の名前は `conversationLaunch` のままで、これを指す。許可の方式（`e.project.permissionMode`）と参照フォルダ（`e.addDirs` の写し）を 1 回読み、`adapter.buildLaunch` の入力と結果（`permissionMode`・`addDirs`）の両方に使う。口の型では 2 つとも省略可能（試験の偽の supervisor の互換）。
  - `packages/center/src/sessions.ts`: 会話を作る所で `spec?.permissionMode ?? rec.permissionMode`・`spec?.addDirs ?? composeAddDirs(common, rec.settings)` を 1 回だけ採り、起動前の関門の `addDirs`、`ConversationCreateInput` の `permissionMode`・`addDirs()` に使う。spec が無い道は今までどおり記録の値。
  - 試験: `test/fixtures/fake-codex-conversation.mjs` の記録に `policy`（approvalPolicy・sandbox・writableRoots）を足した。`test/conversation-codex-launch-args.test.ts` に 1 件足した（実物の session manager → supervisor → 偽の codex app-server）。
- 変更 file: 上の 4 file と `docs/handoff.md`。agent-bridge はこの追記では変えていない。一時チャット（`packages/center/src/temp/`）は変えていない。
- 検証の結果（macOS、commit 前の同じ中身の作業 tree。log は `.scratch/bt-k-opt/logs/` の r6〜r8、git の対象外）:
  - center の `bun run typecheck`: 終了コード 0。agent-bridge の `bun run typecheck`: 終了コード 0。
  - 足した試験: 新規は `thread/start` で approvalPolicy `untrusted`・sandbox `workspace-write`・writableRoots が作成時の参照フォルダ。`updateSettings` で参照フォルダを差し替え → `stop` → `restartSession` の後は `thread/resume`（同じ thread id）で approvalPolicy `untrusted`・writableRoots が差し替え後の値。通過。
  - center の 9 file（conversation-codex-launch-args・single-entry・env-precedence・parity・conversation-codex-supervisor・conversation-codex-sessions-x4・agents-codex-launch・agent-conversation・conversation-launch-gate）: tests 157・pass 157・fail 0・skipped 0。
  - center の 39 file（`conversationLaunch`・一時チャット・`conversationView: true` に触れる試験）: tests 818・pass 797・fail 3・skipped 18。落ちた 3 件は `session-model-reject.test.ts` の「一時チャットのモデル」2 件（断りの文「center の state dir が分からない」）と `temp-sandbox.test.ts` の「macOS: 外への書き込みは全部止まる」1 件（`chmod 600 a.txt`）。この 2 file は差分を stash した HEAD 1a02e7db でも同じ 3 件が落ちた（どちらも tests 21・pass 18・fail 3）。原因は調べていない。
- 未実施・未検証（完了ではない）:
  - 上の 3 件の失敗の原因の調査と修正（この PR の差分の有無で結果は変わらなかった、という事だけを確かめた）。
  - 許可の方式を作成の後に変える道の試験（足した試験は参照フォルダの差し替えだけ）。再開時の sandbox の値の assert。claude・jai の会話の道で、解決済みの値が使われる事の端から端までの試験。一時チャットの互換は既存の試験だけで、新しい試験は無い。
  - `setModel`・`setAgentOption` の新しい試験、親 #135 が置換する経路との重なりの確認、center・agent-bridge の全件試験、実 CLI・実 API、desktop の E2E、Linux、PR #154 の CI の結果の確認。
  - 予備の道（spec が無い時の記録の値、option が無い時の `i.permissionMode`・`i.addDirs()`）は残している。
- 残作業: 親 BT-K-A（#135）による PR #154 の合流・後始末。上の 3 件の失敗の扱いの判断（Sam・親）。
- 再開の手順:
  1. `gh pr view 154 -R unagents/bantou --json state,isDraft,headRefOid,statusCheckRollup` で PR と CI を確かめる。
  2. `cd wt-bt-k-opt-126r && git status --short && git log --oneline -5`。
  3. 3 件の失敗を調べるなら `cd packages/center && node ../../scripts/test-guard/run.mjs node --import tsx --test test/session-model-reject.test.ts test/temp-sandbox.test.ts` を流し、`src/temp/temp-chats.ts` 209・380 行目の `d.stateDir` の供給元から読む。

## Issue #135: Center の会話の実行を Kuroco rc.2 の Model へ繋ぐ接合（jai-BT-K-A、2026-12-24 JST。この節が #135 の最新。本番の経路は未配線）

- 対象 branch・worktree: `feat/center-kuroco-rc2-exec-135`、`wt-bt-k-exec-135`。基点は 6c955610（#82 の配置）。src・試験の commit は d956dfee（origin へ push 済み）。PR 先は `feat/kuroco-rc2-integration-91`。
- 実施内容:
  - 新規 `packages/center/src/agents/kuroco-conversation.ts`: `kurocoAgent({agent, modelKey?, sdk?})(approval) → AgentInstance`。agent-bridge の `createKurocoModel` で Model を 1 つ作り、`RunRequest` を Kuroco の `Options`（cwd・env・許可の方式・resume・sessionId・MCP・追加の指示・canUseTool）へ写し、Kuroco の Message を `RuntimeEvent` へ写す（result → turn_end、最初の sessionId → provider_session、終わりに run_end を 1 回）。`user_message` は流さない（center が 1 つだけ作る）。`setModel`・`setPermissionMode` は unsupported_operation。
  - `packages/center/src/agents/descriptor.ts`: `ConversationOverrides.kuroco?`（採用した agent 名・model の key）を足した。
  - `packages/center/src/agents/claude/conversation.ts`・`codex/conversation.ts`: `overrides.kuroco` が在る時だけ、registry の `create` を `kurocoAgent` に差し替える。request の組み立て（#126 の型付き option → RunRequest）は元の 1 か所のまま。
  - 新規 `packages/center/test/conversation-kuroco.test.ts`（16 件）: 偽の rc.2 SDK（`agents`・`createAgent`）で、起動・再開・abort・result・権限・失敗・close・signal・渡していない設定の notice を確かめる。
- 変更 file: 上の 5 file と `docs/handoff.md`。#126 の resolver（`resolveCapLaunchOptions`）・`daemon.ts`・`kuroco-sdk.ts`・agent-bridge の `kuroco/connect.ts`・`packages/server` は変えていない。
- 独立レビュー（claude-sonnet-5-5、読むだけ。記録は worktree の外の `.scratch/bt-k-exec/review-1.md`、git の対象外）: must-fix 無し、should-fix 10 件。入れた物は S1（close で turn を止める）・S2（abort・close で積んだ発言を捨てる）・S3（abort 済みの signal、listener の解除）・S4（close の後の send は断る、添付は notice）・S5（turn_starting・run_closed）・S6（turn の始まりで status running）・S7（newSessionId → sessionId、渡していない設定は notice `kuroco_options_not_passed`）・S10 のうち approval の throw を deny にする所。
- 検証の結果（macOS、commit d956dfee と同じ中身の作業 tree）:
  - center の `bun run typecheck`: 終了コード 0、`error TS` 0 件。
  - `node --import tsx --test test/conversation-kuroco.test.ts`: tests 16・pass 16・fail 0（直前の回の実測。commit の回は終了コード 0 だけを確かめた）。
  - 回帰 `test/agent-conversation.test.ts`・`test/conversation-codex-launch-args.test.ts`: tests 64・pass 64・fail 0（同上）。
- 未実施・未検証（完了ではない）:
  - 本番の配線。`overrides.kuroco` を渡す所が無い（`sessions.ts` の `conversation` の型は `claudePath`・`prefixArgs`・`driverFactory` だけを採り、`temp/temp-chats.ts` は自前で registry を作る）。今この実行が動くのは試験の中だけ。
  - 採用する Kuroco の agent 名・model の key の出所。既存設定にこれを持つ項目は見つからなかった（grep 0 件）。決める人は Sam・親。
  - jai の会話、worker、一時チャット、リモート起動の置き換え。
  - `createClaudeConversation`・`createCodexConversation` を通した配線の試験（今の試験は `kurocoAgent` と、会話の管理へ直接渡す道だけ）。
  - レビューの残り: S8（systemPrompt の preset 名の根拠）、S10 の `kind`・`updatedPermissions`、codex の `onResumed`（再開時の履歴）。S9 の対応の有無はこの追記では確かめていない。
  - Options へ渡していない設定（`modelValue`、claude の `pluginDirs`・`settings`、path の `mcpConfig`、codex の `writableRoots` など、添付）。今は notice に名前を出すだけ。
  - center の全件試験の結果の確定（途中の全件の回で 212 file 中 34 file が失敗した。その後の経過はこの追記では確定していない）、agent-bridge の試験、実物の Kuroco agent での実行、実 CLI・実 API、desktop の E2E、Linux、PR の CI の結果の確認。
  - #91 の 28 分類への対応づけの本文への反映（棚卸しは worktree の外の `.scratch/bt-k-exec/inventory-1.md`、git の対象外）。
- 残作業・阻害要因: agent 名・model の key の出所が決まらないと本番の配線を書けない。PR 先 `feat/kuroco-rc2-integration-91` は基点より進んでいる（origin は 0508baf6）ので、合流の前に追従が要る。
- 再開の手順:
  1. `cd wt-bt-k-exec-135 && git status --short && git log --oneline -5`、`gh pr list -R unagents/bantou --head feat/center-kuroco-rc2-exec-135 --state all` で PR と CI を確かめる。
  2. `cd packages/center && bun run typecheck && node --import tsx --test test/conversation-kuroco.test.ts test/agent-conversation.test.ts test/conversation-codex-launch-args.test.ts`。
  3. 出所が決まったら、`sessions.ts` の `conversation` の型（469 行目付近）と会話を作る所（736 行目付近の `overrides: c`）に `kuroco` を通し、`createClaudeConversation`・`createCodexConversation` を通す試験を足す。その後に jai・一時チャットを同じ形で繋ぐ。

### 追記: draft PR #158 と PR 先との関係（2026-12-24 JST。上の #135 の節より新しい）

- draft PR #158（https://github.com/unagents/bantou/pull/158）を作った。先は feat/kuroco-rc2-integration-91、作成時の head は 8027cd24。CI の結果は未確認。
- PR 先（origin は 0508baf6）に対して behind 8・ahead 2（作成時）。合流の試し（読み取りだけ、実際の merge はしていない）: git merge-tree --write-tree は終了コード 128 で判定できず。旧形式の出力の衝突の印は 1 件。両側が触った file: docs/handoff.md 。
- 追従（merge または rebase）は未実施。上の節の未実施・再開の手順はそのまま有効。
### #83 の追記（2026-12-23T23:36Z 時点。#83 の節ではこれが最新。上の #83 の 3 つの追記は古い状態）

- 対象: branch `feat/83-rc2-admin-ui`、worktree `wt-bt-k-ui-83`、PR #156（base `feat/kuroco-rc2-integration-91`）。
- 実施内容:
  - fixture を 1 件足した（162d6d13、`packages/center/test/plugin-catalog-admin.test.ts`）。台帳照会つきで登録・再起動・削除を通し、呼ばれた SDK の口が `agents` だけである事、再起動の後も同じ採用状態と `agentModels` を返す事、照会が revision と file を変えない事を確かめる。
  - 親 `feat/kuroco-rc2-integration-91` の 3c4e6e74 を merge した（163ead9a）。衝突は `docs/handoff.md` だけで、両側の追記を残す union で解いた。rebase・force push はしていない。
- Issue #83 項 3 の証跡（どれも既存または今回の試験。行は `packages/center/test/` の file）:
  - 再起動: `plugin-catalog-admin.test.ts` の「追加 → 再起動 → 待ちとして残り…」、`plugin-catalog-bootstrap.test.ts` の「新規で公式 2 つを 1 回だけ登録…再起動…で上書きしない」、今回の fixture。
  - 同一版でも設定 rev 変更: `plugin-catalog-admin.test.ts` の「有効・無効・実行設定・削除で revision が進み…」（setExecution で 3 → 4、pluginVersion は 1.0.0 のまま）、`plugin-catalog-store.test.ts` の「同じ内容は据え置き、実行設定だけの変更で +1、再起動で戻さない…」。
  - 取得失敗で既存採用維持: `plugin-catalog-update.test.ts` の「検証に落ちる／取得できない時は現行維持・理由・バックオフ…」。
  - 登録・削除に照会の副作用なし: 今回の fixture と「SDK の AgentInfo をそのまま一覧に出す。照会は読むだけで…」。
  - 管理権限: `plugin-catalog-admin.test.ts` の「書き込みは desktop 種だけ…」。Desktop・Web の e2e は未実施。
- 検証結果（親 3c4e6e74 を merge した後の tree）:
  - center の `plugin-catalog-admin`・`-bootstrap`・`-distribution`・`-store`・`-update`・`-real-kuroco`: 76 件 pass・fail 0。
  - center・center-client の typecheck: 終了コード 0。
  - ui `test/agent-plugins.test.ts`: 17 pass・2 fail。失敗は前の追記と同じ題の 2 件。変更を退避しても落ちる事を確かめたのは base 36cb3753 の上だけで、merge 後の tree では退避しての確認をしていない。原因は未調査。
- 名前の対応（pluginId と SDK のエージェント名）について確認できた事実:
  - `@kuroco/runtime` の `KurocoSDK.agents` は `Record<string, AgentInfo>` で、key はエージェント名。`@kuroco/contract` の `AssetManifest` は `agents: Record<string, AssetAgent>` で、pluginId の欄は無い。
  - pluginId は `@kuroco/contract` の `PluginManifest`・`VersionEntry.pluginIds`・`CreateAgentOptions` の側に在る。
  - repo の `packages/agent-plugin/claude/manifest.json` の agents の key は `claude`、`packages/agent-plugin/codex/manifest.json` は `codex`。`official-plugin-declarations.ts` の註は pluginId に registry の ID（claude・codex）を使うと書く。
  - 固定した版の d.ts と同梱の文書からは、エージェント名と pluginId を同じにする定めを見つけていない。対応は未決定のまま（#91 を通す事項）。
- 未実施・未検証: `daemon.ts` で `agentModels` を渡す結線（親の 714 行の `createPluginCatalogAdmin` の呼び出しに `agentModels` は無い）、登録時の `loadAgent` の実接続（#82）、Desktop・Web の e2e と mock への `agentModels` の追加、center の試験全体、ui の失敗 2 件の原因、PR #156 の review・merge。
- 再開手順: PR #156 の review の結果を見る。名前の対応が #91 で決まったら、親が `daemon.ts` の `configureKurocoSdk` の後で `createKurocoAgentLedger` を `agentModels` に渡す。その後 e2e の mock に `agentModels` を足して流す。

### 追記: #85 Server Worker の起動経路を Kuroco の配置済みエージェントへ接合（BT-K-WORKER、2026-12-24 JST。上の #126 の節とは別の作業。#85 については下に更に新しい追記が在る）

- 対象 branch・worktree: `feat/server-worker-kuroco-rc2-85`、`wt-bt-k-worker-85`（担当 jai-BT-K-WORKER）。基点は 6c955610（その時点の親 `feat/kuroco-rc2-integration-91` の先頭）。src・試験の commit は 08b306da。PR #157（base `feat/kuroco-rc2-integration-91`、OPEN）。Issue #85（親 #81）。
- 実施内容:
  - 作業 1（Sonnet、読み取りだけの棚卸し）: 起動は `daemon.ts` の launch → queue → `worker.ts` の `runPlugin` → `agents.registry.create(plug).start()`。Kuroco は「準備 → 台帳へ配置」（`daemon.ts` 447〜469 行付近）だけがつながっていて、`createKurocoModel`（`packages/agent-bridge/src/kuroco/connect.ts`）の呼び出し元は無かった。
  - 作業 2（実接合）: `packages/server/server/utils/bantou/kuroco-agent.ts`（新規）。台帳（`sdk.agents`）→ `createKurocoModel`（createAgent → model key の factory）→ `Model.query` / `Model.abort` を AgentPlugin にする。独自の loader・独自の interrupt は持たない。`agents.ts` は既定の registry に `withKurocoAgents` で重ね、`AgentHostOptions.kurocoSdk` を足した（null = 載せない。`registry` を渡す経路は不変）。
  - model は値に合う key が 1 つの時だけ使う（未指定・無い・曖昧は断る。既定の model へ替えない）。`claude`・`codex`・`jai` の id は、組み込みに載っていない構成でも Kuroco の物で載せない（#130 / #131 の Server JAI 経路は変えていない）。`timeoutMs` は timed_out の error で終え `Model.abort` で止める。道具の許可は host の approval が決め、拒否・例外・不明な返りは deny。
  - 作業 3（Sonnet、fixture と実装のレビュー）: 判定は「直してから commit」。必須 4 点（予約 id、timeoutMs、`createAgentHost({ kurocoSdk })` の結線の試験、`canUseTool` の第 3 引数 `toolUseId` と askId の assert）は対応した。
- 変更 file: `packages/server/server/utils/bantou/agents.ts`（7 行）、`packages/server/server/utils/bantou/kuroco-agent.ts`（新規）、`packages/server/test/server/utils/bantou/kuroco-agent.test.ts`（新規、9 件）、`packages/server/test/server/utils/bantou/kuroco-agent-host.test.ts`（新規、4 件）、`docs/handoff.md`。編集禁止の file（`daemon.ts`・`catalog-*.ts`・agent-bridge・agent-plugin・protocol）に差分は無い（`git status --porcelain` で確認）。
- 検証の結果（macOS、08b306da と同じ中身の作業 tree。偽の SDK を渡す fixture で、通信・配置・実 plugin の実行はしていない）:
  - `packages/server` の `./node_modules/.bin/tsc --noEmit -p tsconfig.json`: error 0 件。
  - `node --import tsx --test`（13 file: agents-*・worker*・agent-abort・abort-claude-jai・agent-switch*・approval-flow・kuroco-agent*）: tests 105・pass 105・fail 0・skipped 0。`@agent-hand/bantou-protocol` の dist（git の管理外）を local で build した後に実行した。build の前は読み込みで止まり、試験は走らなかった。
- 未実施・未検証（完了ではない）:
  - 実 plugin（実 JAI 候補。#90 の証跡との突合）での起動・停止・許可。fixture だけで、実物では 1 度も動かしていない。
  - #85 の fixture のうち、初回配置・通知欠落・版切替は試験に含めていない（配置は `daemon.ts` 側で、この作業の編集範囲の外）。稼働中の旧 session の保護・二重起動・再送は既存の試験の回帰だけで、Kuroco の経路での新しい試験は無い。
  - 採用版 / rev を launch から運ぶ欄は無い（`AgentSelection` は pluginId・modelId だけ）。protocol 共通部分の変更が要るので親の判断待ち。
  - レビューの推奨項目（`outputFormat`・`mcpServers` 等の assert、通過させる Message の kind の試験、sleep の loop の置き換え、close の後に event を出さない事の試験、sessionId の無い success の扱い）。
  - `packages/server` の試験の全件、Linux、PR #157 の CI の結果の確認。
  - 作業の途中で tsc の error が 28 件から 0 件になった理由（依存の install・protocol の dist の build の前後と見ているが、確かめていない）。
  - 親 branch は push の時点で origin が 0508baf6 まで進んでいた（基点 6c955610 より先）。進んだ親との merge・試験はしていない。この file の末尾への追記が親側の追記と衝突し得る。
- 残作業: 親（BT-K-A）による PR #157 の review・合流。版 / rev の運び方の判断。実 plugin での受入。旧実装の撤去は実受入の後に親の統合で判断する（#85 の記述）。
- rollback: merge 前は PR #157 を close する。merge 後は merge commit を revert する。Kuroco の台帳が空か `kurocoSdk: null` なら、既存の registry のまま動く。
- 再開の手順:
  1. `gh pr view 157 -R unagents/bantou --json state,mergeable,headRefOid,statusCheckRollup` で PR と CI を確かめる。
  2. `cd wt-bt-k-worker-85 && git status --short && git log --oneline -5`。親が進んでいるので `git fetch origin feat/kuroco-rc2-integration-91` の後、試しの merge は別の worktree で行う。
  3. 試験は `packages/protocol` の dist を build してから、`cd packages/server && node --import tsx --test test/server/utils/bantou/kuroco-agent.test.ts test/server/utils/bantou/kuroco-agent-host.test.ts`。
  4. 作業の覚えは親 dir の `.scratch/bt-k-worker/notes/progress.md`（git の対象外）。

### 追記: #85 親 0508baf6 の取り込み（BT-K-WORKER、2026-12-24 JST。上の #85 の節より新しい。#85 については下に更に新しい追記が在る）

- 上の節の「進んだ親との merge・試験はしていない」は古い状態。この追記で、親 `feat/kuroco-rc2-integration-91` の 0508baf6 を `feat/server-worker-kuroco-rc2-85` へ merge した（merge commit be28388a、`wt-bt-k-worker-85`）。きっかけは PR #157 が CONFLICTING になった事。
- 衝突は `docs/handoff.md` だけ。親の版をそのまま採り、末尾に上の #85 の節（28 行）を足した（親の版との差は追加 28・削除 0）。src・試験の file に衝突は無い。親との差は 5 file（`docs/handoff.md`、`agents.ts`、`kuroco-agent.ts`、試験 2 file）のまま。親は 6c955610 から 0508baf6 の間に package.json・lock・`packages/protocol` を変えていない。
- 取り込み後の検証（macOS、be28388a の作業 tree。偽の SDK を渡す fixture）: `packages/server` の `tsc --noEmit` は error 0 件。`node --import tsx --test` の同じ 13 file は tests 105・pass 105・fail 0・skipped 0。
- #81 へ提出の comment を 1 件投稿した（issuecomment-8014564747。PR / head・検証・残課題・rollback）。comment に書いた head は 40d989ce で、この取り込みより前の物。
- 未実施・未検証（上の節の一覧はそのまま残る。完了ではない）: この追記の push の後の PR #157 の合流可否と CI の結果は、この追記の時点では確かめていない。親が取り込みの後に足した試験（0508baf6 の daemon の ready から配置までの実経路の試験など）は流していない。`packages/server` の全件試験、実 plugin での起動・停止・許可も未実施。
- 再開の手順: 上の節の 1〜4 と同じ。親が更に進んで PR が再び衝突したら、同じ手順（`docs/handoff.md` は親の版 + #85 の 2 つの節）で取り込み、同じ 13 file と tsc を流す。取り込みの取り消しは merge commit の revert。
### 追記: PR 先の取り込み（2026-12-24 JST。上の「draft PR #158 と PR 先との関係」より新しい。この節が #135 の最新）

- 上の追記の「判定できず」の続き: GitHub の PR #158 の mergeable は CONFLICTING だった（head 8027cd24 の時点）。手元の git は 2.36.1 で、`git merge-tree --write-tree` は `fatal: unknown rev --write-tree` で断られた。
- origin/feat/kuroco-rc2-integration-91（0508baf6）を branch へ merge した（merge commit 386353d7、merge の前の head は 12ce4827）。衝突は `docs/handoff.md` だけで、両側の追記を残した（`git merge-file --union`、衝突の印は 0 件）。この file の中の節の並びは時系列どおりとは限らない（各節の見出しの日時と「最新」の記載で読む）。
- merge 後の検証（macOS、merge commit と同じ中身の作業 tree）: center の `bun run typecheck` 終了コード 0。`test/conversation-kuroco.test.ts`・`test/agent-conversation.test.ts`・`test/conversation-codex-launch-args.test.ts` 終了コード 0（tests 80 pass 80 fail 0）。
- 未実施: merge 後の center の全件試験・agent-bridge の試験、`bun install` のやり直し（PR 先が依存を変えたかは `git diff 12ce4827 386353d7 -- '*package.json' bun.lock` で確かめる）、PR #158 の CI の結果の確認。上の #135 の節の未実施（本番の配線、agent 名・model の key の出所、jai・worker・一時チャット・リモート起動）はそのまま残る。

### 追記: remote launch の選択 version 2 の送り側（2026-12-24 JST。上の「PR 先の取り込み」より新しい。この節が #135 の最新）

- 対象: branch feat/center-kuroco-rc2-exec-135（worktree wt-bt-k-exec-135）、PR #158（draft）。実装の commit は 18c664ab。
- 実施内容: Center が launch の agentSelection を version 2（pluginVersion・catalogRevision）と requestId 付きで送る口を足した。形は negotiateSelection（remote-agents.ts）が、起動の直前に聞いた能力と、Center のカタログの採用の状態から決める。
  - カタログに採用の在る plugin: version 2 で送る。相手の能力の launchSchemaVersions に 2 が無ければ 1 通も送らず unsupported-server で断る（version 1 に落とさない）。採用が無効なら unknown-plugin で断る。
  - カタログに採用の無い plugin、catalog を渡されない・undefined の時: 今までの version 1（requestId の項目なし）。選択の無い session の launch は変えていない。
- 変更ファイル: packages/center/src/remote-agents.ts（AdoptedCatalog・NegotiatedSelection・negotiateSelection）、packages/center/src/remotes.ts（createRemoteManager の opts.catalog・opts.newRequestId、launch に requestId、version 2 の log）、packages/center/src/server-link.ts（LaunchInput.requestId と LaunchMessage への載せ）、packages/center/test/remote-agents.test.ts（setup に口、試験 5 件）。
- 検証（実施済み）: packages/center で bun run typecheck 終了コード 0。remote の試験（remote-agents.test.ts と remotes / remote-agent / server-link で始まる試験）224 件通過・失敗 0（追加前 219 件）。version 2 の 5 件は結果行で個別に通過を確認。
- 未実施・未検証:
  - 本番の配線が無い。packages/center/src/daemon.ts の createRemoteManager（584 行付近）へ catalog を渡していない（daemon.ts は親の write-set）。渡されるまで本番の launch は version 1 のまま。渡す値の案: pluginCatalog?.store?.snapshot() の revision と plugins（pluginId・pluginVersion・enabled）。
  - 拒否応答の受け側が無い。failed の report の request-id / refusal-reason を読み、答え待ちの requestId と突き合わせる処理、revision-unmatched を同じ requestId で再確認する処理は未実装（protocol の readLaunchRefusal は親が実装予定で未着）。requestId は launch に載せて log に出すだけで、控えには残していない。
  - 実物の Server との接続、2.6.0 と 2.6.1 候補の混在は未確認。center の全試験は走らせていない（上の remote の試験だけ）。
  - 設計の判断で親の確認が要る点: revision 0（未採用の空のカタログ）は plugins が空なので version 1 になる。組み込みの claude / codex がカタログに載らない場合は version 1 のままになる。
- 再開の手順: (1) 親が daemon.ts で catalog を渡す。(2) 親の readLaunchRefusal の commit を取り込む。(3) remotes.ts に答え待ちの requestId の記録と、failed の report の受け側を足し、試験を書く。(4) 実物の Server で version 2 の launch を確かめる。

### 追記: 親（jai-BT-K-A）の 00:56Z の返信と待ちの状態（2026-12-24 JST。上の「remote launch の選択 version 2 の送り側」より新しい。この節が #135 の最新）

- 対象: branch feat/center-kuroco-rc2-exec-135（worktree wt-bt-k-exec-135）、PR #158（draft）。この追記の回にコードの変更は無い（実装の最新は 18c664ab のまま）。
- 親から聞いた事（こちらでは未確認。親の報告のまま）:
  - protocol の 2.6.1 候補（readLaunchRefusal）は統合 branch feat/kuroco-rc2-integration-91 のローカル commit 570ea90f、Server の failed report への "request-id" / "refusal-reason" は 64abf85d。どちらも push は未で、origin は 0508baf6 のまま。こちらからは取得できない。
  - center の daemon.ts から createRemoteManager へ catalog を渡す配線は親側で未実装。PR #158 は統合 branch へ未取り込みで、親側では未検証。
  - revision 0 の空カタログ・カタログに載らない組み込み plugin・catalog 未提供を version 1 で通すかは Sam へ確認中（返事は未着）。返事が来るまで今の実装（version 1）を変えない。
  - 2.6.0 と 2.6.1 候補の混在の実接続は未確認（親の broker 0.10.0 のコード読解では、PROTOCOL_CONFLICT は同じ name・version で hash が違う時だけ）。
- 残作業・阻害要因: 拒否応答の受け側（答え待ちの requestId の記録、request-id / refusal-reason の突き合わせ、revision-unmatched の同じ requestId での再確認）は未実装。親の push の知らせ待ち。本番の launch は version 1 のまま。
- 再開の手順: (1) 親から統合 branch の push の知らせを受ける。(2) origin/feat/kuroco-rc2-integration-91 を取り込み、packages/protocol を build し、typecheck と remote の試験（224 件）を走らせ直す。(3) remotes.ts に受け側を足し、試験を書く。(4) Sam の返事が「拒否」なら negotiateSelection の version 1 へ落とす 3 つの場合を拒否へ変え、試験を直す。

### 追記: remote launch の version 1 を従来の組み込みだけに絞る・daemon の catalog 配線（jai-BT-K-A、2026-12-24 JST。上の「親（jai-BT-K-A）の 00:56Z の返信と待ちの状態」より新しい。remote launch の選択の版についてはこの節が最新）

- 対象: branch feat/kuroco-rc2-integration-91（worktree wt-bt-k-a-91）。親 commit は 17f638dd（PR #158 の取り込み）。この節の変更はローカル commit だけで、push は未実施。
- 判断の出所: Sam の 2026-12-24T00:57:46Z の返信。version 1 は明示された従来組込・未移行の互換経路だけに残す。Kuroco の採用対象は、版を保証できなければ送信 0 で拒否する。従来組込の判定は既存実装の明示分岐を使い、名称からの推定や新しい設定は作らない。
- 実施内容:
  - packages/center/src/agent-catalogs.ts: isBuiltinKind を足した。catalogFor と同じ明示の分岐（jai と、組み込み registry の manifest が引ける物）だけで決める。
  - packages/center/src/remote-agents.ts: negotiateSelection を変えた。カタログが undefined・項目が無い時は、isBuiltinKind が true の plugin だけ version 1 で送り、それ以外は unknown-plugin で断る。採用は在るがカタログの revision が 1 未満の時も unknown-plugin で断る。採用が在る時の version 2・無効・相手の能力不足の扱いは前のまま。
  - packages/center/src/daemon.ts: createRemoteManager へ catalog を渡した（カタログ store の snapshot の revision と plugins の pluginId・pluginVersion・enabled。store が無い間は undefined）。上の節の「本番の配線が無い」はこれで古い状態。newRequestId は渡していない（既定の randomUUID）。
  - packages/center/test/remote-agents.test.ts: 上の場合の試験を足した。
- 検証（実施済み、macOS）: packages/center の bun run typecheck 終了コード 0。remote の試験（remote-agents.test.ts と remotes / remote-agent / server-link で始まる試験）225 件通過・失敗 0（daemon の配線の後に実行）。
- 検証（失敗が残る物）: center の試験の全体実行は 43 件中 pass 39・fail 4（agent-login・session-model-reject・temp-sandbox の系統）。この節の変更を退避した状態でも同じ 4 件が落ちた。原因は未調査。
- 未実施・未検証:
  - 実 daemon を起こして catalog が渡る事を確かめる試験、実物の Server との version 2 の launch、2.6.0 と 2.6.1 候補の混在の実接続。
  - 拒否応答の受け側（答え待ちの requestId の記録、request-id / refusal-reason の突き合わせ、revision-unmatched の再確認）。
  - 設計資料 docs/design/remote-agent-selection.md と docs/protocol.md への反映（この節の規則は未記載）。
  - PR #159（af924532、feat/server-worker-v2-request-85）の取り込みと検証。develop での再現（実行ID 1798071663727-71426-297）は paused のままで結果は未確認。
  - push。origin/feat/kuroco-rc2-integration-91 は 0508baf6 のままのはず（この回には未確認）。
- 影響の注意: OFFICIAL_PLUGIN_DECLARATIONS は空なので、カタログ file が無い Center では catalog が undefined になる。この時、claude・codex・jai は version 1 で送られ、それ以外の plugin の remote launch は断られる。
- 再開の手順: (1) この commit を Sam へ報告し、push の可否を確かめる。(2) PR #159 を取り込み、packages/protocol を build して typecheck と remote の試験を流す。(3) remotes.ts に拒否応答の受け側を足す。(4) 設計資料 2 件へ版の規則を書く。(5) 全体実行で落ちる 4 件の原因を調べる。

### 追記: #85 version 2 の launch の requestId の二重起動防止・版 / rev の照合・能力通知（BT-K-WORKER、2026-12-24 JST。上の #85 の 2 つの節より新しい。#85 についてはこの節が最新）

- 上の節の「採用版 / rev を launch から運ぶ欄は無い」は古い状態。protocol の `parseAgentSelection` は version 2（pluginVersion・catalogRevision 必須）を通し、`classifyLaunch` は version 2 に requestId を必須にしている（読み取りで確認）。
- branch・worktree: `wt-bt-k-worker-85` の local branch `feat/server-worker-v2-request-85`（`feat/server-worker-kuroco-rc2-85` の 42340691 から）。（この行の「push していない。PR も無い」は古い状態。下の「更新（push と PR）」が最新）**push していない。PR も無い。** PR #157 の branch は動かしていない。
- 実施内容（commit 2 件）:
  - 0510bdad: `WorkerRunInput.requestId` と記録の `request_id` を足した。待ちの file（`pending.ts`）は requestId の形を検査する。同じ cap（parentId）の同じ requestId の launch は、`queue.submit`（待ち・稼働中）と `worker.ts` の start（記録に同じ request_id で別の worker_id が在る時）で、後から来た方を起こさない。後から来た方には report を送らず log だけ残す（親 jai-BT-K-A の 00:47Z の決定）。requestId の無い launch は今までのまま。version 2 の selection は `WorkerDeps.adopted`（任意。pluginId → 採用版と rev）と違えば起こさず、failed を 1 回返す（content の文に revision-unmatched）。reply の起こし直しは記録の selection と request_id をそのまま使う。
  - e796328c: `agents.ts` の `workerCapabilities()` に `launchSchemaVersions: [1, 2]` を足し、形を見ている試験 2 file の期待値を合わせた。
- 変更 file（42340691 との差は 10 file・追加 482・削除 3）: `packages/server/server/utils/bantou/` の `agents.ts`・`pending.ts`・`queue.ts`・`state.ts`・`worker.ts`、`packages/server/test/server/utils/bantou/` の `queue-request-id.test.ts`・`worker-request-id.test.ts`・`worker-v2-revision.test.ts`（3 つとも新規）・`agent-switch.test.ts`・`agents-probe.test.ts`。この節の追記で `docs/handoff.md` も変わる。`daemon.ts`・`catalog-*.ts`・`packages/protocol` には触っていない。
- 検証の結果（macOS、e796328c と同じ中身の作業 tree。偽の deps を渡す fixture）:
  - `packages/server` の `./node_modules/.bin/tsc --noEmit -p tsconfig.json`: rc=0。`npx tsc` はこの worktree では使えない。
  - 新しい試験 3 file: 15 件 pass（0510bdad の時点）。
  - `node --import tsx --test test/server/utils/bantou/*.test.ts`（56 file）: tests 548・pass 546・fail 0・skipped 2。skipped は Linux 専用の試験（group の残りの確認）と、未 build の時に skip する実行子の試験で、今回の変更とは無関係。
- 未実施・未検証（完了ではない）:
  - **`daemon.ts` の配線（親の範囲）が無い。** 今の `daemon.ts` は受けた selection を version 1 に作り直して渡し、requestId を `WorkerRunInput` へ運ばず、`adopted` も渡していない。このため、二重起動防止と版 / rev の照合は実経路では効かない（fixture でだけ確認）。配線の前に e796328c だけを出すと、能力通知は 2 を名乗るのに version 2 の launch が version 1 に作り直されて動く。
  - 断りの欄（"request-id"・"refusal-reason"）は親が protocol・`result.ts`・`daemon.ts` に足す予定で、この branch には無い。版 / rev の不一致の理由は content の文だけ。
  - push、PR、CI、Linux、実 plugin での起動、Center 側が `launchSchemaVersions` を読んで version 2 を送る経路の確認。
  - 上の 2 つの節の未実施の一覧（実 plugin の受入など）はそのまま残る。
- 残作業: 親（BT-K-A）による `daemon.ts` の配線（version 2 の selection をそのまま渡す・`msg.requestId` を渡す・`adopted` を catalog の採用版から作る）と、この branch の取り込み。その後に実経路の試験。
- rollback: 取り込み前は branch を使わない。取り込み後は 2 つの commit を revert する（e796328c だけの revert で能力通知は version 1 に戻る）。
- 再開の手順:
  1. `cd wt-bt-k-worker-85 && git status -sb && git log --oneline -5`（先頭がこの追記の commit、その下に e796328c・0510bdad）。
  2. 親の配線の状態を親 jai-BT-K-A に確かめる。配線が入った親 branch を取り込み、`cd packages/server && ./node_modules/.bin/tsc --noEmit -p tsconfig.json && node --import tsx --test test/server/utils/bantou/*.test.ts` を流す（先に `packages/protocol` の dist を build する）。
  3. push と PR は親の指示の後（base は親の合流の状態で決める）。
  4. 作業の覚えは親 dir の `.scratch/bt-k-worker/notes/progress.md`（git の対象外）。
- 更新（push と PR、2026-12-24 JST。この節の上の「push していない。PR も無い」「push と PR は親の指示の後」より新しい）:
  - sam-http の指示（00:57Z）で、`feat/server-worker-v2-request-85` を origin（`unagents/bantou`）へ通常 push した（force なし。5e380c35 の時点で remote の head = local を確認）。
  - 続編 PR #159（https://github.com/unagents/bantou/pull/159）を作った。base は `feat/kuroco-rc2-integration-91`（origin は 0508baf6 で、この branch の merge-base と同じ）。作成直後は OPEN・mergeable は UNKNOWN（未確認）。merge はしていない。本番 deploy もしていない。
  - PR #157（OPEN、head 42340691）が未 merge なので、#159 の差分には #157 の commit 4 件も載る（親統合 origin との差は 14 file）。#157 を先に入れると #159 は続編の commit だけになる。
  - 取り込みの条件: e796328c（能力通知）は親の `daemon.ts` の配線 3 点と同時に入れる。配線より先に入れない。
  - 未実施: 試しの merge（この git は `merge-tree --write-tree` を使えない）、CI の結果の確認、`daemon.ts` の配線（親）、Linux、実 plugin、Center から version 2 を送る経路。
  - 再開の手順: `gh pr view 159 -R unagents/bantou --json state,mergeable,headRefOid,statusCheckRollup` で状態を見る → 親 jai-BT-K-A の配線の状態を確かめる → 配線が入った親 branch を取り込んで tsc と試験を流す。

### 追記: #85 PR #159 のローカル取り込みと、Server の daemon の配線・断りの欄（jai-BT-K-A、2026-12-24 JST。上の BT-K-WORKER の #85 の節より新しい。親統合 branch の #85 についてはこの節が最新）

- 上の節の「`daemon.ts` の配線（親の範囲）が無い」「断りの欄はこの branch には無い」は古い状態。下の 3 つの commit で、親統合 branch のローカルには入った。**3 件とも push していない。**
- branch・worktree: `wt-bt-k-a-91` の local branch `feat/kuroco-rc2-integration-91`。origin の同名 branch は fb779245 のまま（ローカルが 3 commit 先）。
- 実施内容（ローカルの commit 3 件）:
  - 63e93b9c: PR #159 の head（`feat/server-worker-v2-request-85`、af924532）をローカルで merge した。GitHub 上の PR #159 の状態はこの追記の時点で読み直していない（未確認）。
  - 3d4c6183: `worker.ts` の revision-unmatched の断りに、requestId が在る時だけ `request-id` と `refusal-reason: "revision-unmatched"` を載せた。requestId の無い断りには載せない。`worker-v2-revision.test.ts` に検査を足した。
  - 1efe8e8c: `daemon.ts` で、version 2 の選択の launch の時だけ `msg.requestId` を `WorkerRunInput.requestId` へ運ぶ。`adopted` はカタログの写しから引く（`catalog-store.ts` の `adoptedFromCopy`。写し無し・項目無し・契約に合わない項目は undefined）。`daemon.test.ts`・`catalog-store.test.ts` に検査を足した。
- 変更 file（63e93b9c より後）: `packages/server/server/utils/bantou/` の `worker.ts`・`daemon.ts`・`catalog-store.ts`、`packages/server/test/server/utils/bantou/` の `worker-v2-revision.test.ts`・`daemon.test.ts`・`catalog-store.test.ts`、この追記の `docs/handoff.md`。
- 検証の結果（macOS、1efe8e8c の作業 tree、偽の deps を渡す fixture）:
  - `packages/server` の `bun run typecheck`: rc=0。
  - `packages/server` の `bun run test`: tests 552・pass 550・fail 0・skipped 2。
  - `catalog-store.test.ts` 単体: 13 件 pass。`daemon.test.ts` 単体: tests 54・pass 53・fail 0・skipped 1（1efe8e8c の直前の作業 tree）。
- 未実施・未検証（完了ではない）:
  - **push、CI、Linux、実 plugin での起動、実経路（Center から version 2 の launch を送って Server が受ける通し）の試験。**
  - **`worker.ts` の unavailable-plugin の断り（`agents.check` が通らない時）には `request-id` も `refusal-reason` も載っていない。** `agents.check` の戻りは `code: string` で、`LaunchRefusalReason` の 7 つ（preparing・revision-unmatched・model-retired・unsupported・fetch-failed・disabled・auth-missing）への対応はまだ決めていない。
  - **Center の受け側は未実装。** 断りは cap の名前へ直接届き、Center は転送しない（`system-instructions.ts`）。Center が `readLaunchRefusal` で断りを読んで同じ requestId で確かめ直す経路は無い。
  - `daemon.ts` の dispatcher が断りに欄を載せるのは、version 2 かつ unsupported-server の時だけ（読み取りで確認）。他の理由の断りは content の文だけ。
- 残作業: (1) unavailable-plugin の断りの理由の対応を決めて欄を載せる（対応が契約で決まらなければ sam へ確認）。(2) Center の受け側の設計と実装。(3) push（sam の指示の後）と PR #159・#157 の状態の読み直し。
- rollback: push 前なので、`git reset --hard fb779245` でローカルの 3 commit とこの追記の commit を外せる。push 後は 1efe8e8c・3d4c6183 を revert し、merge 63e93b9c は `git revert -m 1` で戻す。
- 再開の手順:
  1. `cd wt-bt-k-a-91 && git status -sb && git log --oneline -6`（先頭がこの追記の commit、その下に 1efe8e8c・3d4c6183・63e93b9c）。
  2. `cd packages/server && bun run typecheck && bun run test` で上の数字を再現する。
  3. `packages/server/server/utils/bantou/agents.ts` の `check` の `code` の値を読み、7 つの理由へ対応できる物だけ `worker.ts` の断りに欄を載せる。
  4. `gh pr view 159 -R unagents/bantou --json state,mergeable,headRefOid,statusCheckRollup` で PR の状態を読む。push は sam の指示を確かめてから。
- 更新（sam への確認と PR の状態、2026-12-24 JST。この節の上の「GitHub 上の PR #159 の状態は読み直していない」「残作業 (1)〜(3)」より新しい）:
  - 確認できた事実（`gh pr view`・`git ls-remote` の読み取り）: PR #157 は MERGED（head 42340691）。PR #159 は OPEN（head af924532、checks の報告なし、mergeable は UNKNOWN）。origin の `feat/kuroco-rc2-integration-91` は fb779245、`feat/server-worker-v2-request-85` は af924532。
  - ローカルの未 push は 4 件（63e93b9c・3d4c6183・1efe8e8c・5334d895）と、この更新の commit。
  - `agents.check` の `code` の値（`agents.ts` の読み取り）: unknown・not_allowed・catalog_unavailable・probing・model_required・model_unknown と、probe の code（auth_missing・permission_denied・unsupported_platform・executable_missing・session_missing・timed_out・crashed・output_invalid・provider_error）。`LaunchRefusalReason` の 7 つへの対応は `docs/protocol.md`（152 行は理由の名前だけで、運ぶ message はこの版では未定義と書く）にも Issue #85・#135 の本文にも規定が見つからない。Center の `src`・`test` と `desktop/src` に `readLaunchRefusal`・`refusal-reason` の利用は無い（grep）。
  - **阻害要因: 下の 3 点を agent-messenger で sam へ送り、返事待ち。返事が来るまで実装の変更と push をしない。**
    1. unavailable-plugin の断りの理由の対応。送った案: auth_missing→auth-missing、probing→preparing、not_allowed→disabled、unknown→unsupported、model_unknown→model-retired、catalog_unavailable→fetch-failed、他は欄を載せず content の文だけ。案は未承認で、未実装。
    2. Center の受け側（断りを読んで同じ requestId で確かめ直す経路）を今回の範囲で作るか、別 Issue にするか。未実装。
    3. 上の未 push の commit を origin の `feat/kuroco-rc2-integration-91` へ通常 push してよいか。
  - 再開の手順: `mcp__agent-messenger__check_messages` で sam（または sam-http）の返事を読む → 1 の返事に従って `worker.ts` 331 行の断りに欄を載せ、`worker-v2-revision.test.ts` か近い試験に検査を足し、`cd packages/server && bun run typecheck && bun run test` を流す → 3 の許可が在れば `git push origin feat/kuroco-rc2-integration-91`（force なし）の後に `git ls-remote` で head を確かめる。
- 更新（dispatcher を通す試験、2026-12-24 JST。この節の上の記述より新しい）:
  - 実施: `worker-v2-revision.test.ts` に、dispatcher → queue → 実 `createWorkerJob`（本番の `daemon.ts` の makeJob と同じ繋ぎ）で version 2 の launch を通し、revision-unmatched の断りが `request-id` と `refusal-reason` を対で cap へ運ぶ事を `readLaunchRefusal` で確かめる試験を 1 件足した（commit d9f9f1d3）。変更は試験 file だけ。
  - 検証（成功）: `packages/server` の `bun run typecheck` は rc=0、`bun run test` は 555 件中 553 pass・fail 0・skip 2（macOS、偽の deps の fixture）。
  - 未検証: CI、Linux、実 plugin での起動、Center から version 2 の launch を送る通しの経路（`startDaemon` と実 broker を通す試験は足していない）。
  - 状態: origin の `feat/kuroco-rc2-integration-91` は 5334d895。この追記の前の時点で、ローカルは 3 commit 先・0 commit 後ろ（d9f9f1d3 959d2faa 1caa6682 ）と、この追記の commit。push の許可を確認できているのは 5334d895 までで、それより後は未 push。
  - 再開の手順: `mcp__agent-messenger__check_messages` で sam / sam-http の返事を読む → push の許可が在れば `git push origin feat/kuroco-rc2-integration-91`（force なし）の後に `git ls-remote` で head を確かめる → 残りの未検証（実経路・Linux・CI）は指示に従う。
- 更新（Center → Server の version 2 の通し試験、2026-12-24 JST。この節の上の「Center から version 2 の launch を送る通しの経路（`startDaemon` と実 broker を通す試験は足していない）」より新しい）:
  - 実施: `packages/center/test/remote-agent-link.test.ts` に試験を 2 件足した（commit bd92f2b6、変更は試験 file 1 つだけ）。rig に `v2: { center, server }` の口を足し、workspace に `centers.json`（Center の登録）と `catalog.json`（カタログのコピー）を置き、Center 側の manager に `catalog`・`newRequestId`・`center` を渡す。Server は `startDaemon`、broker は試験内の loopback（実 broker ではない）。
    - m: Center と Server の採用版（codex 1.0.0）と revision（3）が合う → Codex だけが動き、launch の agentSelection は version 2・pluginVersion・catalogRevision を持ち、requestId が載る。
    - n: revision が Center 4・Server 3 → Server が断り、failed の report が 1 回、`request-id` と `refusal-reason: revision-unmatched` が載る。どのエージェントも動かない。
  - 確認できた事実: Server は `center` の無い launch を受けると Center の登録を消し、続けてカタログのコピーを捨てる。このため version 2 の場面では launch に `center` を載せないと revision-unmatched になる（試験の rig で 1 度この失敗を踏んだ）。
  - 検証（成功、macOS）: `cd packages/center && node --import tsx --test --test-timeout=60000 test/remote-agent-link.test.ts` は tests 17・pass 17・fail 0。`bun run typecheck` は rc=0。n は Server の log の「指定=1.0.0@4 採用=1.0.0@3」の断りも確認した。
  - 未検証・未解決（完了ではない）:
    - `packages/center` の全体の `node scripts/test.mjs` は、`center` を載せる修正の前に 1 度流しただけで rc=1（並べて流す組は tests 4119・fail 5）。m 以外の 4 件（ensureNoBrowser の権限、一時チャットのモデル 2 件、macOS の外への書き込み）は今回触っていない file の試験で、変更前から落ちるかは未確認。修正後の全体の流し直しはしていない。
    - bun の組は変更前の状態（stash）でも 11 pass・4 fail・3 errors（`node:sqlite` が無い、など）。原因は調べていない。
    - CI、Linux、実 plugin での起動、実 broker を通す経路。Center の受け側（断りを読んで同じ requestId で確かめ直す経路）は未実装のまま。
  - 状態: origin の `feat/kuroco-rc2-integration-91` は 61a3765a。ローカルは bd92f2b6 とこの追記の commit が未 push。この 2 件の push の許可は確認していない。
  - 再開の手順: `cd wt-bt-k-a-91 && git status -sb && git log --oneline -4` → `mcp__agent-messenger__check_messages` で sam / sam-http の返事を読む → push の許可が在れば `git push origin feat/kuroco-rc2-integration-91`（force なし）の後に `git ls-remote` で head を確かめる → `cd packages/center && node scripts/test.mjs` を流し直し、落ちる 4 件が bd92f2b6 の前（61a3765a）でも落ちるかを比べる。
- 更新（push と center 全体の試験の流し直し、2026-12-24 JST。直前の更新の「修正後の全体の流し直しはしていない」「bd92f2b6 とこの追記の commit が未 push。push の許可は確認していない」より新しい）:
  - push: sam-http の返事（01:50Z。同 branch への通常 push は可、以降も都度確認不要。force・main・develop・release・配備は別判断）を受けて、bd92f2b6 と 556e584b を origin の `feat/kuroco-rc2-integration-91` へ通常 push した（force なし）。`git ls-remote` で remote head = local = 556e584b を確認した。
  - sam-http の指示: 今回の 2 件（m・n）は loopback の契約試験として記録し、実 SDK / 実 plugin・混在接続の受入とは区別する。長い全回帰の繰り返しは不要。
  - 検証（556e584b、macOS）: `cd packages/center && node scripts/test.mjs` は rc=1。並べて流す組は tests 4119・pass 4040・fail 4・skipped 75、他の 2 組は 17 件・6 件とも全て pass。m は pass に変わった。
  - 落ちる 4 件（今回触っていない file。単独で流しても同じく落ちる）:
    - `test/agent-login.test.ts`（22 件中 1 fail）: ensureNoBrowser の権限。actual 384（0600）・expected 420（0644）。
    - `test/session-model-reject.test.ts`（8 件中 2 fail）: 一時チャットのモデル 2 件。理由は「center の state dir が分からない」。
    - `test/temp-sandbox.test.ts`（13 件中 1 fail）: macOS の外への書き込み（「止まる: chmod 600 a.txt」）。
  - 未検証: この 4 件が bd92f2b6 の前（61a3765a）でも落ちるかは流していない（bd92f2b6 の変更は `remote-agent-link.test.ts` だけ）。原因も調べていない。この実行環境に依る物か、branch の退行かは未確認。bun の組、CI、Linux、実 SDK / 実 plugin、実 broker、混在接続の受入も未実施。Center の受け側（断りを読んで同じ requestId で確かめ直す経路）は未実装のまま。
  - 再開の手順: `cd wt-bt-k-a-91 && git status -sb && git log --oneline -4` → `mcp__agent-messenger__check_messages` で sam / sam-http の指示を読む → 上の 4 件を調べるなら `cd packages/center && node --import tsx --test --test-timeout=60000 test/agent-login.test.ts`（他の 2 file も同じ形）を、この branch と分岐元とで比べる。
- 更新（unavailable-plugin の断りの理由の対応、2026-12-24 JST。この節の上の「1. unavailable-plugin の断りの理由の対応 … 案は未承認で、未実装」「未実装で返事待ち (1)」より新しい）:
  - 確認できた事実: 対応は `packages/server/server/utils/bantou/worker.ts` に既に入っている（commit 959d2faa、push 済み）。auth_missing→auth-missing、probing→preparing、not_allowed→disabled、unknown→unsupported。model_unknown・catalog_unavailable と他の code は `refusal-reason` を載せず、`request-id` だけ載せる（version 2 の launch で requestId が在る時）。先に送った案の model_unknown→model-retired、catalog_unavailable→fetch-failed は入れていない。sam-http の返事①（原文は agent-messenger）を読んだ後に実装を読み比べ、合っていると判断した。
  - 実施: `packages/server/test/server/utils/bantou/worker-v2-revision.test.ts` に試験を 1 件足した（commit 1730789b、変更は試験 file 1 つだけ）。実 `createAgentHost` と偽の plugin で、auth_missing（→ auth-missing）、probing（→ preparing）、catalog_unavailable（理由なし）、executable_missing（理由なし）の 4 場面を通す。unknown・not_allowed・model_unknown は 959d2faa の試験が通している。
  - 検証（macOS）: 対象 file は tests 11・pass 11・fail 0。`bun run typecheck` は rc=0。`packages/server` の `bun run test` は rc=0（tests 556 pass 554 fail 0 skipped 2 ）。
  - 未検証・未実装（完了ではない）: CI、Linux、実 SDK / 実 plugin、実 broker、混在接続の受入。Center の受け側（断りを読んで同じ requestId で確かめ直す経路）は未実装。center 全体の試験で落ちる 4 件（直前の更新を参照）の原因も未調査。
  - 再開の手順: `cd wt-bt-k-a-91 && git status -sb && git log --oneline -4` → `mcp__agent-messenger__check_messages` で sam / sam-http の指示を読む → Center の受け側を作る指示が在れば `packages/protocol/src/server.ts` の `readLaunchRefusal` と `packages/center/src/server-link.ts` から読み始める。
- 更新（混在接続の試験の記録と、実 SDK / 実 plugin の受入の状況、2026-12-24 JST。直前の更新の「実 broker、混在接続の受入」「Center の受け側 … は未実装」より新しい）:
  - sam-http の指示（02:03Z、原文は agent-messenger）: Center に新しい受け側 / 転送経路は作らない。再試行の自動化は別件で、現ゴールの必須にしない。受入は「実際の受信先 cap で既存の report の構造と request-id の相関が取れる事」。実 SDK / 実 plugin・実 broker の混在経路を優先し、長い全体試験は繰り返さない。center の 4 fail は基点未確認として区別して記録する。
    - このため、上の各更新の「Center の受け側は未実装」は残作業ではなく、作らないと決まった物として読む。
  - 混在接続の試験（これまで handoff に記述が無かった）: `packages/server/test/server/utils/bantou/protocol-mix-261.test.ts`（commit 585d5567、origin に在る）。`@unagents/messenger-broker` の `startBroker` で起こした broker と実 client（試験用の `peer.mjs`）で、2.6.0 の定義の peer と 2.6.1 候補の peer を同じ broker に並べる。試験の記述では、PROTOCOL_CONFLICT にならない事、版での絞り込み、version 2 の選択 + requestId の launch が新旧どちら向きも読める事、断りの 2 欄（request-id・refusal-reason）が broker を通っても落ちず 2.6.1 の側だけが `readLaunchRefusal` で読む事を確かめる。
    - 検証（1f818f5c、macOS）: `cd packages/server && node --import tsx --test --test-timeout=90000 test/server/utils/bantou/protocol-mix-261.test.ts` は tests 1・pass 1・fail 0。
    - 区別: peer は試験用の script で、実物の Server の daemon 2 つ（2.6.0 の release と 2.6.1 候補）を並べた受入ではない。実際の受信先 cap での相関の確認（sam-http の言う受入）も未実施。
  - `not_allowed` → `disabled` の読み: `agents.ts` は plugin が registry に在り `agents.allowed` に無い時だけ `not_allowed` を返す（173 行）。これを「実際の disabled 時」に当たると読んで 959d2faa のままにした。protocol 側（`LAUNCH_REFUSAL_REASONS`、`docs/protocol.md` 152 行）に `disabled` の意味の定義は無く、この読みは私の解釈で、sam / sam-http の確認は取っていない。
  - 実 SDK / 実 plugin の受入: 未実施（この session では試みていない）。調べた事実（中身は読んでいない）:
    - この shell に `JAI_SDK_HOME`・`JAI_PROJECT_API_KEY` は無い。`~/.local/share/bantou/jai-sdk` と `~/.config/jai-tui/project.json` は無い。`/tmp/bt-mcp-b/sdk` は在る（中身・版は今回未確認）。
    - `codex`（codex-cli 0.174.0）と `claude`（2.1.357）は PATH の shim に在る。認証の状態は確かめていない。
    - `packages/center/scripts/jai-verify.mjs` は稼働中の center へ繋ぐ形（この handoff の 128 行付近の判断と同じ）。
    - 実施には実 API の呼出と koube の認証の利用が要る。その許可は確認していないので進めていない。
  - center 全体の試験で落ちる 4 件: 基点（bd92f2b6 の前、また分岐元）で落ちるかは未確認のまま。この branch の退行とも、既存の失敗とも判定していない。
  - 残作業・阻害要因: (1) 実 SDK / 実 plugin の受入と、実際の受信先 cap での request-id の相関の確認 — 鍵・SDK の配置と実 API の利用の許可待ち。(2) 実物の Server 2 版の混在。(3) CI・Linux。(4) `disabled` の読みの確認。
  - 再開の手順: `cd wt-bt-k-a-91 && git status -sb && git log --oneline -4` → `mcp__agent-messenger__check_messages` で sam / sam-http の返事を読む → 実 plugin の受入の許可と手段（どの認証・どの SDK を使うか）が示されたら、`docs/ops/jai-setup.md` 6 節と上の「実 SDK 0.2.0 の worker 受入」（`/tmp/bt-mcp-a/verify2/run8.log` の回）の手順を読んでから始める。
- 更新（実物の Server の daemon 2 版の混在を隔離で起こした結果、2026-12-24 JST（02:25〜02:26Z の実行）。直前の更新の残作業「(2) 実物の Server 2 版の混在」より新しい。jai-BT-K-A、worktree `wt-bt-k-a-91`、branch `feat/kuroco-rc2-integration-91`、HEAD 05934933 の build）:
  - 実施: 2 つの実 daemon を `bin/bantou.mjs --config` から起こし、同じ broker に並べた。A = 固定配布 pack（`/tmp/bt-mcp-a/pack5/x/package`、server 0.15.2・protocol 2.6.0）、B = この branch の build（protocol 2.6.1 候補）。名前は `--name-prefix` で `mixa-…`・`mixb-…`。center と cap は試験用の peer（`@unagents/messenger-client`）で、center の ws は繋がらない port（127.0.0.1:9）を渡した。
  - 隔離の形: daemon ごとに別の broker port（127.0.0.1、discovery off）と別の `HOME`・workspace を与え、client は `AGENT_MESSENGER_HOST`・`AGENT_MESSENGER_PORT` で 1 つの broker へ寄せた。host の lock は `BANTOU_SERVER_HOST_LOCK` で差し替えた。`agents.allowed` は `["codex"]`、PATH には `--version` だけ答える偽の `codex`（`codex-cli 0.999.0`）と node だけを置いた。`session.claude` は `test/fixtures/fake-claude.sh`。`update.checkIntervalMs` は 86400000（自己更新は `setInterval` だけで、起動直後には見に行かない）。
  - 観測した事実（`driver.log`・`A.log`・`B.log` の原文）:
    - 版の絞り込み: `listPeers` は protocol=bantou で A（`bantou@2.6.0`）と B（`bantou@2.6.1`）の両方、version=2.6.0 で A だけ、2.6.1 で B だけ、9.9.9 で 0 件。2 版が同じ broker に登録できた。
    - B（2.6.1 候補）: version 2 の選択（plugin=codex、model=gpt-5.4、指定 1.2.3 rev 7）+ requestId の launch に対し、cap が受けた report は `status=failed`・`request-id`（送った requestId と同じ値: req-b-261 / req-b-260）・`refusal-reason=revision-unmatched`・`report-id`・`worker-id` 付き。送る側の meta が 2.6.1 でも 2.6.0 でも同じ。B.log は「版 / rev が合わない launch を断る … 採用=無し」。
    - A（2.6.0、pack5）: 同じ形の launch に対し、cap が受けた report は `{"status":"failed","content":"worker を起こさなかった: agentSelection を受けられない（unavailable-plugin）…"}` で、`request-id`・`refusal-reason`・`report-id`・`worker-id` は無い。meta が 2.6.0 でも 2.6.1 でも同じ。A.log は「launch を断る（agentSelection が今の能力に無い）… reason=unavailable-plugin」。
    - 偽 codex の呼ばれ方は `--version` が 2 回だけ。
    - 後始末: 残りの process 0、`~/.agent-messenger` の一覧は変化なし、worktree は dirty=0。
  - コードの読み（実行時にどの分岐を通ったかは観測していない）: pack5 の bundle で `launchSchemaVersions` が出るのは guard と `checkAgentSelection` の 2 か所だけで、能力に載せる所が無い。このため version 2 の選択は `unsupported-server` になり、dispatcher が `unavailable-plugin` に読み替えると読める（知らない plugin なら `unknown-plugin` になる分岐）。この branch は `agents.ts` 213 行で `[1, 2]` を載せる。
  - 意味: 2.6.0 の Server へ version 2 の launch を送ると、断りに `request-id` が無く、cap の側で相関は取れない。2.6.1 候補の Server では取れる。
  - 区別（完了ではない）: codex は偽物で、実 plugin・実 SDK・実 API は使っていない。cap / center は試験用の peer で、実物の Center・実際の受信先 cap ではない。sam-http の言う受入（実際の受信先 cap での相関）には当たらない。macOS の 1 回の実行。
  - 記録の場所: `/tmp/bt-mix-iso2.RX4yXb`（`driver.mjs`・`driver.log`・`A.log`・`B.log`・`cfgA.json`・`cfgB.json`・`codex-calls.log`）。`/tmp` なので消える事が在る。repo には入れていない。1 回目の隔離起動（偽 codex 無し）の scratch も `/tmp` に残っている。
  - 変更ファイル: この `docs/handoff.md` だけ（code・試験の変更は無い）。
  - 残作業・阻害要因: (1) 実 SDK / 実 plugin の受入と、実際の受信先 cap での request-id の相関の確認 — 鍵・SDK の配置と実 API の利用の許可待ち（変わらず）。(2) CI・Linux。(3) `disabled` の読みの確認。(4) center 全体の試験の 4 fail の基点の確認。(5) 隔離起動の手順を repo の script にするかは未決（sam / sam-http に聞いていない）。
  - 再開の手順: `cd wt-bt-k-a-91 && git status -sb && git log --oneline -4` → `mcp__agent-messenger__check_messages` → 隔離起動をやり直すなら `/tmp/bt-mix-iso2.RX4yXb/driver.mjs` と `cfgA.json` を見本にする（消えていたら上の「隔離の形」から組み直す。pack5 が消えていたら 0.15.2 の tgz を取り直す）。

### 2026-12-24 02:3xZ 更新: sam-http の 02:30Z の指示を受けて追加修正を止めた（直前の「実物の Server の daemon 2 版の混在」の節より新しい。jai-BT-K-A、worktree wt-bt-k-a-91、branch feat/kuroco-rc2-integration-91）

- 受けた指示（sam-http、02:30Z、原文の要旨）: 実 daemon 2 版の隔離混在は合格範囲として再利用し、実 cap 経路は未実証と区別する。2.6.0 は能力交渉で version 2 を送らない既存経路を守る。not_allowed の件は 05934933 で修正済みで再検討不要。script 増設・Center 全件再実行・CI 追加は不要。実 API は、203 に設定済みの既存の正規認証経路を #123 側で再利用する場合に限り最小 1 往復可。この Mac に鍵が無ければ探索・移動しない。#90 / #123 担当の成果を引き取り、追加修正を止めて 11:56 JST までに候補確定・結果報告。
- 実施: 追加修正を止めた（code・試験の変更は無い）。#90 と #123 の直近の comment 3 件、親統合枝への open PR、accept 用の branch を読んだ（読み取りだけ）。
- 確認できた事実:
  - #90 の直近の comment 3 件（最新は 2026-12-23T22:42Z の Sam の comment）と #123 の直近の comment 3 件（最新は 2026-12-23T00:44Z）に、Bantou Center / Server に接合した実 API 受入の結果は無い。#90 の最新の comment は「実API受入は未達」と書いている。issue の updatedAt は両方 02:27Z 台だが、何が更新されたかは見ていない。
  - 親統合枝への open PR は #153（verify/bt-k-env-123、docs）の 1 件。origin に fix/kuroco-rc2-accept-* の branch は無い。
  - この Mac で鍵は探していない。実 API は 1 回も呼んでいない。
- 途中で流した物（指示の前に始めた物。合否の根拠にしない）: packages/center/test/version-mix/mix.test.ts を 1 回流し、8 件とも fail。理由は VMIX_OLD / VMIX_NPM が無い（公開版の取得が済んでいない）事で、製品の合否ではない。rig.ts は /proc の無い host（macOS）では 0.13.0 の後始末ができないとして投げる作りで、Linux で npm run test:version-mix から流す物。流した後の残り process は 0、~/.agent-messenger の一覧は変化なし、worktree は dirty=0。
- 候補: code の候補は 05934933。それより後の commit は文書だけ（下の行に差の file を書く）。
- 未実施・未検証: 実 SDK / 実 plugin の受入、実際の受信先 cap での request-id の相関、CI・Linux、旧版混在の test（version-mix）。
- 残作業・阻害要因: 実 API の 1 往復は #123 側（203 の既存の正規認証経路）の担当の成果待ち。この session からは進めない。
- 再開の手順: cd wt-bt-k-a-91 && git status -sb && git log --oneline -4 → mcp__agent-messenger__check_messages → #90 / #123 の新しい comment と accept 用の branch を読む → sam / sam-http の指示が無ければ code は変えない。
- 05934933 から、この追記の前の HEAD までに変わった file: docs/handoff.md 

### 2026-12-24 02:4xZ 更新: Draft PR #168 の作成と、#90・#123 の報告の受領（直前の「02:3xZ 更新」の節より新しい。この節が最新。jai-BT-K-A、worktree wt-bt-k-a-91、branch feat/kuroco-rc2-integration-91）

- 実施:
  - sam-http の指示を受けて、統合候補の Draft PR #168（`feat/kuroco-rc2-integration-91` → `develop`、https://github.com/unagents/bantou/pull/168 ）を作成した。作成時の head は 26652d26、code の候補は 05934933（それより後の commit は `docs/handoff.md` だけ）。merge・release・npm publish はしていない。
  - 1 回目の作成コマンドは `sh` が `<( )` を解釈できず構文エラー（終了コード 2）で、`gh pr create` まで進まなかった。2 回目で作成した。
  - PR の本文に、固定コード SHA、合流済みの PR、確認済みの範囲、#90 と #123 の報告の写し、未達・未検証、非同梱の確認を書いた。#123 の節は作成後に `gh pr edit` で足した。
- 確認できた事実:
  - PR #168 は draft=true、base=develop。作成直後は mergeable=MERGEABLE・state=CLEAN。本文は送った物と読み戻しが一致した（末尾の空行を除く）。
  - 非同梱（新しい pack は作っていない）: この branch の `packages/server/package.json` は `files` が `bin`・`.output`・`protocol`、`dependencies` は空。`packages/desktop/scripts/release.sh` は develop との差に無い。既存の pack（fb98a4ed で作成、sha256 e1276ead…、544 file）は `agent-plugin` を含む path が 0 件、`jai` を含む path が 3 件（`bin/jai-entry.mjs`・`bin/jai-session.mjs`・`bin/jai-entry.d.mts`）、`@kuroco` を含む path が 23 件。05934933 から作った pack での確認は未実施。
- 受けた報告（どちらも担当 session の報告の写しで、jai-BT-K-A は証跡を読み直していない）:
  - #90 実 pack 受入（jai-BT-K-PACK、02:34Z、基点 05934933 の専用 worktree `.scratch/bt-k-pack-90/wt`、darwin-arm64）: digest 一致・違う digest の拒否・load・`createAgent({})`・model key（claude 2/2、codex 2/2、jai 23/23）は node・bun とも FAIL 0。実 query / abort（node だけ、各 1 回）は Claude 合格、JAI 合格、Codex 未達（result の type が error、reason は記録が無く不明、流し直していない）。JAI plugin は `createAgent` の options に `env` が在ると「Unsupported option: env」（category=start、code=create_failed）で失敗し、`cwd` だけなら通った。報告で未確認とされた物: bun での実 query、JAI の darwin-arm64 以外の pack、Center / Server に接合した実 API 受入。証跡は `.scratch/bt-k-pack-90/`（commit・push 無し）。
  - #123 最小受入（jai-BT-K-UI、02:34Z、候補 0593493、203 の隔離検証環境の Center :17910、GraphQL 直接）: model 選択は達成（一覧に無い model は `agentCode=unknown_model` で断り、sonnet は成功）。cap 起動は state=starting で launch-gate の信頼の確認で止まり、connected は未到達。未達は Server worker の実経路（検証用 Center に Server が 0 件）、実 Web の画面、JAI（Kuroco）の model 選択（jai は SDK 未配置で unavailable）。記録は作業 Mac の `.scratch/bt-k-ui-123/notes/accept-123-20261224T0234Z.md`（git 管理外）。
- 変更ファイル: この `docs/handoff.md` だけ（code・試験の変更は無い）。repo の外では PR #168 の作成と本文の更新。
- 試験・検証: この更新では試験を流していない。PR の本文の数字は `docs/handoff.md` に記録した時点の物で、05934933 での流し直しではない。
- 残作業・阻害要因（完了ではない）:
  1. Center / Server に接合した実 API 受入、Server worker の実経路、cap 起動の connected までの到達、実 Web の画面。
  2. Codex の実 query が error になった理由の確認。
  3. JAI へ `env` を渡す経路の扱い。この branch では調べておらず、直してもいない。
  4. 実際の受信先 cap での `request-id` の相関、CI、Linux。
  5. 旧版混在の test（`npm run test:version-mix`）は公開版の取得が済んでおらず、合否の根拠が無い。
  6. PR #168 を draft から外す・merge する判断は sam / sam-http に在る。
- 再開の手順: `cd wt-bt-k-a-91 && git status -sb && git log --oneline -4` → `gh pr view 168 --repo unagents/bantou --json isDraft,state,headRefOid,mergeable` → `mcp__agent-messenger__check_messages` で sam / sam-http の指示を読む → 指示が在る物だけ進める（追加修正は 02:30Z の指示で止めている）。

- **更新（2026-12-24T02:39Z）— #90 で報告された「Unsupported option: env」が Bantou のどの経路に当たるかの読み（code の読みだけ。実行はしていない。jai-BT-K-A、worktree `wt-bt-k-a-91`、branch `feat/kuroco-rc2-integration-91`、読んだ時の HEAD 8485d843）**:
  - 経緯: jai-BT-K-PACK の #90 実 pack 受入の報告（02:34Z）に「JAI plugin は `createAgent` の options に `env` が在ると Unsupported option: env（category=start、code=create_failed）で失敗する。`cwd` だけなら通った」と在った。sam-http の指示で追加修正は止めているので、code・試験は変えていない。
  - 読んだ事実:
    - Server: `packages/server/server/utils/bantou/kuroco-agent.ts` 77 行は `req.env` が定義されている時だけ Options に `env` を載せる。`worker.ts` 239 行は `env` を常に組むので、Kuroco の配置済みエージェントを worker で起こす時は Options に `env` が載る。
    - Server: `kuroco-agent.ts` 204・218 行の `RESERVED_IDS`（`claude`・`codex`・`jai`）により、台帳に同じ id の物が在っても Kuroco の物は載せず、既存の plugin を使う。
    - JAI の既存の経路: `packages/agent-bridge/src/plugins/jai/common.ts` 119〜126 行で `env` は子 process の env として渡り、SDK へ渡す options（135〜144 行）と `session-child.ts` 134〜137 行の `sdk.query` の options に `env` は無い。`packages/center/src/agents/jai` と `packages/agent-bridge/src/plugins/jai` に `kuroco` の文字は 0 件。
    - Center: `packages/center/src/agents/kuroco-conversation.ts` 139 行は常に `env: req.env` を載せる。`kurocoAgent` を呼ぶのは `agents/claude/conversation.ts` 48 行と `agents/codex/conversation.ts` 58 行（`overrides.kuroco` が在る時）だけ。
  - 読みから言える事（未検証）: 今の branch では、id `jai` の実行は Kuroco の Model の作成を通らない。報告の失敗に当たり得るのは、Kuroco の JAI pack を `jai` 以外の id で配置して `agents.allowed` に入れ、Server の worker で起こす場合。
  - 未確認: (1) 上の場合に実際に失敗するか（実行していない）。(2) Kuroco の Claude・Codex の pack が `env` 付きの Options を受けるか（#90 の報告は `createAgent({})` と実 query の合否だけで、渡した options は書かれていない）。(3) Codex の実 query の未達（reason 不明）と `env` の関係。
  - 変更ファイル: この `docs/handoff.md` だけ。
  - 残作業・阻害要因: JAI の pack を Kuroco の経路で使う設計にするなら、`env` を落とすか別の口で渡すかの判断が要る（sam / sam-http の指示待ち。勝手に直さない）。他の残作業は直前の更新のまま。
  - 再開の手順: `cd wt-bt-k-a-91 && git status -sb && git log --oneline -4` → `mcp__agent-messenger__check_messages` → 指示が来たら `kuroco-agent.ts` 69〜86 行の `buildOptions` と `kuroco-conversation.ts` 137〜145 行から始める。

- **更新（2026-12-24T02:53Z）— Kuroco の plugin が env を未対応と明示した時の作り直しを `createKurocoModel` に入れた（jai-BT-K-A、worktree `wt-bt-k-a-91`、branch `feat/kuroco-rc2-integration-91`）。直前の 02:39Z の更新（読みだけ・code 未変更）より新しい状態**:
  - 実施内容: `packages/agent-bridge/src/kuroco/connect.ts` の `createKurocoModel` で、`createAgent` が「Unsupported option: env」を含む失敗を投げ、かつ `env` を渡していた時だけ、`env` を外して 1 回だけ作り直す。他の失敗・他の option の未対応はそのまま投げる。渡された options は書き換えない。`KurocoModelRequest` に記録用の `onDroppedOption?` を足した。
  - 根拠として読んだ事実: `@kuroco/contract` の `framework.d.ts` 45〜57 行。`Options` に `env?` が在り、「未対応の項目は各 plugin が明示する（notice か失敗）」と書かれている。`AgentInfo` から pack が受ける option を事前に知る口は見つからなかった。
  - 変更ファイル: `packages/agent-bridge/src/kuroco/connect.ts`、`packages/agent-bridge/test/kuroco/connect.test.ts`（試験 1 件を追加）、この `docs/handoff.md`。
  - 検証（実施・合格）: `connect.test.ts` 20/20、Center の `conversation-kuroco.test.ts`・`conversation-kuroco-sessions.test.ts` 20/20、Server の `kuroco-agent.test.ts` 9/9、`kuroco-agent-host.test.ts` 4/4、agent-bridge と Center の `tsc --noEmit` exit 0。
  - 検証（失敗が残る）: agent-bridge の全試験（npm test）は、変更ありで 2 回とも 1107 件中 1 件が失敗（`test/plugins/jai/sdk-driver.test.ts` 114 行、「SDK driver: 子が stdin だけを閉じて生きている時、書けない事が writable に出て、interrupt は時間切れを待たず not_sent」）。変更 2 file を退避した状態（HEAD 9fe98ff7）の全試験でも、失敗は同じ 1 件だけだった。数字はこの節の末尾の行。この失敗の原因は調べていない。直していない。
  - 未実施・未検証: (1) 実物の JAI pack での実行（失敗の文言は jai-BT-K-PACK の報告の文字列に合わせただけで、実 pack では確かめていない）。(2) Server の typecheck（`nuxt prepare` 付き）と Server・Center の全試験。(3) `onDroppedOption` は Center・Server のどちらからも渡していないので、env を外した事は notice にも log にも出ない。(4) env を外した JAI pack が、Bantou の渡したかった env（認証・SDK の置き場など）無しで正しく動くか。(5) Center の `sessions.ts` 670 行は jai の会話を Kuroco の実行の対象外として断るままで、変えていない。(6) 上の SDK driver の試験の失敗の原因、他の環境・main でも出るか。
  - 残作業・阻害要因: 上の (1)(3)(4)(6) の扱いは sam / sam-http の判断待ち。Draft PR #168 の本文にはこの変更をまだ書いていない。
  - 再開の手順: `cd wt-bt-k-a-91 && git status -sb && git log --oneline -4` → `mcp__agent-messenger__check_messages` → 指示が来たら `connect.ts` 31〜47 行と、呼ぶ側の `kuroco-agent.ts` 135 行・`kuroco-conversation.ts` 169〜170 行から始める。SDK driver の失敗を調べるなら `cd packages/agent-bridge && node --import tsx --test test/plugins/jai/sdk-driver.test.ts` から。
  - 数字: 変更なし（9fe98ff7）の全試験 exit=1 tests 1106 pass 1105 fail 1 ／変更ありの sdk-driver.test.ts 単独 3 回（exit/pass fail）= 1/pass 17 fail 1 | 1/pass 17 fail 1 | 1/pass 17 fail 1 | 

- **更新（2026-12-24T02:53Z）— env の扱いを「空の env だけ外す・値の入った env は断る」へ直した（jai-BT-K-A、worktree `wt-bt-k-a-91`、branch `feat/kuroco-rc2-integration-91`）。02:53Z の更新（env を値ごと外して作り直す）は古い状態で、この節が最新**:
  - 経緯: sam-http の 02:51Z の指示。env を黙って落とすのは契約違反の恐れが在るので、空の env だけ省略可、値の入った env は未対応を明示して断る。認証などの env を失ったまま実行しない。
  - 実施内容: `packages/agent-bridge/src/kuroco/connect.ts` の `createKurocoModel`。`createAgent` が「Unsupported option: env」を含む失敗を投げた時、渡した env が空（key 0 件）なら env を外して 1 回だけ作り直す。env に 1 件でも入っていれば作り直さず、`code: "kuroco_env_unsupported"`・`agent`・`modelKey`・`option: "env"`・`cause`（元の失敗）を持つ Error を投げる。文言には env の件数だけを入れ、値と key の名前は入れない。
  - 変更ファイル: `packages/agent-bridge/src/kuroco/connect.ts`、`packages/agent-bridge/test/kuroco/connect.test.ts`（02:53Z に足した試験 1 件を置き換え）、この `docs/handoff.md`。
  - 検証（実施）: この節の末尾の「数字」の行。走らせたのは Kuroco の試験と agent-bridge の `tsc --noEmit` だけ。
  - 未実施・未検証: (1) この修正の後の agent-bridge の全試験（指示により走らせていない。直前の実数は、変更あり 2fe36d65 の手前で 1107 件中 1 件失敗、基点 9fe98ff7 で 1106 件中 1 件失敗、どちらも `test/plugins/jai/sdk-driver.test.ts` 114 行の同じ 1 件。原因は調べておらず、直していない）。(2) Center の typecheck、Server の typecheck、Server・Center の全試験。(3) 実物の JAI pack での実行。失敗の文言は jai-BT-K-PACK の報告の文字列に合わせただけ。(4) Server の `worker.ts` 239 行は env を常に組むので、env を受けない pack を worker で起こすと、env が空でない限りこの Error で止まる見込み（読みだけ。実行していない）。
  - 未達: JAI を Kuroco の実経路に載せる配線はしていない。Center の `sessions.ts` 670 行は jai の会話を Kuroco の実行の対象外として断るままで、Server は `RESERVED_IDS` により id `jai` を既存の plugin で動かす。完全移行は未達。
  - 残作業・阻害要因: JAI の pack が env を受けないまま、認証などをどの口で渡すかの設計（Kuroco の側の対応か、別の option か）が決まっていない。`onDroppedOption` は Center・Server のどちらからも渡していない（空の env を外した事は notice に出ない）。SDK driver の試験の失敗の原因。
  - 再開の手順: `cd wt-bt-k-a-91 && git status -sb && git log --oneline -4` → `mcp__agent-messenger__check_messages` → `connect.ts` の `createKurocoModel` の catch 節と、呼ぶ側の `kuroco-agent.ts` 135 行・`kuroco-conversation.ts` 169〜170 行、jai を断る `packages/center/src/sessions.ts` 670 行から始める。
  - 数字: agent-bridge connect.test.ts exit=0 tests 20 pass 20 fail 0／Center conversation-kuroco 2 file exit=0 tests 20 pass 20 fail 0／Server kuroco-agent・kuroco-agent-host exit=0 tests 13 pass 13 fail 0／agent-bridge tsc exit=0（この行は 02:53Z の書き込みで shell の変数展開の誤りにより壊れていたので、同じ実行の stdout の実数で書き直した）

- **更新（2026-12-24T04:05Z）— JAI の会話を Kuroco の Model で動かす分岐を Center に入れた（jai-BT-K-A、worktree `wt-bt-k-a-91`、branch `feat/jai-kuroco-wiring-91`、基点 64226eb8。local だけで push していない）。直前の 02:53Z の節の「未達: JAI を Kuroco の実経路に載せる配線はしていない」は Center の会話の道については古い状態で、この節が最新。Server の側は変えていない**:
  - 経緯: sam-http の 03:50Z・03:56Z の指示（Codex pack の model の整合は jai-BT-K-PACK、JAI 配線は並列で継続）。
  - 実施内容:
    - `packages/center/src/sessions.ts` 670 行: Kuroco を採用した session の種類の断りから `jai` を外した（claude・codex・jai 以外は今までどおり断る）。
    - `packages/center/src/agents/jai/conversation.ts`: `overrides.kuroco` が在る時は、子 process（jai-session）を起こさず、claude・codex と同じく `createRegistry` + `createAgentConversation` + `kurocoAgent` で動かす。manifest は id `jai`・transport `native-sdk` をこの file の中に直に書いた（agent-bridge の jai の plugin の manifest は使っていない）。request には `cwd`・`modelValue`（起動の組み立ての model）・`env: jaiChildEnv(i.env)`・`instructions`・`permissionPolicy`・`resumeRef` を載せる。`overrides.kuroco` が無い時の道は変えていない。
    - `packages/center/test/conversation-kuroco-sessions.test.ts`: jai の試験 1 件を追加。rig の `namedAgentInfo` に `jai` を足した。JAI の SDK が無い host でも通る様、試験の間だけ `descriptorOf("jai").probe` を差し替えて終わりに戻す（`session-agent-option.test.ts` と同じ方法）。
  - 検証（実施・合格。SDK は偽物）: `conversation-kuroco-sessions.test.ts` 5/5、`conversation-kuroco.test.ts`・`session-agent-option.test.ts` 19/19、jai の既存の試験 5 file（`jai-supervisor`・`jai-adapter`・`jai-context-usage`・`jai-mcp-transport`・`agent-catalog-jai`）47/47、`kuroco-port-values.test.ts`・`kuroco-sdk.test.ts` 3/3、Center の `bun run typecheck`（`tsc --noEmit`）exit 0。
  - 未実施・未検証:
    1. 実物の JAI pack での実行。試験は偽の SDK で、実 pack・実 API では 1 回も動かしていない。
    2. env の扱い。この分岐は `jaiChildEnv(i.env)` を request の env に載せる。`createKurocoModel`（02:53Z の節）は、pack が「Unsupported option: env」を返し、かつ env に 1 件でも値が在る時は `kuroco_env_unsupported` で断る。jai-BT-K-PACK の 02:34Z の報告どおり JAI pack が env を受けないなら、実 pack ではこの分岐の起動が断られる見込み（code の読みからの推定。実行で確かめていない）。認証などをどの口で渡すかは未決のまま。
    3. Center の全試験、agent-bridge の全試験、Server の試験・typecheck はこの変更の後に走らせていない。
    4. 一時チャットは Kuroco を採用した session では断るまま（`sessions.ts` 573 行。変えていない）。
    5. manifest の capabilities（`usage: false` など）は実 pack の能力と照らしていない。`modelValue` は Kuroco の Options に写す先が無く、`kurocoAgent` の notice に出るだけ。
    6. Server は `RESERVED_IDS` により id `jai` を既存の plugin で動かすまま。
  - 変更ファイル: `packages/center/src/agents/jai/conversation.ts`、`packages/center/src/sessions.ts`、`packages/center/test/conversation-kuroco-sessions.test.ts`、この `docs/handoff.md`。
  - 残作業・阻害要因: 上の 1・2 が実経路の合否を決める。env の設計（空で渡す・別の option・pack の側の対応）は sam / sam-http の判断待ち。この branch を `feat/kuroco-rc2-integration-91`（Draft PR #168）へ入れるか、別 PR にするかも判断待ち。Codex pack の model の整合は jai-BT-K-PACK が `fix/codex-pack-model-90` で担当（gpt-6.3-astra を明示既定値、実 API の成功は未達）。
  - 再開の手順: `cd wt-bt-k-a-91 && git status -sb && git log --oneline -4`（branch は `feat/jai-kuroco-wiring-91`）→ `mcp__agent-messenger__check_messages` → `cd packages/center && node --import tsx --test test/conversation-kuroco-sessions.test.ts` で 5/5 を確かめる → env の判断が来たら `agents/jai/conversation.ts` の request の `env` の行と `packages/agent-bridge/src/kuroco/connect.ts` の `createKurocoModel` の catch 節から始める。

- **更新（2026-12-24T04:12Z）— JAI の Kuroco 経路の env を直した（jai-BT-K-A、worktree `wt-bt-k-a-91`、branch `feat/jai-kuroco-wiring-91`、commit 60d0c34d、基点 64226eb8。この節を書いた時点では local だけで push していない）。直前の 04:05Z の節の「request には `env: jaiChildEnv(i.env)` を載せる」と「未実施・未検証 2」の前提は古い状態で、この節が最新**:
  - 経緯: sam-http の指示（message 811762）。旧い子 process 専用の env を Kuroco の道へ持ち込まない。
  - 実施内容: `packages/center/src/agents/jai/conversation.ts` の Kuroco の分岐で、request の `env` を `jaiChildEnv(i.env)` から、`i.env` のうち値が文字列の物だけをそのまま渡す形へ変えた（1 か所）。`jaiChildEnv`（addon・SDK の場所を足す）は `overrides.kuroco` が無い時の子 process の道だけで使う。他の file は変えていない。
  - 検証（実施・合格。SDK は偽物）: commit 60d0c34d の上で、Center の `bun run typecheck`（`tsc --noEmit`）exit 0／`conversation-kuroco-sessions.test.ts`・`conversation-kuroco.test.ts`・`session-agent-option.test.ts` 24 件中 24 pass／`jai-supervisor`・`jai-adapter`・`jai-context-usage`・`jai-mcp-transport`・`agent-catalog-jai`・`kuroco-port-values`・`kuroco-sdk` の 7 file 50 件中 50 pass。
  - 未実施・未検証:
    1. 実物の JAI pack・実 API での実行は 1 回もしていない。
    2. 利用者の env が空でなく、pack が env を受けない時は、`packages/agent-bridge/src/kuroco/connect.ts` の `createKurocoModel` が `kuroco_env_unsupported` で断る見込み（code の読みからの推定。実行で確かめていない）。env が空の時に起動が通るかも実 pack では確かめていない。認証などをどの口で渡すかは未決のまま。
    3. env の中身が request にそのまま載る事を直に検査する試験は足していない（既存の試験が通る事だけを確かめた）。
    4. Center の全試験、agent-bridge の全試験、Server の試験・typecheck はこの変更の後に走らせていない。
    5. 04:05Z の節の未実施 4〜6（一時チャット、manifest の capabilities、Server の `RESERVED_IDS`）はそのまま。
  - 関連（他担当。親の側では未検証）: jai-BT-K-PACK が #90 の実装完了を報告した（branch `fix/codex-pack-model-90`、手元の commit d2198e12、push なし）。PACK の報告では、write-set の外で gpt-5.4 を前提にした試験が壊れる（agent-bridge 1 件、center 5 file 43 件）。sam-http の指示により、親は PACK の差分を重複して編集せず、`test/plugins/jai/sdk-driver.test.ts` の 1 件の失敗にも触れていない（原因は未調査）。
  - 変更ファイル: `packages/center/src/agents/jai/conversation.ts`、この `docs/handoff.md`。
  - 残作業・阻害要因: この branch を `feat/kuroco-rc2-integration-91`（Draft PR #168）へ合流して push する事（sam-http の 04:05:57Z の判断で可。この節の時点では未実施）。実 pack での確認と env の設計は未決。
  - 再開の手順: `cd wt-bt-k-a-91 && git status -sb && git log --oneline -5` → `git fetch origin feat/kuroco-rc2-integration-91 && git rev-list --count HEAD..origin/feat/kuroco-rc2-integration-91`（0 なら早送りで合流できる）→ `mcp__agent-messenger__check_messages` → 合流が済んでいなければ `git push origin HEAD:feat/kuroco-rc2-integration-91`（force は使わない）→ `gh pr view 168 --json headRefOid` で先端を確かめ、sam-http へ報告する。

- **更新（2026-12-24T04:20Z）— JAI の Kuroco 配線の 3 commit を統合 branch へ push した（jai-BT-K-A、worktree `wt-bt-k-a-91`、local の branch `feat/jai-kuroco-wiring-91`）。直前の 04:12Z の節の「local だけで push していない」「残作業: 合流して push する事」は古い状態で、この節が最新**:
  - 経緯: sam-http の 04:05:57Z の判断（PR #168 の branch へ通常合流・push 可）。
  - 実施内容: `git push origin HEAD:feat/kuroco-rc2-integration-91`（force なし、早送り）。remote の先端は 64226eb8 → a937a669（84ca5972・60d0c34d・a937a669 の 3 commit）。code の変更はこの節では無い。
  - 確認できた事実: push の終了コード 0、push 後の `git fetch` で remote の先端 a937a669。push の直後の `gh pr view 168` は headRefOid が 64226eb8 のままだった。数秒後に取り直した値は a937a669（a937a669 でなければ PR の側への反映は未確認）。PR #168 は OPEN・Draft・base `develop`。`gh pr checks 168` は「no checks reported」で、CI の結果は無い。
  - 未実施・未検証: この節の追記の commit（a937a669 の次）の push の結果はこの節には書けない。`git fetch origin feat/kuroco-rc2-integration-91 && git rev-parse --short=8 FETCH_HEAD` で確かめる事。CI は走っていない。04:12Z の節の未実施 1〜5（実 pack・実 API、env が空でない時の扱い、env を直に検査する試験、全試験、04:05Z の 4〜6）はそのまま。
  - 変更ファイル: この `docs/handoff.md` だけ。
  - 残作業・阻害要因: 実 pack での確認と env の設計は未決。jai-BT-K-PACK の #90（`fix/codex-pack-model-90`、d2198e12）の合流と、write-set の外で壊れる試験の扱いは sam-http の判断に従う（親は PACK の差分を重複して編集しない）。
  - 再開の手順: `cd wt-bt-k-a-91 && git status -sb && git log --oneline -5` → `git fetch origin feat/kuroco-rc2-integration-91 && git rev-list --left-right --count HEAD...FETCH_HEAD`（0 0 なら remote と同じ）→ `gh pr view 168 --json headRefOid,isDraft,state` → `mcp__agent-messenger__check_messages` で sam-http の次の指示を読む。

- **更新（2026-12-24T04:25Z）— Server で `jai` を Kuroco の配置済みエージェントへ切り替える選択を入れ、SDK 0.10.1 の候補 pack を手元で作って検査した（jai-BT-K-A、worktree `wt-bt-k-a-91`、local の branch `feat/jai-kuroco-wiring-91`、commit 7eab8ac5。この節を書いた時点では local だけで push していない）。直前の 04:20Z の節の「未実施 5（Server の `RESERVED_IDS`）」は古い状態で、この節が最新**:
  - 経緯: sam-http の 04:12Z の指示（実 pack の確認、env の差分試験、Server の JAI Kuroco 選択と `RESERVED_IDS` の排他）。
  - 実施内容（Server、commit 7eab8ac5）: `kuroco-agent.ts` に `KUROCO_PREFERRED_IDS = ["jai"]` と `withKurocoAgents` の `prefer` を足した。prefer の id は、Kuroco の台帳に在る間は Kuroco の物を載せ、既存の plugin は同じ id では使わない。台帳に無ければ既存の plugin のまま。`ids()`・`manifests()` は同じ id を 1 件だけ返す。`create()` は prefer の id に限り、呼ぶ度に今の経路の instance を選ぶ（`agents.ts` が probe 用の instance を id ごとに保持するため）。`agents.ts` は `prefer: KUROCO_PREFERRED_IDS` を渡すだけ。`claude`・`codex` の予約は変えていない。
  - 実施内容（plugin、bantou の repo の外）: `.scratch/bt-k-jai/plugin-wt-sdk0101`（branch `feat/kuroco-jai-sdk-0.10.1`、基点 1dcb4c1、local の commit 702fadcd、push なし）で SDK の固定値を 0.6.0 → 0.10.1（sha256 dcdc0e0b…）に替えた（`scripts/build.mjs`・`fetch-sdk.mjs`・`pack-check.mjs`・`package.json`・`package-lock.json`）。
  - 確認できた事実（Server）: 対象 3 file（`kuroco-agent.test.ts`・`kuroco-agent-host.test.ts`・`agents-jai.test.ts`）は 22 件中 22 pass。`npm test`（packages/server）は tests 558・pass 557・fail 0・skipped 1。`npm run typecheck` は終了コード 0。試験は偽の SDK で、実 plugin・実 API は呼んでいない。
  - 確認できた事実（plugin）: `npm test` は 152 件中 152 pass。4 対象（darwin-arm64・darwin-x64・linux-arm64・linux-x64）の build は終了コード 0、source は 702fadcd・dirty=false。`pack-check --dir=dist`（`--write` 無し）は PASS 49・FAIL 0・SKIP 2。`pack-load-check`（darwin-arm64）は node・bun とも PASS 8・FAIL 0。SDK の型の差は 0.6.0 → 0.10.1 で `types.d.ts` の 54 行。
  - 未実施・未検証: 1. 実 API の query・abort（候補 pack では 1 回も呼んでいない）。2. env の差分試験（0.10.1 の pack が env を受けるかは実行では未確認）。3. 候補 pack の公開・`--write` の記録・plugin の branch の push。4. plugin の repo の `docs/handoff.md` への追記。5. Server の実機（配置済みの `jai` を実際の台帳で選ぶ事）と E2E。6. CI。7. darwin-arm64 以外の対象での `pack-load-check`。
  - 変更ファイル: `packages/server/server/utils/bantou/kuroco-agent.ts`、`packages/server/server/utils/bantou/agents.ts`、`packages/server/test/server/utils/bantou/kuroco-agent-host.test.ts`、この `docs/handoff.md`。
  - 残作業・阻害要因: この branch の push（PR #168 の branch へ）。実 API の実行は README の定めで承認済みの隔離 Project 環境に限られ、sam-http の判断が要る。
  - 再開の手順: `cd wt-bt-k-a-91 && git status -sb && git log --oneline -5` → `git fetch origin feat/kuroco-rc2-integration-91 && git rev-list --left-right --count HEAD...FETCH_HEAD` → `cd packages/server && npm test && npm run typecheck` → `mcp__agent-messenger__check_messages` → 実 API の可否を sam に確かめてから、`.scratch/bt-k-jai/plugin-wt-sdk0101/dist` の候補 pack で短い query・abort と env の差分試験へ進む。

- **更新（2026-12-24T04:26Z）— Server の `jai` の Kuroco 選択（7eab8ac5）と引継ぎの追記（d927f771）を統合 branch へ push した（jai-BT-K-A、worktree `wt-bt-k-a-91`、local の branch `feat/jai-kuroco-wiring-91`）。直前の 04:25Z の節の「local だけで push していない」「残作業: この branch の push」は古い状態で、この節が最新**:
  - 実施内容: `git push origin HEAD:feat/kuroco-rc2-integration-91`（force なし、早送り）。remote の先端は d969914b → d927f771。code の変更はこの節では無い。
  - 確認できた事実: push の終了コード 0、push 後の `git fetch` で remote の先端 d927f771、手元との差 0/0。`gh pr view 168` の headRefOid は d927f771、PR は Draft・OPEN。CI は check（center など）が始まった所までを見た。
  - 未実施・未検証: CI の結論（この節の時点では未確認）。この節の追記の commit の push の結果はこの節には書けない（`git fetch origin feat/kuroco-rc2-integration-91 && git rev-parse --short=8 FETCH_HEAD` で確かめる事）。04:25Z の節の未実施 1〜7（実 API の query・abort、env の差分試験、候補 pack の公開と plugin の branch の push、plugin の repo の handoff、Server の実機と E2E、darwin-arm64 以外の `pack-load-check`）はそのまま。
  - 変更ファイル: この `docs/handoff.md` だけ。
  - 残作業・阻害要因: 実 API の実行の可否（README の定めで承認済みの隔離 Project 環境に限る）を sam に確かめている。答えが出るまで実 API は呼ばない。
  - 再開の手順: `cd wt-bt-k-a-91 && git status -sb && git log --oneline -5` → `git fetch origin feat/kuroco-rc2-integration-91 && git rev-list --left-right --count HEAD...FETCH_HEAD` → `gh pr checks 168` → `mcp__agent-messenger__check_messages` → 実 API の可が出たら `.scratch/bt-k-jai/plugin-wt-sdk0101/dist` の候補 pack で短い query・abort と env の差分試験へ進む。

- **更新（2026-12-24T04:34Z）— SDK 0.10.1 の候補 pack で、203 の隔離場所から実 API の短い query・abort と env の差分試験を 1 回流した（jai-BT-K-A、worktree `wt-bt-k-a-91`、local の branch `feat/jai-kuroco-wiring-91`）。04:25Z・04:26Z の節の「未実施 1（実 API の query・abort）」「未実施 2（env の差分試験）」は古い状態で、この節が最新**:
  - 経緯: sam-http の 04:27Z の可（203 の隔離環境、組込 Project 認証）の範囲で実行した。
  - 実施内容: 203 の `~/bantou-verify/bt-k-a` を新しく作り、候補 pack（linux-x64、sha256 1a7c3ee1…、source 702fadcd）、`@kuroco/runtime`・`@kuroco/contract` 0.1.0-rc.2、一時 script `real-203.mjs` を置いた。`env -i`（HOME=検証用 HOME、PATH=/usr/bin:/bin、LC_ALL）で node 22.22.0 から 1 回実行した。pack は 127.0.0.1 の HTTPS で取得して登録した。実 API の query は 2 回（短い query 1 回、abort 用 1 回）。bantou の repo の code は変えていない。
  - 確認できた事実（script の出力）: clean-placement PASS（配置先の親に見える zod・@jai-tools 0 件）。load PASS（登録 `["jai"]`、models 23 / evidence 23、既定 key `GPT-6.1 Sol`）。real-query PASS（result の type=success、固定文字列の応答=true、kinds は status 1・assistant_block 1・result 1、終了後の abort=ok、3076ms）。real-abort PASS（abort の契機は最初の message（status）、abort=ok、result の type=aborted、abort から列の終了まで 2ms、全体 29ms）。env-absent PASS（env を渡さなければ createAgent と model の作成が通る）。
  - 確認できた事実（env）: `env: {}` と `env: { BT_K_A_SYNTHETIC: '1' }` は、どちらも model を作る段で拒否された（category=start、code=create_failed、message=`Unsupported option: env (the JAI SDK has no such setting)`）。createAgent の段では拒否されていない。script はこの 2 件を FAIL と出した（判定条件を code・message に `unsupported_option` という文字列が在る事にしていたため。実際の code は `create_failed`）。そのため script 全体は NG（PASS 5・FAIL 2・NOTE 0、run_exit=1）。
  - 確認できた事実（203 の状態）: 実行後、`bantou-verify-center`・`bantou-verify-broker`・`bantou-center` は 3 つとも active。`~/bantou-verify/state/agents.json` の時刻は 03:33 のまま。`~/bantou-verify/bt-k-a` には `pack`・`real-203.mjs`・`rt` が残っている（`work` は script が消した）。
  - 未実施・未検証: 1. 応答の本文が流れている途中での abort（今回は status の直後で、assistant の出力は 1 件も出ていない）。2. script の env の判定条件の修正と再実行。3. Server（`kuroco-agent.ts`）が env を渡す・渡さないの確認と、渡している場合の対処。4. 候補 pack の公開・`--write` の記録・plugin の branch の push。5. plugin の repo の `docs/handoff.md` への追記。6. Server の実機（配置済みの `jai` を実際の台帳で選ぶ事）と E2E。7. PR #168 の CI の結論。8. darwin-arm64 以外の対象での `pack-load-check`。9. 203 の `~/bantou-verify/bt-k-a` の片付け。
  - 変更ファイル: この `docs/handoff.md` だけ。repo の外の一時物は、作業 dir の `.scratch/bt-k-jai/real-203.mjs`（script）と `.scratch/bt-k-jai/real-203.out`（出力）。
  - 残作業・阻害要因: plugin の branch の push と候補 pack の公開は sam の指示待ち。203 の `bt-k-a` を消すかどうかも sam に確かめている。
  - 再開の手順: `cd wt-bt-k-a-91 && git status -sb && git log --oneline -5` → `git fetch origin feat/kuroco-rc2-integration-91 && git rev-list --left-right --count HEAD...FETCH_HEAD` → `cat ../.scratch/bt-k-jai/real-203.out` → `grep -n 'env' packages/server/server/utils/bantou/kuroco-agent.ts`（Server が env を渡すかの確認）→ `mcp__agent-messenger__check_messages`。203 の片付けは可が出てから `ssh 192.168.1.203 'rm -rf ~/bantou-verify/bt-k-a'`。

- **更新（2026-12-24T04:38Z）— env の契約（空の env は省く、空でない env は明示拒否）を plugin と Server の `buildOptions` に入れた。`worker.ts` は未変更で、worker からの `jai` の起動は未解決（jai-BT-K-A、worktree `wt-bt-k-a-91`、local の branch `feat/jai-kuroco-wiring-91`）。直前の節の「未実施 3（Server が env を渡すかの確認）」は古い状態で、この節が最新**:
  - 経緯: sam-http の指示（`env: {}` だけ省略、非空は明示拒否、Server も同じ契約）。
  - 実施内容（plugin、作業 dir の `.scratch/bt-k-jai/plugin-wt-sdk0101`、branch `feat/kuroco-jai-sdk-0.10.1`）: `src/native-session.mjs` の `checkOptions` を、空の `env` は受けて SDK へ渡さない形に変えた。空でない `env` は `unsupported_option` のまま。`test/native-session.test.mjs` の期待を合わせた。local の commit 9cc3d69。push していない（remote に branch は無い）。
  - 実施内容（Server）: `packages/server/server/utils/bantou/kuroco-agent.ts` の `buildOptions` を、空の `env` は Options に入れず、空でない `env` はそのまま渡す形に変えた。`packages/server/test/server/utils/bantou/kuroco-agent.test.ts` に test を 1 件足した。
  - 確認できた事実: plugin の `npm test` は 152 件 pass・fail 0。Server の `kuroco-agent.test.ts`・`kuroco-agent-host.test.ts` は 16 件 pass・fail 0。`tsc --noEmit`（`nuxt prepare` は省いた）の出力に `kuroco-agent` を含む行は 0 件。
  - 確認できた事実（読み取り）: `worker.ts:239` は agent の種類を問わず、`process.env`・`config.session.env`・`BANTOU_WORKER_ID` を合わせた env を渡す。`kuroco-agent.ts` に `onSpawn`・`hooks` の語は無い。`BANTOU_WORKER_ID` を読む `running.ts:210` は process の environ を見る。
  - 未実施・未検証: 1. `worker.ts` の修正（kuroco 経由の agent へ渡す env の方針。案 A: `config.session.env` だけ渡す、案 B: 常に `env: {}`。sam に確認中で、返事は未着）。このままでは worker からの `jai` の起動は拒否になる見込みで、実機では未確認。2. 候補 pack の作り直し（今の pack は sha256 1a7c3ee1…、source 702fadcd で、9cc3d69 を含まない。203 の実行結果は作り直し前の pack の物）。3. 作り直した pack での 203 の再実行と、応答の本文が流れている途中での abort。4. Server の test 全体と `nuxt prepare` 付きの typecheck。5. plugin の branch の push、pack の公開、plugin の repo の `docs/handoff.md` への追記。6. Server の実機・E2E、PR #168 の CI の結論。7. 203 の `~/bantou-verify/bt-k-a` の片付け（sam の可は未着）。
  - 変更ファイル: `packages/server/server/utils/bantou/kuroco-agent.ts`、`packages/server/test/server/utils/bantou/kuroco-agent.test.ts`、この `docs/handoff.md`。
  - 残作業・阻害要因: `worker.ts` の方針、plugin の branch の push、203 の片付けは sam の返事待ち。
  - 再開の手順: `mcp__agent-messenger__check_messages` → 方針が出たら `packages/server/server/utils/bantou/worker.ts` の 239 行目を直し、`cd packages/server && node --import tsx --test --test-timeout=60000 test/server/utils/bantou/worker.test.ts test/server/utils/bantou/worker-pin.test.ts test/server/utils/bantou/kuroco-agent.test.ts` → plugin の pack を作り直す（`cd ../.scratch/bt-k-jai/plugin-wt-sdk0101 && cat package.json` で script を確かめる）→ `cat ../.scratch/bt-k-jai/real-203.out`。

- **更新（2026-12-24T04:43Z）— 案 A を `worker.ts` に入れた: in-process（manifest の `transport: "sdk"` = Kuroco 経由）の agent へは `config.session.env` の明示分だけを渡し、`process.env`・`BANTOU_WORKER_ID` は足さない（jai-BT-K-A、worktree `wt-bt-k-a-91`、local の branch `feat/jai-kuroco-wiring-91`）。直前の 04:38Z の節の「`worker.ts` は未変更」「未実施 1（`worker.ts` の修正。sam に確認中）」は古い状態で、この節が最新**:
  - 経緯: sam-http から案 A（`config.session.env` だけ渡す）の指示を受けた。
  - 実施内容: `packages/server/server/utils/bantou/worker.ts` の `createWorkerJob` で、`agents.registry.manifest(plug).transport === "sdk"` の時だけ env を `config.session.env` の文字列の値だけにした。`cli`・`native-sdk` の経路は今までと同じ env（`stripNpxEnv(process.env)` + `config.session.env` + `BANTOU_WORKER_ID`）。manifest が引けない id は今までと同じ env のまま進み、直後の `create` が投げる。`packages/server/test/server/utils/bantou/worker-kuroco-env.test.ts` を新しく足した（2 件: `session.env` が空なら Options に `env` の欄が無い事、`{ BT_SYNTHETIC: "1" }` ならその 1 件だけが渡る事）。
  - 確認できた事実: 新しい test は 2 件 pass。既存の 6 file（`worker`・`worker-pin`・`worker-v2-revision`・`kuroco-agent`・`kuroco-agent-host`・`child-env`）と合わせて 76 件 pass・fail 0。`npm test`（packages/server）は tests 561・pass 560・fail 0・skipped 1。`npm run typecheck`（`nuxt prepare && tsc --noEmit -p tsconfig.json`）は終了コード 0、`error TS` の行 0 件。試験は偽の SDK で、実 plugin・実 API は呼んでいない。
  - 訂正: packages/server での `npx tsc --noEmit` は TypeScript 本体ではない別の command が動き（「This is not the tsc command you are looking for」、終了コード 1）、型検査になっていなかった。直前の 04:38Z の節の「`tsc --noEmit`（`nuxt prepare` は省いた）の出力に `kuroco-agent` を含む行は 0 件」は同じ呼び方だった可能性が在り、型検査の根拠として扱わない事。型検査は `npm run typecheck` を使う。
  - 未実施・未検証: 1. 実機での worker からの `jai`（Kuroco 経由）の起動（`session.env` が空でない設定では plugin が `unsupported_option` で拒否する。その時の利用者への見え方は未確認）。2. `BANTOU_WORKER_ID` を渡さない事の影響の実機確認（`running.ts:210` は process の environ を見るので、in-process の worker は元から対象外という読み取りだけ）。3. 候補 pack の作り直し（今の pack は source 702fadcd で plugin の 9cc3d69 を含まない）と 203 での再実行。4. plugin の branch の push・候補 pack の公開・plugin の repo の handoff。5. 203 の `~/bantou-verify/bt-k-a` の片付け。6. CI。この節の commit の push の結果はこの節には書けない（`git fetch origin feat/kuroco-rc2-integration-91 && git rev-list --left-right --count HEAD...FETCH_HEAD` で確かめる事）。
  - 変更ファイル: `packages/server/server/utils/bantou/worker.ts`、`packages/server/test/server/utils/bantou/worker-kuroco-env.test.ts`、この `docs/handoff.md`。
  - 残作業・阻害要因: plugin の branch の push、候補 pack の公開、203 の片付けは sam の指示待ち。
  - 再開の手順: `cd wt-bt-k-a-91 && git status -sb && git log --oneline -5` → `git fetch origin feat/kuroco-rc2-integration-91 && git rev-list --left-right --count HEAD...FETCH_HEAD` → `cd packages/server && npm test && npm run typecheck` → `mcp__agent-messenger__check_messages` → 指示に従い、plugin の pack の作り直し（`cd ../.scratch/bt-k-jai/plugin-wt-sdk0101 && cat package.json`）へ進む。

- **更新（2026-12-24T04:44Z）— 案 A の commit dd6f19bd の push と、隔離領域での候補 pack の作り直し（jai-BT-K-A、worktree `wt-bt-k-a-91`、local の branch `feat/jai-kuroco-wiring-91`）。直前の 04:43Z の節の「未実施 3（候補 pack の作り直し）」のうち作り直しは済み、203 での再実行は未実施のまま。「この節の commit の push の結果はこの節には書けない」は古い状態で、この節が最新**:
  - 確認できた事実（push）: dd6f19bd を `origin` の `feat/kuroco-rc2-integration-91` へ通常の push で送った（`d9a70323..dd6f19bd`、push の終了コード 0）。直後の fetch で local の HEAD と remote はどちらも dd6f19bd、ahead/behind は 0/0。差分は `docs/handoff.md`・`worker.ts`・`worker-kuroco-env.test.ts` の 3 file。
  - 確認できた事実（pack）: 作業 dir の `.scratch/bt-k-jai/plugin-wt-sdk0101`（git 対象外の隔離領域、plugin の HEAD 9cc3d695、dirty 0）で `node scripts/build.mjs --target=linux-x64` を実行し、終了コード 0。新しい `dist/jai-linux-x64.tar.gz` は sha256 `e39b357ac66def2f3a0d0d5d71e6b65e94758d1b29c125a465b4c839d5ab0bec`、evidence の `source.commit` は 9cc3d695…、`dirty` false、`synthetic` false、SDK 0.10.1。pack の中の `native-session.mjs` に `key === 'env'` の行が 1 件在る。作り直し前の pack（sha256 1a7c3ee1…、source 702fadcd）は `.scratch/bt-k-jai/pack-702fadcd/` に控えた。
  - 未実施・未検証: 1. 作り直した pack（e39b357a…）の 203 での再実行・実 API での query・abort（203 の実行結果は作り直し前の pack の物）。`pack-check.mjs`・`pack-load-check.mjs` も新しい pack では未実行。2. 実機での worker からの `jai`（Kuroco 経由）の起動。試験は偽の SDK だけ。3. plugin の branch `feat/kuroco-jai-sdk-0.10.1` の push（remote に branch は無い）・pack の公開・plugin の repo の handoff（sam-http の 04:38Z の指示で、実鍵資産の公開と他 repo の commit は不可）。4. 203 の `~/bantou-verify/bt-k-a` の片付け。5. CI（sam-http の指示で待たない）。この節の commit の push の結果はこの節には書けない。
  - 変更ファイル: この `docs/handoff.md` だけ。
  - 残作業・阻害要因: 上の未実施 1〜4 は sam の指示待ち。
  - 再開の手順: `cd wt-bt-k-a-91 && git status -sb && git fetch origin feat/kuroco-rc2-integration-91 && git rev-list --left-right --count HEAD...FETCH_HEAD` → `mcp__agent-messenger__check_messages` → 指示が在れば `shasum -a 256 ../.scratch/bt-k-jai/plugin-wt-sdk0101/dist/jai-linux-x64.tar.gz` で pack を確かめてから 203 の再実行へ進む。

### 2026-12-24 04:56Z 更新: 候補側の実 MCP 受入は不合格（直前の「02:4xZ 更新」の節より新しい。実 MCP 受入についてはこの節が最新。jai-BT-K-A、worktree wt-bt-k-a-91、branch feat/jai-kuroco-wiring-91、HEAD cb2cd539）

契機: sam-http の 04:45Z の指示（候補側の SDK 0.10.1・統合ルートに限り、mcpServers → 取得した tool.description / inputSchema → モデル API に渡る tool 定義 → 実 call を確認。JAI core / SDK 自身の欠落が見えたら Sam へ報告し、Bantou で独自上書きしない。pack 実証は既存隔離のみ、本番無変更）。

#### 実施内容

- 203（192.168.1.203）の既存の隔離場所 `~/bantou-verify/bt-k-a` で、候補 pack（linux-x64、sha256 先頭 1a7c3ee15057）を `env -i`・検証用 HOME で使い、試験を 2 本流した。
  - `mcp-203.mjs`: plugin + Kuroco runtime 経由。Server の buildOptions と同じ変換（配列 → 名前を key にした record）で `mcpServers` を渡した。
  - `sdk-203.mjs`: plugin と Kuroco を通さず、pack 内の `vendor/agent-sdk`（@jai-tools/agent-sdk@0.10.1）の `query` を直接呼んだ。options は plugin と同じ（agent・model=gpt-6.1-sol・project・keepRooms=false・canUseTool=allow）に `mcpServers` 2 件を足した。
- MCP server は試験 script の中に立てた 2 つ（127.0.0.1 の Streamable HTTP、node の子 process の stdio）。それぞれ道具 1 つ（`bt_k_probe_http` / `bt_k_probe_stdio`）を返す。説明文にしか無い値（code）と schema の enum にしか無い値（mode）を引数に要求し、prompt には値を書かない。

#### 確認できた事実（sdk-203.out）

- query 2 回とも `run.completed`。
- 両 server が受けた要求は `initialize` → `notifications/initialized` → `tools/list` だけ。`tools/call` は 0 回。
- 呼べる道具名を列挙させた query の答えに `bt_k_probe_*` は無かった（列挙されたのは `functions.bash`・`functions.read_file` など 23 個と `multi_tool_use.parallel`）。
- 道具を呼べと指示した query の答えは「道具なし」。`tool.*` の event 0 件、`canUseTool` の呼び出し 0 件。
- event は `query.ready`・`run.started`・`turn.started`・`text.delta`・`checkpoint.saved`・`run.completed` だけで、警告・失敗の event は無かった。
- plugin + Kuroco 経由（mcp-203.out）も不合格だった。
- 試験後、203 の既存 unit（bantou-verify-center・bantou-verify-broker・bantou-center）は active、試験 process の残りは 0。

#### 判定と範囲

- 不合格: SDK は MCP server へ接続して `tools/list` までは取るが、モデルの答えに `bt_k_probe_*` が出ず、`tools/call` も 0 回だった。モデル API へ送られた request は観測していないので、道具が request から脱落したとは断定しない（2026-12-24 04:56Z の sam-http の指示で訂正。訂正前は「道具そのものが届いていない」と書いていた）。
- 試験の条件（この条件での結果に限る）: SDK 0.10.1 の `query` を直接、agent・project は plugin と同じ指定、model=gpt-6.1-sol、keepRooms=false、canUseTool=allow、`mcpServers` 2 件（HTTP・stdio）、linux-x64 の addon、`env -i`・検証用 HOME。別の agent・model・harness 指定では試していない。
- sam-http からの連絡（04:56Z、jai-BT-K-A は未確認）: JAI Core の description / schema の欠落は実 TUI でも再現し、PAR-A が 0.10.2 の hotfix 中。
- plugin と Kuroco を通さなくても同じ結果になった。原因の場所（SDK の native addon か JAI の API 側か）は未特定。
- `tools/list` の取得とモデルへの受け渡しは SDK の JS（`dist/*.js`）には無く、native addon（`native/jai-addon.linux-x64.node`）の中にある。addon の文字列に出る source path は `packages/io/src/mcp.rs`・`packages/io/src/mcp_config.rs`・`packages/core/src/tool_registry.rs`・`packages/core/src/tools.rs`・`packages/io/src/chat/client.rs`。binary しか無いので行番号は出せていない。
- Bantou 側での独自上書き・回避の実装はしていない（指示どおり）。

#### 未確認・未実施

- モデル API へ実際に送られた request の tools（JS からは読めない）。
- SDK 定義の道具（`createSdkToolServer`）での同じ試験、別の agent・model・harness 指定での挙動、macOS の addon。
- 現行 203 配備版での原因特定（BT-K-UI の担当。重複させていない）。

#### 変更ファイル

- repo: この節の追記だけ（`docs/handoff.md`）。code の変更なし。
- repo の外に置いた一時物: 手元 `.scratch/bt-k-jai/` の `mcp-203.mjs`・`mcp-203.out`・`sdk-203.mjs`・`sdk-203.out`、手元 `/tmp/bt-k-a-addon.str`、203 の `~/bantou-verify/bt-k-a/` の `mcp-203.mjs`・`sdk-203.mjs`（前回からの `real-203.mjs`・`pack`・`rt` も残っている）。203 の隔離場所の戻し方は `rm -rf ~/bantou-verify/bt-k-a`。

#### 報告と残作業

- Sam（peer `sam`）へ証跡つきで報告済み（JAI 担当に source での確認を依頼したい旨を含む）。返信はまだ読んでいない。
- 残作業: JAI 担当の回答待ち。#135・#85 の実起動・pack 受入は、この不合格が解けるまで MCP の項目を合格にできない。

#### 再開の手順

1. agent-messenger の `check_messages` で Sam・sam-http の返信を読む。
2. 追加の切り分けを指示されたら、`.scratch/bt-k-jai/sdk-203.mjs` を元に（例: `createSdkToolServer` の道具を足す）、203 の `~/bantou-verify/bt-k-a` で `env -i HOME=$HOME/bantou-verify/home PATH=/usr/bin:/bin LC_ALL=C node sdk-203.mjs` を流す。
3. 修正版の SDK が出たら、候補 pack を作り直して `mcp-203.mjs`（plugin + Kuroco 経由）で受入をやり直す。
### 2026-12-24 BT-K-PACK: Codex の固定 pack の model・digest・版の整合（#90、方針の決定待ちで中断）

- branch `fix/codex-pack-model-90`（worktree `wt-bt-k-pack-codex-90`、基点 64226eb8）。この追記の他に変更は無い。push はしていない。
- 状態: 実装は未着手。方針が 1 つに決まらず、親 jai-BT-K-A へ案を送って判断を待っている。
- 読んだ事実（読み取りだけ。codex は起こさず、実 query も流していない）:
  - `packages/agent-plugin/codex/manifest.json` の models は key `GPT-5.4`・`gpt-5.4`（value はどちらも `gpt-5.4`）、defaultModel は `GPT-5.4`、version は `0.1.0-rc.1`。
  - 契約（`vendor/kuroco-contract/dist/src/asset.js` の `checkAssetModels` と `result.js` の `reqString`）: models の `value` は空でない文字列が必須。項目は `key` と `value` だけ。
  - `vendor/kuroco-contract/dist/src/host.d.ts:34` の注記: `listModels` の要素は「検証済みmanifest由来。独自フォールバックなし」。
  - `src/codex.ts:113` の `modelFor(modelValue: string | null)` は null を受ける。`agent-bridge/src/plugins/codex/interactive.ts:149` は modelValue が在る時だけ model を渡す。source と試験と scripts の中に `modelFor(null)` を呼ぶ所は grep で見つからなかった。
  - 実行時の一覧（app-server の `model/list`）を読む経路は `agent-bridge/src/plugins/codex/plugin.ts` の `codexCatalogWithModelList` と `center/src/agent-catalogs.ts` の `refreshCodexCatalog`。固定の一覧は `agent-bridge/src/plugins/codex/models.json`（`gpt-5.4` の 1 件、recommendedModelId も `gpt-5.4`）。
  - `agent-bridge/src/runtime/model-list.ts`・`plugins/codex/app-server-types.ts`・`plugins/codex/model-list.ts` を grep した範囲では、行の既定の印（isDefault / is_default）を読む所は無く、`hidden` だけを読む。
  - 手元の `~/.codex/models_cache.json`（fetched_at 2026-12-24T03:50:46Z、client_version 0.180.0）は 13 件で、`gpt-5.4` は無い。priority 1 は `gpt-6.3-astra`。この file は CLI の内部の cache で、repo の取得経路ではない。手元の `codex --version` は 0.174.0。
  - digest・版の固定値を持つ追跡 file: `packages/agent-plugin/codex/HANDOFF.md:49`（sha256 286e1baa…）と `packages/agent-plugin/codex/scripts/pack.mjs`。`packages/center/src`・`packages/server`・`packages/agent-bridge/src`・`desktop` には grep で見つからなかった。`dist` は追跡していない。
  - `gpt-5.4` を持つ追跡 file は 32 件（agent-bridge の `catalog.test.ts`・`session-model-table.test.ts`、center・protocol・server の試験と fixture を含む）。
- 親へ送った案: A = 固定の一覧（models.json と manifest）の値を替える / B = manifest から CLI の既定（null）を指す / C = 実行時の一覧を Kuroco へ流す。A は値の出所の指定が要る。B と C は契約か write-set の外の変更が要る。
- 検証: 試験も typecheck も走らせていない（変更が無いため）。実 API での成功は未達。
- 作業中の失敗: `.scratch/bt-k-pack-90/cand` に仮の値の候補 pack を作る手は shell の構文 error（終了コード 2）で止まり、build と pack は走っていない。採用しない。
- 再開の手順: 1) agent-messenger で親 jai-BT-K-A の返事を読む。2) 決まった案に沿って `fix/codex-pack-model-90` で実装する。3) `packages/agent-plugin/codex` の build・pack・test と該当の typecheck だけを流す。4) 新旧の digest・version、commit SHA、試験の実数、未検証の項目を親と sam-http へ報告する。

### 2026-12-24 BT-K-PACK: Codex の固定 pack の model を snapshot から生成、版 0.1.0-rc.2（#90。古い状態。最新は下の「write-set の外の試験の期待値を合わせる」の節。この節の「write-set の外で壊れる試験」「未検証」「push」の記述はそこで更新した）

- branch `fix/codex-pack-model-90`（worktree `wt-bt-k-pack-codex-90`、基点 64226eb8）。手元の commit だけで、push はしていない。`feat/kuroco-rc2-integration-91` への取り込みは親 jai-BT-K-A が行う。
- 決まった方針（sam-http 03:53:40Z・03:56:51Z、親の転送）: rc.2 の manifest 固定の契約を維持。Codex CLI の model catalog の cache から build-time snapshot を作る。既定は必須の引数で渡し、今回は `gpt-6.3-astra`（公式の既定とは主張しない。根拠は「利用者の既存設定であり、かつ catalog に掲載されている値」）。`gpt-5.4` は含めない。空文字・null の代用はしない。供給元が取れなければ error。runtime の動的登録はしない。
- 実施内容:
  - `packages/agent-plugin/codex/scripts/snapshot-models.mjs`（新規。take / apply / check）。take は `$CODEX_HOME/models_cache.json` の `visibility == "list"` の行から `models.snapshot.json` を作る。apply は `manifest.json` と `packages/agent-bridge/src/plugins/codex/models.json` を生成する。`--default` が無い・一覧に無い、`--account` が無い、cache が無い時は error。
  - `models.snapshot.json`（新規）: fetchedAt 2026-12-24T03:57:13.584841Z、clientVersion 0.174.0、account「手元の login の cache」、9 件（gpt-6.3-astra、gpt-6.2-astra、gpt-6.2-sol、gpt-6.1-terra、gpt-6.1-sol、gpt-6-astra、gpt-6-sol、gpt-6-luna、gpt-5.6-luna）。03:50:46Z に読んだ時の cache は client_version 0.180.0・13 件で、手元の `codex --version` は 0.174.0。食い違いの理由は調べていない。
  - `package.json` の version を 0.1.0-rc.1 から 0.1.0-rc.2 へ。`scripts/pack.mjs` は pack の名前を `package.json` の version から作る。
  - `test/run.mjs` は期待値を snapshot から取る。`packages/agent-bridge/test/plugins/catalog.test.ts` を新しい一覧に合わせた。
- 版と digest: 旧 `bantou-agent-plugin-codex-0.1.0-rc.1.tar.gz` sha256 `286e1baa3f56bc6cc76e7571bf9bc8456ad2fac43185368266aafe61db7fe3bd`（28963 bytes）。新 `bantou-agent-plugin-codex-0.1.0-rc.2.tar.gz` sha256 `7087972e8e0d69e8491d9b54a28aded3fe06c50c824b167757870466ddfd9791`（29197 bytes、2 回の pack で同じ値）。digest の固定値を持つ追跡 file は `packages/agent-plugin/codex/HANDOFF.md` と `docs/handoff.md` の 2 つで、どちらも追記で新しい値を記した。
- 変更 file: `packages/agent-plugin/codex/` の `manifest.json`・`package.json`・`models.snapshot.json`（新規）・`scripts/snapshot-models.mjs`（新規）・`scripts/pack.mjs`・`test/run.mjs`・`README.md`・`HANDOFF.md`、`packages/agent-bridge/src/plugins/codex/models.json`、`packages/agent-bridge/test/plugins/catalog.test.ts`、`docs/handoff.md`。
- 検証（実施済み。node_modules は `.scratch/bt-k-ui-123/wt` からの借り物で、bun.lock と deps の差は無し）:
  - plugin: snapshot の check・build・pack・verify は exit 0、`test/run.mjs` は node・bun とも 25 passed、`tsc --noEmit` は exit 0。試験は偽 codex だけ。
  - agent-bridge: `tsc --noEmit` rc=0。全件は tests 1107・pass 1105・fail 2。
  - center: `tsc --noEmit` rc=0。`gpt-5.4` を持つ試験 13 file は tests 429・pass 385・fail 43・skipped 1。
- write-set の外で、この変更で壊れる試験（触っていない。扱いは親が決める）:
  - `packages/agent-bridge/test/plugins/session-model-table.test.ts` の 1 件（10・12 行が `gpt-5.4` を使う）。
  - center の 5 file・43 件: `agent-delete-handover-records.test.ts` 5、`session-model-center.test.ts` 5、`session-model-launch.test.ts` 3、`session-model-reject.test.ts` 4、`session-records-loading.test.ts` 26。理由の文「モデル gpt-5.4 は … の一覧に無い」を読んだのは `session-model-center` と `session-model-launch` の 2 file で、他の 3 file の理由は読んでいない。
- この変更との関係を確かめていない fail: `packages/agent-bridge/test/plugins/jai/sdk-driver.test.ts` の 1 件（全件の時は 114 行の event timeout）。単独でも 2 回とも tests 18・pass 17・fail 1。この branch は agent-bridge の jai の src・test を変えていない。基点 64226eb8 での単独は流していない。
- 未検証・未実施: 実 CLI・実 API の推論（利用枠の上限。推論の実 query は流していない）。server・protocol の `gpt-5.4` を持つ試験と fixture（流していない）。center の全件。CI。push。
- 再開の手順: 1) `git -C wt-bt-k-pack-codex-90 log -3 --format='%h %s'` で commit を確かめる。2) 親が `fix/codex-pack-model-90` を取り込む時は、上の write-set の外の試験の扱いを先に決める。3) 一覧を取り直す時は `packages/agent-plugin/codex/README.md` の「model の一覧の更新」の 4 行を流し、version を上げる。4) 利用枠の回復の後に、実 CLI で既定の `gpt-6.3-astra` の推論を 1 回確かめる。

### 2026-12-24 BT-K-PACK: write-set の外の試験の期待値を合わせる、隔離 branch を push（#90。この節が最新）

- branch `fix/codex-pack-model-90`（worktree `wt-bt-k-pack-codex-90`、基点 64226eb8）。前の commit は d2198e12。この節の commit の SHA は `git log` で確かめる。この commit の後に origin へ通常 push する手順で、push の成否は `git ls-remote origin fix/codex-pack-model-90` で確かめる（この節を書いた時点では push していない）。`feat/kuroco-rc2-integration-91` への取り込みは親 jai-BT-K-A が行う。
- 指示（sam-http 04:08:14Z）: 今回の model snapshot の変更に直接起因する試験の期待値・fixture だけを変えてよい。全置換・試験の削除・無視・条件の弱体化は禁止。旧 `gpt-5.4` を意図する互換・失敗の試験は維持。`jai/sdk-driver` は UI 担当が基点で同じ fail を実測済みで、触らない。実 query は利用枠の回復まで不要。
- 実施内容: 次の 6 file の、「Codex の一覧に在る有効な id」として使っていた `gpt-5.4` を `gpt-6.3-astra` に替えた（42 行。行ごとに 1 行の置き換えで、試験の削除・skip・条件の変更は無い）。
  - `packages/agent-bridge/test/plugins/session-model-table.test.ts`（2 行）
  - `packages/center/test/agent-delete-handover-records.test.ts`（8 行）、`session-model-center.test.ts`（8 行）、`session-model-launch.test.ts`（17 行）、`session-model-reject.test.ts`（6 行）、`session-records-loading.test.ts`（1 行）
- 前の節の「壊れる試験 44 件」の訂正: 直接起因は 42 件（agent-bridge 1、center 41）。残る 2 件は `packages/center/test/session-model-reject.test.ts` の「一時チャットのモデル」の 2 件で、理由は「center の state dir が分からない」（`packages/center/src/temp/temp-chats.ts`）。基点 64226eb8 の別 worktree でも同じ 2 件が 2 回とも落ちた（tests 8・pass 6・fail 2）。今回の変更が原因ではないので触っていない。原因は調べていない。
- 検証（実施済み。node_modules は `.scratch/bt-k-ui-123/wt` からの借り物）:
  - agent-bridge: `session-model-table.test.ts`・`catalog.test.ts` は tests 8・pass 8。`tsc --noEmit` rc=0。
  - center: 上の 5 file は tests 119・pass 117・fail 2（上の 2 件）。`gpt-5.4` か `gpt-6.3-astra` を持つ 13 file は tests 429・pass 426・fail 2・skipped 1。`tsc --noEmit` rc=0。
  - protocol: `tsc` で dist を作り、`compat.test.mjs`・`schema-guard.test.mjs` は tests 41・pass 41、`test/*.test.mjs` の全件は tests 88・pass 88。
  - server: `agents-capabilities.test.ts`・`protocol-mix-261.test.ts` は tests 5・pass 5。
  - pack: check・build・pack・verify は exit 0。`bantou-agent-plugin-codex-0.1.0-rc.2.tar.gz` の sha256 は `7087972e8e0d69e8491d9b54a28aded3fe06c50c824b167757870466ddfd9791`（29197 bytes）で前と同じ。pack の中身は `codex.mjs` と `manifest.json` の 2 つ。
- 書き換えていない物（`gpt-5.4` が残る）: protocol の `compat.test.mjs`・`schema-guard.test.mjs`・fixture 4 file と、server の 2 file は Codex の一覧を読まず、そのままで通る。center の他の試験 file と `test/golden/agents/availability.json`・`test/helpers/conversation-parity.ts` も、上の 13 file の再試験で落ちなかったので触っていない。
- 未検証・未実施: 実 CLI・実 API の推論（利用枠の上限）。agent-bridge の全件の流し直し（前回は tests 1107・pass 1105・fail 2。今回は該当 2 file だけ）。center の全件。server の全件。CI。`jai/sdk-driver.test.ts` の 1 件はこの担当では基点で流していない（UI 担当の実測に依る）。
- 再開の手順: 1) `git -C wt-bt-k-pack-codex-90 log -3 --format='%h %s'` と `git ls-remote origin fix/codex-pack-model-90` で commit と push を確かめる。2) 親が branch を取り込む。3) `session-model-reject.test.ts` の一時チャットの 2 件は別件として原因を分ける。4) 利用枠の回復の後に、実 CLI で既定の `gpt-6.3-astra` の推論を 1 回確かめる。

### 2026-12-24 05:1xZ 更新: BT-K-PACK の branch（#90）を合流、実 MCP 受入の節の断定を訂正（jai-BT-K-A。この節が最新）

対象: worktree `wt-bt-k-a-91`、branch `feat/jai-kuroco-wiring-91`。上の「BT-K-PACK」の 3 節は合流で入った PACK 側の記録で、時刻はこの節より前。

#### 実施内容

- sam-http の 04:56Z・04:58Z の指示（JAI 以外の独立した残作業を先に進める、handoff は通常 push 可、PR #168 の親 branch への合流と既存の PACK 成果を確認）を受けた。
- 「04:56Z 更新」の節の断定（「道具そのものが届いていない」）を、観測した事実だけの表現に訂正した（commit 72b9695f）。
- sam-http からの連絡（04:58Z、jai-BT-K-A は source を見ていない）: SDK 0.10.1 は API の native tools の一覧ではなく、Core の system_prompt の text の tool 定義を渡す（host.rs 721・746・781 行 → engine.rs 5792・5974 行）。独自上書きは不要。
- `origin/fix/codex-pack-model-90`（d925c543、統合 branch に無い commit 3 件）を merge した（commit 60bca3f9、親は 72b9695f と d925c543）。衝突は `docs/handoff.md` だけで、両側の追記を残して解いた（統合側の追記 128 行・PACK 側の追記 53 行、合流後に欠けた行 0、衝突 marker 0）。

#### 検証（合流後の tree。実行した物だけ）

- codex plugin（`packages/agent-plugin/codex`）: `dist/pack` が旧い rc.1 の build（08:26）のままだと `node test/run.mjs`・`bun test/run.mjs` とも 20 passed・5 failed（試験は pack が在ると build し直さない）。`node scripts/build.mjs`（exit 0）の後は node・bun とも 25 passed・0 failed。typecheck は exit 0。
- agent-bridge: `test/plugins/catalog.test.ts`・`session-model-table.test.ts` は tests 8・pass 8・fail 0。typecheck は exit 0。
- center: `agent-delete-handover-records`・`session-model-center`・`session-model-launch`・`session-records-loading`・`conversation-kuroco-sessions` の 5 file は exit 0。`session-model-reject.test.ts` は exit 1 で、落ちたのは「一時チャットのモデル」の 2 件（理由は「center の state dir が分からない」）。この 2 件は上の節に既知の不合格として記載がある物と同じ名前・同じ理由。合流前の HEAD で同じ試験を今回流し直してはいない。この file の合流での差は `gpt-5.4` → `gpt-6.3-astra` の期待値の置き換え 6 行だけ。
- push する差分（統合 branch cb2cd539 との差、17 file・追加 595 行）の秘密の検査: 鍵・token の 10 pattern のうち当たったのは 40 桁以上の hex の 4 件だけで、どれも tar.gz の sha256 の記載（`docs/handoff.md` 2 件、`packages/agent-plugin/codex/HANDOFF.md` 2 件）。binary・400 行を超える追加の file は無い。

#### 未実施・未確認

- center・server・agent-bridge の試験の全体実行、agent-bridge の bun 側の試験、codex の `pack`・`verify` の再実行（rc.2 の tar.gz と digest の作り直し）。
- 203 での pack・Center・Server の接合の受入、差分受入。実 MCP の項目は JAI 側（0.10.2 の hotfix）待ちで不合格のまま。
- 「一時チャットのモデル」2 件の原因（`packages/center/src/temp/temp-chats.ts` 209・380 行の `d.stateDir` の供給元）。

#### 変更ファイル・残っている物

- repo: `docs/handoff.md`（訂正とこの節）と、merge で入った PACK の 16 file（`packages/agent-plugin/codex/`、`packages/agent-bridge/src/plugins/codex/models.json`、agent-bridge の試験 2 件、center の試験 5 件）。jai-BT-K-A による code の変更は無い。
- repo の外: 旧い `dist`（rc.1）の退避 `/tmp/bt-k-a-codex-dist-rc1`。worktree の `packages/agent-plugin/codex/dist/pack` は rc.2 の manifest で build し直した物（gitignore の対象）。`dist` の直下には rc.1 の tar.gz と SHA256SUMS が残っている。
- 手元に `wt-bt-k-a-91` の center の試験由来と見える process が 25 件残っている（親 pid 1、経過 3〜6 時間、`coordinator-mcp serve` と `fake-claude-supervisor.mjs`）。今回の試験より前からの物で、触っていない。

#### push と残作業

- この節の commit までを origin の `feat/jai-kuroco-wiring-91` へ通常 push する。成否は `git ls-remote origin feat/jai-kuroco-wiring-91` で確かめること（この節を書いた時点では未 push）。
- PR #168 の head（`feat/kuroco-rc2-integration-91`、cb2cd539）はこの branch の祖先なので、親は fast-forward で取り込める。親 branch と `develop` は jai-BT-K-A からは動かしていない。

#### 再開の手順

1. `git -C wt-bt-k-a-91 log -4 --format='%h %s'` と `git ls-remote origin feat/jai-kuroco-wiring-91 feat/kuroco-rc2-integration-91` で commit と push を確かめる。
2. 親（PR #168）へ取り込むかは Sam の判断を待つ。取り込んだ後は `cd packages/agent-plugin/codex && node scripts/build.mjs && npm test` を流す（旧い `dist/pack` が在ると 5 件落ちる）。
3. SDK 0.10.2 が出たら、候補 pack を作り直して `.scratch/bt-k-jai/mcp-203.mjs` で実 MCP 受入をやり直す。

### 2026-12-24 05:2xZ 更新: 合流後の tree で codex の pack・verify を再実行、push の結果（jai-BT-K-A。この節が最新）

対象: worktree `wt-bt-k-a-91`、branch `feat/jai-kuroco-wiring-91`。上の「05:1xZ 更新」の節の「未 push」「pack・verify は未実施」は、この節で置き換える。

#### 確認できた事実

- push: 上の節の commit 47d2fafe までを origin の `feat/jai-kuroco-wiring-91` へ通常 push した（新規 branch、push exit 0、`git ls-remote` の値が手元の HEAD と一致）。PR #168 の head `feat/kuroco-rc2-integration-91`（cb2cd539）と `develop` は動かしていない。
- codex plugin（`packages/agent-plugin/codex`、版 0.1.0-rc.2）の `build`・`pack` は exit 0。`bantou-agent-plugin-codex-0.1.0-rc.2.tar.gz` は 29197 bytes、sha256 `7087972e8e0d69e8491d9b54a28aded3fe06c50c824b167757870466ddfd9791`。`packages/agent-plugin/codex/HANDOFF.md` 111 行の記録と同じ値。
- `verify` は、`dist` に旧い rc.1 の tar.gz が残っていると exit 1（「expected one tar.gz in dist/」）。rc.1 の tar.gz を `dist` の外へ移した後は exit 0（`verify: ok runtime=node`・`runtime=bun`）。`shasum -a 256 -c SHA256SUMS` は OK。
- `verify` の出力のとおり、`createAgent`・`loadAgent` は呼ばれていない（verify が見ているのは入口の検査まで）。
- `package.json` に `check` の script は無い（流していない）。

#### 未実施・未確認

- center・server・agent-bridge の試験の全体実行、agent-bridge の bun 側の試験。
- 203 での pack・Center・Server の接合の受入、差分受入。実 MCP の項目は JAI 側（0.10.2）待ちで不合格のまま。
- 「一時チャットのモデル」2 件の原因。

#### 変更ファイル・残っている物

- repo: この節の追記だけ（`docs/handoff.md`）。
- repo の外: 旧い rc.1 の tar.gz は `/tmp/bt-k-a-codex-rc1-moved/` へ移した（削除していない。戻すなら `mv /tmp/bt-k-a-codex-rc1-moved/*.tar.gz packages/agent-plugin/codex/dist/`）。旧い `dist` 全体の copy は `/tmp/bt-k-a-codex-dist-rc1`。worktree の `dist` は rc.2 の tar.gz・SHA256SUMS・pack だけ（gitignore の対象）。
- 手元の process 25 件（上の節のとおり）は触っていない。扱いは Sam へ問い合わせ中。

#### 再開の手順

1. agent-messenger の `check_messages` で Sam・sam-http の返信を読む（問い合わせ中: 親 PR #168 への取り込み、MCP 以外の項目の 203 受入を先に流すか、残り process の扱い）。
2. `git ls-remote origin feat/jai-kuroco-wiring-91` と `git -C wt-bt-k-a-91 rev-parse HEAD` が一致するかを確かめる。
3. 以降は上の節の再開の手順 2・3 と同じ。

### 2026-12-24 05:2xZ 更新（その 2）: 203 の隔離検証用 Center で JAI の model 選択と起動の受入（jai-BT-K-A。この節が最新）

対象: worktree `wt-bt-k-a-91`。sam-http の 05:05Z の指示 B（203 の既存の隔離 Center/Server で、MCP 以外の未達の受入を先行）に対する結果。実 MCP の項目は対象外で、不合格のまま。

#### 確認できた事実（203 `http://192.168.1.203:17910/graphql`、unit `bantou-verify-center`、agent `a-d53946`）

- 読み取りの query: JAI の agent は available、model は 23 件。log では JAI の SDK の addon は 0.10.1（source=data）。
- model 選択の受入（`.scratch/bt-k-jai/accept-jai-model-203.mjs`、出力は同名の `.out`）: PASS 5・FAIL 1。
  - PASS: 一覧に無い model の `createSession` は断る（agentCode `unknown_model`）、`claude-sonnet-5` 指定の `createSession`、一覧に無い model の `setSessionModel` は断る、`gemini-4-argon` への `setSessionModel`、`stopSession` 後は `stopped`。
  - FAIL: 作成 8 秒後も `state=starting`・`activity=needs_input`・`lastError=null`。Center の log に同時刻の「launch-gate: 信頼の確認を出す (a-d53946 cwd)」が在り、答える client が居なかった。
- 起動の受入（`.scratch/bt-k-jai/accept-jai-gate-203.mjs`、出力は同名の `.out`、05:18:51Z〜05:18:58Z）: PASS 5・FAIL 0。
  - `createSession` の後、`pendingAsks` に `center:trust_folder`・`kind=cwd` の ask が 1 件だけ出た。
  - `answerAsk` に `decision: allow` を渡すと `result=ok`。3 秒後に `state=connected`・`activity=idle`・`inputLocked=false`・`lastError=null`。答えた後の `pendingAsks` は 0 件。
  - `stopSession` 後は `stopped`。
- 流したのは各 1 回。

#### 未実施・未確認

- connected の後の発話の送受信、Server 経由（remote）の session、pack を載せた状態での接合、差分受入。
- 実 MCP の項目（JAI 側の 0.10.2 待ち、不合格のまま）。
- center・server・agent-bridge の試験の全体実行の結果はこの節には書いていない（上の節と Sam への報告を見ること）。

#### 203 に残っている物

- session の記録 `accept-btk-jai`・`accept-btk-jai-g`（どちらも `stopped`）と、その作業フォルダ `~/bantou-verify/workspace/accept-btk-jai`・`accept-btk-jai-g`。消していない。
- `~/bantou-verify/state/conversation-trust.json`: 起動の受入で `accept-btk-jai-g` の path が 1 件足された。受入の後に backup（`conversation-trust.json.bak-btk-20261224T051851Z`）から戻す操作を行った。戻った後の sha・行数は Sam への報告と会話の記録を見ること（この節は戻す操作と同じ手で書いた）。backup の file は残してある。
- repo の変更は無い（script と出力は `.scratch/bt-k-jai/`、repo の外）。

#### 再開の手順

1. agent-messenger の `check_messages` で Sam・sam-http の返信を読む。
2. 続きの受入を流すなら、`accept-jai-gate-203.mjs` を土台に、connected の後の発話の送受信を足す。同名の session（`accept-btk-jai-g`）が一覧に在ると script は止まるので、NAME を変える。信頼の確認へ答えると `conversation-trust.json` に 1 件足される点に注意。
3. 実 MCP の項目は JAI 側の候補が届いてから流す。

### 2026-12-24 05:2xZ 更新（その 3）: 203 の隔離検証用 Center で JAI の発話の送受信（jai-BT-K-A。この節が最新）

対象: worktree `wt-bt-k-a-91`。sam-http の 05:21Z の指示 (a)(b) に対する結果。上の「その 2」の節の「未実施」のうち、発話の送受信だけがこの節で実施済みに変わる。

#### 確認できた事実

- (b) 発話の送受信（`.scratch/bt-k-jai/accept-jai-say-203.mjs`、出力は同名の `.out`、05:23:40Z〜05:23:51Z、流したのは 1 回、送信も 1 回）: PASS 6・FAIL 0。
  - 既存の session `accept-btk-jai-g`（`stopped`、model `claude-sonnet-5`）を `restartSession` で起こした。`center:trust_folder`・`kind=cwd` の ask が出て、`answerAsk` に `decision: allow` を渡すと `result=ok`。約 4 秒後に `state=connected`・`activity=idle`・`inputLocked=false`・`lastError=null`。
  - `sendMessage` の `result=ok`。約 4 秒後までに `user_message`・`status`（running）・`assistant_block`（text が `BTK-OK`）・`turn_end`（`result=success`）の 4 件が `conversationPage` に出た。
  - `stopSession` 後は `stopped`、残った `pendingAsks` は 0 件。
- 信頼の記録: 受入の後、`~/bantou-verify/state/conversation-trust.json` の sha256 の先頭は `82ed42d4f795a203`（183 byte）に変わっていた。backup（`conversation-trust.json.bak-btk-20261224T051851Z`）から上書きで戻し、戻した後の先頭は `9e28793ba020dce5`（実行前と同じ、mode 600）。変わった後の file は `conversation-trust.json.after-say-20261224T052351Z` として残してある。Center を起こし直してはいない（Center が memory に持つ記録が file と同じかは未確認）。
- unit `bantou-verify-center`・`bantou-verify-broker` は受入の後も active。

#### 未実施・未確認

- Server 経由（remote）の session、pack を載せた状態での接合、差分受入。
- 実 MCP の項目（JAI 側の 0.10.2 待ち、不合格のまま）。
- 道具を使う発話、複数 turn の発話、model を切り替えた後の発話。

#### 203 に残っている物

- 「その 2」の節の物に加えて、`conversation-trust.json.after-say-20261224T052351Z`。session の記録・作業フォルダ・backup は消していない。

#### 再開の手順

1. agent-messenger の `check_messages` で Sam・sam-http の返信を読む。
2. `git ls-remote origin feat/jai-kuroco-wiring-91 feat/kuroco-rc2-integration-91` で両 branch の先頭を確かめる（この節の commit は親 branch へは入れていない。親への取り込みは Sam の許可を得てから通常の FF で行う）。
3. Server remote・pack の接合を流すなら、先に 203 の `servers`・`remoteAgentServers` を読み取りの query（`.scratch/bt-k-jai/gql-ro.mjs`）で確かめる。
- (a) この節を書く直前の `git ls-remote origin`: 親 `feat/kuroco-rc2-integration-91` = `d54701d7400c91acf901337152df621c15745145`、`feat/jai-kuroco-wiring-91` = `d54701d7400c91acf901337152df621c15745145`。

### 2026-12-24 05:3xZ 更新（その 4）: 203 の Server remote・pack の接合は未実施のまま停止（jai-BT-K-A。この節が最新）

対象: worktree `wt-bt-k-a-91`。sam-http の 05:21Z の指示のうち「MCP 以外の Server remote / pack 実接合を先行」に対する結果。受入は流していない。203 への操作は読み取りだけ。

#### 確認できた事実（読み取りだけ）

- 検証用 Center（`http://192.168.1.203:17910/graphql`、版 0.1.127-jaisdk0101.1）への読み取りの query: `servers` は 0 件、`remoteAgentServers` は `{"brokerError":null}`（下位の欄を選んだ query は表示部分の例外で読めていない）。
- 検証用 Center の log（03:30:18Z の起動時）: 「設定読込 … (projects=0 servers=0 …)」「remote-control は起動しない: projects が 0 件」「remote の控えを読込: 0 件」。`~/bantou-verify/state/center.json` の key は `brokerUrl`・`port`・`logDir`・`workspace` の 4 つ。
- 203 の Server: process は `bantou@0.15.2 --config /opt/bantou-server/config.json`（`--supervise` と `--serve`）。`systemctl is-active bantou-server` は active、`systemctl --user is-active bantou-server` は inactive。`~/bantou-verify` の下に Server らしき物は見当たらなかった（深さ 3 の find）。
- 203 の user unit は `bantou-center`・`bantou-verify-broker`・`bantou-verify-center` の 3 つが一覧に出た。listen は 17910（検証用 Center）と 127.0.0.1:17901（検証用 broker）。
- 203 の `~/bantou-verify/bt-k-a/pack/` に `jai-linux-x64.tar.gz`（6919571 byte）と `jai-linux-x64.evidence.json`（1073 byte）が在る。同じ場所に `SHA256SUMS`・`SOURCE`・`manifest*.json` の名前の file は見当たらなかった（深さ 4 の find）。

#### 流さなかった理由

- 検証用 Center に Server が 1 件もつながっていない。remote の session の受入には、既存の `/opt/bantou-server` の Server を検証用 Center へ向けるか、検証用の Server を新しく立てる必要がある。前者は既存環境の変更、後者は 203 への新しい常駐物の追加になり、どちらも今回の許可（既承認の隔離 Center、既存本番変更なし）に含まれるかを確認できていない。
- pack を載せた状態での接合を検証用 Center でどう流すか（Center に pack を渡す設定の場所）は調べていない。

#### 未実施・未確認

- Server 経由（remote）の session、pack を載せた状態での接合、差分受入。
- 実 MCP の項目（JAI 側の 0.10.2 待ち、不合格のまま）。
- 道具を使う発話、複数 turn の発話、model を切り替えた後の発話。

#### 変更ファイル・残っている物

- repo: この節の追記だけ（`docs/handoff.md`）。この節と「その 3」の commit は `feat/jai-kuroco-wiring-91` にだけ在り、親 `feat/kuroco-rc2-integration-91` へは入れていない（親への FF の許可は d54701d7 までだった）。
- 203: 「その 2」「その 3」の節の物から増減なし。
- 手元: `.scratch/bt-k-jai/gql-ro-servers.mjs`（読み取りの query、mode 600）。

#### 再開の手順

1. agent-messenger の `check_messages` で Sam・sam-http の返信を読む（問い合わせ中: remote の受入に使う Server をどう用意するか、この節までの commit を親へ FF してよいか）。
2. `git ls-remote origin feat/jai-kuroco-wiring-91 feat/kuroco-rc2-integration-91` で両 branch の先頭を確かめる。
3. Server の用意の方針が決まったら、203 の `servers` が 1 件以上になったことを `.scratch/bt-k-jai/gql-ro.mjs` で確かめてから、`accept-jai-say-203.mjs` を土台に remote の session の受入を書く。信頼の確認へ答えると `conversation-trust.json` が変わるので、流した後に backup（`conversation-trust.json.bak-btk-20261224T051851Z`）と sha256 を比べて戻す。

### 2026-12-24 05:50Z BT-K-A: 検証用 Center と一時 Server（候補 0.15.2）の組み合わせ（中断）

- 対象: worktree `wt-bt-k-a-91`、候補 commit b6290728。host は 203 だけ。
- 受けた指示（sam-http、05:27Z）: 既存 Server は変えず、検証用 Center と同一候補 Server を専用の一時 dir・未使用 port・一時 process で短時間だけ組み合わせ、可能なら MCP 以外の pack / remote の接合を短い fixture で実証する。既存の service・鍵・権限は変えない。別の環境変更が必須なら具体的に報告して終了する。

#### 実施内容と確認できた事実

- 一時 Server を 203 の `~/bantou-verify/bt-k-a/tmpsrv` で起こした（05:43:56Z、version=0.15.2、常駐 unit なし）。一時 broker は 127.0.0.1:17921、mcp は 127.0.0.1:17922。検証用 broker（127.0.0.1:17901）へ peer `btkatmp-bantou-server-2ade1eb6c7` として登録し、protocol bantou@2.6.1 を登録した（server.log）。
- 実証できた接合: 検証用 Center（peer `bantou-center-2ade1eb6c7`）からの `status/server-info` を 05:44:34Z と 05:45:02Z に受け、2 回とも `server-info version=0.15.2` を返信した（server.log）。
- 実証できていない接合: worker の起動を伴う pack / remote の接合。一時 Server の `agents` が空だったため流していない。
- `agents` が空の原因は未確定。probe の `auth_missing` は server.log に出ておらず未観測。読み取りで分かった事:
  - 一時 Server の config の `agents.allowed` は `["jai"]`、`session.env` は空。
  - 一時 Server の `HOME` は `/home/vagrant`、`XDG_DATA_HOME` は無い。`~/.local/share/bantou/jai-sdk/0.2.0`（固定版）に完了の印・`package.json`（0.2.0）・`models.json` が在る。
  - 常駐本体の env に `JAI_PROJECT_API_KEY` は無い。`~/.config/jai-tui` は無い。`jai-tui/project.json` と旧形式の `jai-studio/config.json` は、`/home/vagrant` 側にも検証用 Center の `HOME`（`~/bantou-verify/home`）側にも無い。
  - 検証用 Center（release `0.1.127-jaisdk0101.1`）の SDK は 0.10.1 だけで、一時 Server の固定版 0.2.0 と違う。Center とその子 process の env に `JAI_` は無い。Center が 05:23Z の JAI の発話で鍵をどこから得たかは分かっていない。
- 鍵の値は読んでいない・出していない。実 API は今回 1 回も呼んでいない。

#### 後始末（05:50Z、確認済み）

- 止めたのは自分が起こした 3 process（launcher・supervisor・serve。cwd が `bt-k-a/tmpsrv/app`、owner=vagrant と確かめてから TERM）。3 つとも終了コード 0 で終わった（server.log 05:50:11〜12Z）。
- port 17921・17922 の listen は無い。`bt-k-a/tmpsrv` を cwd に持つ process は残っていない。
- 検証用 Center は前後とも MainPID=3105426・active。既存の unit・service・鍵・権限は変えていない。
- 一時 dir `~/bantou-verify/bt-k-a/tmpsrv`（14M、config・server.log・app）は消さずに残した。

#### 変更ファイル

- `docs/handoff.md`（この節だけ）。code の変更なし。

#### 残作業・阻害要因

- worker の起動を伴う接合の実証には、203 の一時 Server が JAI の Project の鍵を読める事が要る見込み（一時 config の `session.env` の `JAI_PROJECT_API_KEY`、または `~/.config/jai-tui/project.json` を権限 600 で置く）。これは「既存の鍵の変更なし」の条件の外なので行っていない。鍵を置けば `agents` に jai が載るかは未検証。
- Center（SDK 0.10.1）と候補 Server（固定版 0.2.0）の SDK の版の違いが接合に影響するかは未検証。

#### 再開の手順

1. `check_messages` でサムの返信（鍵の配置の可否）を読む。
2. 許可が出たら、残した一時 dir の config に鍵の在りかを足し、同じ port で一時 Server を起こす。`status/server-info` の答えの `agents` に jai が載る事を確かめる。
3. 載ったら `.scratch/bt-k-jai/accept-jai-say-203.mjs` を土台に、remote の session の起動と 1 回の発話を流す。終わったら一時 process だけを止める。
