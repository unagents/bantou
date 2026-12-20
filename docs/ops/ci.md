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

## test の決まり（本物の CLI を起動しない）
- test は本物の `claude`・`codex` を起動しない。`scripts/test-guard/`（cli-guard.mjs・run.mjs）が、center・server・agent-bridge の `npm test`（bun の組も）と、公開の center の job（`.github/ci/center-test.mjs`）で、子の環境だけ（PATH の先頭・HOME・SHELL）に、呼ばれたら rc 99 で落ちる偽を置く。必要な物は、偽の実行 file を設定で明示して閉じる（host の claude・codex の有無で結果が替わる test を作らない）。
- 番人そのものの test（`scripts/test-guard/cli-guard.test.mjs`）は、`packages/center/scripts/test.mjs` と、公開の center の job（`.github/ci/center-test.mjs`。件数は check.sh の「# tests N」に数えられる）で流す。center・server・agent-bridge の入口は、Ctrl-C・SIGTERM で番人の一時 dir を消してから終わる。
- 番人を通らない入口: 公開の `screens`（ui の `bun test`・center-client・web の unit）は、claude・codex を起動しない（子 process を起こす web の test も、これらを呼ばない）ので、番人なしで流す。
- 本物が要る確かめ（実 SDK の受入など）は、番人を通さず手で流す（`npm test` でなく、test の file を直接 `node --import tsx --test <file>`）。公開の検証には入れない。
- 本物の I/O（file・子 process・socket）を待つ時は、回数の loop でなく `waitUntil`（packages/center/test/helpers/wait-until.ts）で、実時間で待つ。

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

## 配る形の Server の検査（公開の前に 1 つの command）

`npm pack` の中身を別の dir に展開した Server が、source の無い所で動く事を確かめる。**公開はしない。** 台本は `.github/smoke/server-artifact.mjs`（偽の claude・codex は `fake-agents.mjs`）。公開 Actions では `package-smoke.yml` の `linux-server`（手動）の「配る形の検査」の段で流れる。

- 流し方: `bash .github/smoke/run.sh server`（prepare → pack → install → check → **artifact** → start）。この検査だけなら、prepare と pack の後に `bash .github/smoke/run.sh server artifact`。要る物は node 22 と bun 1.4.2。置き場は `$TMPDIR/bantou-smoke` の中で、終わると消す。
- 時間: 検査だけで約 45 秒（prepare + pack は別に約 30 秒）。
- 確かめる事: 中身（モデルの定義は source の `models.json` と突き合わせ・catalog の schema の検査・`protocol.json` の版と hash・秘密・非公開の SDK・test の file・作った人の絶対 path が無い）／`--version`／broker への登録／`server-info` の `workerCapabilities`（claude・codex の有無 4 通り）／起動の依頼（選択なし・codex を選ぶ・知らないモデル）の結果が 1 回ずつ／終わらない作業を持って SIGTERM が 2 秒以内／起こし直した後、途中の作業の失敗が 1 回・待ちの作業が選んだエージェントで 1 回／SIGTERM の所要時間（3 場面 × 5 回の中央値。5 秒を越えれば落ちる）／起こした process が全部終わった事。
- 本物の claude・codex・この host の既定の broker（7901）へは触らない。つなぐ先が台の broker（loopback・既定でない port・discovery 無し）である事を、起こす前に台本の中で確かめ、違えば起こさずに落ちる。
- 落ちた時は `NG  <何が違うか 1 行>` が出る。確かめ方: `node .github/smoke/server-artifact.mjs <tgz> --mutate drop-model`（モデルを 1 件消す）・`--mutate protocol-version`（protocol の版を替える）・`--mutate double-failure` は、それぞれ落ちる。
- 偽の claude・codex には、PATH に node しか無い（台が渡す PATH は、偽の物の dir と node の dir だけ。dirname・date・sleep も無い runner を想定し、偽の CLI は node 製）。偽の CLI は起きた時に自分の番号と起動時刻を書き、台は Ctrl-C・SIGTERM・落ちた時も、控えた番号（Server の親・子・launcher、偽の CLI）だけを、起動時刻が合えば止める。名前・path では探さない。
- 起こし直しの段は、cap を先に閉じて broker の一覧から消えた事を確かめてから Server を止め、起こし直した後に cap がつなぎ直した（一覧に在る）事を条件に進む。台の cap の client は broker が替わってもつなぎ直さず、つないだままだと一覧に残る古い登録（約 2 分後に broker が掃除）を取り違えるため。結果を待つ上限は `outbox.ts` の `OUTBOX_VERIFY_MS` + `OUTBOX_RETRY_MAX_MS` + 30 秒（source から読む）で、普段は約 6 秒で届き条件で終わる。その後、送信箱の物が全部送られてから cap が受けた message をちょうど 2 本（失敗 1・成功 1）と数える。`--mutate double-failure`（失敗の知らせを 2 件置く）は落ちる。

## 旧版混在の test（手元。公開の必須の job には入れない）

