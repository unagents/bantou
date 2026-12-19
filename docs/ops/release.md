# desktop の release の手順（入口）

bantou の desktop（`bantou.app`・`bantou-center.app`・web の版）を出す時は、この file を上から順に行う。ほかの doc と食い違う時は、この file と `packages/desktop/scripts/release.sh` の中身を正とする。

最終更新: 2026-12-19 夕方。

## 0. 先に知っておく事

- **`jai-host` は release に要らない。** desktop の build・test・署名・公開のどの段も `jai-host` を使わない（`release.sh`・`packages/desktop/scripts/`・e2e・`src-tauri`・`docs/ops/` に参照は無い）。center の test は偽の橋（`packages/center/test/fixtures/fake-jai-bridge.mjs` と、test が PATH に置く偽の `jai-host`）を使う。`jai-host` が PATH に無い Mac で center の test の全体が通っている。`jai-host` が無い Mac では、app の中で JAI の agent が「選べない（理由つき）」と出るだけ。
- `docs/jai-integration-handoff.md` の「未実施: 本物の `jai-host` での会話」は JAI 連携の残りの作業で、release の条件ではない。
- **bantou の中での JAI の起動の確かめは、release をする session が自分で行う（画面なし）。** 入れ替えの後、repo の root で `export CENTER_USER=koube` をしてから `docs/ops/jai-setup.md` の 6.1 節の block（`# jai-setup: verify`）を流す。`RESULT: OK`・`exit=0` で済み。利用者に操作を頼まない・誰が行うかを質問しない。center の鍵は script が読む（許可は取り直さない）。通らない時は 6.1 節の表、それでも通らなければ出力を報告して終える（release は取り消さない）。
- 今の状態（2026-12-19 19:40 に確かめた）: 0.1.114 は公開済み（GitHub release `v0.1.114` = `b3870e1d`、cask の commit `5e3a9180`、`latest.json` も 0.1.114。tap は見ていない）。次に出す版は 0.1.115 以降。下の例の版は、出す版に読み替える。
- 次の版には、JAI を auto で動かす修正も入る（session の `permissionMode` が `auto`・`bypassPermissions` の時、道具の許可に center が答える）。release の段は変わらない。`jai-host` と認証は置き直さない。
- 次の版には、JAI の設定を model だけにする修正が入る（`agent`・`project` の欄を外した）。release の段は変わらない。保存済みの古い項目の見直しと cleanup は `docs/ops/jai-agent-cleanup.md`（release の条件ではない。mac200 は 2026-12-19 に 0 件）。
- 主 repo は GitHub `unagents/bantou`。Gitea は読み取り専用の mirror で、push しない。

## 1. 流す Mac を決める（preflight）

release は、次が揃った Mac で流す: bun・node・npm・cargo・jq・gh（認証済み）、updater の鍵 `~/.tauri/bantou-updater.key`、署名の証明書（keychain）。揃っているかは script が 1 回で見る。

```
packages/desktop/scripts/release-preflight.sh 0.1.115
```

- 読むだけで、repo・remote は変えない。署名の試しは一時 file にだけ行い、消す。
- 末尾が `preflight ok` なら次へ進む。`preflight NG` なら、`NG` の行を直すか、揃った Mac で流す。**NG のまま先へ進まない。**
- 証明書の NG（`keychain に '...' が無い`）は、その Mac では直さない。証明書の作り方と置き場所は `docs/ops/desktop-signing.md` の 4・5 節。updater の鍵と証明書の秘密鍵は、持っている Mac の外へ copy しない。
- 署名の identity の名前は、`~/.config/bantou/signing-identity`（1 行）> 環境の `APPLE_SIGNING_IDENTITY` > `tauri.conf.json` の `signingIdentity`（今は `bantou code signing`）の順で決まる。
- **ad-hoc（`APPLE_SIGNING_IDENTITY=-`）では公開しない**（更新のたびにローカルネットワークの許可が外れる。`docs/ops/desktop-signing.md`）。ad-hoc は下の dry-run の試しにだけ使う。
- ssh 越しでは keychain が開かず署名が失敗する事が在る（`desktop-signing.md` の 4 節の注意。未確認）。画面の Terminal で流すのが確実。
- 確かめた例: `MacBook-Pro2023`（koube）は鍵・道具・gh は ok で、証明書 `bantou code signing` が keychain に無く NG（2026-12-19）。0.1.112・0.1.113 をどの Mac で出したかは、repo に記録が無い。

