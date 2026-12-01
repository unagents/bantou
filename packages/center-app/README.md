# bantou-center.app

窓の無い app。center を子 process として起動して常駐させ（#15 = X）、初回の起動で自分を launchd の agent に登録する（#14 = A）。設計: `docs/design/center-graphql-server.md` の 2.7。

**実機（mac）での常駐は未確認**（確かめる事は `docs/ops/center-server.md`）。desktop の center（形 (a)）からの移行の手順も同じ文書。

## 動き

- 起動すると `bantou-center`（同梱の center）を `--transport http --bind 0.0.0.0 --config ~/.local/share/bantou/center-server.json` で起動する。`--port` は渡さない。port・鍵を渡す IP の範囲は config の `port`（既定 7910）・`keyRanges`（`packages/center/README.md`）。config が無ければ作る（0600。既に在る file は書き換えない）: desktop の `center.json` が同じ場所に在れば、その `workspace`・`remoteControl`（claude の path）・`publicHost`・`port`・`token` を引き継ぐ（desktop の center から移っても session の作業場所・remote の宛先・以前の接続設定がそのまま通る。`token` を引き継ぐかは設計の未決 #37 で、今は引き継ぐ）。無ければ `{}`。別の instance が同時に作った時は、その file を使う。
- Dock に出ない（`LSUIElement`・accessory）。窓も無い。log は `~/.local/share/bantou/center-app.log`。
- `SMAppService.agent(plistName: "jp.grrow.bantou-center.plist")` で登録する。登録済みなら何もしない。承認待ち・無効（System Settings の Login Items）は強制せず、log に出す。
- plist（`src-tauri/launchd/`）は bundle の `Contents/Library/LaunchAgents/` に入る（`tauri.conf.json` の `bundle.macOS.files`）。`KeepAlive` は `SuccessfulExit: false`: 異常終了だけ launchd が再起動する。
- center が終わると、app は設定の port を別の center が今使っているかを見て終わる。使用中 = 0（譲る。launchd は再起動しない）、空き = 1（launchd が再起動する）。center の終了状態は見ない。
- menu bar に項目が出る（#18 = A）。「止める」は center を止めて app を正常終了（0）する。KeepAlive は `SuccessfulExit: false` なので launchd は再起動しない。
- 「設定の file を開く」は `~/.local/share/bantou/center-server.json` を既定の app で開く（`open`）。設定画面・状態の表示は無い。
- Finder から起動した instance は、launchd に登録できた（登録済みを含む）なら center を起こさず exit 0 し、launchd の instance に任せる。登録済み（enabled）でも launchd に job が実際に在るかを `launchctl print gui/<uid>/<Label>` の成否で確かめ、無ければ `SMAppService.unregister()` → `register()` で載せ直す。launchd の起動かは環境変数 `XPC_SERVICE_NAME` が plist の Label かで見る。登録に失敗した（承認待ち・無効を含む）時と、載せ直しても job が無い時だけ、自分で center を起こす。
- 任せる前に、launchd の instance が実際に動いているかを見る（`launchctl print` の出力の最初の `state = running`）。動いていれば何もしない。動いていなくて、設定の port に center が居れば（desktop の center など）、起こさずに終わる。どちらでもなければ `launchctl kickstart gui/<uid>/<Label>` で launchd の instance を起こす（「止める」の後・port を譲った後は job が launchd に載ったまま止まっていて、launchd は自分では起こさない）。kickstart が失敗した時は理由を log に出し、自分で center を起こす。
- Finder から二重に起動しても何もしない（single-instance）。**launchd の instance は single-instance に入らない**: plugin は `setup` より前に、socket を持つ別の instance が居ると exit 0 する。Finder の instance が登録の間 socket を持っているので、launchd の instance がそこで終わり、`SuccessfulExit: false` の為に起こし直されず、center が誰にも起こされなくなる（2026-11-24 の mac200 の log）。center が 2 つにならない事は、port で守る（後から起きた方の center は port が使用中で終わり、その app は 0 で終わる）。
- SIGTERM（launchd の停止）では center を止めてから終わる（最大 15 秒）。

## build

- 同梱する center と pty-wrapper は desktop の `bun run build:sidecar`（`packages/desktop/src-tauri/binaries/`）を使う。`tauri.conf.json` の `externalBin` がそこを指す。
- `cd src-tauri && cargo tauri build`（未確認）。署名は desktop と同じ自己署名の identity「bantou code signing」（`signingIdentity: "bantou code signing"`）。
