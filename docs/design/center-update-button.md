# center の「更新」ボタン（menu bar と desktop から、押した時だけ center を入れ替える）の設計

- 作成: 2026-12-05
- 基点: `develop` 0af419b（0.1.77）
- 範囲: 設計だけ。code・test・設定・版は変えていない。`packages/memory` は触れない。
- 書き方: 【事実】は repo の code / docs を開いて確かめた事（repo root からの path）。【推測】は確かめていない解釈。【未確認】は実測・実機が要る事（mac200 の本番の script `update-center-0176.command` は 203 から読めない。task の指示にある手順の要約だけを根拠にする）。
- 既存の流儀: `docs/design/center-graphql-server.md`（2.7.4 更新、未決 #3・#13・#18）と同じ形（要件 → 事実 → 設計 → 未決 → 段階）。この文書は同 2.7.4 の「新しい版にする入口」（#18 の更新の部分）と「版の違いの検出」（#13）の具体化。

## 1. 要件

### 1.1 利用者の決定（原文の趣旨）

1. center は**自動更新にしない**。
2. 「center を更新」を、**center-app（bantou-center.app、launchd 常駐）の menu bar のサブメニュー**と、**desktop の画面**の両方に出す。**desktop 側から操作できる**。
3. **押した時だけ**入れ替える。

### 1.2 入れ替えの手順から導かれる制約

今の手作業の入れ替え（mac200 の script の要約）から、機能が満たすべき事:

| # | 制約 | 由来 |
|---|---|---|
| C1 | 入れ替えの実行役は center / center-app の外の別 process。center-app は入れ替え中に自分（と子の center）を止められる（`launchctl bootout`）ので、自分では最後まで走れない | 手順の bootout 以降 |
| C2 | 入れ替えの間（約 40 秒）center が止まり、**全 session が切れる**。止まる前に、利用者がそれを知って確認できる | 手順 |
| C3 | 入れ替える前に、dmg の sha256、`codesign --verify --deep --strict`、署名 Authority=`bantou code signing`、dmg 内の `bantou-center.app` の版、launchd の job と port 7910 の状態を確かめる。通らなければ、center を止める前に断る | 前確認 |
| C4 | 新しい app は `bootout` の前に stage へ `ditto` で用意しておく（止まる時間を短くする） | 手順 |
| C5 | 入れ替え後は `open /Applications/bantou-center.app` で、app 自身に launchd へ登録し直させる。`launchctl kickstart` は使わない（login_item.rs の「載せ直し」が Launch Constraint の失敗を直すため。`packages/center-app/README.md`） | 手順 |
| C6 | 成功の判定は 5 つ全部: job が running、port の listener が job の子、版が新しい、認証なしで 401 + Bearer、token で `/graphql` が 200。上限 120 秒 | 手順 |
| C7 | 失敗したら退避した app（`bak-<時刻>`）から戻す | 手順 |
| C8 | 更新元は GitHub Releases の `unagents/bantou` の `vX.Y.Z`、`bantou_X.Y.Z_aarch64.dmg`（`bantou-center.app` 同梱）。`latest.json` は desktop の updater 用で、center の更新の判定には使えない（下の 2.7） | 手順・背景 |
| C9 | 入れ替えの実体は center が動いている Mac のファイルシステムの操作。**別 host の desktop からの更新も可とする**（2026-12-05 改訂。center が自分の Mac の center-app に中継する。3.4） | 構造 |

### 1.3 この設計が決めない事

利用者の決定は 1.1 の 3 点に、2026-12-05 の改訂で足した「別 host の center の更新も可」の 1 点。更新の元の絞り方（latest だけか）、確認の厳しさ、旧版からの入り方などの他の未決は、4 節で**推奨の案で確定**した（利用者が覆さない限りこの案で進める）。

## 2. 現状の事実

### 2.1 center-app が持つ物

- 【事実】窓の無い Tauri app。`LSUIElement`・accessory（`packages/center-app/src-tauri/src/lib.rs`、`README.md`）。版は `package.json` / `Cargo.toml` の `0.1.77`（desktop と同じ版で揃う。`packages/center-app/package.json`、`src-tauri/Cargo.toml`）。
- 【事実】module は `center`（子 process の起動・停止・再起動）、`login_item`（SMAppService と `launchctl` の操作）、`settings`・`settings_window`（設定の画面）、`tray`、`log`（`lib.rs` の `mod`）。Tauri command は 3 つだけ: `settings_load`、`settings_save`、`center_restart`（`lib.rs` の `generate_handler!`）。
- 【事実】center は同梱の binary（`externalBin` の `bantou-center`。`bantou-pty-wrapper` は 0.1.102 で外した。`tauri.conf.json`）を `--transport http --bind 0.0.0.0 --config ~/.local/share/bantou/center-server.json` で起動する子 process（`center.rs` の `center_args`）。停止は SIGTERM → `STOP_GRACE` 後に SIGKILL（`center.rs` の `terminate`）。`center::restart` は app を残して center だけを起こし直す（設定の保存で使う。この間 `LIFECYCLE` の lock を持つ）。
- 【事実】center が終わると、app は設定の port を別の center が使っているかを見て、使用中なら 0（launchd は再起動しない）、空きなら 1（launchd が再起動する）で終わる（`README.md`）。**更新の最中の bootout・退避では、この「center が終わった」の経路が app の側で走り得る**（C1。helper が先に app を止めるので通常は走らない）。
- 【事実】SIGTERM（launchd の停止）では center を止めてから終わる（最大 15 秒）。plist の `ExitTimeOut` は 20 秒（`launchd/jp.grrow.bantou-center.plist`）。

### 2.2 launchd への登録

