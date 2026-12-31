# Linux 向け Center の更新用成果物を作る・署名する・確かめる（#202）

契約: `docs/ops/update-contract.md`（2 章、7.1、7.2、7.3、7.6）。この文書は手順だけを書く。

**実物で未確認の事は「未確認」の節に書いてある。** 正式な鍵での署名はこの手順の対象外（契約 7.1。正式な鍵が配備されていない場合、正式な配布は別扱い）。

## 流れ

1. build（秘密を扱わない）: arch ごとに build し、照合して binary 2 件、`SHA256SUMS`、`manifest.json` にまとめる。
2. 署名（build とは別の工程）: `manifest.json` から `manifest.json.sig` を作る。
3. 検証（公開鍵だけ）: `manifest.json` と `manifest.json.sig` を確かめる。
4. 正式 release へ載せる（`docs/ops/release-by-os.md`。Mac の公開を待たない）。

## 1. build

`packages/center` で実行する。

```sh
npm run build:linux:x64      # dist-bin/linux-x64
npm run build:linux:arm64    # dist-bin/linux-arm64
npm run merge:linux -- --sha <build した commit> --x64 dist-bin/linux-x64 --arm64 dist-bin/linux-arm64 --outdir <出力dir>
```

- 一括の入口は無い（#276）。2 つは別の host で build してよいが、commit と bun の版は揃える。
- `merge:linux` は build をしない。版・commit・server の版・bun の版・hash・埋め込んだ公開鍵を照合し、合わない時と `<出力dir>` が既に在る時は断る。以降の章の `<出力dir>` はこの dir を指す。
- 先に `packages/protocol` を build する（script の中で `npm run build` を呼ぶ）。
- 各 build の出力（`manifest.json` と `SHA256SUMS` は、その arch の 1 件だけ）:
  - `bantou-center-<app の版>-linux-<arch>`（bun target は `bun-linux-<arch>`）
  - `SHA256SUMS`（`sha256sum -c SHA256SUMS` で読める形）
  - `manifest.json`
- app の版は `packages/desktop/package.json` の版。`X.Y.Z` の形でなければ、成果物を作らずに止まる（契約 7.2）。
- `manifest.json` の項目: `version`、`commit`、`files[]`（`os`、`arch`、`filename`、`sha256`、`size`）。型は `packages/center/src/update-manifest.ts`。
  - 契約外の項目（`serverVersion`、`bunVersion`、`dirty`、`files[].bunTarget`）も書く。`parseUpdateManifest` はこれらを捨てる。
- `dirty` が `true` の manifest は、commit していない変更がある tree から作ったもの。

## 2. 署名

`packages/center` で実行する。

```sh
npm run sign:manifest -- <出力dir> --pubkey <公開鍵file>
# 直接: node scripts/sign-manifest.mjs <出力dir> --pubkey <公開鍵file>
```

- `scripts/release/sign-updater.py`（uv で実行。`tauri signer sign` と同じ形式）で `manifest.json` の正確な bytes に署名し、同じ dir に `manifest.json.sig` を作る。
- 環境変数:
  - `TAURI_SIGNING_PRIVATE_KEY_PATH` または `TAURI_SIGNING_PRIVATE_KEY`（どちらも無ければ止まる。鍵は作らない）
  - `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`
- PATH に `uv` が要る。tauri CLI は要らない。初回は依存と、合う版が無ければ Python を取得する。
- 鍵と password の値は出力しない。値を command の引数に書かない。
- 古い `manifest.json.sig` は署名の前に消す。
- `--pubkey` は必須。署名の後に公開鍵で検証する。検証に失敗すると署名を消して止まる。
- 署名の前に `manifest.json` を `parseUpdateManifest` で確かめる。契約を満たさない manifest と、`dirty` が `true` の manifest には署名しない。
- 新しい鍵は作らない。既存の秘密鍵の探索と移送はしない（契約 7.1）。

## 3. 検証

