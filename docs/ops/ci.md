# 公開の検証（GitHub Actions）

`develop` 宛ての PR を、公開の標準 runner で検証する。workflow は `.github/workflows/pr-checks.yml`、流す中身は `.github/ci/`（#16）。

## 何を見るか

4 つの job（center・server・contracts・screens）は互いに依存せず、並列に始まる。1 つが落ちても、ほかの job は最後まで走る。

| job | 見る物 | 見ない物 |
| --- | --- | --- |
| center | `packages/center` の typecheck と test（下の「流していない test」を除く） | 本物の center の起動、実 SDK の型・起動・結合 |
| server | `packages/server` の typecheck・test・Nitro の build | npm package の中身と起動、実際の claude・broker |
| screens | `packages/ui` の `bun test`、`packages/center-client` の test（`node --test`）と typecheck、`packages/web` の unit test（`node --test`）。ui の test が読む center の `src/conversation/normalize` と protocol の src は、同じ置き場に入れる。center の job の test には、公開版（v0.1.121）の画面の GraphQL の document を今の schema に通す物（`ui-0121-docs.test.ts`）も在る | e2e（Playwright。下に理由）、web の build・nuxt の型、`packages/web` 以外の desktop・memory・center-app |
| contracts | `packages/protocol` の typecheck と test（定義の hash・版の互換）と、agent の契約の package の typecheck と test | 実 agent の plugin の結合 |

- runner は `ubuntu-24.04`、各 job の上限は 15 分。同じ PR に push すると、旧い実行は取り消される。手動の実行は取り消されない。
- runner の空き待ちで、job の始まりがずれる事がある（5 分ずれた例がある）。job どうしの待ち合わせではない。
- `packages/desktop`・`memory`・`center-app` は、この検証では見ない。ui・center-client・web は screens の job が見る。center の test が `packages/ui/api` の GraphQL の文書を schema に照らす所も見る。
- agent の契約の package は `packages/agent-bridge` だけ。無い時と、集約前の 2 つの dir が残っている時は、contracts の job が落ちる。
- 必須の check には指定していない。変更した path による省略も入れていない。

## 公開の検証と、実 SDK の受入の境界

- Actions には、非公開の JAI の SDK・認証情報・署名の鍵・実データを渡さない。token は読むだけ（`contents: read`）、cache と artifact は使わない。
- SDK は repo の依存に無いので、3 つの job とも元の `bun.lock` のまま導入する。SDK が依存に戻ると、導入か、その後の検査（`prepare.mjs`）で落ちる。
- **center の job が通っても、実 SDK の型・起動に合う事の証拠にはならない。**
- 実 SDK の typecheck・binary・会話の起動、署名、既存の版からの更新は、今までどおり認可済みの環境で行う（`docs/ops/release.md`・`docs/ops/jai-setup.md`）。

## 流していない test（center）

公開の Linux の runner で成り立たない物は、`.github/ci/center-test.mjs` が名前と理由を log に出して外す。**合格ではなく、未検証。** macOS で流す（`packages/center` で `npm test`。release の前の test は `docs/ops/release.md` の 3 節）。

| test（`packages/center/test/`） | 理由 |
| --- | --- |
| `daemon-smoke*.test.ts`・`rc-orphan.test.ts`・`headless-start.test.ts`・`temp-daemon.test.ts` | 本物の center を起こす。center は state の排他に macOS の `O_EXLOCK` を使い、効かない OS では起動を断る（`src/state-lock.ts`） |
| `temp-refs.test.ts` の「selfCheck: …」 | 一時チャットの壁（`sandbox-exec`）が macOS だけ |

- このほかに、test が自分で飛ばす macOS だけの物（`temp-sandbox.test.ts` の 7 件、`state-lock.test.ts` の 3 件）も Linux では流れない。
- 外す file は、script の中に 1 つずつ名前で挙げてある。`daemon-smoke-<何か>.test.ts` を足すと、一覧に無いので job が落ちる。Linux で流すか、理由を挙げて一覧に足すかを決める。
- 前提が変わった時（Linux で排他が効く、外す test の名前や組の分け方が変わる）も job が落ちる。一覧とこの表を直す。

