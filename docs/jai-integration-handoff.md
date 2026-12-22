# JAI 連携：セッション再開時の引継ぎ

## 最新の再開入口（2026-12-20：JAI は jai-tui の SDK を module として読む。`jai-host` は使わない。以下の全節より優先）

- **SDK の取り方は替わった（この節の GitHub Packages・`bunfig.toml`・bun の cache・`jai-sdk-cache.sh` の記述より優先）。** SDK は公開の依存に無く、`packages/agent-bridge/scripts/jai/sdk.lock.json` に固定した版（2026-12-22 から 0.2.0。Issue #117。それまでは 0.1.19）を `packages/agent-bridge/scripts/jai/sdk.mjs` が認証つきの Release から置く。今の手順は `docs/ops/release.md` の 1.4・1.5 節。

- **release をする session（mac200）へ: する事は 3 つ。質問はしない。SDK は取らない・置かない（例外は 1 の block だけ。`docs/ops/release.md` の 0・1.4 節）。**
  1. `docs/ops/release.md` の 1.5 節の block（`# release: jai-sdk-update`）を 1 回流す（流す場所と前提は 1.5 節）。取得元が設定されていなければ `jai-sdk: 取得元が未設定（1.4 節。今の版のまま release する）`、取得元の Release を読めなければ `jai-sdk: Release を読めない（今の版のまま release する）` が出る。どちらも今の版のまま出すだけなので、そのまま次へ進む。ほかの結果の手は 1.5 節に在る。
  2. `docs/ops/release.md` のとおりに次の版を公開する（preflight → dry-run → 公開 → 入れ替え）。release に SDK は要らない（`release.md` の 0・1.4 節）。`bun install` は認証の無い host でも通り、preflight の `== JAI の SDK（成果物に入れない）` は成果物の検査の script（`check-no-jai-sdk.mjs`）が在って壊れていない事だけを見る（NG の時の手は `release.md` の 1.4 節）。
  3. 入れ替えの後、repo の root で `export CENTER_USER=koube` をしてから `docs/ops/jai-setup.md` の 6.1 節の `# jai-setup: verify` の block だけを 1 回流す（3 節は流さない。app には SDK も addon も入らないので、app の中は見ない。`release.md` の 0 節）。末尾が `jai-verify: RESULT: OK` と `exit=0` なら済み。通らない時は 6.1 節の表の手を行う。ただし SDK の行（`JAI の SDK がこの host に置かれていません`・`JAI の SDK の版`・`壊れている`）の時は表の 3 節を流さない（置くのはその host の管理者）。その時と、表の手でも通らない時は、出力を報告して終える（release は取り消さない）。
- 中身: 独自の橋の実装（`driver.ts`・`jsonl.ts`・`protocol.ts`・`path.ts` と、その test・偽の橋）を外し、`@jai-tools/agent-sdk`（範囲 `^0.1.13`、GitHub Packages、`bunfig.toml`）を依存に足した。center は session ごとに自分自身を `jai-session` の subcommand で子 process として起こし、子の中で SDK の `query()` を呼ぶ（`packages/center/src/agents/jai/session-child.ts`・`sdk-driver.ts`）。addon の場所は `sdk.ts` が決める。build は addon を配布物へ写す（`packages/agent-bridge/scripts/jai/stage.ts`、`build-bin.ts`、desktop の `build-sidecar.ts`、両方の `tauri.conf.json` の resources）。
- 画面・center の設定は変えていない（JAI の設定は model だけ。agent は固定、project は渡さない、道具の許可は auto）。
- 確かめた事（MacBook-Pro2023）: center の typecheck、center の test の全件（fail 0）、`build:bin`（addon が binary の隣に出る）。
- 確かめていない事: `tauri build` で出来た app の中の addon の場所、release の dry-run、mac200 の動いている center での 6.1 節（どれも次の release の中で分かる）。`docs/ops/release.md` の 1.5 節の block。
- 2026-12-20 の release の試みは、`koube` の token が GitHub Packages を読めず（403）preflight で止まった。直し: `release.sh` と `release-preflight.sh` は「registry を読める、または bun の cache に SDK が在る」で通す。cache へ置く script は `packages/desktop/scripts/jai-sdk-cache.sh`（`claude-cli` が流して `koube` の cache へ置いた）。
- SDK で足りない所（jai-tui の側への充足案）: (a) SDK は自分の版を返す口を持たない（bantou は package.json と、build が書く `jai-addon.version` で版を出している）。(b) 会話の履歴を返す口が無い。(c) 道具の結果の本文が event に無い。(d) package が GitHub Packages の非公開なので、build する Mac に read:packages の token が要る。
- マシンに置いた `jai-host` は使われない。消さなくてよい。認証の 2 件は今までどおり要る。

## 過去の再開入口（2026-12-19 深夜 2：bantou の JAI は道具の許可を auto で動かす。以下の全節より優先）

- **release をする session（mac200）へ: 次の版に、JAI を auto で動かす修正が入る。する事は 2 つだけ。質問はしない。**
  1. `docs/ops/release.md` のとおりに次の版を公開する（preflight → dry-run → 公開 → 入れ替え）。この修正の為に足す段は無い。
  2. 入れ替えの後、bantou の repo の root で `export CENTER_USER=koube` をしてから `docs/ops/jai-setup.md` の 6.1 節の `# jai-setup: verify` の block を 1 回流す。末尾が `jai-verify: RESULT: OK` と `exit=0` なら済み。通らない時は 6.1 節の表の手を行い、それでも通らない時は出力を報告して終える。
  - 中身: session の `permissionMode` が `auto`（省略時の既定）か `bypassPermissions` の時、JAI の道具の許可の問いに、center が broker へ問わずに許可で答える（`packages/center/src/agents/jai/supervisor.ts` の `JAI_AUTO_ALLOW_MODES`）。ほかの mode の時は今までどおり broker に問う。橋（`jai-host`）は変えていない（橋は許可を常に問う。答える側を center にした）。mac200 の `jai-host` と認証は置き直さない。
  - 画面・center の設定に足した欄は無い。JAI の設定は model だけのまま。
  - 確かめ: commit の前に center の typecheck と center の test 全件（`npm test`）を流し、fail 0 を commit の条件にした。本物の `jai-host` で道具を使う会話は流していない。
  - test の直し: `packages/center/test/graphql-conversation-c4.test.ts` の「7. disk に会話の本文の file が出来ない」が全件の中で 1 回落ちた（走査の間に消えた一時 file の `stat` が ENOENT。今回の修正を退避しても、その file だけなら通る）。走査が消えた file を飛ばすように直した。release の test で 1 件だけ落ちた時は、その test の file だけを流し直し、通れば先へ進む。

## 過去の再開入口（2026-12-19 深夜：bantou の中での JAI の起動の確かめは、session が script で画面なしに行う。以下の全節より優先）

- **release をする session（mac200）へ: 「bantou で JAI を 1 回起動して確かめる」は、あなたが `docs/ops/jai-setup.md` の 6.1 節の block で行う。** 利用者に画面の操作を頼まない。誰が行うか・center の鍵を使ってよいかを質問しない。
  - する事は 1 つ: bantou の repo の root で `export CENTER_USER=koube` をしてから、6.1 節の `# jai-setup: verify` の block を流す。末尾が `jai-verify: RESULT: OK` と `exit=0` なら済み。
  - center の鍵は script（`packages/center/scripts/jai-verify.mjs`）が `koube` の `center.json` から読み、表示しない。これは手順の決まった動きで、許可は取り直さない。
  - 通らない時の手は 6.1 節の表。表の手でも通らない時は、質問せずに出力を報告して終える。release の他の段は止めない。
  - 流す時機: release の入れ替えの後（center が新しい版で起きた後）に 1 回。release をしない時は、今すぐ流してよい。
  - 2026-12-19 22:26 JST に、この Mac から ssh 越しに mac200 の動いている center へ同じ script を流し、`RESULT: OK` だった（JAI が起動し、「OK」と返し、session は残らない）。認証（`koube` の HOME の 2 件）と `jai-host`（`/Users/koube/.local/bin/jai-host`）は置いてある。mac200 で足す準備は無い。