- 【事実】`SMAppService.agent(plistName: "jp.grrow.bantou-center.plist")` で登録する。plist は bundle の `Contents/Library/LaunchAgents/`（`tauri.conf.json` の `bundle.macOS.files`）。Label は `jp.grrow.bantou-center`、`BundleProgram` は `Contents/MacOS/bantou-center-app`、`RunAtLoad` true、`KeepAlive` は `SuccessfulExit: false`（`launchd/jp.grrow.bantou-center.plist`）。
- 【事実】Finder / `open` から起動した instance は、登録済みなら center を起こさず exit 0 し、launchd の instance に任せる。job が壊れていれば `launchctl bootout` → `unregister()` → `register()` で載せ直し、最大 約 81 秒 待つ。版を入れ替えた後は最初の spawn が Launch Constraint Violation で失敗するのが普通で、載せ直しで直る（`README.md` の「Finder から起動した instance は…」。2026-12-02 の mac200 の実測の記述）。これが C5 の「`open` で app 自身に登録し直させる」の根拠。
- 【事実】`handoff` は、launchd の instance が動いていなければ `launchctl kickstart gui/<uid>/<Label>` で起こす（`lib.rs` の `hand_over`）。ただし版の入れ替えの直後は kickstart でなく「載せ直し」が要る（上）。
- 【事実】Finder の instance は single-instance、launchd の instance は single-instance に入らない（`lib.rs`、`login_item::uses_single_instance`）。helper が `open` で起こす instance は Finder の instance と同じ扱い。

### 2.3 tray.rs（menu bar）の作り

- 【事実】`TrayIconBuilder` に `Menu` を 1 つ渡す。項目は `ITEMS: [(&str, &str); 2]` = `("stop","止める")`、`("settings","設定")`（`tray.rs`）。`MenuItem::with_id` を append するだけで、submenu（`Submenu`）・動的な再構築・項目の enable 切り替えは使っていない。`on_menu_event` で `action_of(id)` → `run`。
- 【事実】test が項目の id 列を 2 つに固定している（`menu_has_stop_and_settings_only` など）。項目を足すと、この test の更新が要る（利用者の「設定の file を開く」削除の決定 2026-12-02 の test も同じ所）。
- 【事実】tauri 本体は `tray-icon`・`image-png` feature のみ（`Cargo.toml`）。submenu は `tauri::menu::Submenu` で作れる【推測。tauri 2.11.2 の API。使っていないので build で確認が要る】。
- 【事実】設定の画面は `ui/index.html`・`ui/settings.js`（静的、framework 無し）。window は menu から開いた時だけ作る（`settings_window.rs`）。

### 2.4 center の GraphQL（既存の mutation・認証・event の形）

- 【事実】path は `/graphql`。型は `packages/center/src/graphql/schema-*.ts`、resolver は `resolvers/{query,mutation,subscription}.ts`。
- 【事実】Query に `centerVersion: CenterVersion!`（`{ version: String }`。当時は `packageVersion()` = center の `package.json` の version を返した。今は、sidecar の build が埋め込む app の版 = release の tag と同じ番号。`package.json` の版は release と別の番号で、比べると「新しい版」が出ないため）がある（`schema-query.ts`、`resolvers/query.ts:59`、`packages/center/src/version.ts`）。Subscription に `centerStatus: CenterStatus!`（`{ version, running, authRequired }`。購読時に 1 回出して開いたままにする。center が止まれば接続が切れる。`resolvers/subscription.ts`）。
- 【事実】Mutation は session・設定・端末・承認の物（`createSession`、`sleepSession`、`updateCenterSettings`、`resolveApproval` など。`schema-mutation.ts`）。**center 自身の更新・再起動・停止の mutation は無い**。設計では未決 #18 のまま（`center-graphql-server.md` 2.7.4・2.7.5）。
- 【事実】`sleepSession` は「受理して即返す」形（`accepted`/`pending`）で、作業中・利用者の入力待ち・未完了の remote の指示・未返答の `worker_reply` の session は理由つきの error（`OPERATION_FAILED`）で断る（`schema-mutation.ts` の説明文）。「作業中の session の判定」の既存の語彙はここにある（`SessionActivityState` = `working` / `needs_input` / `idle` / `unknown`、`schema-types.ts:14`）。
- 【事実】認証: 鍵の種類は `desktop` / `mcp`。承認の mutation は `desktop` だけ（`mutation.ts:205` で `FORBIDDEN`）。鍵は `POST /auth/key` で、`keyRanges` の IP の範囲の接続元にだけ渡る。token（config の `token`）も通る。`mcp` の鍵も `/graphql` の query・subscription に入れる（`center-graphql-server.md` 2.4）。**mutation 全般が `mcp` の鍵を断るかは、承認以外は【未確認】**（`resolvers/mutation.ts` の全 mutation を読んでいない）。
- 【事実】center は自分が launchd の app の子かを答える項目を持たない（`centerStatus` / `centerInfo` に無い。`schema-types.ts`）。desktop が自分の残りの center と bantou-center を見分けられないのも同じ理由（`docs/ops/center-server.md` の `attached` の節）。

### 2.5 desktop が center の版・更新をどう扱っているか

- 【事実】desktop 自身の更新は `tauri-plugin-updater`。endpoint は `https://github.com/unagents/bantou/releases/latest/download/latest.json`、署名 pubkey は `tauri.conf.json` の `plugins.updater`。ui は `checkForUpdate` → `downloadAndInstall` → `relaunch`（`packages/ui/api/updater.ts`、`packages/desktop/src/tauri/platform.ts`、`packages/ui/composables/useUpdater.ts`）。確認は起動時と 6 時間ごと（`RECHECK_INTERVAL_MS`）、失敗は 1 分・5 分・30 分の backoff。menu bar の「アップデートを確認...」（`menu.rs`）が手動の確認。**これは desktop の app の更新で、bantou-center.app は対象外**（`packages/desktop/scripts/bundle-center-app.sh` の冒頭: updater の成果物は `bantou.app.tar.gz` だけ）。
- 【事実】bantou-center.app は dmg にだけ入り（`bundle-center-app.sh` が dmg に足す）、配りは cask（`packages/desktop/Casks/bantou.rb` の `app "bantou-center.app"`）と GitHub Releases の dmg（`release.sh` が `gh release create` で dmg・`bantou.app.tar.gz`・`.sig`・`latest.json` を上げる）。`docs/ops/center-server.md` の確かめる事にも「`bantou-center.app` は updater では更新されない（cask の upgrade で入れ替わる）。入れ替えの後、menu bar『止める』→ 起動で新しい版になる」とある。
- 【事実】desktop の GraphQL の通し方は Tauri command `center_graphql_fetch`（`packages/desktop/src-tauri/src/center_graphql.rs`）。ui は webview から直接 center に行かず、Rust 経由で鍵を付ける。401 の時だけ鍵を取り直して 1 回再送する（`fetch_with_renewal`）。「center の版を取って自分の版と比べる」（#13 案 A）の画面側の実装は【未確認】（`centerVersion` を呼ぶ ui の code を `packages/ui/api`・`components` の grep で見つけていない。`CenterDialog.vue` は server の protocol 版を出すが center 自身の版は【未確認】）。
- 【事実】desktop の center の接続は 2 通り: 同じ Mac の center（`127.0.0.1`。(a) 自分で起こす、または (b) の bantou-center につなぐ）と、別 host の center（設定の IP。鍵は `centerKeys` に保存。`docs/ops/center-server.md`）。**desktop は接続先の center が同じ Mac か別 host かを、IP が loopback かどうかで知る**【推測。`center_key.rs`・`center.rs` の `attached` の判定は詳しく読んでいない】。