`npm run test:version-mix`（`scripts/version-mix/run.mjs`、test は `packages/center/test/version-mix/`）。公開版の実物（npm の `bantou@0.13.0`・git の tag v0.1.121）を取得して、今の版と混ぜる（Issue #14・#40）。
- 流し方: 前提は node 22・npm・git・network・bun（PATH に無ければ npm の bun を入れて `VMIX_BUN` で指す）。取得（tag の fetch・npm の bantou・旧 Center の install と protocol の build・今の版の install）→ test の写し → `mix.test.ts`・`rollback.test.ts` を 1 file ずつ（`--test-concurrency=1`。process の時機を見るので並べない）。
- 置き場: `${VMIX_DIR:-<repo>/.vmix}`（取得物・install・一時の state。`.gitignore` 済み。commit しない）。
- 置き場を消す時は、`rm -rf` の前に `git worktree remove --force <置き場>/wt-old` を先に流す（流すと repo に tag `v0.1.121` と worktree の登録が足される。残った登録は `git worktree prune`）。`wt-old` が固定の commit でない・変更がある時は、run.mjs が失敗にする（黙って作り直さない）。落ちた時・Ctrl-C の時は、台が起こした process だけ（置き場の `tmp/rig-` を印に）を止める。
- 固定: npm は `0.13.0` と integrity（取得した中身が違えば失敗）、tag は `v0.1.121` の commit（付け替えられたら失敗）。取得・install・固定の確認のどれかが失敗したら skip でなく失敗（rc 1）。test の側も、取得物が無ければ失敗。
- かかる時間: 取得と install と test の秒数は、run.mjs が終わりに出す。空の置き場からの 1 回の実測は 取得と install 5 秒（npm・bun の cache が温かい host。cache が無ければ数分）・test 173 秒（10 件）・rc 0。
- 実物: broker（Server 内蔵・loopback・discovery off・HOME と state は作業 dir の中）・npm の Server（別の process）・Center の module。偽: claude・codex（`fake-claude.mjs`・`fake-codex.mjs`。config の `session.claude` と Server の子として起動。本物は PATH から拾わない）と worker の ws。本物の Center の process は Linux で起きないので module を直に使う。
- 同じ process の messenger の client は同じ pid の登録を入れ替えるので、Server は別の process、cap の client は test の中に 1 つだけ。Server は process group で起こし、台は自分の子の handle（exit の知らせが来ていない物）の group だけを、起こした時に控えた番号で止める（test が落ちた時・SIGINT・SIGTERM の時も）。process を名前・path で探して止めない。偽の CLI（`fake-claude.mjs`・`fake-codex.mjs`）は `guard.mjs` で、親が替わったら（1 秒ごとに確認）・上限 3 分で、自分で終わる。run.mjs の SIGINT・SIGTERM は子の test に伝えて終わりを待つ。
- 待ちの失敗: 時間切れの文に、何を待っていたかと、その時の Server の log の末尾が出る。

何を確かめているか（組 × 場面 × 約束）:

| 組 | 場面 | 約束 |
| --- | --- | --- |
| 旧 Center（v0.1.121）→ 新 Server | 質問 → 返答 → 承認の依頼 → 承認 → report、別の作業の stop | 各返信が 1 回ずつ届く。claude は 3 回。stop した作業の結果は届かない |
| 旧 Center → 0.13.0（基準） | 同上 | 同じ（新旧の違いを見る基準） |
| 新 Center（develop・選択なし）→ 0.13.0 | 同上 | 今までの形で送れて、同じ結果になる |
| 新 Center（選択つき）→ 0.13.0 | 選択の在る起動 | 0.13.0 は選択に対応しない。依頼は 0 通で、利用者に理由が出る（黙って Claude が起動しない） |
| 旧 Center → 旧 Server の待ち・途中 → 新 Server → 旧 Server | 待ちと途中の作業を持ったまま起こし直す | A・B の結果は各 1 回。選択つきの状態（新 Server）を 0.13.0 へ戻した時の動きを記録 |
| 旧 Center → 新 Server / 新 Center → 0.13.0 | usage（偽の claude の usage・費用） | report の項目は 0.13.0 でも同じ |
| 0.13.0 同士 | 起こし直し（基準） | 途中の作業は failed で 1 回、待ちは 1 回だけ動く |
| 新 Server ⇄ 0.13.0（claude・codex・選択なしの待ち） | 待ちを持ったまま 0.13.0 へ戻し、また上げる | 待ちの結果は 1 回。codex は 1 回だけ起動。待ちの file の中身（分けた file の sha256）は変わらない |
| 新 Server ⇄ 0.13.0（途中が codex の作業） | 途中の作業を持ったまま戻す | codex を選んだ作業が Claude で起こし直されない |

公開の Actions（pr-checks の center の job）に入れていない理由: npm の公開版と git の tag の取得が要る（network と数分）・旧 Center の install が要る・process の時機を見るので 1 file ずつ流す。center の job の test の集め方は `packages/center/test/*.test.ts` の直下だけ（`scripts/test.mjs`・`.github/ci/center-test.mjs` が `readdirSync("test")`）で、`test/version-mix/` の中は拾わない。