## 過去の再開入口（2026-12-19 夜：0.1.114 は release 済み。JAI の設定を model だけにする修正は次の版に入る。以下の全節より優先）

- **release をする session（mac200）へ: 次の版（0.1.115 以降）に、JAI の設定を model だけにする修正が入る。** 手順は今までどおり `docs/ops/release.md`（preflight → dry-run → 公開）。この修正の為に足す段は無い。
  - 中身: JAI の設定画面と center の設定から `agent`・`project` の欄を外した。`agent` は code の定数（`packages/center/src/agents/jai/options.ts` の `JAI_DEFAULT_AGENT_ID` = jai-tui の既定の agent）で固定、`project` は橋へ渡さない。橋へ渡す型（`JaiStartParams`）の `agent`・`project` は、後で広げる時の為に残してある。決定の経緯は `docs/jai-agent-decisions.md`。
  - 保存済みの設定: 古い `agent`・`project` が残っていても、新しい center は読まない。mac200 は 2026-12-19 に読み取りだけで見て 0 件だった。release の前の見直しと、残っていた時の cleanup は `docs/ops/jai-agent-cleanup.md`（cleanup は release の条件ではない）。
  - 通した確かめ（develop `5e3a9180` に修正を載せた tree、`MacBook-Pro2023`）: center の JAI まわりの test 68 件、ui の test 551 件、center・web・desktop の typecheck、e2e の `named-agents.spec.ts`・`session-agent.spec.ts` 16 件。e2e の全件は流していない。本物の `jai-host` で、bantou の画面から話す確かめはしていない。
- 0.1.114 は別の session が公開した（release `v0.1.114` = `b3870e1d`、2026-12-19 18:40 JST。`latest.json` も 0.1.114。develop は cask の commit `5e3a9180`）。下の項の「0.1.113」は、その時点の記録。

- **JAI を別のマシンで動かす session へ: 手順は `docs/ops/jai-setup.md`。** tokenbox で認証の file 2 件を置き、`jai-host` を `jai-tools/jai-tui` のその時の最新の release の tag（2026-12-19 時点は `v0.1.12`。版は固定しない）から build して PATH に置く。手順が前提にする互換性は `docs/ops/jai-setup.md` の 0.1 節。認証は store に登録済みで、key 名は vault の対応表（`99_System/tokenbox-usage.md`、vault の commit `652bb2c0`）に在る。
- **release をする session へ: `jai-host` は release に要らない。** 手順の入口は `docs/ops/release.md`（preflight → dry-run → 公開）。この file の「未実施: 本物の `jai-host` での会話」は JAI 連携の残りで、release の条件ではない。
- 0.1.113 は別の session が公開した（2026-12-19 16:28。release `v0.1.113` = `496cb501`、cask の commit `ee64ee7c`、tap と `latest.json` も 0.1.113）。JAI の wizard と test の直し（`f796de18`・`84c5962d`）は 0.1.113 に入っている。どの Mac で出たか、署名が証明書つきかは確かめていない。
- 下の節の「0.1.113 の release はまだ」「develop は `84c5962d`」「main は `ada1efa1`」は古い。
- この整備で足した物: `docs/ops/release.md`、`packages/desktop/scripts/release-preflight.sh`、`release.sh` の `--skip-e2e`・`--no-swap`。`release.sh --dry-run --skip-e2e 0.1.113` は ad-hoc 署名で公開の手前まで通った（`MacBook-Pro2023`）。`--no-swap` の分岐と証明書つきの署名は流していない。
- 関係する e2e（named-agents の 5 file・`session-agent`・`agent-color`）は `84c5962d` で通っている。e2e の全件は流していない。
- JAI 連携そのものの残りは、下の 2026-12-18 夜の節の「次にする事」のまま。

## 過去の再開入口（2026-12-19 午後：0.1.112 は release 済み。JAI の wizard と test の直しを develop に入れた。0.1.113 の release はまだ。上の節より古い）

0.1.112 は release 済み。その後の 2 commit を develop に入れた所で止まっている。0.1.113 の版上げ・署名 build・GitHub release・cask はどれもしていない。下の節の「0.1.112 の release はしていない」「main は `53e39b62`」「develop は `ae758da5`」は古い。JAI 連携そのものの残り（本物の `jai-host` での会話など）は、下の 2026-12-18 夜の節の「次にする事」のまま。

### 今の状態（2026-12-19 午後。確認した事実）

- GitHub（`unagents/bantou`）: `origin/main` は `ada1efa1`（bantou 0.1.112）、tag `v0.1.112` も同じ commit。GitHub release `v0.1.112` は在る（2026-12-19T02:17:01Z）。`v0.1.113` の release と tag は無い。
- `origin/develop` と `origin/fix/jai-agent-wizard` は同じ `84c5962d`。main からの並びは `50e870d7`（bantou 0.1.112 cask）→ `f796de18`（login を扱わない種類（JAI）は、追加の wizard を保存で終え、行に login の釦を出さない）→ `84c5962d`（test の直し。center 15 file・ui 2 file、`src` の変更は無い）。develop へは早送りで、force は使っていない。
- develop の版は desktop・center-app・web とも 0.1.112、server は 0.13.0。`bantou@0.13.0` は npm に在り、main から develop の間に `packages/server`・`packages/protocol` の変更は無い。
- 0.1.112 がどの Mac のどの手順で出たかは、この節を書いた時には確かめていない。下の節の「release が止まっている理由」（証明書は mac200 の koube にだけ在る、など）が今も当てはまるかも確かめ直していない。
- この節を足す commit は `feat/jai-driver` だけに push し、develop には入れていない（`feat/jai-driver` は先に `84c5962d` へ早送りした）。

### 検証の結果（2026-12-19 午後。作業した Mac、node v24.16.0）

- center の `npm test`（bun 1.4.4、全体を 2 回）: 並べて流す組 2277 pass・0 fail・68 skip、通しの組 16 pass、bun の組 29 pass。
- ui の test: 547 pass・0 fail。`packages/ui` に `typecheck` の script は無い。
- typecheck: center・web・desktop とも exit=0。
- `packages/desktop`: `bun run build:sidecar` exit=0、`cargo test` は 170 passed・0 failed。
- e2e: `named-agents.spec.ts` の 1 file だけ（`--workers=1`、`E2E_PORT=1431`）で 7 passed。全件は流していない。
- center の全体・ui・desktop の typecheck・`cargo test` は、`origin/develop` へ載せ替える前の tree で流した。載せ替えで加わった差は `packages/desktop/Casks/bantou.rb` だけで、流し直していない。
- 未実施: e2e の全件、署名 build、本物の `jai-host` での会話、画面での操作。

### 言い切れない所

- bun の版: center の bun の組（`test:bun`）は bun 1.3.13 では落ち、1.4.4 で通った（`origin/main` でも同じ）。作業した Mac の `~/.bun` は 1.3.13 のままで、1.4.4 は `/tmp/jai-bun-try/1.4.4` を PATH に置いて使った。release を流す Mac の bun の版は確かめていない。
- `state-lock.test.ts` の bun の役: bun 1.4.4 で全体を流した 2 回、87 行目で終了コードが `0` でなく `null` になって落ちた。子が `LOCKED` を出す位置を SIGTERM の受け口の後へ移した後、全体の 2 回は通った。単独では直す前も落ちなかった（負荷を掛けた 18 本で失敗 0）ので、直しが効いたとは言い切れない。
- `daemon-smoke-cut.test.ts` の「turn の途中で SIGTERM」: 全体を流した 1 回だけ `Error: setTypeOfService EINVAL` で落ちた（stack は node の undici の `writeH1`。この時の bun は 1.3.13）。その後の全体 4 回では出ていない。原因は未確定。

### 次にする事

