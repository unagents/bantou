# 引継ぎ: Codex agent plugin（Kuroco rc.2、#134 BT-K-CODEX）

- issue: unagents/bantou #134（親 #82、全体 #81）
- branch: `feat/codex-kuroco-rc2-plugin-134`（worktree `wt-bt-k-codex-134`）
- 基点: 親の統合 branch `feat/kuroco-rc2-integration-91` の `36cb3753`（作業の開始時は `e12ff870`。2026-12-24 に fast-forward した）
- 変更の範囲: `packages/agent-plugin/codex/` の中だけ。agent-bridge・Center・Server・Claude plugin は変えていない。

## 最新の状態（2026-12-24）

実装・偽 codex での test・pack までは済み。実物の codex CLI での確認は未実施。

### 1. 既存資産と差分の表（終了条件 1）

既存の Codex 実行部（`packages/agent-bridge/src/plugins/codex/`）は変えずに import して使う。plugin が足したのは、Kuroco の Framework との間の写しだけ。

| 項目 | 既存の実行部（再利用） | plugin の差分（`src/codex.ts`） |
| --- | --- | --- |
| 実行の入口 | `interactive.ts:73` `startInteractive`（codex app-server） | `defineModel` の query から呼び、RuntimeEvent を 9 種の MessageWriter へ写す |
| model | `interactive.ts:149` `req.modelValue` を渡す | manifest の key ごとの named export を作り、その value を modelValue にする |
| resume・session id | `interactive.ts:153` `resumeThreadId: req.resumeRef`、`provider_session` の event（`interactive.ts:172`） | `resume` を渡す。thread id を message の sessionId にする。`sessionId` の指定は起動前に失敗にする |
| 承認・質問 | `interactive.ts:46` `decisionToAskReply` | `canUseTool` の allow / deny を答えに写す。`canUseTool` が無い時・不正な戻り値・例外は拒否にする |
| 許可の方式 | `launch.ts:18` `PERMISSION_MODE_TO_CODEX`、`run.ts:71` `ignoredPolicyItems` | 適用しない項目を notice（`permission_policy_ignored`）で知らせる |
| abort | `interactive.ts:366` `interruptNow`（`turn/interrupt`） | `abort()` から呼び、その turn を `aborted` の result で終える。同じ query の次の入力は続けて受ける |
| codex の path・版 | `path.ts:46` `resolveCodex`、`path.ts:8` `CODEX_MIN_VERSION = "0.174.0"` | env の `BANTOU_CODEX_PATH` を渡す。実行できない・版が古い時は失敗にする |
| 落ちた時 | 実行部が 1 回だけ起こし直し、2 回目は `run_end`（error） | result を 1 件出して終える |

対応していない入力（起動前に失敗にする）: `systemPrompt` の文字列、`outputFormat`、`sandbox`（false 以外）、`sessionId`。`attachments` は result の error で終える。

既存の candidate・PR の再利用:

| 物 | 元 | 扱い |
| --- | --- | --- |
| `vendor/kuroco-contract/` | Claude plugin（#119、PR #129）の vendor | 同一の複製（`diff -rq` で差なし） |
| `tsconfig.json`・`.gitignore` | Claude plugin | 同一 |
| `scripts/build.mjs`・`pack.mjs`・`verify-pack.mjs` | Claude plugin | Codex 用に 14 行・2 行・4 行（diff の行数）を変えた |
| `test/fixtures/fake-codex.mjs` | agent-bridge の偽 app-server（`test/plugins/codex/fixtures/fake-interactive-app-server.mjs`） | `--version` だけ足して import する |
| `src/codex.ts`・`test/run.mjs`・`README.md`・`manifest.json` | 新しく書いた | — |

#134 を指す既存の PR・remote branch は、作業の開始時点で無かった。

### 2. 実装と検証（終了条件 2・3）

manifest の model: key `GPT-5.4` と別名 `gpt-5.4`（どちらも value `gpt-5.4`）。既定は `GPT-5.4`。

`36cb3753` の上の作業 tree で実施（macOS arm64、node v24.16.0、bun 1.3.13）:

