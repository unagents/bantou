# bantou-center.app

Dock に出ない常駐の app（窓は設定の画面と、更新の確かめの画面だけ。menu bar から開いた時だけ作る）。center を子 process として起動して常駐させ（#15 = X）、初回の起動で自分を launchd の agent に登録する（#14 = A）。設計: `docs/design/center-graphql-server.md` の 2.7。

**実機（mac）での常駐は未確認**（確かめる事は `docs/ops/center-server.md`）。desktop の center（形 (a)）からの移行の手順も同じ文書。

## 動き

- 起動すると `bantou-center`（同梱の center）を `--transport http --bind 0.0.0.0 --config ~/.local/share/bantou/center-server.json` で起動する。`--port` は渡さない。port・鍵を渡す IP の範囲は config の `port`（既定 7910。無いのが普通で、別の port にする時だけ書く）・`keyRanges`（`packages/center/README.md`）。config が無ければ作る（0600。既に在る file は書き換えない）: desktop の `center.json` が同じ場所に在れば、その `workspace`・`remoteControl`（claude の path）・`publicHost`・`port`（既定の 7910 の時は書かない）・`token` を引き継ぐ（desktop の center から移っても session の作業場所・remote の宛先・以前の接続設定がそのまま通る。`token` を引き継ぐかは設計の未決 #37 で、今は引き継ぐ）。無ければ `{}`。別の instance が同時に作った時は、その file を使う。
- Dock に出ない（`LSUIElement`・accessory）。窓は設定の画面と、更新の確かめの画面だけ（下）。log は `~/.local/share/bantou/center-app.log`。
- `SMAppService.agent(plistName: "jp.grrow.bantou-center.plist")` で登録する。登録済みなら何もしない。承認待ち・無効（System Settings の Login Items）は強制せず、log に出す。
- plist（`src-tauri/launchd/`）は bundle の `Contents/Library/LaunchAgents/` に入る（`tauri.conf.json` の `bundle.macOS.files`）。`KeepAlive` は `SuccessfulExit: false`: 異常終了だけ launchd が再起動する。
- center が終わると、app は設定の port を別の center が今使っているかを見て終わる。使用中 = 0（譲る。launchd は再起動しない）、空き = 1（launchd が再起動する）。center の終了状態は見ない。
- menu bar に項目が出る（#18 = A）。「止める」は center を止めて app を正常終了（0）する。KeepAlive は `SuccessfulExit: false` なので launchd は再起動しない。
- 「設定」は設定の画面（window）を開く。必要な時だけ作り、既に在れば前面に出す。閉じても app は終わらない。center の設定はここで変える（desktop の画面からは変えない。利用者の決定、2026-12-02）。状態の表示は無い。
  - 項目は 6 つ: `workspace`（絶対 path）、claude の path（`remoteControl.claude`）、`port`（1〜65535。空が普通 = 既定 7910）、鍵を渡す IP の範囲（`keyRanges`。1 行に 1 つ、IP か CIDR）、`publicHost`、`token`（12 文字以上。値は画面に出さず、設定済みかどうかだけ出す。新しい値を入れた時だけ書き換える。消す事も出来る）。空にした項目は file から key を消す（center の既定になる）。
  - 「保存」は `center-server.json` に書くだけ（反映には center の起動し直しが要る。center は起動の時にだけ読む）。「保存して center を起動し直す」は、確認（session が全部 一度止まって戻る）を 1 回出してから、保存し、center を止めて同じ app の中で起こし直す（app は終わらない。launchd は関わらない）。
  - 書き方: file を JSON の object として読み、この 6 項目のうち利用者が変えた項目だけを書き換える（画面は変えた欄だけを送り、app は送られた項目だけを検査して書く）。変えていない項目は、画面に出せない値（文字列の `port`、文字列でない `keyRanges` の要素など）や前後の空白も含め、そのまま残る。他の key・`remoteControl` の他の項目・key の順は保つ。一時 file（0600）に書いて rename する。JSON として読めない file は書き換えず、画面に理由を出す（file を直接直す）。
  - 検査は center の検査（`packages/center/src/config.ts`・`client-keys.ts` の `parseRange`）より緩くしない（center が起動できない値は保存しない）。入力の表は `src-tauri/src/settings_cases.json`（`cargo test` が通す。画面が送る物は `npm test`（`node --test`、依存なし）。表を変えた時は、通る行の `config` を center の `configSchema` にも通して確かめる）。IPv6 の zone 付き（`fe80::1%en0`）は center の書式の検査は通るが、ここでは受けない。
  - 画面は `ui/`（静的な HTML と JS。`tauri.conf.json` の `build.frontendDist` で binary に埋め込む。framework・npm の依存は無い）。Rust 側は `settings.rs`（読み書き・検査）、`settings_window.rs`（window と command）、`center.rs` の `restart`。