## screens の job

- 流す物: ui は `bun test test`、center-client と web は各 package の `npm test`、型は center-client の `typecheck` だけ。
- ui・center-client・web の test は互いに独立なので並行に流す。どれかが落ちても、ほかを最後まで流し、全部の結果で job の成否を決める（log は package ごとにまとめて出る）。
- 流さない物: **e2e（`packages/web` の Playwright）**。browser の導入と、build した web の起動が要り、公開の runner での安定を確かめていないため、この job には入れていない。web の build（`nuxt build`）と、nuxt の型（`nuxt typecheck`）も流さない。
- 旧い画面と新しい center: `packages/center/test/ui-0121-docs.test.ts` が、`packages/center/test/fixtures/ui-0.1.121-docs.json`（v0.1.121 = commit 3e58eeed の `packages/ui` の document）を、今の center の schema の検証に通す。落ちた時は「旧い画面が新しい center で壊れる」事なので、document 側ではなく、互換をどうするかを決める。

## 手元で流す

repo の root で、job ごとに 1 行。Actions と同じ script を流す。

```bash
bash .github/ci/check.sh center
bash .github/ci/check.sh server
bash .github/ci/check.sh contracts
bash .github/ci/check.sh screens
```

- 要る物: node 22 系、bun 1.4.2、git。版は workflow の `env` に書いてある。
- **見るのは commit 済みの中身（HEAD）。** `$TMPDIR/bantou-ci/<job>` に写して、そこで導入と検証をし、終わると消す。作業 tree は変えない。
- 置き場は `BANTOU_CI_DIR` で替えられる（その下に `<job>` の dir を作る）。この script が作った物でない、空でない dir は断り、消さない。
- 段を 1 つだけ流す時は、末尾に `prepare`・`typecheck`・`test`・`build`（server だけ）を付ける。この時、置き場は残る。
- 各 package が流した test の件数（`# tests N`・bun は `Ran N tests`）が 1 以上でなければ、成功にせず落とす（test の file が見つからなくても `# tests 0` で成功になるのを防ぐ。center・server・contracts・screens の全部）。
- center の test は重い。稼働中の center が在る Mac では全件を流さず、Actions の結果を見る。

## 落ちた時

- 再実行で通っても、揺れた test として記録する。再試行を足して隠さない。
- 環境の差で落ちる時は、workflow か `check.sh` で環境を整える。公開の runner で成り立たない test は、名前と理由をこの file に書く。

## 戻し方

`.github/workflows/pr-checks.yml` を消す PR を `develop` に入れる。すぐ止めるだけなら `gh workflow disable pr-checks.yml`（戻すのは `enable`）。製品の code・依存・lockfile は変えていないので、ほかに戻す物は無い。

## 旧版混在の test（手元。公開の必須の job には入れない）

`npm run test:version-mix`（`scripts/version-mix/run.mjs`、test は `packages/center/test/version-mix/`）。公開版の実物（npm の `bantou@0.13.0`・git の tag v0.1.121・branch `feat/remote-agent-center`）を取得して、今の版と混ぜる。取得・install に失敗したら skip でなく失敗にする。
- 置き場: `${VMIX_DIR:-<repo>/.vmix}`（取得物・install・一時の state。commit しない）。bun が PATH に無ければ `VMIX_BUN` で指す。
- 実物: broker（Server 内蔵・loopback・discovery off）・npm の Server・Center の module。偽: claude（`fake-claude.mjs`）と worker の ws。本物の Center の process は Linux で起きないので module を直に使う。
- 同じ process の messenger の client は同じ pid の登録を入れ替えるので、Server は別の process、cap の client は test の中に 1 つだけ。
