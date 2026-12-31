# #278 リリースの署名を uv で実行する: 互換と来歴の証拠

- 日付: 2027-01-01。Mac（arm64、macOS 15.7.3）で実行。
- 鍵と証明書は、毎回作って捨てる合成の物。正式な鍵、Keychain、203 は使っていない。
- 判断は `docs/adr/0001-release-signing-with-uv.md`。

## 取り直し方

```bash
gh release download v0.1.131 --repo unagents/bantou -D <dir> -p bantou.app.tar.gz -p '*.dmg'
docs/history/20270101-0500-uv-signing/evidence.sh <dir>
uv run --locked --script scripts/release/test_mac_codesign.py
(cd packages/center && node --import tsx --test test/update-signing.test.ts)
```

## 結果

- `evidence.sh`: 終了コード 0。出力は下の通り。
- `test_mac_codesign.py`: 12 件 pass。
- `update-signing.test.ts`: 19 件 pass、skip 0。

```text
## 道具
uv 0.9.18 (0cee76417 2025-12-16)
tauri-cli 2.11.4
15.7.3
## minisign の相互互換（署名した道具 × Rust の verifier × Node の verifier）
password=empty file=manifest.json key=path tool=uv rust=OK node=OK
password=empty file=manifest.json key=path tool=tauri rust=OK node=OK
password=empty file=manifest.json key=inline tool=uv rust=OK node=OK
password=empty file=manifest.json key=inline tool=tauri rust=OK node=OK
password=empty file=bantou.app.tar.gz key=path tool=uv rust=OK node=OK
password=empty file=bantou.app.tar.gz key=path tool=tauri rust=OK node=OK
password=empty file=bantou.app.tar.gz key=inline tool=uv rust=OK node=OK
password=empty file=bantou.app.tar.gz key=inline tool=tauri rust=OK node=OK
password=nonempty file=manifest.json key=path tool=uv rust=OK node=OK
password=nonempty file=manifest.json key=path tool=tauri rust=OK node=OK
password=nonempty file=manifest.json key=inline tool=uv rust=OK node=OK
password=nonempty file=manifest.json key=inline tool=tauri rust=OK node=OK
password=nonempty file=bantou.app.tar.gz key=path tool=uv rust=OK node=OK
password=nonempty file=bantou.app.tar.gz key=path tool=tauri rust=OK node=OK
password=nonempty file=bantou.app.tar.gz key=inline tool=uv rust=OK node=OK
password=nonempty file=bantou.app.tar.gz key=inline tool=tauri rust=OK node=OK
## lock の hash を変えると止まる
  ╰─▶ Hash mismatch for `py-minisign==0.21.1`
## PyPI の attestation
OK: apple_platform_py-0.1.0-py3-none-manylinux_2_28_x86_64.whl
OK: apple_platform_py-0.1.0-py3-none-macosx_11_0_arm64.whl
OK: py_minisign-0.21.1-py3-none-any.whl
Verification failed: provenance was signed by repository "kyleavery/apple-platform-py", expected "example/other"
（違う repo は拒む）
## 公開済みの app と dmg を合成証明書で署名し直す
署名: out/bantou.app（検証済み。証明書の SHA-256 809d4cb6eb916c94055d1b26e99a80350995b0d5ba37012afa502961cf56205a）
codesign --verify --deep --strict: bantou.app OK
公開物との差:
15,17c15,17
< Signature size=6453
< Authority=bantou code signing (203)
< Timestamp=Jan 1, 2027 at 2:52:12
---
> Signature size=6414
> Authority=synthetic
> Timestamp=Jan 1, 2027 at 5:30:14
22c22
< designated => identifier "jp.grrow.bantou" and certificate root = H"82cbfdec9bc9e616f0319c85961139636aa1afe6"
---
> designated => identifier "jp.grrow.bantou" and certificate root = H"27c6ef995f5055d54dfcde8ddd3e4890c3d888fe"
41,43c41,43
< Signature size=6453
< Authority=bantou code signing (203)
< Timestamp=Jan 1, 2027 at 2:52:11
---
> Signature size=6413
> Authority=synthetic
> Timestamp=Jan 1, 2027 at 5:30:14
48c48
< designated => identifier "bantou-center" and certificate root = H"82cbfdec9bc9e616f0319c85961139636aa1afe6"
---
> designated => identifier "bantou-center" and certificate root = H"27c6ef995f5055d54dfcde8ddd3e4890c3d888fe"
署名: out/bantou-center.app（検証済み。証明書の SHA-256 809d4cb6eb916c94055d1b26e99a80350995b0d5ba37012afa502961cf56205a）
codesign --verify --deep --strict: bantou-center.app OK
公開物との差:
15,17c15,17
< Signature size=6453
< Authority=bantou code signing (203)
< Timestamp=Jan 1, 2027 at 2:52:13
---
> Signature size=6414
> Authority=synthetic
> Timestamp=Jan 1, 2027 at 5:30:15
22c22
< designated => identifier "bantou-center" and certificate root = H"82cbfdec9bc9e616f0319c85961139636aa1afe6"
---
> designated => identifier "bantou-center" and certificate root = H"27c6ef995f5055d54dfcde8ddd3e4890c3d888fe"
41,43c41,43
< Signature size=6453
< Authority=bantou code signing (203)
< Timestamp=Jan 1, 2027 at 2:52:14
---
> Signature size=6413
> Authority=synthetic
> Timestamp=Jan 1, 2027 at 5:30:16
48c48
< designated => identifier "jp.grrow.bantou-center" and certificate root = H"82cbfdec9bc9e616f0319c85961139636aa1afe6"
---
> designated => identifier "jp.grrow.bantou-center" and certificate root = H"27c6ef995f5055d54dfcde8ddd3e4890c3d888fe"
67,69c67,69
< Signature size=6452
< Authority=bantou code signing (203)
< Timestamp=Jan 1, 2027 at 2:52:14
---
> Signature size=6413
> Authority=synthetic
> Timestamp=Jan 1, 2027 at 5:30:16
74c74
< designated => identifier "bantou-pty-wrapper" and certificate root = H"82cbfdec9bc9e616f0319c85961139636aa1afe6"
---
> designated => identifier "bantou-pty-wrapper" and certificate root = H"27c6ef995f5055d54dfcde8ddd3e4890c3d888fe"
署名: out/bantou_0.1.131_aarch64.dmg（検証済み。証明書の SHA-256 809d4cb6eb916c94055d1b26e99a80350995b0d5ba37012afa502961cf56205a）
codesign --verify --strict: dmg OK
```

## 確かめていない事

- 203（Linux x86_64）での実行。ここで動かしたのは macOS arm64 の wheel だけ。
- 正式な鍵と証明書での署名、署名した app の起動と更新。
- 自分で build した wheel（ADR の案 B）。