- 「center を更新」のサブメニューで、押した時だけ新しい版に入れ替える（下の「center の更新」）。
- Finder から起動した instance は、launchd に登録できた（登録済みを含む）なら center を起こさず exit 0 し、launchd の instance に任せる。登録済み（enabled）でも launchd の job を `launchctl print gui/<uid>/<Label>` で確かめ、job が無い時と、壊れている時（properties に `needs LWCR update` が在るか、state・job state が `spawn failed` か、last exit code が 78（EX_CONFIG。最初の spawn が失敗した直後は、これだけが出る）。running なら壊れていても触らない）は、`launchctl bootout` → `SMAppService.unregister()` → `register()` で載せ直す。動いている job（running か、last exit code 0 で止まっている）には何もしない。載せ直した後は 1 秒ごとに見て、起動（2 回続けて running か、exit 0）を待つ（最大 30 秒）。版を入れ替えた後は最初の spawn が Launch Constraint Violation で必ず失敗し（自己署名で Team ID が無く、BTM の項目が古い binary の cdhash の LWCR を持ったまま）、その直後に launchd が BTM に修復を求めて `needs LWCR update` が出る。BTM の修復（新しい UUID の項目）は次の spawn（約 10 秒後）に走るが、job は古い項目を持ち続ける（`copy_bundle_path(<古い UUID>) error 0x6f`・exit 78 を繰り返す）ので、修復の後に bootout と登録し直しが要る。`needs LWCR update` を見たら、修復が済むまで 20 秒待って（log の約 10 秒の倍の余裕。決め打ち）もう 1 度載せ直す（30 秒の内に起動しない時も、もう 1 度）。20 秒待った後は、載せ直す前に `launchctl print` を見て、待つ間に launchd が自分で job を起こしていた（他の所と同じく、1 秒の間を置いて 2 回続けて running か、last exit code 0。失敗する spawn が一瞬 running に見える事があるので、running を 1 回見ただけでは起動と見ず、次に起動していなければ 2 回目を載せ直す）なら、動いている center を bootout で止めない様に、2 回目は載せ直さずに起動したとして終える。2 回目は `needs LWCR update` が残っていても抜けず、running になるのを最大 30 秒待ち、それでも起動しなければ、それ以上は載せ直さず、原因の分かる行（state・job state・last exit code・properties）を log に出す（2026-12-02 の mac200 の log、macOS 15.7.3。13:18 は修復の後の載せ直しで起動し、17:57 は印から 3 秒で載せ直して修復より前だった為に起動しなかった）。この間 Finder の instance の setup は塞がる。最悪は、1 回目の見張りの終わり（30 秒）に印を見て、20 秒待ち、2 回目を 30 秒見張る時で、約 81 秒（launchctl の呼び出しの分を除く）。launchd の起動かは環境変数 `XPC_SERVICE_NAME` が plist の Label かで見る。登録に失敗した（承認待ち・無効を含む）時と、載せ直しても job が無い時だけ、自分で center を起こす。
- 任せる前に、launchd の instance が実際に動いているかを見る（`launchctl print` の出力の最初の `state = running`）。動いていれば何もしない。動いていなくて、設定の port に center が居れば（desktop の center など）、起こさずに終わる。どちらでもなければ `launchctl kickstart gui/<uid>/<Label>` で launchd の instance を起こす（「止める」の後・port を譲った後は job が launchd に載ったまま止まっていて、launchd は自分では起こさない）。kickstart が失敗した時は理由を log に出し、自分で center を起こす。
- Finder から二重に起動しても何もしない（single-instance）。**launchd の instance は single-instance に入らない**: plugin は `setup` より前に、socket を持つ別の instance が居ると exit 0 する。Finder の instance が登録の間 socket を持っているので、launchd の instance がそこで終わり、`SuccessfulExit: false` の為に起こし直されず、center が誰にも起こされなくなる（2026-11-24 の mac200 の log）。center が 2 つにならない事は、port で守る（後から起きた方の center は port が使用中で終わり、その app は 0 で終わる）。
- SIGTERM（launchd の停止）では center を止めてから終わる（最大 15 秒）。

## center の更新

設計: `docs/design/center-update-button.md`。使い方と、手で戻す手順: `docs/ops/center-server.md` の「center を更新する（(b)）」。