### 2.6 center の停止・再起動で session が戻る流れ

- 【事実】center が止まると session の claude も止まり、次の起動で `restore()` が `--continue` で戻す。スリープ中の session は起こさない（`center-graphql-server.md` 1.6、`docs/design/app-restart-check.md` 1.1: `packages/center/src/sessions.ts` `restore`、`daemon.ts:354`）。
- 【事実】app の再起動後の最初の入力で状況を確認させる設計が別にある（`app-restart-check.md`）。center の入れ替えの後の session には、その確認が働く可能性がある（実装の有無は【未確認】）。

### 2.7 更新元の事実

- 【事実】release の成果物は `bantou_<ver>_aarch64.dmg`（`bantou-center.app` と `bantou.app` が両方入る）、`bantou.app.tar.gz`、`.sig`、`latest.json`（`release.sh:196`）。`latest.json` は `bantou.app.tar.gz` の updater 用で、center の dmg の URL・sha256 は載らない【推測。`make-latest-json.sh` は読んでいない。【未確認】】。cask は dmg の sha256 を持つ（`Casks/bantou.rb`）が、cask は Homebrew の物で center-app が読む物ではない。
- 【事実】署名は自己署名の identity「bantou code signing」（`tauri.conf.json` の `signingIdentity`、`README.md`）。Apple の Team ID も notarize も無い（`login_item` の記述: 「自己署名で Team ID が無く」）。つまり署名の確認は「信頼の根」ではなく、「同じ identity で署名された物か」の確認にしかならない。dmg の改竄を防ぐには、sha256 を**別の経路**で得る必要がある（下の 3.1・3.6）。

## 3. 設計案

全体の形（推奨の組み合わせ）:

```
[menu bar サブメニュー]  [desktop の画面]
        │                      │ GraphQL mutation（鍵）
        ▼                      ▼
  center-app（Rust）  ←──  center（GraphQL: 版・更新の query / mutation）
        │ 起動（detach）
        ▼
  bantou-center-updater（別 process の helper）
        │ 前確認 → stage → bootout → 入れ替え → open → 5 項目の確認 → 失敗なら戻す
        ▼
  結果の file（~/.local/share/bantou/center-update/）← 新しい center が起動後に読む
```

### 3.1 (a) 更新元と「新しい版がある」の判定

- 更新元は GitHub Releases の `unagents/bantou`。判定は「`releases/latest` の tag（`vX.Y.Z`）> 動いている center の版（`centerVersion`）」。pre-release・draft は `releases/latest` が返さないので対象外【推測。GitHub の仕様。実測が要る】。
- 取りに行く時機:
  - **案 A（推奨）: 「更新を確認」を押した時だけ**取りに行く。menu を開いただけでは通信しない（決定 1 の「自動にしない」と同じ向き。通信が利用者の操作でだけ起きる）。結果（最新の版・確認した時刻）は center-app が保持して menu に出す。
  - 案 B: menu / 画面を開いた時に取る（軽い通信で最新の表示）。
  - 案 C: 定期（desktop の updater と同じ 6 時間ごと）。自動更新ではないが、通信が自動になる。
- 取る物: `GET https://api.github.com/repos/unagents/bantou/releases/latest`（tag と assets）。dmg の URL は `bantou_<ver>_aarch64.dmg`。**sha256 の元**が要る（C3）: 案は 3.6。
- 「新しい版」の比較は semver の大小（`0.1.77` < `0.1.78`）。版を戻す（古い版にする）操作は出さない（未決 #6）。
- center の版の取り方: `centerVersion`（GraphQL）か、center-app 自身の版（`CARGO_PKG_VERSION`）か。【事実】2 つは通常同じ（同じ release）だが、**動いている center は旧 binary のまま**（`center-graphql-server.md` 2.7.4）で、center-app の app の版と一致しない時が在る（app は新しいが center は旧い、のずれ）。更新の判定は「動いている center の版」で行う（`centerVersion`）。入れ替えが要るのは「/Applications の app の版」と「動いている center の版」のどちらかが最新より旧い時。

### 3.2 (b) 入れ替えを実行する役（helper）

C1 の通り、center-app は入れ替え中に自分を止めるので、別 process が要る。

- **案 A（推奨）: helper を `bantou-center.app` の bundle に同梱せず、`~/.local/share/bantou/center-update/` に置く別の実行 file にする。** 理由: 入れ替えは `/Applications/bantou-center.app` の中身を置き換えるので、その中の file を実行したまま置き換えると、実行中の file の置き換えになる。helper は app の外に置く。
  - 置き場: 版ごとの copy を center-app が起動時に app の bundle（`Contents/Resources/`）から `~/.local/share/bantou/center-update/helper-<ver>` へ展開する（0700）。実行は展開した方。
  - 実体: 今の `.command`（shell script）を、repo の `packages/center-app/scripts/update-center.sh` として持つ形が最短【推測。shell の方が「今の手順をそのまま」で test しやすい。Rust の bin にする案は未決 #2】。
  - 起動: center-app が `setsid`（新しい session）で detach して起動する。**launchd の job の子のままだと、bootout で job が消える時に子も殺される**（process group / job の終了で）【推測。`launchctl bootout` は job の process を止める。helper を launchd の外に出す必要がある。実測が要る → 未決 #3】。launchd の外に出す方法の案: (1) `launchctl submit` / `launchctl bsexec` 相当で別の短命の job にする、(2) 起動した直後に `double fork` + `setsid` で再親化（親が launchd(1) になるが、job の cgroup 相当の追跡から外れるかは【未確認】）、(3) 別の LaunchAgent（`jp.grrow.bantou-center-updater`）を用意して `launchctl kickstart` で起こす（plist の追加が要る）。
