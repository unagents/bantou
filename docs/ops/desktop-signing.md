# desktop の署名 identity（ローカルネットワーク許可を更新で失わないために）

- 更新: 2026-12-02（署名の今の実態、§9 を追加）。初版 2026-11-10
- **今の実態（2026-11-24 の commit 51d6a8b 以降）: `bantou.app` と `bantou-center.app` は、`tauri.conf.json` の `bundle.macOS.signingIdentity: "bantou code signing"`（自己署名の証明書）で署名する。ad-hoc 署名ではない。** 下の §2〜§7 のうち ad-hoc を前提にした記述は、切り替え前の経緯として残してある。
- **更新の直後に LAN 宛ての通信が落ちる件は、署名とは別の原因（更新後の再起動の仕方）が在った。§9。**
- 対象: mac200 の koube で行う release（`packages/desktop/scripts/release.sh`）。
- この手順は **Linux host では検証できていない**（mac で未実施）。「未確認」と書いた点は、最初の release で実機確認する。

## 1. 症状と切り分け

- 症状: app 更新の直後から、bantou.app 配下のプロセス（center・messenger MCP の node など）の **LAN（192.168.x.x）宛て TCP だけ** `EHOSTUNREACH`（No route to host）。internet と 127.0.0.1 は通る。`curl` / `ping` など Terminal 配下は通る。
- 切り分け: Terminal から同じ宛先へ `curl` が通り、app 配下からだけ落ちるなら、macOS の Local Network privilege（ローカルネットワーク許可）の外れを疑う。
- 直し方: System 設定 > プライバシーとセキュリティ > ローカルネットワーク で bantou を OFF→ON し、bantou.app を再起動する。
- header の messenger 表示にカーソルを載せると、broker への接続が EHOSTUNREACH で失敗した時に「ローカルネットワークの許可を確認」と出る（この変更を含む版以降）。

## 2. 原因（根拠つき）

- Apple TN3179「Local network privacy tracks the identity of your program using its code signature. This presents a challenge on macOS, which allows for unsigned code and ad hoc signed code … To ensure that local network privacy reliably tracks the identity of your macOS program, sign it with an Apple-issued code-signing identity.」
  https://developer.apple.com/documentation/technotes/tn3179-understanding-local-network-privacy
- Apple TN3127「Ad hoc signed code … has a DR but it's tied to that specific version of the code. … macOS can't reliably track the identity of the code.」DR（designated requirement）は更新をまたいで同じ app と見なす基準。
  https://developer.apple.com/documentation/technotes/tn3127-inside-code-signing-requirements
- 当時（51d6a8b より前）の bantou は `signingIdentity: "-"`（ad-hoc）で、版ごとに code identity が変わり、前の版への許可が引き継がれなかった（上の 2 文からの帰結。0.1.44 の実機症状と一致）。今は自己署名「bantou code signing」。
- 自己署名にした後（0.1.67→0.1.68、0.1.68→0.1.69）も、更新の直後に同じ症状が出た。こちらの原因は §9。

## 3. 方針

- **自己署名の code signing 証明書を 1 回作り、release の署名に使う**（Developer ID が無い前提）。証明書は版をまたいで同じなので、DR が版をまたいで一定になる。
- 未確認: 自己署名 identity で、Local Network の許可が更新をまたいで**実際に保たれるか**。Apple の文書は「Apple-issued」を勧めており、自己署名の場合の保証は書いていない。最初の更新（例 0.1.45→0.1.46）で実機確認する。保たれなければ Apple Developer Program の Developer ID が必要。
- 未確認（署名以外の要因）: TN3179 は「Local network privacy uses your main executable UUID as part of its implementation. If your main executable has no UUID, or shares a UUID with other programs, local network privacy may behave weirdly.」とも、「People might see unexpected behavior in System Settings > Privacy & Security if they have multiple versions of the same app installed (FB15568200).」とも書く。許可の外れに、署名以外（実行ファイルの UUID、複数版の同居）が効く可能性は未確認で、**自己署名にすれば直る保証は無い**。実機で外れた時は、署名の確認（§6-4）に加えて `dwarfdump --uuid /Applications/bantou.app/Contents/MacOS/bantou` が版ごとに変わるか、古い bantou.app が他の場所に残っていないかも見る（見る場所は TN3179 の記述からの想定で、これで原因が分かるかは未確認）。
- 参考: TN3179 は macOS 15.5 以降の `AllowedWiFiLocalNetworkAddresses` / `AllowedEthernetLocalNetworkAddresses`（`com.apple.network.local-network`、`sudo defaults write`、再起動要）で、特定の LAN を「許可制の対象外」にできると書く。app の署名によらない別の手段。これは host 全体の設定変更なので、この手順では使わない。

