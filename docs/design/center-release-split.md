# ADR: 同じ版の Center を、Mac と Linux で別々に公開する（#276）

- 作成: 2027-01-01
- 基点: `591d71d37bd223b8bd929b5345316d4c5c19de80`（tag `v0.1.131`）
- 手順: `docs/ops/release-by-os.md`
- 【事実】は基点の code と公開中の release を読んで確かめた事。

## 1. 要件

Mac と Linux は同じソース・同じ版・同じ tag を使う。build・署名・検証・公開は OS ごとに行い、片方がもう片方を待たない。後から出す方は、先に出た物を上書きしない。

## 2. 現状（事実）

| | Mac（Desktop と Center） | Linux Center |
|---|---|---|
| 正式な asset | `bantou_<版>_aarch64.dmg`、`bantou.app.tar.gz`、`.sig`、`latest.json` | `bantou-center-<版>-linux-x64`、`-arm64`、`SHA256SUMS`、`manifest.json`、`.sig` |
| 署名 | app の code signing と、tar.gz への updater の署名 | `manifest.json` への updater の署名（公開鍵は同じ） |
| ソースの SHA の記録 | asset の中には無い | `manifest.json` の `commit` |
| 新版の探し方 | Desktop: `releases/latest/download/latest.json`。Center: `releases/latest` の dmg（`update_release.rs`） | 画面からの更新: `releases/latest` の `manifest.json`（`update-fetch.ts`。3 章の 6 で変えた）。npx の入口: npm の `latest`（#273） |

版ごとの配布物を参照する箇所:

| 箇所 | 参照先 |
|---|---|
| Desktop の updater（`tauri.conf.json`、`lib.rs`） | Latest の `latest.json`。その中の URL は tag 固定 |
| Mac の Center の更新確認（`update_release.rs`） | Latest の dmg |
| Mac の Center の入れ替え（`update-center.sh`） | 渡された tag 固定の dmg |
| Mac の Center の pkg（`service.rs` の `PKG_PREFIX`） | tag 固定の `bantou_<版>_aarch64.pkg`。この pkg を持つ release は無い（全 release を読んだ） |
| Homebrew の cask | tag 固定の dmg。tap の版は 0.1.127 |
| Linux の画面からの更新（`update-linux.ts` → `update-fetch.ts`） | Latest の `manifest.json`。x64 だけで、arm64 は取得の前に断る |
| Linux の入れ替え・installer（`update-center-linux.sh`、`center-linux.sh`） | release を見ない。手元の binary を受け取る |

- `v0.1.128` は Linux の 5 件だけで公開され、Latest は `v0.1.127` のままだった。`v0.1.129` から `v0.1.131` は 9 件とも揃っている。
- `v0.1.131` は 17:43:31Z に公開され、Mac の 4 件は 17:54:20Z に足された。公開後の追記は実例が在る（release は `immutable: false`）。
- `v0.1.131` の commit は main の祖先でない。この版は、develop を版上げして main を早送りする `release.sh` の経路では出ていない。
- `release.sh` は、同じ版の release が在る時と、develop が既にその版の時に止まる。自分で版上げの commit を作るので、既に在る tag の SHA から成果物を足す事には使えない。
- `update-linux-artifacts.md` の 4 章は、既に在る release への追記だけを書いていて、Linux から始められなかった。

## 3. 決定

1. **build と公開を分ける。** 公開は `scripts/release/publish-center-assets.mjs` が OS を 1 つ受けて行う。見るのはその OS の asset だけ。`release.sh`（版上げから Mac の公開までの通し）の動きは変えない。
2. **tag を 1 つの SHA に固定する。** 先の OS が tag を作り、後の OS は tag の SHA が自分の build 元と同じ時だけ足せる。照合には tag の ref を使い、release の `target_commitish` は使わない。
3. **上書きしない。** 同名の asset は、digest が同じなら飛ばし、違えば何も書かずに止まる。
4. **GitHub の Latest は Mac の公開先を指す。** Linux の入口は Latest を動かさない（作る時に `--latest=false` を明示する）。Mac の入口は、4 件を載せて読み戻した後、最後に Latest を動かす。途中で落ちても、既存の Mac は旧版を見続ける。
5. **npx の入口（#273）の最新版は npm の `latest` が指す。** `scripts/release/publish-center-npm.mjs` が、#273 の `build-npm.mjs` の出力を正式な成果物と照合し、arch 別の 2 つ、入口の `bantou-center` の順で出す。途中で落ちても、入口の `latest` は旧版のまま。
6. **画面からの Linux の更新は、release の一覧から選ぶ。** Linux の `manifest.json` を持つ公開済みの `vX.Y.Z` のうち、版が最も新しい 1 件を選ぶ。Mac だけの release は候補にしない。選んだ後の検証（署名、版、名前、URL、hash、https）は変えない。検証が落ちても、古い版へは戻らない。
7. **build の入口は arch ごとに分ける。** Linux x64、Linux arm64、Mac arm64 の 3 つで、一括の入口は置かない。Linux の `manifest.json` は 2 件で 1 つなので、配布の前に `merge:linux` が照合して作る。
8. **書き込みは `--execute` を付けた時だけ。** 付けなければ検査と予定の表示で終わる。

## 4. 残る制限

一覧から選ぶ動きは、これを含む版から効く。既に配った版（0.1.131 まで）は GitHub の Latest を読み続ける。その版からは、Linux が先の間は新版が見つからず、Mac が先の間は「release に manifest.json が無い」で断る。両 OS が揃えば上がれる。

一覧は新しい順の 100 件まで見る。Linux の版がそれより古い時は見つからない（2026-12-31 の 100 件の答えは約 0.8 MB、読み取りの上限は 4 MB）。

Mac の asset にはソースの SHA が入っていない。`--sha` には、build した担当が記録した commit を渡す。入口が確かめるのは、その commit が tag と同じ事と、app の版が合う事まで。

## 5. 採らなかった案

| 案 | 採らない理由 |
|---|---|
| OS ごとに tag を分ける（`center-linux-v...`） | tag の命名が変わり、既存の URL と更新の版の読み方に合わない |
| Linux を先に出した時も Latest にする | `latest.json` と dmg が無く、既存の Mac の更新確認が壊れる |
| Linux の release に旧版の `latest.json` を写す | 版と tag が食い違う。後の Mac の公開で上書きが要る |
| `release.sh` に「既存 tag へ足す」分岐を入れる | 版上げ・push・cask と絡み、現行の Mac の通しを壊す恐れが在る。公開だけの入口で足りる |
| Linux の最新版を指す専用の tag か file を置く | 新しい公開物と更新の手順が増え、署名の無い参照先が 1 つ増える |
| Latest に Linux の成果物が無い時だけ一覧を見る | Linux が先の時に、新版を見つけられない |
