# ADR 0001: リリースの署名を uv で実行する script に統一する

- 日付: 2027-01-01
- 状態: 提案（#278 の review 待ち）

## 背景

リリースの署名には、更新用の成果物の署名（minisign 形式）と、Mac のコード署名の 2 種類が在る。前者は Tauri CLI、後者は 203 に置いた rcodesign の binary に頼り、署名する host に道具を先に入れておく必要が在った。

## 決定

- 署名は `uv run --locked --script scripts/release/<script>.py` で実行する。host に要るのは uv だけにする。
- 更新用の成果物: `sign-updater.py`。`py-minisign` 0.21.1 を使う。
- Mac の app と dmg: `sign-mac-app.py` と `sign-mac-dmg.py`。`apple-platform-py` 0.1.0 を使う。
- 依存は script の隣の `<script>.py.lock` に、間接の依存まで hash つきで固定する。
- 鍵、証明書、公開鍵、署名の形式、検証の契約は変えない。
- script がする事は、入力の照合、署名、署名の検証だけ。製品の試験は流さない。

## 採用した library

| | py-minisign 0.21.1 | apple-platform-py 0.1.0 |
|---|---|---|
| 配布元 | https://github.com/x13a/py-minisign | https://github.com/kyleavery/apple-platform-py |
| license | ISC | Apache-2.0。内包の apple-codesign は MPL-2.0 |
| 依存 | cryptography 51.0.1、cffi 2.1.1、pycparser 3.12、typing-extensions 4.16.0 | なし |
| 中身 | Python だけ。wheel と sdist の Python は同じ | apple-codesign 0.29.0 の native library。上流は commit `2312b1e5` |

- 203 の現行の手順は、同じ apple-codesign 0.29.0 の rcodesign を使う。
- sdist に入っている apple-codesign の source は、上流の commit `2312b1e5` と `.gitignore` 以外で差が無い。
- 203 で使うのは manylinux_2_28 x86_64 の wheel。

## 比べた案

| 案 | 採らない理由 |
|---|---|
| 今のまま（Tauri CLI と rcodesign） | host に道具を先に入れる必要が残る |
| `cryptography` で minisign の形式を自作する | 鍵の復号と形式の処理を自前で保守する事になる |
| Mac の `codesign` を uv から呼ぶ | Mac と Keychain が要り、203（Linux）で署名できない |

## 互換の確認（合成鍵）

- minisign: 鍵 2 種（空の password と空でない password）、対象 2 種、鍵の渡し方 2 種、署名の道具 2 種（Tauri CLI 2.11.4 と `sign-updater.py`）の 16 通りを、`minisign-verify` 0.2.5（tauri-plugin-updater 2.10.1 と同じ呼び方）と Center の Node verifier で検証し、すべて通った。
- Mac の app: 公開済み v0.1.131 の `bantou.app` を合成証明書で署名し直した。identifier、flags、entitlements、digest、runtime version、封の数、designated requirement の形は公開物と同じ。違いは証明書、署名の size、署名時刻だけ。macOS の `codesign --verify --deep --strict` に通った。
- Mac の dmg: 公開済み v0.1.131 の dmg の複製に署名し、`codesign --verify --strict` に通った。v0.1.131 の dmg 自体は未署名。
- 否定: 改竄、違う鍵、違う password、壊れた鍵、用途の違う証明書、ad-hoc、届かない TSA、lock の hash の改竄を拒む。

## 残る危険

- apple-platform-py の wheel の native library が、公開された source から build された物である事は確かめられない。hash の固定が保証するのは、毎回同じ物を使う事だけ。
- どちらの library も利用の実績が少ない。版を上げる時は、上の互換の確認をやり直す。
- 初回の実行は PyPI への接続が要る。合う版の Python が無ければ、uv がそれも取得する。
- 203 での実行と、正式な鍵での署名は確かめていない。

## 戻し方

この変更を revert する。鍵と署名の形式は同じなので、Tauri CLI と rcodesign の手順にそのまま戻せる。