- 自動では調べず、自動では入れ替えない。GitHub に聞くのは「更新を確認」（menu bar、または desktop から center を通した依頼）を押した時だけ。
- 調べる先は `https://api.github.com/repos/unagents/bantou/releases/latest`（認証なし。`/usr/bin/curl` の子 process）。tag を版とし、`bantou_<版>_aarch64.dmg` の URL と、その asset の `digest`（sha256）を取る。app の版か、動いている center の版より新しい時だけ更新できる。新しい版に dmg か digest が無い時は、更新できないと出す。
- 「X.Y.Z に更新…」は確かめの画面（`ui/update.html`）を開くだけ。Mac の名前、今の版 → 新しい版、作業中の session を出す。作業中の session が在る時と、center に聞けなくて確かめられない時は、checkbox「作業中の session が止まってよい」を入れるまで「更新する」を押せない。押した時に、center にもう 1 度聞いて確かめ直す。
- 作業中の session と、動いている center の版は、center の GraphQL の `centerUpdate` に聞く。token は center が使う物（`center-server.json` の `token`、無ければ同じ場所の `internal-token`）。
- 入れ替えるのは、この app ではなく `scripts/update-center.sh`（bundle の `Contents/Resources/`）。app は入れ替えの途中で自分ごと止められるので、始める直前に script を app の外へ写し、新しい session（`setsid`）で切り離して起動する。引数は `--version X.Y.Z --url <dmg の URL> --sha256 <hex> [--working a,b]`。環境変数 `XPC_SERVICE_NAME` は渡さない（script が `open` で開く新しい app に引き継がれると、自分を launchd の instance と取り違え、登録をし直さない）。
- 同時に 1 つだけ。app が起こした script が動いている間と、`status.json` が途中の段階で、その `pid` が生きていて `updatedAt` が 10 分より古くない間は、次を断る。script が「別の更新が動いている」（終了 code 3）で終わった時も、`busy` で断る。

`~/.local/share/bantou/center-update/`（0700）に在る物:

| file | 中身 |
|---|---|
| `update-center.sh`（0700） | 入れ替え役の写し。始めるたびに写し直す |
| `status.json` | 段階と結果。script が書き、app と center が読む。途中の段階の間は、script が 1 分ごとに `updatedAt` を新しくする。途中の段階なのに `pid` が生きていないか、`updatedAt` が 10 分より古ければ「途中で止まった」と扱う |
| `log`・`bak/`・他 | script の物（`scripts/update-center.sh`） |
| `control.sock`（0600） | center（子 process）が頼む口。app が起動の時に作る |

`control.sock` は、1 つの接続で 1 行の JSON を受け、1 行の JSON を返す。要求は 64 KiB まで、5 秒の内に送る。同時の接続は 32 まで。

| 要求 | 答え |
|---|---|
| `{"op":"status"}` | `{"ok":true,"status":{"appVersion","latestVersion","checkedAt","checking","run"}}`。`run` は `status.json` の中身。`latestVersion` と `checkedAt` は、最後の確認が通っていない間は null |
| `{"op":"check"}` | GitHub に聞いてから、`status` と同じ形。調べられない時・新しい版に dmg か digest が無い時は `{"ok":false,"code":"failed","message"}` |
| `{"op":"start","version":"X.Y.Z","workingSessions":["…"]}` | `{"ok":true}`、または `{"ok":false,"code","message"}`。`code` は `busy`・`not_checked`・`version_mismatch`（確認で見つけた版と違う）・`not_newer`・`failed` |
| 読めない・大きすぎる・時間切れ | `{"ok":false,"code":"bad_request","message"}` |

Rust 側: `update.rs`（状態、確認、開始）、`update_release.rs`（GitHub の答えと版の比べ）、`update_run.rs`（script の写しと起動、`status.json`）、`update_socket.rs`（`control.sock`）、`update_view.rs`（menu の文と、押せる・押せない）、`update_window.rs`（確かめの画面）、`center_query.rs`（center への問い合わせ）。test は `cargo test`（`src-tauri/`）と `bun run test`（画面）。

## build

- 同梱する center と pty-wrapper は desktop の `bun run build:sidecar`（`packages/desktop/src-tauri/binaries/`）を使う。`tauri.conf.json` の `externalBin` がそこを指す。
- `bun run tauri build --bundles app`（`packages/desktop/scripts/bundle-center-app.sh` が dmg に足す時に流す）。設定の画面（`ui/`）は binary に埋め込まれる（build の前段は無い）。署名は desktop と同じ自己署名の identity「bantou code signing」（`signingIdentity: "bantou code signing"`）。
