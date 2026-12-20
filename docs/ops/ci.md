# 公開の検証（GitHub Actions）

`develop` 宛ての PR を、公開の標準 runner で検証する。workflow は `.github/workflows/pr-checks.yml`、流す中身は `.github/ci/`（#16）。

## 何を見るか

3 つの job は互いに依存せず、並列に始まる。1 つが落ちても、ほかの job は最後まで走る。

| job | 見る物 | 見ない物 |
| --- | --- | --- |
| center | `packages/center` の typecheck と test（下の「流していない test」を除く） | 本物の center の起動、Bun の binary、実 SDK の型・起動・結合 |
| server | `packages/server` の typecheck・test・Nitro の build | npm package の中身と起動、実際の claude・broker |
| contracts | `packages/protocol` の typecheck と test（定義の hash・版の互換）と、agent の契約の package の typecheck と test | 実 agent の plugin の結合 |

- runner は `ubuntu-24.04`、各 job の上限は 15 分。同じ PR に push すると、旧い実行は取り消される。手動の実行は取り消されない。
- runner の空き待ちで、job の始まりがずれる事がある（5 分ずれた例がある）。job どうしの待ち合わせではない。
- `packages/desktop`・`ui`・`web`・`memory`・`center-client`・`center-app` は、この検証では見ない。center の test が `packages/ui/api` の GraphQL の文書を schema に照らす所だけは見る。
- agent の契約の package は、`packages/agent-bridge` が在ればそれ、無ければ `packages/agent-runtime` と `packages/agent-plugins` の 2 つ（#21 で 1 つに集約する）。どちらの形でもない時（無い・片方だけ・新旧が並ぶ）は、contracts の job が落ちる。
- 必須の check には指定していない。変更した path による省略も入れていない。

## 公開の検証と、実 SDK の受入の境界

- Actions には、非公開の JAI の SDK・認証情報・署名の鍵・実データを渡さない。token は読むだけ（`contents: read`）、cache と artifact は使わない。
- center が `@jai-tools/agent-sdk` を依存に持つ間、公開の runner の `bun install --frozen-lockfile` は SDK の取得で 401 になる。そこで center の job は、repo の写しの中だけで、その依存 1 件を `package.json` と `bun.lock` から外して入れる。ほかの版と sha512 は元の lock のまま。server と contracts の job は、元の lock をそのまま使う。
- SDK の型は `.github/ci/jai-agent-sdk.d.ts`（合成。center の src が読む項目だけから書いた物）で埋める。**center の job が通っても、実 SDK の型・起動に合う事の証拠にはならない。**
- center が SDK を依存に持たなくなれば、写しを変えずに `npm run typecheck` を流す（`prepare.mjs` が見分ける）。その後は、合成の型と境界の処理を消してよい。
- 実 SDK の typecheck・binary・会話の起動、署名、既存の版からの更新は、今までどおり認可済みの環境で行う（`docs/ops/release.md`・`docs/ops/jai-setup.md`）。

## 流していない test（center）

公開の Linux の runner で成り立たない物は、`.github/ci/center-test.mjs` が名前と理由を log に出して外す。**合格ではなく、未検証。** macOS で流す（`packages/center` で `npm test`。release の前の test は `docs/ops/release.md` の 3 節）。

| test（`packages/center/test/`） | 理由 |
| --- | --- |
| `daemon-smoke*.test.ts`・`rc-orphan.test.ts`・`headless-start.test.ts`・`temp-daemon.test.ts` | 本物の center を起こす。center は state の排他に macOS の `O_EXLOCK` を使い、効かない OS では起動を断る（`src/state-lock.ts`） |
| `temp-refs.test.ts` の「selfCheck: …」 | 一時チャットの壁（`sandbox-exec`）が macOS だけ |
| `temp-gate.test.ts` の「配る形: compile した binary が作れる」 | Bun の binary は非公開の SDK を要る。center が SDK を依存に持たなくなれば、自動で流れる |

- このほかに、test が自分で飛ばす macOS だけの物（`temp-sandbox.test.ts` の 7 件、`state-lock.test.ts` の 3 件）も Linux では流れない。
- 外す file は、script の中に 1 つずつ名前で挙げてある。`daemon-smoke-<何か>.test.ts` を足すと、一覧に無いので job が落ちる。Linux で流すか、理由を挙げて一覧に足すかを決める。
- 前提が変わった時（Linux で排他が効く、外す test の名前や組の分け方が変わる）も job が落ちる。一覧とこの表を直す。

## 手元で流す

repo の root で、job ごとに 1 行。Actions と同じ script を流す。

```bash
bash .github/ci/check.sh center
bash .github/ci/check.sh server
bash .github/ci/check.sh contracts
```

- 要る物: node 22 系、bun 1.4.2、git。版は workflow の `env` に書いてある。
- **見るのは commit 済みの中身（HEAD）。** `$TMPDIR/bantou-ci/<job>` に写して、そこで導入と検証をし、終わると消す。作業 tree は変えない。
- 置き場は `BANTOU_CI_DIR` で替えられる（その下に `<job>` の dir を作る）。この script が作った物でない、空でない dir は断り、消さない。
- 段を 1 つだけ流す時は、末尾に `prepare`・`typecheck`・`test`・`build`（server だけ）を付ける。この時、置き場は残る。
- center の test は重い。稼働中の center が在る Mac では全件を流さず、Actions の結果を見る。

## 落ちた時

- 再実行で通っても、揺れた test として記録する。再試行を足して隠さない。
- 環境の差で落ちる時は、workflow か `check.sh` で環境を整える。公開の runner で成り立たない test は、名前と理由をこの file に書く。

## 戻し方

`.github/workflows/pr-checks.yml` を消す PR を `develop` に入れる。すぐ止めるだけなら `gh workflow disable pr-checks.yml`（戻すのは `enable`）。製品の code・依存・lockfile は変えていないので、ほかに戻す物は無い。
