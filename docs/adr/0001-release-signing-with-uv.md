# ADR 0001: リリースの署名を uv で実行する script に統一する

- 日付: 2027-01-01
- 状態: 提案（#278 の review 待ち）。**正式な鍵での署名は、まだ承認されていない**

## 背景

リリースの署名には、更新用の成果物の署名（minisign 形式）と、Mac のコード署名の 2 種類が在る。前者は Tauri CLI、後者は 203 に置いた rcodesign の binary に頼り、署名する host に道具を先に入れておく必要が在った。

## 決定

- 署名は `uv run --locked --script scripts/release/<script>.py` で実行する。host に要るのは uv だけにする。
- 更新用の成果物: `sign-updater.py`。`py-minisign` 0.21.1 を使う。
- Mac の app と dmg: `sign-mac-app.py` と `sign-mac-dmg.py`。`apple-platform-py` 0.1.0 を使う。
- 依存は script の隣の `<script>.py.lock` に、間接の依存まで hash つきで固定する。
- 鍵、証明書、公開鍵、署名の形式、検証の契約は変えない。
- コード署名の検証は、署名した library だけに頼らない。`cms_verify.py` が `asn1crypto` 1.5.1（MIT）と `cryptography` 51.0.1 で CMS と timestamp を検証する。
- 正式な入口は常に Apple の TSA を使い、timestamp を省く引数を持たない。
- script がする事は、入力の照合、署名、署名の検証だけ。製品の試験は流さない。

## 採用した library

| | py-minisign 0.21.1 | apple-platform-py 0.1.0 |
|---|---|---|
| 配布元 | https://github.com/x13a/py-minisign | https://github.com/kyleavery/apple-platform-py |
| license | ISC | Apache-2.0。内包の apple-codesign は MPL-2.0 |
| 依存 | cryptography 51.0.1、cffi 2.1.1、pycparser 3.12、typing-extensions 4.16.0 | なし |
| 中身 | Python だけ。wheel と sdist の Python は同じ | apple-codesign 0.29.0 の native library。上流は commit `2312b1e5` |

- 検証に使う `asn1crypto` 1.5.1 は、https://github.com/wbond/asn1crypto の MIT の library。Python だけで、依存は無い。wheel の中身は sdist と tag `1.5.1` の source に一致する。PyPI の attestation は無い（2022 年の公開）。秘密鍵は渡さない。
- 203 の現行の手順は、同じ apple-codesign 0.29.0 の rcodesign を使う。
- sdist に入っている apple-codesign の source は、上流の commit `2312b1e5` と `.gitignore` 以外で差が無い。
- 203 で使うのは manylinux_2_28 x86_64 の wheel。

## 配布物の来歴（2027-01-01 に確認）

`pypi-attestations` 0.0.32 の `verify pypi --repository <repo> pypi:<file>` で、次の 2 つの wheel の attestation を検証した。どちらも通り、違う repo を指定すると落ちた。

| 項目 | manylinux_2_28 x86_64 | macOS arm64 |
|---|---|---|
| SHA-256 | `f020b5c7d35935520477eff92a2d008fc2c80ba86505c3aae0f8841cca4ab406` | `7bfcea8d9e8067f0fa4f4a13a4c7436eace6817987464b82ac8e34da0ee95cd9` |
| 公開者 | GitHub の `kyleavery/apple-platform-py`、environment `pypi` | 同じ |
| workflow | `.github/workflows/wheels.yml`、GitHub が用意した runner、run 31552174718 | 同じ |
| ref と commit | `refs/tags/v0.1.0`、`7d1b6759e3c0c2d96296f732e0e7aaffb99a9d06` | 同じ |

- **証明される事**: この hash の file を、この commit の workflow が PyPI に公開した。種類は PyPI の publish attestation（`https://docs.pypi.org/attestations/publish/v1`）。
- **証明されない事**: この file がその source から build された事。SLSA の build provenance は PyPI の attestation に無く、GitHub の attestation の API も 404 だった。
- 状況の証拠: その commit の `wheels.yml` は、同じ run の中で source から wheel を build して公開する。run の build と公開の job は成功している。
- source の照合: その commit の submodule は上流の `2312b1e5`。sdist の中身は、その commit と上流の tree に対して、package の metadata と `.gitignore` などの設定以外で差が無い。
- 弱い所: tag にも、それが指す commit にも、検証できる署名が無い。workflow は外部の action を commit でなく tag や branch で指している。
- `py-minisign` の wheel の attestation も通った（`x13a/py-minisign`、`publish.yml`、`refs/tags/v0.21.1`、`d1c09a41da54726d598caf52c6151bd310bfc6bf`）。中身は Python だけで、source と照合できる。

## rcodesign の検証との差

| 項目 | rcodesign verify（上流 `2312b1e5` の `verify.rs`） | この script |
|---|---|---|
| 全 page の hash と CodeDirectory | 見る | rcodesign と同じ library で見る |
| CMS の署名 | 署名者ごとに見る。署名者が 0 人でも問題にしない | 署名者がちょうど 1 人で、署名と中身の digest が合う事 |
| 署名者の証明書 | 見ない（証明書の chain は TODO） | 渡した証明書と SHA-256 で一致する事 |
| timestamp | 見ない | 1 つ在り、この署名の物で、用途が TSA だけの証明書から Apple Root CA まで繋がる事 |
| dmg | 対象外 | CMS と timestamp は app と同じ。中身は入力と 1 byte ずつ比べる |

## 正式な鍵を読ませる前に決める事