- 型検査: `tsc --noEmit` exit 0（`wt-server-jai-pack` の typescript 5.9.3 を明示して実行）。
- build: ok、keys=GPT-5.4,gpt-5.4。
- pack: `bantou-agent-plugin-codex-0.1.0-rc.1.tar.gz`、sha256 `286e1baa3f56bc6cc76e7571bf9bc8456ad2fac43185368266aafe61db7fe3bd`、28963 bytes。
- verify-pack: node・bun とも ok。
- test（`test/run.mjs`、偽 codex）: node・bun とも 25 passed, 0 failed。
  - 見ている事: 別名・未知 key の export、1 turn、複数 turn、resume、起動前の失敗、codex の path・版、承認（allow・deny・不正・無し）、質問、abort、abort→継続、途中で落ちた時、許可の項目の notice、systemPrompt の preset、画像、attachments、一時 dir が残らない事。

### 3. 未検証・未実施

- 実物の codex CLI・実 API での確認は未実施。実 CLI 用の script は作っていない（Claude plugin の `real-run.mjs`・`real-scenarios.mjs` に当たる物は無い）。
- verify-pack は `createAgent`・`loadAgent` を呼んでいない（pack を import して key を見るだけ）。
- `package.json` の `typecheck` が指す tsc（`../../agent-bridge/node_modules/.bin/tsc`）は、この worktree に無かった。型検査は別の worktree の tsc で行った。依存を入れた環境での `npm run typecheck` は未確認。
- resume の test は id `th-1` だけ。偽 app-server が知らせを `th-1` 固定で出すため、他の id での resume は偽 codex では確認できていない。
- 入力が尽きた時に thread id が未確定なら最長 15 秒待ってから close する（`src/codex.ts`）。15 秒という値は実機で確かめていない。
- Linux・Windows では実行していない。

### 4. 残作業と再開の手順

- PR 番号・head・#82 への通知は、この文書の末尾の「追記」に記す。
- 親への merge・待機は行わない（#134 の指示）。
- 再開する時:
  1. `cd wt-bt-k-codex-134/packages/agent-plugin/codex`
  2. `node scripts/build.mjs && node scripts/pack.mjs && node scripts/verify-pack.mjs`
  3. `node test/run.mjs && bun test/run.mjs`
  4. 実 CLI の確認をするなら、codex 0.174.0 以上と、実 API を使う許可を先に確かめる。
- local だけに在る物: `.scratch/bt-k-codex/`（作業の覚え・検証の出力・退避した Claude 版の複製）。成果物ではない。

## 追記

### 2026-12-24 commit・push・PR

- 候補の commit（実装・test・manifest を含む）: `a27eba32d0f7f0238a1836c5cfec8fd8103ab739`。この追記はその次の commit で、変えたのは `HANDOFF.md` だけ。
- remote: `origin/feat/codex-kuroco-rc2-plugin-134` へ push 済み。
- PR: #155（Draft、base `feat/kuroco-rc2-integration-91`）。merge はしていない。
- 1 回目の commit の試みは、stage の確認の式が `vendor/kuroco-contract/dist/` を誤って想定外と判定して止まった（commit 前に stage を取り消した）。式を直してやり直した。vendor の 39 件は Claude plugin と同じく追跡対象。
- #82 への通知と、その後の状態は PR #155 と #82 の comment を見る。

### 2026-12-24 訂正と確認

- 上の「PR: #155」の行は、追記の時に shell の変数展開で番号と括弧が壊れた状態で push していた（commit `90a4f59d`）。この commit で直した。変えたのは `HANDOFF.md` だけ。
- PR #155 の file は 51 件で、全部 `packages/agent-plugin/codex/` の中（`gh pr view` の files で確認。`36cb3753..90a4f59d` の差分でも plugin dir の外は 0 件）。
- 親の統合 branch は `36cb3753` の後も進んでいる（fetch した時点の `origin/feat/kuroco-rc2-integration-91` は `805b9abb`）。この branch はそこへ追従していない。進んだ分の上での型検査・test は未実施。
- 未実施のまま: 実物の codex CLI での確認。#82 への通知の有無は #82 の comment を見る。