- 0.1.113 の release（対象は develop の `84c5962d`）。server の公開は要らない。手順は `packages/desktop/CLAUDE.md` の「Release / deploy」と `packages/desktop/scripts/release.sh`。`release.sh` は develop を新しく clone し、その中で e2e（`bun run e2e`）と `cargo test` を流す。center の test は流さない。
- release を流す Mac の bun の版を確かめる。

### 覚えておく事（2026-12-19 午後）

- GitHub への push は、下の節と同じ credential の指定（`gh auth git-credential`、username `tamamushi`）で通った。`.git/config` は変えていない。
- 手元に残っている物: 作業 tree `.wt-jai-wizard/`（branch `fix/jai-agent-wizard`）、控えの ref `refs/backup/jai-wizard-pre-rebase`（`df03c9f2`。載せ替える前の wizard の commit）と `refs/backup/jai-driver-pre-doc`（`482c6cbe`）、一時 file の `/tmp/jai-*.log`・`/tmp/jai-bun-try/`。下の節の「追跡外で手元に残っている物」（`.release-work/` など）も消していない。

## 過去の再開入口（2026-12-19 午前：develop に入れた後、0.1.112 の release が署名の手前で止まっていた時点。上の節より古い）

JAI の変更は develop に入った。0.1.112 の release はしていない（版上げ・署名 build・GitHub release・cask のどれも公開していない）。下の節の「commit・push はしていない」「HEAD `53c5ea59`」は古い。JAI 連携そのものの残り（本物の `jai-host` での会話など）は、下の 2026-12-18 夜の節の「次にする事」のまま。

### 今の状態（2026-12-19。確認した事実）

- `feat/jai-driver` と develop は GitHub（`unagents/bantou`）で同じ `ae758da5`。develop は `6d28b103` からの早送りで 4 commit（`00a02796` JAI の agent、`9c54f0fc` develop の merge、`301ddaec` named-agents の test の直し、`ae758da5` release.sh の版上げの直し）。force は使っていない。この節を足す commit は `feat/jai-driver` だけに push し、develop には入れていない。
- main は `53e39b62`（bantou 0.1.111）のまま。develop の版も 0.1.111 のまま。`v0.1.112` の release と tag は無い。`origin/feat/0112` は develop に無い commit を 2 つ持つが、版は 0.1.111。
- `packages/desktop/scripts/release.sh` の版上げを、0.1.111 の版上げ commit `53e39b62` と同じ 8 file に揃えた（desktop・center-app・web の `package.json`、desktop・center-app の `Cargo.toml` と `Cargo.lock`、`bun.lock` は 3 行）。確かめたのは版上げの部分だけ（0.1.111 の develop で流し、8 file の変更になった）。`release.sh` の全体は、直した後 1 度も流していない。

### 検証の結果（2026-12-19）

- 通った: typecheck、desktop の cargo test（170 件）。
- center の test: 4 file を流し直して 6 件が落ちた。0.1.111 の develop でも同じ 6 件が落ちる（node 24・26 とも）。原因は調べていない。`release.sh` は center の test を流さない。
- 未実施: e2e（`release.sh` の中で流れる）、署名 build、本物の橋での会話、画面での操作。

### release が止まっている理由（2026-12-19 に確かめた事）

- `tauri.conf.json`（desktop・center-app）は `signingIdentity: "bantou code signing"`。この証明書は mac200（hostname `mcp-server.local`）の koube の login keychain にだけ在る。作業した Mac（`MacBook-Pro2023.local`）と mac200 の `claude-cli` には無い。
- ssh の `koube@mac200` では流せない。
  - 署名: 一時 file への `codesign -s 'bantou code signing'` が `errSecInternalComponent` で失敗。`security show-keychain-info` は「User interaction is not allowed」。
  - gh: `gh auth status` が「The token in default is invalid」。
  - sudo: `sudo -n true` が「a password is required」。`release.sh` の末尾（mac200 の app の入れ替え）は `sudo -n` を使う。
  - cargo: `~/.cargo/bin`・`/opt/homebrew/bin`・`/usr/local/bin` に無い（`/opt/homebrew/bin/rustup` と `~/.rustup` は在る）。場所は未確認。
- mac200 の画面には koube が login している（`/dev/console` の持ち主）。画面側の Terminal なら keychain と gh が通るかは未確認。
- mac200 に入っている物: `/Applications/bantou.app` は 0.1.72、`/Applications/bantou-center.app` は 0.1.111（どちらも「bantou code signing」の署名）。`~/.tauri/bantou-updater.key` は koube・claude-cli の両方に在る。`~/.config/bantou/signing-identity` は無い。

### 利用者の返事を待っている事

- mac200 の画面の Terminal（koube）で command を 1 行流してもらえるか。
  - はい: release 用の script を用意して develop に入れ、まず公開の手前（push の dry-run）で止まる 1 行を渡す。`sudo` を使う app の入れ替えは script から外す。
  - いいえ: 証明書と鍵（.p12）を作業した Mac に入れる案になる（鍵の持ち出し）。
- ad-hoc 署名では出さない（identity が変わり、`docs/ops/desktop-signing.md` のとおりならローカルネットワークの許可が更新で引き継がれない）。

### 覚えておく事

- この repo の `.git/config` は credential helper を `~/.config/careery/git-credentials`（username `claude.cli`）だけにしている。GitHub への push は、その 1 回だけ `git -c credential.helper= -c credential.helper='!/usr/local/bin/gh auth git-credential' -c credential.username=tamamushi push …` と指定して通した。設定の file は変えていない。
- `packages/desktop/CLAUDE.md` の「Release / deploy」は「この Mac（koube）で流す・ssh は使わない・`release.sh` は入口にしない・版上げは desktop の 4 file」と書くが、実際の 0.1.111 の版上げは 8 file で、証明書は mac200 の koube にしか無い。文書は直していない。
- 追跡外で手元に残っている物: `.release-work/`（clone。版上げの commit `6afcc0b9` は clone の中だけ。develop の worktree `base`、log、probe の script）、`.baseline-tmp/`、`tmp-merge-resolve.py`。どれも commit していない。

## 過去の再開入口（2026-12-18 夜：橋を `jai-host` に替えた後。上の節より古い）

JAI 連携は未完了。橋は `jai-tui --host` ではなく、jai-agent-sdk の `jai-host`。下の節の「`jai-tui --host`」「橋は未実装」「本物の jai-tui とはつないでいない」「段 3・4・6: 未着手」は古い。

### 確認した事実（2026-12-18 夜）

- 橋の場所: `/Users/koube/work/tools/jai/jai-agent-sdk`（branch `main`、HEAD `87aee80`）。未 commit の変更が在る（`crates/jai-host/src/host.rs`・`tests/queued_inputs.rs`・docs 5 件、`packages/` は未追跡）。binary は `target/debug/jai-host`（2026-12-18 20:10）だけで、`target/release/jai-host` は無い。契約は sdk の `docs/protocol.md` と `docs/contract-ipc.md`。外の repo へは読むだけで、書き込みはしていない。
- `jai-host` は引数を読まない（`--help` は何も出さない）。bantou は起こして hello を送り、返事で見る（`agents/jai/path.ts`）。探す順は 設定の path > env `JAI_HOST_PATH` > PATH > login shell の PATH。
- 本物で確かめた事は 2 つだけ。(1) hello を 1 行送ると `{ ok: true, result: { capabilities: [], hostVersion: "0.1.0", protocolVersion: 1 } }` が返る。(2) `JAI_HOST_PATH` に debug の binary を指して `resolveJai` を呼ぶと `{ ok: true, source: "env", version: "0.1.0" }`。
- 本物で確かめていない事: start・input・interrupt・configure・close の往復、承認（`permission.request`）、event の流れ、認証、保存と再開、画面での操作。bantou が送る method の名前（hello・start・input・interrupt・configure・close）は、`host.rs` の分岐（start・input・interrupt・close・configure）と名前では合う。params の形を `contract-ipc.md` と 1 項目ずつ照らす事はしていない。
- bantou 側の `agents/jai/` は 12 file のまま。`protocol.ts` は frame（protocolVersion・kind・id・payload）、event 17 種（`query.ready`〜`run.limitReached`）、橋からの request（`permission.request`・`callback.cancel`。`appTool.invoke` は断る）を扱う。偽の橋は `test/fixtures/fake-jai-bridge.mjs`。
- 作業場所は同じ（`feat/jai-driver`、HEAD `53c5ea59`）。commit・push はしていない。`git status --short` は 57 行、追跡済みの変更は 35 file（+532 / -298）。