| 案 | 得られる事 | 残る事 |
|---|---|---|
| A: PyPI の wheel をそのまま使う | 公開元と commit まで証明つき | source からの build は公開者の workflow を信じる |
| B: 照合済みの source から自分で隔離 build した wheel に固定する（採用） | build した環境と source を自分で確かめられる | wheel の置き場と、版を上げるたびの build が要る |

B を選んだ（2027-01-01、Sam の判断）。A の wheel に正式な鍵は渡さない。

## 自分で build した wheel

手順は `scripts/release/wheel/build.sh`。鍵の無い使い捨ての linux/amd64 container で、入力を取って hash を照合し、network を切ってから build する。Mac 用は作らない。

| 固定した物 | 値 |
|---|---|
| source（sdist）の SHA-256 | `f6fdcb4a06a4caa89eecc3e296273bb84028dbd37da69dd231bfdf15fad67dd2` |
| `Cargo.lock` の SHA-256 | `5bc00232282822a1254cf52bf25c468b68a4d3e3c8c1bf855b7dcec730f535e9` |
| Rust 1.94.0 の SHA-256 | `e8fa4185f3ef6ae32725ff638b1ecdbff28f5d651dc0b3111e2539350d03b15a` |
| build の Python package | `scripts/release/wheel/build-requirements.txt`（hash つき） |
| base image | `quay.io/pypa/manylinux_2_28_x86_64@sha256:25f75f7332e4b98ba5076ee23a4214d7e4234a558dd926fc547dac0b6f7400be` |
| **出来た wheel の SHA-256** | `2e63d5a04c6b675439703f9f3b526847a0181ad4e5747bf6efa46910e63206a3` |

- PyPI の wheel との差は、native library と、`RECORD`・`WHEEL` だけ。Python の file は同じ。
- sdist には git の情報が無いので、`apple_platform.versions()` の上流の commit は `unknown` になる。
- 最小の動作: Linux x86_64 の container（uv 0.9.18）で、uv がこの wheel を lock つきで読み込み、合成鍵で `sign-mac-app.py` の署名と検証が 1 回通った。出力は Mac の `codesign --verify --deep --strict` にも通った。
- 再現性（もう一度 build して同じ hash になるか）は**未確認**。
- 供給: この wheel を生成物のまま `scripts/release/wheel/` に 1 つだけ commit する（10,007,413 byte）。`sign-mac-*.py` の lock が相対 path と hash で指すので、clone と uv だけで使える。版を上げるたびに repo の履歴が約 10 MB 増える。
- license: wheel に LICENSE（Apache-2.0）、NOTICE、MPL-2.0 の本文が入っている。MPL の部分の source は、NOTICE が指す上流と、PyPI の sdist で公開されている。
- 混入の検査: 秘密値、user 名、build した Mac の path は無い。native library に container の汎用の path（`/inputs/vendor/<crate>` など）が残っている。人や host を特定する物ではないので、残したまま採用した。
- 正式な鍵の制限: 証明書が正式な物の時、`mac_codesign.py` は読み込んだ native library の SHA-256（`560f0d50d96761ed197289d56b6eee075f6f579840db6cb26aa60c50f537a1d8`）を見て、違えば鍵を読ませずに止まる。
- 環境の制限: Linux x86_64 はこの wheel、Mac arm64 は PyPI の wheel（合成鍵の試験だけ）。ほかの環境には library を入れないので、import に失敗して止まる。

## 比べた案

| 案 | 採らない理由 |
|---|---|
| 今のまま（Tauri CLI と rcodesign） | host に道具を先に入れる必要が残る |
| `cryptography` で minisign の形式を自作する | 鍵の復号と形式の処理を自前で保守する事になる |
| Mac の `codesign` を uv から呼ぶ | Mac と Keychain が要り、203（Linux）で署名できない |

## 互換の確認（合成鍵）

- minisign: 鍵 2 種（空の password と空でない password）、対象 2 種、鍵の渡し方 2 種、署名の道具 2 種（Tauri CLI 2.11.4 と `sign-updater.py`）の 16 通りを、`minisign-verify` 0.2.5（tauri-plugin-updater 2.10.1 と同じ呼び方）と Center の Node verifier で検証し、すべて通った。
- Mac の app: 公開済み v0.1.131 の `bantou.app` と `bantou-center.app` を合成証明書で署名し直した。identifier、flags、entitlements、digest、runtime version、封の数、designated requirement の形は公開物と同じ。違いは証明書、署名の size、署名時刻だけ。macOS の `codesign --verify --deep --strict` に通った。
- Mac の dmg: 公開済み v0.1.131 の dmg の複製に署名し、`codesign --verify --strict` に通った。v0.1.131 の dmg 自体は未署名。
- 取り直す script と 2027-01-01 の出力は `docs/history/20270101-0500-uv-signing/`。
- 否定: 改竄、違う鍵、違う password、壊れた鍵、用途の違う証明書、名前が同じ別の証明書、ad-hoc、届かない TSA、lock の hash の改竄を拒む。
- timestamp: 無い物、別の署名の物、署名者が空の物、署名を壊した物、用途の違う証明書の物、信頼しない root の物を拒む。
- 公開済み v0.1.131 の `bantou.app` は、証明書の照合と Apple の timestamp の検証を含む新しい検証に通った。

## 残る危険

- どちらの library も利用の実績が少ない。版を上げる時は、上の互換の確認をやり直す。
- 初回の実行は PyPI への接続が要る。合う版の Python が無ければ、uv がそれも取得する。
- 203 での実行と、正式な鍵での署名は確かめていない。

## 戻し方

この変更を revert する。鍵と署名の形式は同じなので、Tauri CLI と rcodesign の手順にそのまま戻せる。
