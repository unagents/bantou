# Center を OS ごとに公開する（#276）

同じ版・同じ commit の成果物を、Linux と Mac のどちらからでも、もう片方を待たずに出す手順。設計は `docs/design/center-release-split.md`。GitHub Actions は使わない。

**正式な公開では未使用。** 隔離した試験と、公開済みの `v0.1.131` に対する書き込みなしの照合だけを済ませた。

## 前提

- 版上げ済みの commit が GitHub に在る。両 OS ともその commit から build する。
- node 22.18 以上（`.ts` を直接読む）、認証済みの `gh`。npm へ出す時は npm の login。
- 流す clone は、出す commit を checkout した物。依存の install は要らない。

```bash
V=0.1.132
SHA=<版上げの commit。40 桁>
```

## package.json の入口

| package | script | する事 | 出力 |
|---|---|---|---|
| `packages/center` | `build:linux:x64` | Linux x64 の build | `dist-bin/linux-x64/` |
| `packages/center` | `build:linux:arm64` | Linux arm64 の build | `dist-bin/linux-arm64/` |
| `packages/center` | `build:mac:arm64` | Mac の app に入れる center の build（203 の sidecar の段と同じ）。作った commit と hash も記録する | `packages/desktop/src-tauri/binaries/` |
| `packages/center` | `merge:linux` | Linux の 2 件の照合と manifest の合成。build はしない | `--outdir` |
| `packages/center` | `sign:manifest` | Linux の manifest の署名 | `manifest.json.sig` |
| `packages/desktop` | `build:mac:arm64` | Desktop の未署名の実行 file の build。center は作り直さず、上の出力を使う | `src-tauri/target/aarch64-apple-darwin/release/` |
| `packages/desktop` | `sign:mac:app` | app の code signing | 下の契約 |
| `packages/desktop` | `sign:mac:updater` | 更新用の tar.gz の署名 | 下の契約 |
| `packages/desktop` | `sign:mac:dmg` | dmg の code signing。今の公開物の dmg は未署名なので、手順では使わない | 下の契約 |

Mac は `packages/center` の `build:mac:arm64` → `packages/desktop` の `build:mac:arm64` の順に流す。逆の順、前の commit の sidecar、書き換わった sidecar では、desktop の入口が build の前に止まる。203 に在る `build.sh`（0.1.131 で使用）はこの入口を使わず、sidecar を同じ path へ 2 回作る。

`bantou-center.app` の実行 file は、203 では `packages/center-app` で `bun run tauri build --target aarch64-apple-darwin --no-bundle` を流して作る。`build:bin` は開発用で、版と公開鍵が入らないので配らない。

### 署名の入口の契約（実装は #278）

**`sign:mac:*` の 3 つの呼び先は、#278 が合流するまで無い。** それまでは失敗して終わる。依存は script の隣の `<script>.py.lock` で固定する（#278 が置く）。

| 入口 | 引数 | 成功した時に在る物 |
|---|---|---|
| `sign:manifest` | `<出力dir> --pubkey <公開鍵file>`（今と同じ） | `<出力dir>/manifest.json.sig` |
| `sign:mac:updater` | `<bantou.app.tar.gz> --pubkey <公開鍵file>` | 隣の `bantou.app.tar.gz.sig` |
| `sign:mac:app` | `<未署名の .app> --out <まだ無い .app の path>` | 署名済みの `.app`。入力は変えない |
| `sign:mac:dmg` | `<未署名の .dmg> --out <まだ無い .dmg の path>` | 署名済みの `.dmg`。入力は変えない |

- する事は、入力の照合・署名・署名の検証だけ。製品の試験は流さない。
- 終了コード 0 は、署名の検証まで通った時だけ。それ以外は 0 以外で終わり、新しい出力を残さない。
- 鍵と password は環境変数か file の path で受け、引数の値・log・出力に出さない。
- 更新の署名は既存の公開鍵で検証できる物にする。`publish-center-assets.mjs` が公開の前に同じ公開鍵でもう一度検証する。

## Linux