- **案 B: 別の LaunchAgent（常駐しない、起動された時だけ動く updater job）**。plist を center-app の bundle に追加し、`SMAppService.agent` で登録する（center と同じ仕組み）。利点: launchd の管理下で、center の job の bootout に巻き込まれない。欠点: 登録・Login Items の承認が増える。旧版に無い（3.7）。
- **案 C: desktop が入れ替える**（desktop が Tauri の Rust で実行）。欠点: 別 host の desktop は実行できない。desktop が閉じると止まる。却下。
- 権限: 利用者の user で動く（root は使わない）。`/Applications/bantou-center.app` の書き込みは、cask で入れた物なら利用者が所有する【推測。cask は `/Applications` に `app` を置く。所有者は利用者のはずだが【未確認】】。書けなければ、helper は何も変えずに「書けない」を結果に出して終わる。`sudo` は使わない。
- launchd との関係: helper は center の job（`jp.grrow.bantou-center`）を `bootout` し、入れ替えの後、`open` で app を起動する（Finder の instance。C5）。`kickstart` は使わない。
- 並行の守り: 同時に 2 つの helper が走らない（`center-update/lock` を `O_EXCL` で作る。helper が死んで lock が残る時は、lock の pid が居なければ引き取る）。

### 3.3 (c) menu bar のサブメニューと desktop の画面

**menu bar**（`tray.rs`。今の 2 項目に足す）:

```
center を更新 ▸
   現在の版: 0.1.77                 （灰色。押せない）
   最新: 0.1.78（確認: 12:30）       （灰色。確認の前は「最新: 未確認」）
   更新を確認                       （押すと GitHub に聞く）
   0.1.78 に更新…                   （新しい版がある時だけ押せる。押すと確認の dialog）
止める
設定
```

- 【推測】Tauri の `Submenu` と、項目の `set_text` / `set_enabled` で、確認の結果に合わせて文言と有効・無効を変える。動的に変えるので `tray.rs` の `ITEMS` の定数表から、状態を持つ構造に変わる（test の `menu_has_stop_and_settings_only` の更新が要る）。
- 「更新…」を押すと、確認の dialog（ネイティブの `NSAlert` 相当か、設定の画面と同じ window の中の画面か → 未決 #4）。内容は 3.5 の案による。
- 更新が始まったら、menu の項目は「更新中…」（押せない）。helper の結果は、center-app が起動し直した後（新しい app）に menu の「最後の更新: 成功 0.1.78 / 失敗（理由）」として出す。

**desktop の画面**:

- 置き場の案: `CenterDialog.vue`（center の画面。server の一覧を出している）に「center の版」の節を足す。【未確認】`SettingsDialog.vue` の center の接続の節に置く案もある（未決 #5）。
- 出す物: center の版（`centerVersion`）、最新の版と確認の時刻、「更新を確認」、「更新」（新しい版がある時）、更新中の進み（前確認 → 準備 → 停止 → 入れ替え → 起動待ち → 確認）と結果。
- **center の設定は desktop の画面から変えない**という既存の決定（2026-12-02。`center-graphql-server.md` 2.4）がある。更新の「操作」は設定ではなく運用の操作で、利用者の決定 2 が desktop からの操作を明示しているので、この決定とは衝突しない（衝突するなら未決 #5 の案として扱う）。
- 版の表示（desktop の版と center の版が違う時の注意）は、#13 の「版の違いの検出」と同じ所（【未確認】で実装があるか不明）。

### 3.4 (d) GraphQL の mutation / query / event

center が自分では入れ替えられない（C1）ので、**mutation は「center-app への依頼」を center が中継する形**にする。center は center-app の子なので、親の center-app への経路が要る。

- 中継の経路案:
  - **案 A（推奨）: center-app が loopback の control socket（Unix domain socket。`~/.local/share/bantou/center-app.sock`、0600）を持ち、center がそこへ依頼を送る。** center-app の process は更新の間も生きている（helper が bootout するまで）ので、依頼の受け口になる。socket は利用者の user だけが開ける。
  - 案 B: center が環境変数 / 引数で渡された pid へシグナルを送る。情報が運べない。却下。
  - 案 C: center が helper を直接起動する。center は bun の実行 file で、launchd の job の孫。bootout で道連れになる点は案 A と同じ（helper 側の工夫が要る）が、center-app の `lock` と状態を共有できない。却下。