## 4. 証明書を作る（mac200 の koube、1 回）

Apple「Code Signing Guide: Procedures」の手順（Certificate Assistant）:
https://developer.apple.com/library/archive/documentation/Security/Conceptual/CodeSigningGuide/Procedures/Procedures.html

1. koube で GUI にログインし、アプリケーション > ユーティリティ > キーチェーンアクセスを開く。
2. メニュー キーチェーンアクセス > 証明書アシスタント > 証明書を作成。
3. 名前: `bantou dev signing`。
4. 固有名のタイプ（Identity Type）: 自己署名ルート（Self Signed Root）。証明書のタイプ: コード署名（Code Signing）。
5. 「デフォルトを無効にする」を ON にして続ける。シリアルは任意（同名で重複しない値）。**有効期間は長く（例 3650 日）** に変える（短いと期限切れで DR が変わる）。残りは既定。
6. 保存先は「ログイン」キーチェーン。
7. 確認: `security find-identity -p codesigning`（`-v` 無しで全件）に `bantou dev signing` が出る。
   - `-v`（有効のみ）に出ない場合の扱いは**未確認**。キーチェーンアクセスで証明書を開き「信頼」>「コード署名」を「常に信頼」にして `-v` に出るか試す。

注意:
- 秘密鍵はこの mac の login keychain にしか無い。バックアップ（.p12 の書き出し）をするなら鍵の扱いに注意する（この文書に鍵・パスワードは書かない）。**鍵を失う／証明書を作り直すと DR が変わり、許可は 1 回外れる**。
- ssh 経由の release では login keychain が locked だと codesign が失敗する場合がある。その場合は `security unlock-keychain ~/Library/Keychains/login.keychain-db` を実行してから release する（man security）。鍵に codesign のアクセスを許可する確認ダイアログが出る場合は、一度 GUI で「常に許可」にする。いずれも**未確認**。

## 5. release で使う

Tauri は環境変数 `APPLE_SIGNING_IDENTITY` を読み、`tauri.conf.json` の `bundle.macOS.signingIdentity` を**上書き**する。
- Tauri docs（環境変数）: 「APPLE_SIGNING_IDENTITY: The identity used to code sign. Overwrites `tauri.conf.json > bundle > macOS > signingIdentity`.」 https://v2.tauri.app/reference/environment-variables/
- 実装: tauri-cli `interface/rust.rs` が `std::env::var_os("APPLE_SIGNING_IDENTITY")` を先に見て、無ければ `config.macos.signing_identity` を使う。https://github.com/tauri-apps/tauri/blob/dev/crates/tauri-cli/src/interface/rust.rs
- 今の `tauri.conf.json`（desktop・center-app の両方）は `signingIdentity: "bantou code signing"`（51d6a8b）。環境変数が無ければこの名前の証明書で署名するので、**その証明書が keychain に無い環境では、署名の段で build が止まる**（ad-hoc で build するなら `APPLE_SIGNING_IDENTITY=-` を渡す）。
- `tauri.conf.json` 内で `${VAR}` のような環境変数の展開が使えるかは、Tauri v2 の docs（config reference・環境変数）に記述が見つからず未確認。使わず、上の環境変数による上書きで行う。
- 未確認: Tauri が identity 付きで codesign する時の timestamp（`--timestamp`）の有無と hardened runtime（`--options runtime`、`hardenedRuntime` 既定 true）の挙動。tauri-macos-sign のソースは `codesign --force -s <identity> [--options runtime]` を呼ぶが、自己署名 identity で実際に署名が通り app が起動するか（sidecar の bun 製 center を含む）は mac で未確認。

`release.sh` は、`~/.config/bantou/signing-identity`（証明書の名前。例 `bantou dev signing`）があれば、最初の「空でも `#` 始まりでもない行」（CRLF・前後の空白は除く）を `APPLE_SIGNING_IDENTITY` として `tauri build` に渡す。有効な行が無ければ中断する。ファイルが無ければ、環境の `APPLE_SIGNING_IDENTITY`、それも無ければ `tauri.conf.json` の「bantou code signing」で署名する（`release.sh` の中の「無ければ ad-hoc」という comment は 51d6a8b より前の物）。

```
mkdir -p ~/.config/bantou
printf '%s\n' 'bantou dev signing' > ~/.config/bantou/signing-identity
```

