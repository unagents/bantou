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

## Linux

1. build と署名: `docs/ops/update-linux-artifacts.md` の 1〜3 章（正規の 203 の経路）。x64 と arm64 は 1 回の `--arch all` で作る。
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

1. build と署名: 正規の 203 の経路で 4 件（dmg、`bantou.app.tar.gz`、`.sig`、`latest.json`）を作る。`latest.json` は `packages/desktop/scripts/make-latest-json.sh`。成果物の検査（JAI の SDK、agent plugin、code signing）は `docs/ops/release.md` の 1.4 節と `desktop-signing.md` に従い、この入口の前に済ませる。
2. 出す。4 件を読み戻した後に、GitHub の Latest をこの版へ動かす。

```bash
node scripts/release/publish-center-assets.mjs --os mac --version $V --sha $SHA --dir <成果物の dir>
node scripts/release/publish-center-assets.mjs --os mac --version $V --sha $SHA --dir <成果物の dir> --execute
```

3. cask を更新する時は、別に `packages/desktop/scripts/publish-cask.sh` を流す。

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

画面からの更新は GitHub の Latest を読む。Linux を先に出した間は新版が見つからず、Mac を先に出した間は「manifest.json が無い」で断る。どちらも動いている center は変わらず、両 OS が揃えば使える。

## 試験

```bash
cd packages/center && node --import tsx --test test/release-by-os.test.ts
```

外へは通信しない。127.0.0.1 に npm の registry を立てるので、port を開けない sandbox の中では npm の 1 件が落ちる。`BANTOU_BUILD_NPM` で別の場所の `build-npm.mjs` を指せる。
