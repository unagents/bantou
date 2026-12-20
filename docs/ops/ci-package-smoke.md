# 配布候補のスモーク（GitHub Actions、手動）

配布する物を公開の標準 runner で build し、起動する所まで見る。workflow は `.github/workflows/package-smoke.yml`、流す中身は `.github/smoke/`（#16）。PR ごとの検証は `docs/ops/ci.md`。

**公開・署名・配備はしない。** 成果物は runner の一時領域だけで使い、upload しない。

## 流し方

```bash
gh workflow run package-smoke.yml -R unagents/bantou --ref <branch>
```

2 つの job は独立で、片方が落ちても、もう片方は最後まで走る。上限は各 30 分。

## 何を見るか

| job | runner | 見る物 |
| --- | --- | --- |
| linux-server | `ubuntu-24.04` | npm package `bantou` を `npm pack` し、repo の外の dir に install して起動する |
| macos-apps | `macos-15`（標準の arm64） | 署名なしの Center の binary と Desktop（`bantou.app`）を build して起動する |

どちらも、成果物に鍵・token・認証の file・非公開の SDK が入っていない事を先に調べる（`check-artifact.mjs`。見つけた場所と種類だけを出し、値は出さない）。

- symlink は先の中身を確かめられないので、在れば落ちる。今の成果物には 1 つも無い。正しい symlink が増えた時は、理由を付けて名指しで許す。
- SDK の名前だけ（定数・説明の文）は通す。import / require・module の path・addon が在れば落ちる。
- 形で探すので、知らない形の秘密は見つけられない。

### 起動の判定

設定・HOME・port は毎回作る合成の物。broker は script の中の偽物（loopback）で、外の broker を探しに行かせない。claude は起こさない。

- **server、broker に届かない時**: `server.ready` を書かず、0 以外で終わる。
- **server、届く時**: 偽の broker に名前と同梱の protocol を登録し、`server.ready` の版と pid が合う。SIGTERM で登録を外し、0 で終わる。
- **Center の binary**: 鍵なしの `/graphql` が 401、鍵つきが 200。SIGTERM で 0 で終わる。
- **Desktop**: app が起動し、画面が読み込まれ、同梱の center が設定の port で答える。

## 見ていない物

合格にしない。今までどおり認可済みの環境で確かめる（#7・#14、`docs/ops/release.md`）。

- **非公開の JAI の SDK を使う動き**。成果物は SDK の無い形で build する。
- 署名・公証、updater の成果物、dmg、既存の版からの更新。
- `bantou-center.app`（launchd に常駐する形）。
- Intel の Mac、Linux の arm64、Windows。
- 本物の claude・codex・broker との会話。

## 手元で流す

```bash
bash .github/smoke/run.sh server
bash .github/smoke/run.sh macos
node --test .github/smoke/smoke.test.mjs   # 検査の script だけの確かめ（build しない）
```

- 要る物: node 22 系と bun 1.4.2。macos は Rust と Xcode の command line tools も要る。
- `server` は commit 済みの中身を `$TMPDIR/bantou-smoke` に写して流す。
- build の前に、自分の出力先（`$TMPDIR/bantou-smoke` の中、`dist-bin`、`src-tauri` の `binaries` と `target/release/bundle`）を消す。前の実行の成果物は見ない。
- `macos` は今の checkout の中で build する。重いので、稼働中の center や app が在る Mac では流さず、Actions の結果を見る。

## 戻し方

`.github/workflows/package-smoke.yml` と `.github/smoke/` を消す PR を `develop` に入れる。製品の code は変えていないので、ほかに戻す物は無い。