### 検証の結果（2026-12-18 夜）

- JAI の test 6 file（jai-adapter・jai-driver・jai-jsonl・jai-path・jai-supervisor・session-agent-option）: 43 件 pass、fail 0。相手は偽の橋。
- center の全体: node で 14 件、bun で 3 fail・2 errors が落ちた。
  - node の 14 件のうち 5 件は単独でも落ち、変更前（`.baseline-tmp`、変更なし、同じ HEAD）でも同じ 5 件が落ちる（B4/再現、store とつないだ形、create B11b、引き取り: 前の子が生きている、macOS: git の状況確認）。
  - 残り 9 件は、落ちた 11 file だけを `--test-concurrency=1` で流し直すと通った。並べて流した時だけ落ちた。原因は調べていない。
  - bun の 3 file（conn-guard・graphql-subscription・graphql-subscription-leak）は変更前でも 11 pass・3 fail・2 errors で同じ。
  - 今回の変更だけが原因の失敗は見つかっていない。
- 未実施: 今回の夜の typecheck の流し直し、ui の全体 test の流し直し、build、E2E、本物の橋での会話。

### 次にする事

1. bantou が送る start・input・configure・interrupt の params と、受ける event・`permission.request` の形を、sdk の `docs/contract-ipc.md` §3〜§5 と照らす。違いが在れば `protocol.ts`・偽の橋を直す。
2. 本物の `jai-host` で会話を 1 往復する（認証が要る。値は log・docs に出さない）。その後に 道具の承認 / 拒否、中断、保存と再開。
3. 段 5 の残り（選択肢を橋から得る口、`permissionMode` の項目）。計画の完了条件との照合。
4. commit と push は利用者の確認を取ってから。計画のチェックリストは未チェックのまま。

## 過去の再開入口（2026-12-18：段 0〜2 と段 5 の一部を実装した後。上の節より古い）

JAI 連携は未完了。bantou 側は偽の橋を相手にした所まで実装し、test を通した。本物の jai-tui とはつないでいない。下の節の「機能の code は変えていない」「段 0 から実装に入る」は古い。

### 今の状態（確認した事実）

- 作業場所: `/Users/koube/work/orchestration/bantou/.worktrees/jai-driver`、branch `feat/jai-driver`、HEAD は `53c5ea59` のまま。commit・push はしていない。`git status --short` は 57 行、追跡済みの変更は 35 file（+520 / -297）。
- `.baseline-tmp/`（未追跡）は、変更前の test の結果と比べる為の基準。commit に入れない。
- 段 0: `jsonl.ts` を `packages/center/src/agents/jai/jsonl.ts` へ、test を `test/jai-jsonl.test.ts` へ移した。
- 段 1: `agents/descriptor.ts` と `agents/registry.ts` の記述表（claude・codex・jai の 3 件）。center の `agents/` の外に `"codex"`・`"jai"` の文字列は `sessions.ts` 383 行目の注釈だけ（grep で確認）。ui には予備の表示として `composables/namedAgents.ts` 9 行目と `composables/agentView.ts` 108 行目に `"codex"` が残る。UI の種類の選択肢が全部 `agents` query から来ているかは、細かくは未確認。
- 段 2: `agents/jai/` に 12 file（adapter・conversation・driver・jsonl・launch・named・normalizer・options・path・protocol・supervisor・wording）。偽の橋は `test/fixtures/fake-jai-bridge.mjs`。記述表に `jai` を足した。`resolveJai` は `jai-tui --host` を起こして hello（id `s-probe`、protocolVersion 1）に答えた時だけ使えると見る（`path.ts`）。本物の `/usr/local/bin/jai-tui`（0.1.5、brew の `jai-tools/tap` の binary）は `--host` を知らない（`unknown argument: --host`、exit 1）。2026-12-18 に `resolveJai` を本物に当てた結果は `ok: false`「この jai-tui（0.1.5）は bantou との橋（--host、protocolVersion 1）を話せない」。画面で JAI が理由つきで選べなくなる事は未確認。
- 段 5 の一部: `AgentOptionSpec`、`agents` query の `options`、mutation `setSessionAgentOption`、`Session.agentOptions`、ui の `SessionAgentOptionsField.vue`。JAI の項目は `model` と `project`（自由入力）。supervisor は動いている橋へ `set_model`・`set_permission_mode` を送る。
- 段 5 の残り: 選択肢を橋の `describe` から得る口（会話を起こす前に橋へ聞く口が無い）。`permissionMode` は設定画面の項目に入っていない。
- 段 3・4・6: 未着手。jai-tui のソースは作業ディレクトリの外の `/Users/koube/work/tools/jai/jai-tui-rs`（branch `core-integration`、HEAD `56ab2ea`、`git describe` は `v0.1.3-6`）と `jai-tui-specs`。2026-12-18 に `git grep` で読んだ範囲では、`core-integration` にも `feat/bantou-json`（HEAD `f4c3504`、0.1.5 の commit `2fc097de` より先の commit は 0 件）にも `--host`・hello・`hostVersion` の code は無く、specs にも記述が無い。橋は未実装。外の repo へは読むだけ（`git log`・`git grep`・`git show`）で、書き込み・checkout・build はしていない。設計書 5 章の契約は仮説のまま。

### 検証の結果（「書いた」「test が通った」「実操作」を分ける）

- center の `bun run typecheck`: 終了コード 0。web の `bun run typecheck`: 終了コード 0。ui には typecheck の script が無く、未実施。
- 今回さわった center の test（session-agent-option・graphql・graphql-query・session-model・jai-adapter・jai-supervisor）: 56 件 pass、fail 0。`session-agent-option.test.ts` 単独は 3 件 pass。
- center の全体（`daemon-smoke*`・`rc-orphan` を除いて並べて流す）: 最新の回は 2212 件中 pass 2136、fail 8、skipped 68。基準に無い失敗は 1 件（E2g3-h の restore）。前の回では別の test（B13 リセッション、偽の claude の peer の turn、組み立ての間に stop）が出た。この 4 件は単独では今も基準も全回通った。回ごとに違い、今回の変更が原因とは確かめられていない（原因は未確認）。残りの失敗は基準にも在る。
- ui の `bun test test`: 今は 517 pass・2 fail・1 error、基準は 509 pass・2 fail・1 error。失敗の名前（入力欄の下書き）と error（`mock.fn is not a function`）は基準と同じ。今だけ落ちる物は無い。ui の新しい test 4 file は 23 件 pass。
- 未実施: `daemon-smoke*`・`rc-orphan` の test、build、E2E、本物の橋での実操作。

### 覚えておく事

- 既定でない agent の記録は `sessions.json` でなく `agent-sessions.json`（`agentStore`）に保存される。test で `agentStore` を渡さないと、`restore` の後に記録が無い。

### 次にする事

1. jai-tui のソース（利用者の申告では `~/work/tools/jai` の下）へ道具が届くようにする。届かなければその点だけ利用者に頼む。制約を迂回しない。
2. 段 3: ソースを読み、機能の比較表を作り、設計書 5 章を確定する。偽の橋と `protocol.ts` をそれに合わせる。
3. 段 4: 橋の実装。段 5 の残り（`describe` の選択肢、`permissionMode`）。段 6: 本物の橋での確かめと、計画の完了条件との照合。
4. 計画のチェックリストは未チェックのまま。完了条件と照らしてから付ける。
5. commit と push は利用者の確認を取ってから。