1. build・合成・署名・検証: `docs/ops/update-linux-artifacts.md` の 1〜3 章（正規の 203 の経路）。`<出力 dir>` は `merge:linux` の出力。
2. GitHub へ出す。1 行目は検査と予定の表示だけ。

```bash
node scripts/release/publish-center-assets.mjs --os linux --version $V --sha $SHA --dir <出力 dir>
node scripts/release/publish-center-assets.mjs --os linux --version $V --sha $SHA --dir <出力 dir> --execute
```

3. npm へ出す（#273 の合流後）。binary は build し直さない。

```bash
node packages/center/scripts/build-npm.mjs --manifest <出力 dir>/manifest.json --bindir <出力 dir> --outdir <package の dir>
node scripts/release/publish-center-npm.mjs --version $V --sha $SHA --dir <出力 dir> --packages <package の dir>
node scripts/release/publish-center-npm.mjs --version $V --sha $SHA --dir <出力 dir> --packages <package の dir> --execute
```

GitHub の Latest は動かない。Mac の利用者には旧版が見え続ける。

## Mac

1. build と署名: 正規の 203 の経路で 4 件（dmg、`bantou.app.tar.gz`、`.sig`、`latest.json`）を作る。順は「build → app の組み立て → `sign:mac:app` → tar.gz → `sign:mac:updater` → dmg」。app の組み立て・tar.gz・dmg は 203 に在る script で行い、この repo には無い。`latest.json` は `packages/desktop/scripts/make-latest-json.sh`。成果物の検査（JAI の SDK、agent plugin、code signing）は `docs/ops/release.md` の 1.4 節と `desktop-signing.md` に従い、この入口の前に済ませる。
2. 出す。4 件を読み戻した後に、GitHub の Latest をこの版へ動かす。

```bash
node scripts/release/publish-center-assets.mjs --os mac --version $V --sha $SHA --dir <成果物の dir>
node scripts/release/publish-center-assets.mjs --os mac --version $V --sha $SHA --dir <成果物の dir> --execute
```

3. この入口は cask を更新しない。更新する時は、別に `packages/desktop/scripts/publish-cask.sh` を流す。

`release.sh` は、develop の版上げから Mac の公開までを通しで行う時の入口。その版の release か tag が既に在る時は使えない。`release.sh` で出した版へ Linux を足す時は、上の Linux の手順を使う。

## 止まった時

| 出力 | する事 |
|---|---|
| `別の commit を指す` | 成果物の build 元が違う。tag の commit から build し直す。tag は動かさない |
| `上書きしない` | 同じ版で build し直した物を渡している。最初に載せた成果物を使う。無ければ次の版で出す |
| `state` が `uploaded` でない asset が在る | upload の残骸。中を確かめ、担当の判断で消してから流し直す |
| `draft のまま残っている` | release の作成の途中で落ちた残り。中を確かめ、担当の判断で消してから流し直す |
| `release upload が失敗した`、`npm publish ... が失敗した` | 原因を直し、同じ成果物で同じ command を流す。済んだ分は飛ばす |
| `Latest（...）の方が新しい` | 新しい Mac 版が既に出ている。古い版の Mac は出さない |

## 画面からの Linux の更新の制限

0.1.131 までの版は GitHub の Latest を読む。Linux を先に出した間は新版が見つからず、Mac を先に出した間は「manifest.json が無い」で断る。どちらも動いている center は変わらず、両 OS が揃えば使える。次の版からは release の一覧で Linux の最新版を選ぶので、Mac を待たない。

## 未確認

- `--execute` での本物の GitHub・npm への書き込み。隔離した試験の gh は偽物で、`--latest=false` の効き方は gh の説明と `v0.1.128` の実例による。
- 203 の node と gh の版で、この script が動く事。
- 公開 npm が約 105 MB の package を受ける事。

## 試験

```bash
cd packages/center && node --import tsx --test test/release-by-os.test.ts
```

外へは通信しない。127.0.0.1 に npm の registry を立てるので、port を開けない sandbox の中では npm の 1 件が落ちる。`BANTOU_BUILD_NPM` で別の場所の `build-npm.mjs` を指せる。