release.sh は署名ビルドの後に `codesign -d -r-` で app の DR を表示する。identity を指定した（`-` 以外）のに DR が読めない、または `cdhash` のまま（＝ ad-hoc のまま）なら止まる。identity 無し・`-` は検査しない（`tauri.conf.json` の identity だけで署名した時も、この検査は通らない＝検査されない）。

## 6. 更新後の確認（初回は実機確認が必要）

1. 証明書で署名した版 A を入れ、ローカルネットワークを許可して、center が LAN の broker に繋がることを確認。
2. 次の版 B に更新する（B も同じ証明書）。
3. 許可を触らずに center が broker に繋がれば成功。外れたら 1. の「直し方」で復旧し、結果を docs/history に残して Developer ID を検討する。
4. 署名の確認: `codesign -dvv /Applications/bantou.app` の Authority が `bantou dev signing`、`codesign -dr - /Applications/bantou.app` の DR が `cdhash` ではなく証明書を指すこと。自己署名の DR の中身（`certificate leaf = H"…"` のような形になる、という**想定**）は Apple の文書で確認できていない＝未確認。実機で出た DR を docs/history に残す。

## 7. updater との関係

- アプリ更新の検証（tauri-plugin-updater）は minisign の鍵（`TAURI_SIGNING_PRIVATE_KEY` / `tauri.conf.json` の `plugins.updater.pubkey`）で行い、macOS の code signing identity とは別。Tauri docs「Tauri's updater needs a signature to verify that the update is from a trusted source. This cannot be disabled.」https://v2.tauri.app/plugin/updater/
- docs は両者が独立と明記してはいない（未確認）。ただし bantou の build は署名 identity と updater 鍵を別の入力（`APPLE_SIGNING_IDENTITY` / `TAURI_SIGNING_PRIVATE_KEY`）で渡しており、identity を変えても updater の鍵・pubkey は変わらない。
- （経緯）旧版（ad-hoc）から自己署名版への最初の更新は、updater の検証（minisign）は通る。許可は、ad-hoc 版には引き継がれる元が無いので、**最初の 1 回だけ**許可の操作（OFF→ON）が要る、と**推論**している（Apple の文書に自己署名への切り替え時の挙動は無く、未確認）。

## 8. notarization・Developer ID

- Tauri docs: 「Notarization is required when using a Developer ID Application certificate.」「A signing certificate is only valid if associated with your Apple ID.」自己署名は notarize できない。https://v2.tauri.app/distribute/sign/macos/
- Developer ID を取る場合は `APPLE_SIGNING_IDENTITY` を `Developer ID Application: …` にし、notarize 用の `APPLE_ID` / `APPLE_PASSWORD` / `APPLE_TEAM_ID` を release の環境に足す。この文書の範囲外。

## 9. 更新後の再起動で LAN 宛ての通信が落ちる件（責任元の process）

署名を自己署名に変えた後も、更新のたび（0.1.67→0.1.68、0.1.68→0.1.69）に、更新直後だけ app 配下の process の LAN 宛ての通信が `EHOSTUNREACH` になった。Dock から app を起動し直すと直る。

### 原因

- Apple TN3179（macOS の節）: 「When a process performs a local network operation, macOS tries to track down the responsible code. For example, if your app spawns a helper tool and the helper tool performs a local network operation, macOS considers the app to be the responsible code.」macOS は責任元の code を、許可の alert に出す名前と、利用者の選択を app 全体に記録する事に使う、と続く。子の process（center・node・bun）の通信は、それを起こした app の物として扱われる。
  https://developer.apple.com/documentation/technotes/tn3179-understanding-local-network-privacy
- LaunchServices（Finder・Dock・`open`）が起こした app は、自分自身が責任元になる。process が別の実行 file を直接 spawn すると、子は親の責任元を引き継ぐ（TN3179 の文面には無い。この Mac での実測: app の子孫の process の `responsibility_get_pid_responsible_for_pid` は app の pid を返す）。
- Tauri の `relaunch()`（`tauri` の `src/process.rs` の `restart_macos_app`）は、新しい app の実行 file を **旧 app の子として直接 spawn** してから exit する。新しい app と、その子・孫（center・claude・node・bun。pty-wrapper は 0.1.102 で外した）の責任元は、**終了済みの旧 app の pid** になる。
- macOS は責任元を引けず、署名の rule を持たない子の binary（node・bun）の LAN 宛ての通信を黙って落とす（system の log と Tauri の code での確認。責任元が居ない時にこう扱う、という記述は TN3179 には無く、挙動からの判断）。