## 過去の再開入口（2026-12-18：設計の書き出し後。上の節より古い）

JAI 連携は未完了。今回は設計と実装計画を書き、再起動に備えた。機能の code は変えていない。

### 読む順

1. `docs/jai-integration-design.md`（設計と実装計画の正本。段 0〜6）
2. `docs/jai-integration-plan.md` の「目的」「完了条件」と「現在の状態」の最新節
3. この worktree の `CLAUDE.md`（「作業終了時の引継ぎ」の規約は入っていない。同じ趣旨は下の「再開時の指示」に在る。bantou ルートの `CLAUDE.md` の未 commit の変更と未追跡の `AGENTS.md` には在る）

### 確認できた事実

- 作業場所は 2026-12-18 に専用の worktree へ移した: `/Users/koube/work/orchestration/bantou/.worktrees/jai-driver`（branch `feat/jai-driver`、`origin/develop` の 53c5ea59 起点）。設計・計画・引継ぎの 3 件はこの worktree の `docs/` に在り（未追跡）、bantou ルートの `docs/` にはもう無い。以下の節に在る「正本は bantou ルートの docs」「再開場所は bantou ルート」は古い。
- 以下はこの移動の前に見た bantou ルートの状態。ルートは `develop`（e16e16e3）。`origin/develop` より 1112 遅れ、1 先行。変更は `CLAUDE.md`、未追跡は `.codex/`・`.worktrees/`・`AGENTS.md`・`docs/jai-integration-*.md`。fetch はしていない。
- `feat/jai-agent` は `.worktrees/jai-agent`、HEAD 0270e94a（1 commit、16 file、+500 行）。分岐点は `1bf6b0e`。中身は `jai-jsonl.ts` と test、設定項目 `agentProvider`（`claude | jai`）、JAI の起動を「未実装」で止める分岐。
- `origin/develop` には codex が実装済み。部品の口は `packages/center/src/agents/types.ts`、登録は `agents/registry.ts`、会話の道は `ConversationSupervisor`。以下の節の「Claude 固有」「端末表示が主画面」は古い土台の話。
- 種類の名前での分岐が `agents/claude`・`agents/codex` の外に残っている（場所の表は設計書 1 章）。
- `/usr/local/bin/jai-tui` は在る。`--help` に JSON の mode の記載は無かった。ソースは未読。

### 決めた事

- JAI は `agents/jai/` に閉じた 3 つ目の種類にする。先に記述表への整理（動きは変えない）。
- `agentProvider` の方式は採らない。`jai-jsonl.ts` と test だけ移す。
- jai-tui 側は 1 行 1 JSON の橋と `describe`（選べるオプションを答える口）。契約は設計書 5 章で、全体が仮説。

### 再開時の指示（利用者の指示文の代わり。この節に従って進める）

- 作業ディレクトリは `/Users/koube/work/orchestration/bantou/.worktrees/jai-driver`（この文書の在る worktree）。文書の path はここからの相対。上の「読む順」で読んだら、設計書の段 0 から実装に入る。調査と文書の更新だけで終わらせない。
- 段 0: branch と worktree は作成済み（この worktree）。残りは依存の導入、既存の test が通る事の確かめ、次の移し。`feat/jai-agent` は別の worktree（bantou ルートの `.worktrees/jai-agent`）に在り、この worktree からは `git show feat/jai-agent:<path>` で読める。`feat/jai-agent` からは `jai-jsonl.ts` とその test だけ移す。`feat/jai-agent` と `.worktrees/jai-agent` は消さない。`agentProvider` 方式は採らない。
- 段 1: claude・codex の種類ごとの分岐を記述表へ寄せる（動きは変えない）。既存の test が通る事を確かめてから次へ進む。
- 段 2: 偽の橋を相手に `agents/jai/` を作り、test を書く。
- 段 3 以降は jai-tui のソース（`~/work/tools/jai`）が要る。道具で読めなければ、段 2 まで進めた上で、その点だけ報告する。
- 既存の変更は捨てない。commit と push は利用者の確認を取ってから行う。
- 作業を終える・中断する時は、この引継ぎと計画を更新し、読み戻しで確かめてから報告する。

### 再開して最初にする事

1. `git status -sb` と `git worktree list` で上の状態を確かめ直す。既存の変更を捨てない。
2. 段 0 の残り: branch と worktree は作成済み。依存を入れ、center と ui の test が今通る事を先に確かめる。
3. 段 1: 記述表への整理。`sessions.ts` 796・812・834 と `isDefaultAgent` の分岐を読んでから手を付ける。
4. 段 2: 偽の橋で `agents/jai/` を作る。
5. 段 3 以降は jai-tui のソースが要る。道具が `~/work/tools/jai` を扱えるかを確かめ、扱えなければその点だけ利用者に頼む。制約を迂回しない。

### 未実施・阻害

- build、単体・結合・回帰・E2E の test、実操作は、今回どれもしていない。
- 阻害: jai-tui のソースへ道具が届かない。段 1・2 はそれ無しで進められる。
- commit・push はしていない。

## 過去の実装進捗（2026-12-18：JSONL transport 基盤）

本節は以下の中断記録より新しい。作業は再開しており、JAI 連携全体は未完了。

- 対象は `.worktrees/jai-agent` / `feat/jai-agent`。直近の status は既存の `CLAUDE.md` の変更と、新規の `packages/center/src/jai-jsonl.ts`・`packages/center/test/jai-jsonl.test.ts`。コミット・push は行っていない。ルートの既存変更・未追跡ファイルも保持する。
- JSONL の encode / decoder を追加した。UTF-8、LF / CRLF、分割受信、object 限定、byte 上限、途中 EOF、不正入力後の閉鎖を扱う。入力内容をエラー文・cause に含めない。これは transport 基盤だけで、bridge のイベント仕様、認証、ツール実行、子プロセス接続は実装していない。
- `packages/center` で `node --import tsx --test --test-timeout=60000 test/jai-jsonl.test.ts test/project-settings.test.ts` が成功（30 件、失敗 0）。続く `bun run typecheck` も終了コード 0。現在はこの範囲の依存と実行器を利用できる。過去の依存未確認という記述を、現在の実行不能の根拠にしない。
- center の設定検証・保存・合成と、共有 UI の設定フォーム変換を読み取った。session の追加・復元・改名時は `instrOpt` を supervisor.add に渡し、設定更新時は supervisor の設定 setter に反映する。方式選択の追加ではこの全経路を揃える必要がある。
- supervisor は Claude 固有の status・認証・起動処理を持つ。JAI の起動を既存 wrapper と同じ契約だと仮定して接続しない。UI の型は `packages/ui/types.ts` ではなく `packages/ui/types/` を確認する。
- jai-tui の承認済み配置への正式なアクセスは依然未確認。外部パスへの迂回参照は行わない。アクセス待ちでも bantou 側の独立した設計・実装・モック検証を続ける。
- 次の手順：UI の設定型・関連テスト、supervisor の entry・起動・停止経路を確認し、方式設定の責務・継承と JAI 接続の分離方法を記録する。その後、設定・接続・イベント・承認・保存再開を実装する。bridge 側の契約確定と既存処理の再利用は jai-tui ソース調査に基づいて行う。
- 未実施：全体ビルド、全テスト・結合・回帰・E2E、bantou 上の JAI 実操作。JSONL と既存設定の単体テスト成功を、対話・ツール往復の完成と扱わない。

## 最新の中断記録（2026-12-18：セッション再起動準備）

本節は以下の過去の状態記述に優先する。ユーザー指示により実装作業を中断し、引継ぎと計画を更新して再起動に備える。JAI 連携の実装完了ではない。

