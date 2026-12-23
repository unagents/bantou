# vendor/kuroco-contract

@kuroco/contract 0.1.0-rc.2 の配布 tgz から、`package/` 下の `dist/src`・`package.json`・`README.md` だけを同梱したもの。`fixtures` は入れていない。runtime は vendor していない。

## 出所

- SOURCE commit: `5dbabc332b1960c4e5ae897b8556e39707cb9b7f`（`.worktrees/_kuroco-rc2/SOURCE`）
- tgz: `kuroco-contract-0.1.0-rc.2.tgz`
- sha256: `66a8af4d7d5fd834cbabe5726ddb76eabd366996d33a012529b7560d53044847`

## 照合

```sh
cd .worktrees/_kuroco-rc2
shasum -a 256 -c SHA256SUMS
```

結果（2026-12-23）:

```
kuroco-contract-0.1.0-rc.2.tgz: OK
kuroco-runtime-0.1.0-rc.2.tgz: OK
```

`shasum -a 256 kuroco-contract-0.1.0-rc.2.tgz` の出力は上の sha256 と一致した後に展開した。

## 展開

```sh
tar -xzf kuroco-contract-0.1.0-rc.2.tgz
# package/dist 、package/package.json 、package/README.md だけをこのディレクトリへコピー
```