- query: `centerUpdate: CenterUpdate!`（`currentVersion`（動いている center）、`appVersion`（/Applications の app）、`latestVersion`、`checkedAt`、`state`（`idle` / `checking` / `available` / `updating` / `succeeded` / `failed`）、`lastResult`（失敗の理由・時刻）、`canUpdate`（この center が更新できるか）、`canUpdateReason`、`workingSessions`（作業中の session の名前と状態。3.5））。
- mutation: `checkCenterUpdate: CenterUpdate!`（GitHub に聞く。結果を返す）、`startCenterUpdate(version: String!, confirm: ...): CenterUpdateStart!`（受理して即返す。実行は非同期。`sleepSession` の「受理して即返す」と同じ形）。`version` は確認した版と一致する事を要求する（確認した後に最新が変わって、知らない版が入るのを防ぐ）。
- event: `centerUpdateChanged: CenterUpdate!`（Subscription）。**更新の最中に center が止まる**ので、この subscription は途中で切れる。client は切れた後、再接続して `centerUpdate` を取り直す（結果は新しい center が、helper の結果 file を読んで返す。3.2 の図）。切れから戻るまでの約 40 秒は、画面は「更新中（center の再起動待ち）」を出し続ける（desktop が既存の center 再接続の仕組みで取り直す。【未確認】desktop の自動再接続の振る舞い。`center-graphql-server.md` 6 節の「desktop: center の service が止まっている時…戻れば自動で再接続する」は設計だけで実装の有無は未確認）。
- 認証 token の扱い:
  - `startCenterUpdate` は `desktop` の種類の鍵だけ（`mcp` の鍵・素性が無い呼び出しは `FORBIDDEN`。`resolveApproval` と同じ。`mutation.ts:205` の仕組みを使う）。**master-cap や session の agent（`mcp` の鍵）が全 session を落とす更新を押せない**ようにするのが目的。
  - helper が最後に「token で `/graphql` が 200」を確かめる（C6）ための token は、helper が center の config（`center-server.json` の `token`）か `internal-token`（center が作る自分用の token。`docs/ops/center-server.md`）から読む。【未確認】`internal-token` の置き場と、token が config に無い時（鍵だけの形）に helper が何で `/graphql` を叩くか。鍵の取得は `keyRanges` に `127.0.0.1` が要る。→ 未決 #7。
- **別 host の center の時**（C9。**確定: 案 B = 別 host の desktop からも更新できる**）:
  - 方式: desktop は接続先の center の `startCenterUpdate` を呼ぶ。center は自分が動いている Mac の center-app の control socket へ中継し、helper がその Mac で入れ替える。`centerUpdate.canUpdate` は「その center が center-app の子として動いている（control socket がある）」時に true。
  - 安全策（遠隔から全 session を落とせるため）: (1) `desktop` の鍵だけ受け付ける（`mcp` の鍵は `FORBIDDEN`）。(2) 確認の画面に「center の host 名・現在の版 → 新しい版・作業中の session 一覧」を必ず出す。(3) `version` の一致を要求する（確認後に最新が変わっても別の版は入らない）。(4) 同時に 1 件だけ（更新中は `updating` で拒否）。(5) 鍵が `keyRanges` の範囲外なら、他の mutation と同じく拒否される。鍵の種類を別に足すかは、実装前に再検討（4 節 #11）。
  - 却下した案: 案 A（その Mac の menu bar だけ。利用者が別 host からも可とした）、案 C（別 host は版の表示だけ）。
  - 【事実】別 host の center は center-app の子ではないかもしれない（desktop の (a) の center、Linux の host など。`center-graphql-server.md` 2.7.9）。この場合は `canUpdate` が false（control socket が無い）。

### 3.5 (e) 全 session が起き直す事の見せ方

入れ替えで全 session が約 40 秒止まり、`--continue` で戻る（C2）。作業中の session の中断を利用者がどう扱うかの案:

| 案 | 内容 | 利用者から見て |
|---|---|---|
| A | **押す前に、作業中の session の一覧を出して確認する**（作業中 = `activity` が `working`、利用者の入力待ち = `needs_input`、未完了の remote の指示がある物。`sleepSession` の断る条件と同じ語彙）。「全 session が止まって戻る。作業中: <名前>…。更新する / やめる」 | 何が切れるかが分かった上で、自分の判断で押せる。一覧が長い時は押しにくい。**誤って作業中を落とす危険は利用者の判断に残る** |
| B | **作業中は押せない**（`working` / `needs_input` が 1 つでもあれば「更新」を無効にし、理由を出す）。 | 安全だが、常に何かが動いている使い方だと、永久に押せない。強制の逃げ道（「それでも更新」）が要る |
| C | A + B: 作業中が無ければ確認 1 回で更新。作業中が在れば、一覧を出して「それでも更新」を別の操作（たとえば名前の入力）にする | 通常は軽く、作業中は重く確認させる |
| D | 確認なし（押せば即更新） | 手数は最小。事故の可能性が最大（決定 3「押した時だけ」は満たす） |

- **推奨: C**。理由: 「自動にしない・押した時だけ」という利用者の決定の趣旨は、更新のタイミングを人が選ぶ事。作業中の session の一覧を見せる事自体が、その判断の材料。ただし作業中が 0 の時の確認は軽くし、作業中が在る時は厳しくする。
- 【事実】`activity` の状態は center の hook の最後の値（`SessionActivityState`）。**`unknown` の session**（hook が来ていない等）は作業中かどうか分からないので、一覧には「状態不明」として出す（作業中の扱いに含める）。
- 更新の最中の表示: 「center を更新中。全 session は止まり、戻ります（約 40 秒〜）」。戻った後、作業中だった session の一覧を結果に残す（利用者が「どれが切れたか」を後で見られる。結果 file に入れる）。
- 各 session への事前の通知（引継ぎを書かせてスリープさせる等）は、この設計に含めない（`sleepSession` は別の機能。案として未決 #8）。

### 3.6 (f) 署名・sha256 の確認と、失敗時の戻し

今の script の判定をそのまま引き継ぐ（C3・C6・C7）:

前確認（center を止める前。1 つでも落ちたら中止して理由を結果に出す。center は触らない）:

1. dmg の sha256 が期待値と一致する。**期待値の出どころ**（未決 #9）: 案 A: release に `bantou_X.Y.Z_aarch64.dmg.sha256`（または `SHA256SUMS`）を足して、同じ release から取る（dmg と同じ経路なので、GitHub が乗っ取られれば両方変わる。改竄の検出ではなく転送の破損の検出）。案 B: center-app に版ごとの sha256 を埋め込む（更新する側の app 自身が旧い版なので、新しい版の sha256 は持てない。成立しない）。案 C: cask（`packages/desktop/Casks/bantou.rb`）の sha256 を、raw で取る（別の経路。ただし repo の同じ owner）。推奨は A（現状に追加が少ない）+ 署名の確認（次）。
2. 署名: `codesign --verify --deep --strict` が通り、`codesign -dv` の `Authority=bantou code signing`。【事実】自己署名なので、これは「同じ identity で署名された」だけを示す（2.7）。**identity の証明書の指紋（SHA-1）を helper が期待値として持つ**案を未決 #9 に含める（`Authority` の名前だけでは、同名の別の証明書を区別できない）。
3. dmg 内の `bantou-center.app` の `Info.plist` の版が、要求した版（確認の mutation の `version`）と一致し、動いている版より新しい。
4. launchd の job `jp.grrow.bantou-center` と port 7910（設定の port）の状態を記録する（入れ替え後の比較用）。
5. `/Applications/bantou-center.app` が書き込み可能で、stage の置き場の空きがある。