- 再開場所は `/Users/koube/work/orchestration/bantou`。実装対象は `.worktrees/jai-agent`、ブランチは `feat/jai-agent`。中断直前の status は `## feat/jai-agent...origin/develop`、変更は `CLAUDE.md` のみ（8 行追加）。既存変更を保持する。正本の計画・引継ぎは worktree 内ではなくルートの `docs/` にあり、両ファイルは git status で未追跡（`??`）。コミット・push は行っていない。
- 今回はルートの `AGENTS.md`・`CLAUDE.md`、対象 worktree の `CLAUDE.md`・`docs/concept.md`、正本の計画・引継ぎを読み直し、center と共有 UI の設定接続点を追加調査した。機能コードは変更していない。共有 UI は `packages/ui/` に置き、hooks を設計の前提にしない。
- `packages/center/src/project-settings.ts` の先頭 100 行を確認。`ProjectSettings` は instructions / addDirs / outputStyle / servers / mcpServers / memory 等と未知キーを持つ。JAI 用の設定仕様・検証・継承規則は未確定。
- `packages/ui/composables/sessionInstructions.ts` 全体を確認。設定フォームは `SettingsDraft`、`emptyDraft`、`draftOf`、`toUpdate`、`toCenterUpdate`、`toCreate`、`draftError` で変換・検証する。空欄の null 化、更新時の削除と作成時の省略、MCP・memory を変更時だけ送る動作を維持する必要がある。
- `packages/ui/components/ProjectSettingsFields.vue` 全体を確認。同フォームは `AddSessionDialog.vue`、`ProjectSettingsDialog.vue`、`SettingsDialog.vue` で共用する。center 共通設定は `noServers`、セッション設定編集は `session-scope` を指定する。JAI の方式選択を追加する場合は共通設定とセッション設定の責務を先に定義する。
- 主画面の接続経路は既存記録どおり UI の TerminalView / terminal API → GraphQL → center core → supervisor / wrapper。remote-control は Claude 固有の起動・認証監視・接続判定を持つ。JAI 用の構造化イベント・承認 UI・保存識別子の設計は未完了で、旧 desktop の agent.rs だけを改修する方針には戻らない。
- 関連テスト候補は center の `project-settings.test.ts`、`remote-control-wrapper.test.ts`、`graphql-ui-docs.test.ts`、UI の `graphql-docs.test.ts`・terminal 関連テスト。center の package.json では Node + tsx のテストと Bun の subscription テストを実行する構成を確認したが、テストは未実施。
- 依存の存在確認ではルートに node_modules と bun.lock、対象 worktree に bun.lock があり、対象 worktree の node_modules は無かった。ルートの node_modules/.bin/tsx・tsc、typescript/package.json、zod/package.json は確認時に存在しなかった。依存のインストールや実行可否確認は未完了であり、依存が全面的に利用不能とは断定しない。
- 中断前に要求した `project-settings.ts` 145–305 行、`project-settings.test.ts` 1–240 行の読み取り、および sessions / GraphQL / フォームテストの接続点検索と `bun -e` による依存解決確認は、この会話で結果を受領していない。実行済み・確認済みと扱わず、再開時に必要分を再取得する。
- jai-tui の最新配置はユーザー申告の `~/work/tools/jai` 配下。本作業のコード変更および既存処理を再利用する新規ブリッジの作成は承認済みだが、実際のリポジトリ・差分・アクセス成功は未確認。提供されたローカル道具は bantou 配下の相対パスに限定されている。外部パスやリンクで制約を迂回せず、正式な作業ルート・アクセス設定が必要。旧配置や bantou 配下への移設を必須条件にしない。
- 現時点の未完了項目は jai-tui ソース調査、機能比較表、方式選択・JSON 契約、両側の実装、ビルド、単体・結合・回帰・E2E テスト、bantou 上の実操作確認。今回の変更対象はこの引継ぎと `docs/jai-integration-plan.md` のみ。文書の保存確認と機能検証を混同しない。

### 再起動後に最初にすること

1. 本節と正本の計画、適用指示を読み、対象 worktree の status / diff を再確認する。既存の `CLAUDE.md` の差分を破棄しない。
2. 未受領の読み取り・検索結果を必要分だけ再取得し、center の設定検証・保存・sessions への反映と UI の型・GraphQL 契約を調べる。調査済み資料の探索を最初から繰り返すだけにしない。
3. jai-tui の承認済み配置を扱える正式なアクセスを確認し、利用可能なら適用指示・status / diff と認証・対話・承認・ツール・保存処理を調べる。アクセス待ちでも bantou 側の独立した設計・モック検証を進め、未確認の JAI 仕様を確定扱いしない。
4. 比較表と JSON 契約を記録し、本体 JSON モードまたは新規ブリッジを選んで実装・検証へ進む。目的と合意済みの裁量の再承認は不要。秘密値は表示しない。

本節と計画の編集成功、および差分または読み戻しを確認してから「セッション再起動可能」と報告する。

## 最新の引継ぎ・再開指示（2026-12-17：ユーザーの移動先指定と実装裁量）

**再開対象は bantou の JAI 連携。再開後は調査だけで止まらず、設計・実装・検証を完了条件まで進める。今回のセッションは、この引継ぎと計画を保存・確認して終了する。実装完了の報告ではない。**

### 最新の配置・承認・実装方針

- bantou の再開場所：`/Users/koube/work/orchestration/bantou`。実装対象は `.worktrees/jai-agent`、ブランチは `feat/jai-agent`。再開時に現在の status / diff を確認し、既存変更を保持する。
- **jai-tui はユーザー申告で `~/work/tools/jai` 配下へ移動済み。ユーザーは同配下を本作業の作業パスとして承認し、必要なコード変更を許可している。** 実際のリポジトリルート、対象 worktree、ブランチ、現在のソースと差分はまだ未確認。`~/work/tools/jai` 自体がリポジトリルートだと決めつけない。
- **既存 jai-tui のコードを変更する方法でも、新規に bantou 向けブリッジを作成する方法でもよい。** 従来の「jai-tui 本体に JSON モードを追加する」方法だけに限定しない。ソース調査に基づき、目的を満たし、既存実装を再利用できる方法を選び、採用理由を計画へ記録して実装する。方法選択だけのために再承認を求めて停止しない。
- 目的は bantou の設定で「JAI」を選び、bantou 上で逐次応答・継続対話・ツール要求・必要な承認／拒否・実行・結果返却・応答継続を利用できること。別の jai-tui 画面の操作や、単発 API 呼び出しだけで代替しない。
- 認証はまず既存 jai-tui の保存情報を利用する。tokenbox は別ホスト実行が必要になった場合の後続対応。秘密値を調査出力・ログ・文書・会話へ露出させない。
- 本節は、以下の旧配置、アクセス阻害要因、実装方法を限定した記述に優先する。旧候補 `~/workspace/jai/jai-tui-rs/.worktrees/bantou-json` と、bantou 配下への配置案 `.worktrees/jai-tui-bantou-json` は過去の記録であり、現在の必須配置先ではない。以下の「合意済みの実装方針」第1項も、最新の承認では本体改修または新規ブリッジの選択に拡張されている。

### 再開直後から完了までの具体的手順