`packages/center` で実行する。

```sh
node scripts/verify-updater.mjs <公開鍵file> <出力dir>/manifest.json <出力dir>/manifest.json.sig
```

- 結果を JSON で 1 行出す。`keyid_match`・`file_signature_ok`・`trusted_comment_ok` の 3 つすべてが `true` の時だけ終了コード 0。
- 検証の本体は `packages/center/src/update-signature.ts`（`verifyUpdaterSignature`、`inspectUpdaterSignature`）。file も process も触らない関数で、更新の読み手（#204）と共有する。
- `verify-updater.mjs` は `.ts` を直接 import する。
- binary は `SHA256SUMS` で確かめる。

```sh
cd <出力dir> && sha256sum -c SHA256SUMS
```

- 読み手の検証の順序は契約 7.1: (1) manifest の署名、(2) manifest の項目、(3) artifact。

## 4. 正式 release へ載せる

**入口は `docs/ops/release-by-os.md` の `publish-center-assets.mjs --os linux`（#276）。** release が無ければ作り、在れば足す。下の条件・照合・読み戻しは script が行う。この章の command は、既に在る release へ手で足す時の記録（#202）。GitHub Actions は使わない。

載せる asset（5 件。名前は変えない）:

- `bantou-center-<app の版>-linux-x64`
- `bantou-center-<app の版>-linux-arm64`
- `SHA256SUMS`
- `manifest.json`
- `manifest.json.sig`

条件:

- 5 件は、`merge:linux` の 1 つの出力 dir から取る。arch ごとの build の `manifest.json` と `SHA256SUMS` は 1 件だけなので、そのまま載せない。
- 載せる前に、その出力 dir で 3 章の検証（`verify-updater.mjs` と `sha256sum -c SHA256SUMS`）を通す。
- 載せた後に build も署名もやり直さない。やり直したら、5 件すべてを同じ出力から載せ直す。

```sh
# 1. 同名の asset が既に無い事を確かめる
gh release view <tag> --json assets --jq '.assets[].name'

# 2. 載せる（<出力dir> は --arch all の 1 回の出力）
gh release upload <tag> \
  <出力dir>/bantou-center-<app の版>-linux-x64 \
  <出力dir>/bantou-center-<app の版>-linux-arm64 \
  <出力dir>/SHA256SUMS <出力dir>/manifest.json <出力dir>/manifest.json.sig

# 3. 読み戻す（<空のdir> は新しく作った空の dir）
gh release download <tag> -D <空のdir> \
  -p 'bantou-center-*-linux-*' -p SHA256SUMS -p manifest.json -p manifest.json.sig

# 4. 読み戻したものを確かめる
cmp <出力dir>/manifest.json <空のdir>/manifest.json
cmp <出力dir>/manifest.json.sig <空のdir>/manifest.json.sig
(cd <空のdir> && sha256sum -c SHA256SUMS)
node scripts/verify-updater.mjs <公開鍵file> <空のdir>/manifest.json <空のdir>/manifest.json.sig
```

- 1 で同名の asset が在れば、載せずに止まる。`--clobber` は使わない（既存の asset を先に消すので、upload に失敗すると元の asset が失われる）。
- 4 の 4 つすべてが終了コード 0 の時だけ、載せた asset を正しいものとして扱う。
- 最後の `node` は `packages/center` で実行する。

## テスト用の fixture

- `packages/center/test/fixtures/update-signing/`: `manifest.json`、`manifest.json.sig`、`updater-fixture.key.pub`。
- 非本番の検証用鍵で署名したもの。秘密鍵と password は repo に置かない。
- test: `packages/center/test/update-signing.test.ts`。

## 未確認

- `build-linux.ts` による Linux の実 build（この文書を書いた時点で未実行）。
- 正式な鍵での署名。
- baseline 対応（契約 7.3、6 章）。
- 4 章の手順（release への upload と読み戻し）。この文書を書いた時点で未実行。