入れ替え: stage に `ditto` → `launchctl bootout gui/<uid>/jp.grrow.bantou-center`（ここから center が止まる）→ 今の app を `bantou-center.app.bak-<時刻>` に退避 → 新しい app を `/Applications` に置く → `open /Applications/bantou-center.app`。

成功の判定（上限 120 秒。全部満たす）:

1. job が running。
2. port の listener が job の子（pid の親が job の pid）。
3. 動いている center の版（`centerVersion`）が新しい。
4. 認証なしで `/graphql` が 401 + `WWW-Authenticate: Bearer`。
5. token で `/graphql` が 200。

失敗（120 秒で満たさない・途中の error）: `bootout` → 置いた新しい app を `failed-<時刻>` に退避 → `bak` を戻す → `open` → 旧版が上がるのを同じ 5 項目（版は旧い版）で待つ。戻しも失敗なら、状態（どこまで進んだか・bak の場所）を結果に残して終わる（利用者の手作業になる）。

- bak の後始末: 成功後、直近 N 世代（既定 2）を残して古い bak を消す【案。未決 #10】。
- 【事実】入れ替え後の最初の spawn の失敗と載せ直し（`README.md`）で、成功の判定に 約 81 秒かかり得る。120 秒の上限は、この載せ直しの最悪 約 81 秒 + center の起動の時間の余裕。

### 3.7 (g) 旧版の center-app からの移行

この機能を持たない版（0.1.77 以前）が動いている間は、menu にも GraphQL の mutation も無い。

- 案 A（推奨）: **最初の 1 回だけ、今の手作業（`.command` の script）で入れ替える**。新しい版が入れば、以降はボタンで更新できる。仕様の追加が無く、移行の code が要らない。
- 案 B: 旧版の center に GraphQL の `startCenterUpdate` は無いので、desktop が（旧版の center に対して）「更新」を出す事は出来ない。desktop の画面は `centerUpdate` が無い center（GraphQL の query が `Cannot query field`）を「この center の版は更新の機能が無い。手作業で更新」と出す（互換の扱い）。
- 案 C: 旧版にも効く外部の入口（`curl | bash` の script）を release に添える。却下（利用者の決定に無い。信頼の根が弱い）。
- 【事実】desktop は新しい版（自動更新で上がる）、center は旧い版、という組み合わせが起こる。desktop の画面は、center が `centerUpdate` を持たない時に壊れないようにする（query が失敗した時の扱い）。これは `center-graphql-server.md` 2.3 の「型の規則: client が新しく center が古い時の振る舞い」と同じ問題。
- helper の展開（3.2 案 A）は、新しい center-app が起動した時に行うので、旧版からの最初の入れ替え（手作業）の後に、初めて helper が置かれる。

### 3.8 (h) test の方針（実機を壊さずに確かめる）

実機（利用者の session を支える Mac）では、止めてよい時以外に実入れ替えをしない。

- **helper の script の単体 test**（実機の launchd に触らない）: `launchctl`・`codesign`・`open`・`curl` を、PATH の先頭に置いた偽の command（fixture）に差し替えて、判定の分岐（前確認の各項目の失敗、成功の 5 項目の一部が欠ける、戻し）を機械的に通す。`packages/center-app/test/`（今は `settings.test.mjs` が `node --test`）と同じ流儀で、依存無し。
- **前確認の fixture**: 小さな偽の `bantou-center.app`（`Info.plist` の版だけ）を入れた dmg を `hdiutil create -srcfolder` で作り、sha256・版・署名の判定を通す（署名は ad-hoc で `codesign` の分岐を、「identity 違い」「署名無し」で失敗を確かめる）【未確認】。
- **入れ替えの全体を、別の Label・別の置き場で通す**: helper が `LABEL`・`APP_DIR`・`PORT`・`STATE_DIR` を環境変数で受け、test では `jp.grrow.bantou-center-test`・`~/…/test-apps/`・別の port・別の state dir で通す（本番の job・port 7910・`~/.local/share/bantou/` に触れない）。**この変数の既定は本番の値で、環境変数を渡した時だけ変わる**（本番の入れ替えに test の値が混ざらないよう、test の値は script に書かない）。【未確認】同じ app（`jp.grrow.bantou-center` の identifier）を別の場所に置いた時に、SMAppService が本番の job を取り違えないか。別の identifier の test 用 build が要るかもしれない。
- **center-app の Rust**: menu の状態遷移（版・確認の結果 → 項目の文言・有効無効）は純関数にして `cargo test`（`tray.rs` の既存の test の形）。control socket の依頼の受け付け・拒否（鍵の無い依頼）も `cargo test`。
- **center の GraphQL**: `centerUpdate` / `startCenterUpdate` の resolver を、偽の control socket（test の中の Unix socket）で test（`packages/center/test/graphql*.test.ts` の既存の形）。`mcp` の鍵・鍵無しが断られる事。
- **desktop の ui**: 画面は Tauri の IPC を mock する既存の e2e（`packages/desktop/e2e/*.spec.ts`、`e2e/mock/bantou.ts`）の形で、確認・更新中・失敗の各状態を通す。
- **実機の確かめ**（止めてよい時だけ。`docs/ops/center-server.md` の「確かめる事」に追記する項目）: 版の違う 2 つの release の dmg を使い、(1) 新しい版がある時に menu / desktop の両方に出る、(2) 作業中の session の一覧が出る、(3) 押すと約 40 秒で新しい版になり session が `--continue` で戻る、(4) 前確認を落とす dmg（sha256 を壊した物）で center が止まらない、(5) 成功の判定を落とす（起動できない app）で bak から戻る。(4)(5) は、利用者の session の無い別の Mac（または別の user）で行う。