1. 本書の本節、同じ docs 配下の `jai-integration-plan.md`、bantou と変更対象の適用指示を読む。bantou 対象 worktree の status / diff を確認する。
2. 承認済みの `~/work/tools/jai` 配下を扱える正規の道具・作業ルートで配置を確認し、jai-tui のリポジトリと対象 worktree、適用指示、status / diff を確認する。認証ファイルの秘密値は表示しない。ユーザーの承認と道具のアクセス成功は区別する。
3. 道具が bantou 配下に限定されたままなら、承認済みパスを扱う正式な作業ルート・アクセス設定を利用する。制約を迂回せず、同じ配置依頼を繰り返すだけで終了しない。アクセス待ちでも bantou 側の調査、接続抽象化、契約案、モックによるテストなど独立して進められる作業を続ける。どうしても必要な設定変更が本人にしかできない場合だけ、その具体的操作を最小限で依頼し、実際の阻害範囲と進めた作業を記録する。
4. jai-tui の既存の認証、モデル・プロジェクト選択、ストリーミング、会話継続、ローカル／MCP ツール、承認、拒否、中断、サブエージェント、保存・再開を調査する。機能比較表を作成し、未対応機能を黙って対象外にしない。
5. 本体の非対話 JSON モードか、新規 bantou 向けブリッジかを選ぶ。JSON のフレーミング、バージョン、要求・会話・実行・確認の識別、逐次イベント、確認応答、中断、完了・失敗、stdout と診断ログの分離を設計・記録する。ソース未確認部分は仮説と明記し、実装接続前に検証する。承認省略や未確認の非公開 API に依存した代替実装をしない。
6. jai-tui 側またはブリッジ側の処理と、bantou の方式選択・設定保存・起動・会話入出力・承認 UI・ツール往復・中断・保存再開を接続する。既存方式を維持し、会話識別子を混用せず、再開時に過去のツールを誤実行しない。
7. 単体・結合テスト、既存方式の回帰確認を実施する。bantou 上で JAI 選択→入力→逐次応答→追加対話、ツール要求→承認／拒否→実行→結果返却→応答継続、失敗・中断・保存再開・複数会話の分離を実操作で確認する。
8. 各段階で計画へ変更内容と検証結果・残作業を記録し、計画の完了条件と照合する。コード追加、テスト成功、実操作確認を区別し、未検証を完了扱いにしない。通常の実装判断や旧配置の問題だけを理由に作業継続を止めない。

### 今回の終了時点と再開時の注意

- これまでに確認した bantou の接続点は下記の調査記録を参照する。中心は center の sessions / supervisor / remote-control と共有 UI / GraphQL。旧 desktop の agent.rs だけの改修では目的を満たさない。共有画面は `packages/ui/` に置き、hooks を設計の前提にしない。
- 最新の既知の bantou worktree 状態は `feat/jai-agent`、`CLAUDE.md` の変更あり。ただし今回 status を再取得した結果ではないため、再開時に再確認する。
- 今回の変更対象は `docs/jai-integration-handoff.md` と `docs/jai-integration-plan.md`。ユーザーの新配置・承認・実装方法の選択肢、完了まで継続する方針を反映する。既存の基本規約への追記履歴は下記に保持する。
- JAI 連携の機能コード変更、JSON 契約の確定、ビルド、単体・結合・E2E テスト、実操作検証は、この引継ぎ作成時点では未実施。新配置もユーザー申告であり、こちらによる実在・内容・アクセスの確認は未実施。
- 今回の文書編集は成功結果と差分または読み戻しを確認後に保存完了と報告する。その確認後はセッション終了可能。次回は本節の手順1から、実装完了に向けて継続する。
- 本作業のコード変更承認を、無関係なファイルの変更、既存変更の破棄、コミット・push・公開・デプロイ等の包括的な許可には拡張しない。

## 以前の再開後の指示（経緯。最新指示は冒頭を優先）

ユーザー指定の再開対象は bantou の JAI 連携。目的を白紙に戻さず、binone のサーバーテスト調査には戻らない。以下は従来の調査・引継ぎの記録として残す。

## 目的（最優先）

**bantou の設定で「JAI」を選び、この jai-tui 相当の対話・ツール実行を bantou 上で使うこと。**

単発の API 疎通や設定項目の追加だけでは完了ではない。bantou 上で、会話の継続、ツール要求、必要な承認・拒否、実行、結果返却、応答継続まで利用できることを目指す。別途 jai-tui の画面を操作する前提にしない。

## 合意済みの実装方針

1. **jai-tui に非対話の JSON 入出力モードを追加する。** 既存の対話・ツール実行・会話保存処理を再利用する。
2. **bantou に JAI 用の接続処理と設定の選択肢を追加する。** 上記 JSON 入出力モードに接続する。
3. **認証はまず既存の jai-tui の保存情報を使う。** 別ホストで動かす必要がある場合に tokenbox 対応を加える。tokenbox や bantou 独自の認証登録を初期実装の前提にしない。

方式自体は合意済み。JSON の具体的な契約、プロセス管理、保存・再開などの詳細を今後詰める。非対話モードとは確認を省略する意味ではなく、必要な確認を JSON 経由で bantou に要求する。

## この引継ぎ時点の状態

- JAI 連携の計画と引継ぎの配置先は `/Users/koube/work/orchestration/bantou/docs/`。以後、この配置先の文書を正本として更新する。binone 配下の元文書は削除しない。
- 目的、完了条件、合意済みの JSON 連携方式・認証方針は計画に記載済み。
- `bantou/.worktrees/jai-agent` のディレクトリ存在は確認済み。ブランチ・作業ツリー・既存実装の有無は未確認。
- bantou ルートの `AGENTS.md` と `CLAUDE.md` は読み取り済みだが、構成説明に `desktop/` と `packages/desktop/` の相違がある。再開後、対象 worktree の実際の構成と適用指示を確認する。
- 過去に両リポジトリの一部を読み取った結果があるが、現在のソースとの差分は未確認。実装・動作検証の完了を示す根拠はない。
- 省略された古い履歴から実装済みと推測しない。

## 対象とアクセス上の注意

再開時の作業ディレクトリは `/Users/koube/work/orchestration/bantou`。このフォルダの `docs/` に計画・引継ぎを置くことはユーザー指定済みで、binone からの配置についても明示的な許可を得ている。

対象 worktree：

- bantou：`.worktrees/jai-agent`（bantou ルートからの相対パス。ディレクトリ存在のみ確認済み）。
- jai-tui：`~/workspace/jai/jai-tui-rs/.worktrees/bantou-json`（過去の候補。現在の所在・利用可否は未確認）。

再開後は実際の操作範囲を確認する。jai-tui 側へのアクセスが必要で利用できない場合は、そのアクセスに必要な点だけをユーザーに確認する。今回の配置許可を、無関係な範囲への包括的な操作許可とは扱わない。既存のユーザー変更を保持し、コミット・push・公開・インストール等を今回の文書配置に含めない。

## 再開直後の手順

1. bantou 配下のこの引継ぎと `docs/jai-integration-plan.md`、ルートおよび対象 worktree の適用指示を読む。
2. 現在の作業ディレクトリ内のファイル構成とリポジトリの状態を確認する。既存のユーザー変更を把握し、上書きや破棄をしない。
3. 両リポジトリの対象 worktree とアクセス可能範囲を確定する。対象を読めない場合は、その点だけをユーザーに確認する。目的・合意済み方式の再提示は求めない。
4. 計画の手順 2 に沿って接続点を調査し、手順 3 の機能比較表を作る。機能を黙って除外せず、対象と残作業を記録する。
5. 非対話 JSON モードの具体的な入出力契約と、既存処理の再利用箇所を設計し、計画に記録する。
6. jai-tui の JSON モード、bantou の設定・接続処理、対話・ツール実行の往復、保存・再開を順に実装する。
7. 各段階でテストと検証結果を計画に追記する。最終的に bantou 上で JAI 選択からツール結果を踏まえた応答継続まで実操作で確認する。

## 過去の読み取りで確認できた接続点（現在のソースで再確認する）

### jai-tui

- `src/ui/app.rs`：`App` に対話、サブエージェント、ツールバッチ、保存・中断の状態と処理がある。
- 調査候補：`handle_msg`、`confirm_view`、`tool_activity`、`run_views`、`save`、`abort`、`submit`、`tools_prompt`、`start_main`。
- 読み取り時点ではツールバッチの結果をまとめ、メインなら `start_main`、サブなら `launch_sub` に返して継続していた。
- `src/ui/mod.rs`：`App::new` に runner、tool runner、モデル、workspace、MCP、実行回数上限、keep_rooms などを渡していた。
- `src/credentials.rs`：Personal API key と user_id、Studio project 情報の定義がある。コメント・定義上、Personal 認証は暗号化保存、Studio project key は公式 jai-studio config の profiles を利用していた。実際の読み込み経路を確認し、認証情報の値はログや文書に出さない。

### bantou