## 2. 出す中身を決める

- 出すのは `origin/develop` の先頭。出したい変更が develop に入っている事を `git log origin/main..origin/develop` で見る。
- `packages/protocol/messenger/` を変えた時: protocol の `version` を上げ、`versions.json` を足す。server の公開が先、desktop が後（`packages/desktop/CLAUDE.md` の Release の 0）。
- `packages/server/` を変えた時: develop で `packages/server/package.json` の版を上げておく。`release.sh` は、その版が npm に無ければ server の test と `npm publish` を先に行う（npm の login が要る。preflight が見る）。

## 3. 公開の前の test

`release.sh` が clone の中で流すのは `build:sidecar`、`cargo test`、（`--skip-e2e` 無しなら）e2e の全件だけ。center・ui の test と typecheck は流さないので、develop の同じ commit で先に通しておく。

- center: `packages/center` で `npm test`（node の組）と `bun run test:bun`（bun の組）、`npm run typecheck`。流し方の期限つきの形は `packages/desktop/CLAUDE.md`。
  - 前提: clone の直後は `bun install` → `(cd packages/protocol && npm run build)` → `bun install` を先に行う（行わないと `@agent-hand/bantou-protocol` を解決できず落ちる）。bun の組は bun 1.4.2 で通る事を確かめた（mac200、29 pass）。bun 1.3.13 では `node:sqlite` が無い等で bun の組が落ちるが、JAI の修正とは関係しない。
- desktop: `bun run typecheck`。
- e2e: review で通った物と同じ中身なら流さない（`--skip-e2e`）。中身が違う時は、関係する spec か全件を先に流す（標準は remote の Linux host。`packages/desktop/CLAUDE.md` の E2E）。
- bun の版: center の bun の組は bun 1.3.13 では落ち、1.4.4 で通った。`build:sidecar` は 1.4.4 で通り、1.3.13 でも dry-run の build は通った（どちらも 2026-12-19）。repo に bun の版の指定は無い。

## 4. dry-run（公開しない通し）

```
packages/desktop/scripts/release.sh --dry-run --skip-e2e 0.1.115
```

- `/tmp/bantou-rel-0.1.115` に develop を新しく clone し、版上げ（8 file）→ 署名 build → dmg に `bantou-center.app` を足す → `latest.json` → push と tap の権限の確かめ、までを行う。push・release・cask の更新はしない。終わると clone を消す。
- 末尾が `dry-run ok: ... nothing was pushed or published` なら通っている。
- 証明書の無い Mac で流れだけ見る時は、先頭に `APPLE_SIGNING_IDENTITY=-` を付ける（ad-hoc。公開には使わない）。この形は `MacBook-Pro2023` で 0.1.113 に対して通った（約 4 分、cargo test 170 passed）。
- clone は `https://github.com/unagents/bantou.git` から取る。git の認証が gh に任せてあれば（`gh auth setup-git`）そのまま通る。
- `/tmp/bantou-rel-<版>` か `-out` が残っていると止まる（前の実行の残り）。中を見てから消す。

## 5. 公開

```
packages/desktop/scripts/release.sh --skip-e2e --no-swap 0.1.115 2>&1 | tee /tmp/bantou-release-0.1.115.log
```