## 4. 未決（番号つき）

> 2026-12-05 改訂: #11 は利用者の方針（別 host の更新を可）で案 B に確定。#1〜#10・#12・#13 は各項の「推奨」の案で確定した。実測が要る物（#3・#7）は、推奨の文面どおり「段 0 で実測 → 結果次第で案を切り替える」を条件つきの確定とする。

**#1 更新の確認の時機**（3.1）【確定: 推奨の案】
- 案 A: 「更新を確認」を押した時だけ GitHub に聞く。利点: 通信が利用者の操作でだけ起きる。決定 1・3 と同じ向き。欠点: 新しい版があるかを、押すまで知れない。
- 案 B: menu / 画面を開いた時に聞く。利点: 開けば最新が分かる。欠点: 開くたびに通信（API の rate limit は未認証で 1 時間 60 回）。
- 案 C: 定期（6 時間ごと）。利点: 通知できる。欠点: 自動の通信。
- 推奨: A。理由: 利用者の「自動にしない」を、通信にも適用する最小の解釈。B・C は後から足せる（足すのは仕様の変更として利用者に出す）。

**#2 helper の実体**（3.2）【確定: 推奨の案】
- 案 A: shell script（`update-center.sh`。今の `.command` を引き継ぐ）。利点: 今の手順がそのまま。mac200 の実績。fixture で test しやすい。欠点: 失敗の扱いが書きにくい。
- 案 B: Rust の別 binary（center-app と同じ crate の `[[bin]]`）。利点: 型・test。欠点: 同梱・署名・展開の手間が増える。bundle の binary が増える。
- 推奨: A（初版）。理由: 判定の項目が既に script で決まっている。実績を崩さない。

**#3 helper を launchd の bootout から切り離す方法**（3.2）【確定: 推奨の案】
- 案 A: `setsid` で detach して起動し、実測で bootout に巻き込まれないか確かめる。利点: 追加の plist が要らない。欠点: 巻き込まれたら成立しない【未確認。実機で最初に確かめる】。
- 案 B: 別の LaunchAgent（updater の job）を持ち、`launchctl kickstart` で起こす。利点: 巻き込まれない。欠点: plist と Login Items の承認が増える。旧版に無い。
- 案 C: `launchctl submit -l <label> -- <helper>` の短命の job。利点: plist 不要。欠点: `submit` は古い interface（macOS で動くかは【未確認】）。
- 推奨: A を実測し、巻き込まれるなら B。理由: 最小の部品で始める。決め打ちで B にしない。

**#4 確認の dialog の出し方**（3.3）【確定: 推奨の案】
- 案 A: 設定の画面と同じ window の中の画面（`ui/`）。利点: 既存の仕組み。一覧を出せる。欠点: menu の「更新」から window が開く（1 手間）。
- 案 B: ネイティブの dialog（NSAlert）。利点: 軽い。欠点: 一覧の表示が貧弱。依存の追加（`objc2-app-kit`）。
- 推奨: A。理由: 作業中の session の一覧（3.5）を出すのに窓が要る。

**#5 desktop の画面の置き場**（3.3）【確定: 推奨の案】
- 案 A: `CenterDialog.vue`（center の画面）に版の節。利点: center の情報の場所。欠点: 【未確認】この画面がどう開くか。
- 案 B: `SettingsDialog.vue` の center の接続の節。欠点: center の設定は desktop から変えない決定（2026-12-02）と紛らわしい。
- 案 C: menu bar の「アップデートを確認...」（desktop 自身の更新）の隣に「center を更新...」。利点: 更新の入口が 1 か所。欠点: 版の表示・進みを出す場所が別に要る。
- 推奨: A + C（画面に版・進み、menu に入口）。理由: desktop の updater と同じ場所に入口があると探しやすい。ただし 3.3 の通り、実装前に `CenterDialog.vue` の構成を読む。

**#6 版を戻す（古い版にする）操作**（3.1）【確定: 推奨の案】
- 案 A: 出さない（新しい版への更新だけ）。案 B: 版を選べる（失敗した版から戻す）。
- 推奨: A。理由: 決定に無い。失敗時の bak からの戻し（3.6）が自動である。手で戻すのは今の `.command` の手順。

**#7 helper が `/graphql` を叩く token / 鍵**（3.4・3.6）【確定: 推奨の案】
- 案 A: `center-server.json` の `token`（在る時）か `internal-token`（center が作る）を helper が読む。利点: 今の手作業と同じ（【事実】mac200 の script は token で `/graphql` 200 を見る）。欠点: token の無い構成（鍵だけの形。`docs/ops/center-server.md` #37）で `internal-token` の置き場が【未確認】。
- 案 B: 成功の判定の 5 を「鍵を `POST /auth/key` で取って 200」に変える。利点: token の有無に依らない。欠点: `keyRanges` に `127.0.0.1` が要る（無い構成では判定できない）。仕様（今の script の判定）を変える。
- 推奨: A（`internal-token` の置き場を実装前に確かめる）。理由: 今の判定を変えない。B は仕様変更なので、必要になったら別に利用者へ出す。

**#8 作業中の session への事前の通知・引継ぎ**（3.5）【確定: 推奨の案】
- 案 A: しない（一覧を出して利用者が判断するだけ）。案 B: 更新の前に作業中の session に「もうすぐ止まる」を入力する。案 C: 更新の前に全 session を `sleepSession`（引継ぎを書かせる）して、更新後に起こす。
- 推奨: A。理由: 決定に無い。C は session の挙動を変える大きな変更（`sleep-resession.md`）で、別の設計。

**#9 sha256・署名の期待値の出どころ**（3.6）【確定: 推奨の案】
- 案 A: release に `.sha256` の asset を足す（`release.sh` の変更が要る）+ 署名の identity の名前を確認。利点: 今の script の判定（sha256 + Authority）と同じ。欠点: 同じ経路なので、GitHub が破られれば両方破られる。
- 案 B: A + 署名の証明書の指紋を center-app に埋め込む（identity が変わる時は、旧い center-app が新しい版を入れられなくなる）。利点: 偽の identity を弾く。欠点: identity の更新の手順が増える。
- 案 C: A + 期待する sha256 を desktop が別の経路（cask の raw、`latest.json`）で取り、helper に渡す。
- 推奨: A。理由: 今の script と同じ強さを保つ。B・C は強くなる反面、更新できなくなる場合が増える。強くするのは利用者の判断。