- `packages/desktop/src-tauri/src/agent.rs`：既存エージェントの実行処理と会話識別の調査対象。
- `packages/desktop/src-tauri/src/thread.rs`：Thread に task_id、status、request、timeline、agent_session_id、answer がある。agent_session_id は読み取り時点では Claude Code の --resume 用と説明されていたため、JAI の識別子を無条件に混用しない。
- `packages/ui/api/threads.ts`：agent_open、agent_close、agent_say、agent_answer とイベント名の定義がある。
- `packages/ui/components/SettingsDialog.vue`：設定画面の調査対象。既存の center 設定と JAI 接続設定の責務を混同しない。
- `packages/ui/types/index.ts`、`packages/desktop/src-tauri/src/lib.rs`、`state.rs`、`workspace.rs` も型・コマンド登録・状態・設定保存経路の調査対象。

過去の行番号は変更され得るため、関数名・型名で検索する。

## 設計・検証で取りこぼさないこと

- JSON 入出力のフレーミング、要求・会話・実行・確認の識別、逐次応答、完了・失敗イベント、標準出力と診断ログの分離。
- 承認・拒否、中断、プロセス終了、通信・認証・ツール失敗時の状態と結果返却。
- ローカル／MCP ツール、サブエージェント、モデル・プロジェクト選択、保存・再開の対応表。
- 複数会話の分離、設定・方式切り替え時の会話の扱い、再開時の誤実行防止。
- 既存の対話・ツール実行・保存ロジックを極力再利用し、bantou 側へ別の実行ループを重複実装しない。
- 認証情報をイベント、ログ、会話履歴、文書へ露出させない。
- 既存エージェント方式の互換性と回帰テスト。

## 進捗管理と完了報告

作業の正本は `/Users/koube/work/orchestration/bantou/docs/jai-integration-plan.md`。binone 配下の元文書ではなく、この配置先を更新する。調査結果、設計の確定事項、未決事項、実装と検証の進捗を同文書に反映する。この引継ぎは再開入口として使う。

「コードを追加した」「単体テストに通った」「bantou 上で実操作を確認した」を区別し、未検証を完了と報告しない。

## 追加調査と規約追記作業（2026-12-17）

この節は上記の初回配置時点より後の記録。上記にある「ディレクトリ存在のみ確認済み」「ブランチ・既存差分は未確認」は、以下の確認結果で更新する。

- 対象は `.worktrees/jai-agent`、ブランチは `feat/jai-agent`。調査時点の HEAD は `1bf6b0e`。その時点のローカル参照 `origin/develop` とのコミット差は `0 / 0`、未コミット差分はなかった。fetch によるリモート最新状態の確認ではない。追跡ファイル名に JAI 関連のものは見つからなかったが、これだけで全ソース内の未実装を証明するものではない。
- 対象 worktree の構成は `packages/*`。ルート `CLAUDE.md`、`packages/desktop/CLAUDE.md`、`docs/concept.md` を確認済み。hooks を設計の前提にしない。共有 UI は `packages/ui/` に置く。
- 旧問い合わせ応答用の `packages/desktop/src-tauri/src/agent.rs` は Claude Code の stream-json を利用する。一方、現在の主画面は center のセッション管理、GraphQL、端末表示につながっている。旧 `agent.rs` だけの変更では主画面への JAI 接続を満たさない。
- 次の調査対象は center の `sessions.ts`、`remote-control.ts`、`wrapper.ts`、`project-settings.ts`、`config.ts` と、UI の `TerminalView.vue`、`api/terminal.ts`、セッション作成・設定画面。所在・参照の一部を調べた段階であり、接続設計の確定や実装完了ではない。
- jai-tui の候補 `~/workspace/jai/jai-tui-rs/.worktrees/bantou-json` は現在の道具の操作範囲外。作業ディレクトリ内の確認範囲では jai-tui の配置先を特定できず、同候補の現在の所在・内容も確認していない。bantou 配下から操作できる配置、または両リポジトリを操作できる環境が必要である旨をユーザーに伝えた。
- JAI 連携のコード変更、JSON 契約の確定、ビルド、単体・結合・E2E テスト、実操作検証はいずれも未実施。
- ユーザーの指示により、作業終了・中断の都度、終了報告前に引継ぎへ状況を追記する規約を、ルート `CLAUDE.md`、`AGENTS.md`、対象 worktree の `CLAUDE.md` に追加済み。確認スクリプトは終了コード 0 で、各ファイルに規約5項目が1節だけ存在し、3ファイルの内容が一致することを確認した。本引継ぎの追加節の存在も確認済み。
- 今回の変更対象は基本規約3ファイルと `docs/jai-integration-plan.md`、本引継ぎの計5ファイル。計画にも調査結果・阻害要因と検証状況を反映する編集を要求した。計画と本引継ぎの最終更新は、この後の読み戻しで確認する。文書確認のみで、機能のテストは未実施。
- 次の手順：計画・引継ぎの最終更新を確認して規約追記作業を終了する。JAI 連携の再開時は、jai-tui へのアクセスが確保できたら適用指示・既存差分を確認し、既存の対話・ツール実行・保存処理を調査して、機能比較表と JSON 契約の設計へ進む。目的や合意済み方式を白紙に戻さない。

## 最新の追加調査（2026-12-17：center・共有 UI）

この節を、それ以前の調査状態に対する最新の追記として読む。

- 対象は `.worktrees/jai-agent` / `feat/jai-agent`。直近の status では `CLAUDE.md` だけが変更されていた。今回の追加調査で機能コードは変更していない。
- セッション作成・復元・更新は `packages/center/src/sessions.ts` から supervisor の wrapper 起動へつながる。`remote-control.ts` は Claude 固有の起動設定・認証監視・接続判定を持つため、JAI 用の起動・イベント処理を明示的に分離する必要がある。
- 主画面の入出力経路は `packages/ui/components/TerminalView.vue` / `api/terminal.ts` → GraphQL terminalInput・terminalResize / terminalOutput → center の core → wrapper。旧 desktop の agent.rs だけを変更する方針には戻らない。
- 設定の追加候補は center の `project-settings.ts`、共有 UI の `composables/sessionInstructions.ts`・`ProjectSettingsFields.vue`。JAI の構造化イベント表示・承認 UI・保存識別子の設計は未完了。
- `command -v jai-tui` の結果は `/usr/local/bin/jai-tui`。実行した help に JSON モードの記載はなかった。実行ファイルの存在は確認できたが、改修対象ソースの所在・内容・非公開オプションは確認できていない。
- 作業ディレクトリ内の探索では jai-tui ソースとソースへのリンクを発見できなかった。ユーザーは必要な配置先への参照・対応を承認済みだが、ローカル道具の操作範囲は bantou 配下の相対パスに限定されている。承認だけでその制約が解除されたとは扱わず、外部パスへの迂回操作はしない。
- 阻害要因：jai-tui の対象ソースを操作できない。対象 worktree を bantou 配下（例 `.worktrees/jai-tui-bantou-json`）へ配置するか、両リポジトリを操作できる正式な道具・作業ルートが必要。既存ファイルや未コミット変更を勝手に移動・上書きしない。
- 次の具体的手順：アクセス確保後、jai-tui 側の適用指示と git status / diff を確認し、既存の認証・対話・ツール承認・中断・保存処理を調べる。その結果から機能比較表と JSON 契約を確定し、非対話モードと bantou 接続を実装・検証する。合意済み方式の再承認は不要。
- 今回の追加調査に対応する文書変更先は `docs/jai-integration-plan.md` と本ファイル。ビルド、単体・結合・E2E テスト、実操作検証はいずれも未実施。文書の反映も編集結果と差分または読み戻しで確認する。

## この引継ぎの保存後（初回配置時の記録）

配置先の2ファイルを読み戻して確認後、ユーザーに配置完了とセッション再開可能である旨を報告する。ユーザーは `/Users/koube/work/orchestration/bantou` に移動して再開する。再開後はこの引継ぎと計画を読み、そのまま JAI 連携作業を開始する。文書配置の完了と、JAI 連携実装の完了を混同しない。
