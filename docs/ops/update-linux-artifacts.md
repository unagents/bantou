# Linux 向け Center の更新用成果物を作る・署名する・確かめる（#202）

契約: `docs/ops/update-contract.md`（2 章、7.1、7.2、7.3、7.6）。この文書は手順だけを書く。

**実物で未確認の事は「未確認」の節に書いてある。** 正式な鍵での署名はこの手順の対象外（契約 7.1。正式な鍵が配備されていない場合、正式な配布は別扱い）。

## 流れ

1. build（秘密を扱わない）: binary、`SHA256SUMS`、`manifest.json` を作る。
2. 署名（build とは別の工程）: `manifest.json` から `manifest.json.sig` を作る。
3. 検証（公開鍵だけ）: `manifest.json` と `manifest.json.sig` を確かめる。

## 1. build

`packages/center` で実行する。

```sh
npm run build:linux
# 直接: bun scripts/build-linux.ts [--arch x64|arm64|all] [--outdir <dir>]
```

- `--arch` の既定は `all`（x64 と arm64）。`--outdir` の既定は `packages/center/dist-bin/linux`。
- 先に `packages/protocol` を build する（script の中で `npm run build` を呼ぶ）。
- 出力:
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

- 既存の Tauri signer（`tauri signer sign`）で `manifest.json` の正確な bytes に署名し、同じ dir に `manifest.json.sig` を作る。
- 環境変数:
  - `TAURI_SIGNING_PRIVATE_KEY_PATH` または `TAURI_SIGNING_PRIVATE_KEY`（どちらも無ければ止まる。鍵は作らない）
  - `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`
  - `TAURI_BIN`（tauri CLI。既定 `tauri`）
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

## テスト用の fixture

- `packages/center/test/fixtures/update-signing/`: `manifest.json`、`manifest.json.sig`、`updater-fixture.key.pub`。
- 非本番の検証用鍵で署名したもの。秘密鍵と password は repo に置かない。
- test: `packages/center/test/update-signing.test.ts`。

## 未確認

- `build-linux.ts` による Linux の実 build（この文書を書いた時点で未実行）。
- 正式な鍵での署名。
- baseline 対応（契約 7.3、6 章）。