### 直し（この節を足した版から）

1. **更新後の再起動を LaunchServices 経由にした。** `packages/desktop/src/tauri/platform.ts` の `relaunch()` は、Tauri の process plugin ではなく自前の command `relaunch_app`（`src-tauri/src/launch.rs`）を呼ぶ。center を止めた後（single-instance の socket は plugin が終了の最初に消している）に `/usr/bin/open -n <bantou.app の path> --env BANTOU_RELAUNCHED=1 [--args …]` を起こして終わる。bundle でない時（dev build）は今までどおり Tauri の restart。`open` が失敗した時は、今までどおり実行 file を直接起こす（app が居なくなるよりよい）。
2. **起動時の自己修復。** 再起動を行うのは旧版の code なので、1 だけでは「この版への更新」には効かない。app は起動の最初（Tauri の app を作る前）に自分の責任元の pid を見る（`responsibility_get_pid_responsible_for_pid`。libSystem の非公開の関数で、`dlsym` で引く。無ければ何もしない）。条件に合えば、上と同じ `open -n` で自分を起動し直して終わる。

   | 実行 file | 責任元 | その他 | 動き |
   |---|---|---|---|
   | bundle の外（dev build・test） | 何でも | | 何もしない |
   | bundle の中 | 自分、または取れない | | 何もしない（Finder・Dock・`open` からの起動） |
   | bundle の中 | 別の process | 責任元がもう居ない | 起動し直す（旧 app が直接 spawn して終わった） |
   | bundle の中 | 別の process | 責任元 = 自分の直接の親 | 起動し直す（旧 app がまだ終わり切っていない。**旧 app に限らず、app が実行 file を直接 spawn した時も 1 度 起動し直す**） |
   | bundle の中 | 別の process | 親が launchd（pid 1） | 起動し直す（旧 app が exit 済みで未回収の間は「居る」と見え、pid が再利用された時も同じなので、親で見る。Terminal から `nohup` で起こして shell を閉じた時もここに入り、1 度 起動し直す。害は無い） |
   | bundle の中 | 別の process（生きている） | 親がそれ以外（shell など） | 何もしない（Terminal から起動。責任元 = Terminal の app） |

   - 起動し直しは 1 回だけ: 起動し直された instance は環境変数 `BANTOU_RELAUNCHED` を持ち（読んだ直後に消すので子には渡らない）、表の「起動し直す」に当たっても二度目はせず、3 の表示に倒れる。
   - `open --env` は macOS 15 の `open` で確認した。`--env` の無い版では `open` が失敗する。その時は終わらずにそのまま動き、3 の表示に倒れる（起動し直しの loop にも、app が居なくなる事にもならない）。
   - `open` が成功を返すのは、LaunchServices が依頼を受けた時点。**その直後に起こされた instance が落ちると、元の instance は既に終わっているので app が居なくなる。** その時は手で開き直す。
   - 起動し直さなかった時で、責任元が自分でない時は、判定に使った値を `bantou.log` に出す（`launch: 責任元が自分でないが起動し直さない（bundle=… pid=… parent=… responsible=… alive=…）`）。
3. **効かなかった時の表示。** 起動し直した後も責任元が居ない時、`open` が失敗した時は、header の messenger の表示が黄色になり、カーソルを載せると「更新後の再起動で LAN 宛ての通信が遮断されている。bantou を終了して起動し直す」と出る（workspace を開いていない窓でも出る）。`bantou.log` に `launch:` で始まる行が出る。
4. `Info.plist` に `NSLocalNetworkUsageDescription` を足した（`bantou.app`・`bantou-center.app`。`src-tauri/Info.plist` は Tauri が bundle の Info.plist に merge する）。macOS が許可を尋ねる時の説明文。

### 確かめ方（実機）

- この版への更新（旧版の code が再起動する）: 「アップデートして再起動」の後、app が 1 回起動し直る（窓が出る前に終わるので、見た目は起動が少し遅いだけ）。`~/Library/Logs/jp.grrow.bantou/bantou.log` に `launch: LaunchServices 経由で起動し直された instance` が出る。許可を触らずに、remote の server の session・messenger（LAN の broker）がつながる。
- この版からの次の更新（新しい code が再起動する）: `bantou.log` に `launch:` の行は出ない（最初から LaunchServices 経由）。同じく LAN がつながる。
- 責任元の確認: `ps -o pid,ppid,comm -p <bantou の pid>` の親が 1 で、app の子（`bantou-center`）からの LAN 宛ての `curl` 相当が通る事。
- それでも落ちる時は §1 の「直し方」（許可の OFF→ON）と、header の表示を見る。