**#10 bak の後始末**（3.6）【確定: 推奨の案】
- 案 A: 直近 2 世代を残す。案 B: 全部残す。案 C: 成功したらその場で消す。
- 推奨: A。理由: 成功した後に問題が見つかった時の手元の戻しを残しつつ、容量が増え続けない。

**#11 別 host の center への「更新」**（3.4）【確定: 案 B】
- 案 A: 更新は center が動いている Mac だけ。案 B: 別 host の desktop からも押せる（center が自分の Mac の center-app に中継）。案 C: 別 host では何も出さない。
- 決定: B（利用者の方針。2026-12-05）。理由: 手元の desktop から更新できる事を優先する。リスク（遠隔から全 session が止まる）は 3.4 の安全策（確認の画面に host 名と作業中の一覧、`desktop` の鍵だけ、version 一致、同時 1 件）で抑える。鍵の種類を別に足す案は、利用者の運用で必要になった時の拡張として残す。

**#12 menu の「更新」の出し方（サブメニューの内容）**（3.3）【確定: 推奨の案】
- 案 A: 3.3 の 4 項目（現在の版・最新・確認・更新）。案 B: 「center を更新…」1 項目だけ（押すと window で全部）。
- 推奨: A。理由: 利用者の指示が「サブメニュー」。

**#13 更新の結果の見せ方（成功・失敗の後）**（3.3・3.5）【確定: 推奨の案】
- 案 A: menu の項目と desktop の画面に「最後の更新: 成功 / 失敗（理由）」を、次の更新まで出す。案 B: macOS の通知を出す（`UNUserNotificationCenter`。許可が要る）。
- 推奨: A。理由: 追加の許可が要らない。

## 5. 作る順（段階）の案

各段で動く物が残り、戻せる形にする。

| 段 | 内容 | 完了の条件 | 戻し |
|---|---|---|---|
| 0 | 実測（code 無し）: 未決 #3（setsid の helper が bootout に巻き込まれるか）、`internal-token` の置き場（#7）、`/Applications` の所有者、自己署名の `codesign` 出力（Authority・指紋）、同じ identifier の app を別の場所に置いた時の SMAppService の振る舞い（3.8）を、利用者の session の無い Mac で測る | 3.2・3.8 の【未確認】が実測の値で書き換わる | 文書だけ |
| 1 | helper の script（`update-center.sh`）を repo に置き、fixture の test（偽 command・偽 dmg・別 Label）を通す。実機の menu・GraphQL にはまだ繋がない | 3.6 の前確認・成功の判定・戻しの全分岐が test で通る。手で実行して mac200 の script と同じ結果 | script を消す |
| 2 | center-app: 版の確認（GitHub）、control socket、menu のサブメニュー（確認・更新）、helper の展開と起動、結果 file の読み。作業中の session の一覧は center に問い合わせる（まだ GraphQL の外の内部の経路で可） | menu から確認と更新が通る（別 Mac で実機）。作業中の一覧が出る | menu の項目を外す |
| 3 | center の GraphQL: `centerUpdate`・`checkCenterUpdate`・`startCenterUpdate`・`centerUpdateChanged`、鍵の種類の制限、control socket の中継 | resolver の test、`mcp` の鍵の拒否 | schema を戻す（足すだけの変更） |
| 4 | desktop の画面: 版・確認・作業中の一覧・更新中の表示・失敗の表示・center が更新の機能を持たない時の互換 | e2e（IPC の mock）。別 host の center でも確認の画面（host 名・作業中の一覧）から「更新」が押せる。`canUpdate` が false の center（center-app の子でない）では押せず理由が出る | 画面の節を外す |
| 5 | release の変更: `.sha256` の asset（未決 #9）、`docs/ops/center-server.md` の手順・確かめる事の追記、`README.md` の menu の記述 | 実機の確かめ（3.8）が止めてよい時に通る | release.sh を戻す |
| 6 | 旧版からの最初の 1 回（3.7 案 A の手作業）を、新しい版が出た時に実施。以降はボタン | mac200 が新しい版になり、次の版からボタンで更新できる | 手作業で戻す |

- 1〜5 は version bump を伴う release の中で行う（この文書は版を上げない）。
- 実機の本番の center（mac200）での最初の実入れ替えは、段 6 まで行わない。

## 6. 作った時に設計から変わった所

- sha256 は、release の API（`releases/latest`）の dmg の asset の `digest`（`sha256:<hex>`）から取る。`.sha256` の別 asset は作らない（未決 #9 の案）。
- `startCenterUpdate` の引数は、確かめた版（`version`）と、画面で確かめた作業中の session の一覧（`acknowledgedSessions`）。center は、今の作業中に一覧に無い session が居れば、socket に送らず断る。
- 入れ替え役の切り離しは `setsid` で行い、`launchctl bootout` に巻き込まれない事は実測した（未決 #3）。
- 途中で止まった更新は、center と center-app のどちらも「途中の state のまま、pid が居ない、または updatedAt が 10 分より古い」で見る。
- 入れ替え役の終了 code: 0 = 成功、1 = 失敗、2 = state dir を使えない（center-app は失敗）、3 = 別の更新が動いている（center-app は busy。status.json は変わらない）。
- 成功の後、入れ替え役は `message` だけを変える事がある（messenger につながらない時の案内）。state は成功のまま、menu・desktop の画面はその文を添えて見せる。
- 2026-12-22: desktop の header の「center を更新」ボタンを外した（header の center の icon と同じ画面を開いていたため）。desktop の入口は、header の center の icon（画面を開くだけ。確認はしない）と、app の menu の「center を更新...」（状態 tab を開いて 1 回確認する）の 2 つ。別 host の center の host 名は、画面の更新の節と確認の画面に出る（header には出さない）。