### 2026-12-24 通知・報告と受領

- #82 への通知: 投稿済み（https://github.com/unagents/bantou/issues/82#issuecomment-8012774487 、読み戻しで確認）。candidate SHA `a27eba32d0f7f0238a1836c5cfec8fd8103ab739`、PR #155、テスト証跡、未検証の事項を書いた。
- sam への報告: agent-messenger で送信済み。
- sam-http の受領（2026-12-23T23:23:11Z の message）: 成果・未検証範囲を確認した、合流と実 load/create は親 #82 に引き渡した、との事。以後この作業は待機。報告先は sam-http。
- この追記の commit で PR #155 の head は `aff9fc6c` から 1 つ進む（変えたのは `HANDOFF.md` だけ）。#82 の comment に書いた head は `aff9fc6c` のまま。candidate SHA は変わらない。
- 最新の状態: #134 の項 3.2 まで実施済み。未実施のまま残る物は上の「3. 未検証・未実施」と「訂正と確認」の節の通り（実物の codex CLI での確認、親 branch `805b9abb` の上での型検査・test ほか）。この作業での残作業は無い。
- 再開する時: 親 #82 か sam-http から指示が来たら、上の「4. 残作業と再開の手順」の 1〜4 を行う。

## 追記（2026-12-24、BT-K-PACK、#90）: model の一覧を snapshot から生成、版 0.1.0-rc.2（この節が最新。上の「GPT-5.4」「0.1.0-rc.1」「sha256 286e1baa…」の記述は古い状態）

- branch `fix/codex-pack-model-90`（worktree `wt-bt-k-pack-codex-90`、基点 64226eb8）。push はしていない。
- 方針（sam-http、親 jai-BT-K-A の転送）: manifest 固定の契約を維持し、Codex CLI の model catalog の cache から build-time snapshot を作る。`gpt-5.4` は含めない。runtime の動的登録はしない。
- 供給元: `$CODEX_HOME/models_cache.json`。`models.snapshot.json` の記録は fetchedAt 2026-12-24T03:57:13.584841Z、clientVersion 0.174.0、etag `W/"b40ed2c7c2ed0984f7da87119a7c094c"`、account「手元の login の cache」、filter `visibility == "list"`、9 件。
  - 同じ日の 03:50:46Z に読んだ時の cache は client_version 0.180.0・13 件だった。手元の `codex --version` は 0.174.0。この食い違いの理由は調べていない。
- 既定: `gpt-6.3-astra`。公式の既定とは主張しない。根拠は「利用者の既存設定であり、かつ catalog に掲載されている値」（sam-http の判断）。cache に model の既定の印は無かった。
- 一覧（slug）: gpt-6.3-astra、gpt-6.2-astra、gpt-6.2-sol、gpt-6.1-terra、gpt-6.1-sol、gpt-6-astra、gpt-6-sol、gpt-6-luna、gpt-5.6-luna。
- 生成の手順: README の「model の一覧の更新」の 4 行。今回の take は `--default gpt-6.3-astra --account '手元の login の cache' --write`。
- 版と digest:
  - 旧: `bantou-agent-plugin-codex-0.1.0-rc.1.tar.gz`、sha256 `286e1baa3f56bc6cc76e7571bf9bc8456ad2fac43185368266aafe61db7fe3bd`、28963 bytes。
  - 新: `bantou-agent-plugin-codex-0.1.0-rc.2.tar.gz`、sha256 `7087972e8e0d69e8491d9b54a28aded3fe06c50c824b167757870466ddfd9791`、29197 bytes（2 回の pack で同じ値）。`dist` は git で追跡していない。
- 検証（macOS arm64、偽 codex だけ）: snapshot の check・build・pack・verify は exit 0。`test/run.mjs` は node・bun とも 25 passed。plugin の `tsc --noEmit` は exit 0（agent-bridge の node_modules は別の worktree からの借り物）。
- 未検証: 実 CLI・実 API の推論（利用枠の上限のため流していない）。Linux・Windows。上の「3. 未検証・未実施」の他の項目もそのまま。