- 時間が掛かるので background で流し、log を見る。e2e を clone の中で流すなら `--skip-e2e` を外す。
- 順: clone → build:sidecar・cargo test → 版上げの commit `bantou X.Y.Z` → 署名 build → （server が npm に無ければ publish）→ develop を push・main を同じ commit へ早送り → GitHub release（dmg・`bantou.app.tar.gz`・`.sig`・`latest.json`）→ cask（tap の更新と commit `bantou X.Y.Z cask`、push）→ clone を消す。
- `--no-swap` は、公開と後始末までで終わる。付けないと、末尾で app の入れ替え（`sudo -n` と user `koube`、`brew upgrade --cask`）まで行う。app の中の session から流す時は、自分を止める事になるので必ず `--no-swap` を付ける。
- commit の名義は script が clone の中で `claude.cli <claude.cli@local.host>` にする。commit の末尾に足す行は `~/.config/bantou/release-trailer`（在れば）。
- 証明書つきの署名にした時、script は build の後で app の DR を見て、`cdhash`（ad-hoc）のままなら止まる。

## 6. 公開の後の確かめ

```
gh release view v0.1.115 -R unagents/bantou --json assets,targetCommitish --jq '{target:.targetCommitish,assets:[.assets[].name]}'
curl -fsSL https://github.com/unagents/bantou/releases/latest/download/latest.json | jq -c '{version,pub_date}'
gh api 'repos/unagents/homebrew-tap/contents/Casks/bantou.rb?ref=main' --jq .content | base64 -d | grep -E '^ *(version|sha256) '
git ls-remote origin refs/heads/develop refs/heads/main refs/tags/v0.1.115
```

- 資産が 4 つ（dmg・`bantou.app.tar.gz`・`.sig`・`latest.json`）、`latest.json` と tap の版が出した版、main と tag が版上げの commit、develop がその 1 つ先（cask の commit）である事。

## 7. app の入れ替え

- `--no-swap` で出した時は、利用者が app の「アップデートを確認」、または `/opt/homebrew/bin/brew update` → `/opt/homebrew/bin/brew upgrade --cask bantou`（tap `unagents/tap`。`/usr/local/bin/brew` は使わない）。
- 入った版は `/Applications/bantou.app/Contents/Info.plist` の `CFBundleShortVersionString`。

## 8. 途中で止まった時

- **push の前に止まった**: script が clone と成果物を消す。原因を直して、同じ版で流し直せる。remote は変わっていない。
- **push の後に止まった**: clone は `/tmp/bantou-rel-<版>`、成果物は `-out` に残る。同じ版で流し直さない（develop は既にその版）。log の最後の `== ` の段から、残りを手で行う（`gh release create`、`publish-cask.sh <版> <dmg の sha256>`、`Casks/bantou.rb` の commit と push）。
- `publish-cask.sh` は、tap の file が版と sha256 以外で違うと止まる。`Casks/bantou.rb` の行を足し引きした時だけ `--force` で手で流し、出た差分を見る。
- 公開した版は取り消さない。直しは次の版で出す。

## 9. 確かめていない事（2026-12-19）

- `release.sh` の `--no-swap` の分岐と、証明書つきの署名の段は、dry-run では通らないので、この整備の中では流していない（`bash -n` と dry-run の通しまで）。
- 0.1.112・0.1.113 を出した Mac と、その署名が証明書つきか。
- 自己署名の証明書で、ローカルネットワークの許可が更新をまたいで保たれるか（`desktop-signing.md` の 3 節）。

## 関係する file

- `packages/desktop/scripts/release-preflight.sh`: 流す Mac の条件を見る。
- `packages/desktop/scripts/release.sh`: release の本体。
- `packages/desktop/scripts/bundle-center-app.sh`・`make-latest-json.sh`・`publish-cask.sh`: `release.sh` が呼ぶ。
- `docs/ops/desktop-signing.md`: 署名の証明書。
- `packages/desktop/CLAUDE.md`: E2E、review、release の決まり。
- `docs/ops/jai-agent-cleanup.md`: JAI の保存済みの `agent`・`project` の見直しと cleanup（release の条件ではない）。