## 10. JAI の native addon を読み込めない件（0.1.116 まで）

- 症状: JAI の session が `addonを読み込めない（…/jai-sdk/jai-addon.darwin-arm64.node）: dlopen(…): … code signature … not valid for use in process: mapping process and mapped file (non-platform) have different Team IDs` で起動に失敗する。
- 原因: 会話の子 process は center 自身（`bantou-center jai-session`）で、hardened runtime（`flags=0x10000(runtime)`）で署名され、entitlement が無い。addon は SDK の build 物（adhoc・linker-signed）。library validation は、platform binary か同じ Team ID の library しか読ませない。自己署名の identity には Team ID が無く、addon を同じ identity で署名し直しても通らない（実測）。
- 直し: `packages/desktop/src-tauri/Entitlements.plist` と `packages/center-app/src-tauri/Entitlements.plist`（`com.apple.security.cs.disable-library-validation`）を作り、両方の `tauri.conf.json` の `bundle.macOS.entitlements` で指す。tauri が app と sidecar（`bantou-center` など）をこの entitlement つきで署名する。
- 確かめ: 出来た app で `codesign -d --entitlements - <app>/Contents/MacOS/bantou-center` に `disable-library-validation` が出る事と、docs/ops/jai-setup.md の 6.1 節の verify が OK になる事。

## 11. uv で署名する（#278）

203（Linux）でも Mac でも動く。macOS の `codesign` と Keychain は署名に使わない。判断の理由は `docs/adr/0001-release-signing-with-uv.md`。**203 での実行と、正式な鍵での署名は未確認。正式な鍵での署名は、承認を受けるまでしない。**

app と dmg の正式な署名は Linux x86_64 だけで行う。library は `scripts/release/wheel/` に固定した wheel で、正式な証明書を他の library で使おうとすると止まる。

署名する環境で、鍵を使わずに読み込みだけを確かめる（repo の root で。終了コード 0 と使い方の表示が出る）。

```bash
uv run --locked --script scripts/release/sign-mac-app.py --help
```

前提: PATH に `uv`。初回は PyPI、app と dmg の署名では毎回 `timestamp.apple.com` に繋がる事。

| 環境変数 | 中身 |
|---|---|
| `BANTOU_CODESIGN_CERT_PATH` | 証明書の PEM の path |
| `BANTOU_CODESIGN_KEY_PATH` | 秘密鍵の PEM の path（PKCS#8、暗号化なし） |
| `TAURI_SIGNING_PRIVATE_KEY_PATH` または `TAURI_SIGNING_PRIVATE_KEY` | 更新の署名の秘密鍵（今と同じ。片方だけ） |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | その password |

repo の root で、この順に流す。

```bash
# 1. 2 つの .app に署名する。--out は未だ無い path
uv run --locked --script scripts/release/sign-mac-app.py <未署名の bantou.app> --out <出力 dir>/bantou.app
uv run --locked --script scripts/release/sign-mac-app.py <未署名の bantou-center.app> --out <出力 dir>/bantou-center.app
# 2. 署名済みの .app から bantou.app.tar.gz と dmg を作る（この script の範囲外）
# 3. 更新用の tar.gz に署名する
uv run --locked --script scripts/release/sign-updater.py <出力 dir>/bantou.app.tar.gz --pubkey <公開鍵file>
```

- dmg 自体の署名は `sign-mac-dmg.py <未署名の .dmg> --out <未だ無い .dmg>`。今の公開物の dmg は未署名で、公開の手順には入れていない。
- 終了コード 0 は、署名と検証が両方通った時だけ。失敗した時は新しい出力を残さず、入力も変えない。
- app の検証は、全 Mach-O の署名者の証明書（渡した証明書と SHA-256 で一致）、runtime、entitlements、identifier、designated requirement と、封をした全 file の hash を見る。dmg も署名者の証明書を見る。Mac で流した時は `codesign --verify` も通す。
- timestamp は、その署名の物で、Apple Root CA まで繋がる事を見る。省く引数は無い。
- 成功した時に、使った証明書の SHA-256 が出る。前の版と同じ事を確かめる。違う証明書だと designated requirement が変わり、ローカルネットワークの許可が外れる。
- 試験: `uv run --locked --script scripts/release/test_mac_codesign.py`（`openssl` が要る。証明書と TSA は合成の物で、外には繋がない）。更新の署名の試験は `packages/center/test/update-signing.test.ts`。
