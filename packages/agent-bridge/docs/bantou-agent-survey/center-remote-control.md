# Centerの端末経路

調査元: #103（PR #104・#106）、基点 `e4cc39e9d94eccd4af820b9c0164bdc38dfe082f`。ここは**現行コードの調査事実**を保管する。新しいクラス・I/Fへの割り当ては別の設計文書で扱う。行番号は調査時の基点を指し、現在のdevelopでの一致を保証しない。

[調査目次](./README.md)

`center/src/remote-control.ts:142`（型）・`:360`（作る所）。エージェントごとの差は `center/src/agents/types.ts` の `InteractiveAgentAdapter`（`buildLaunch` は `:244`、`reapOrphans` は `:272`）で、実体は `agents/claude/adapter.ts:61`・`agents/codex/adapter.ts:79`・`agents/jai/adapter.ts:49`。

この節の `remote-control.ts`・`sessions.ts`・`daemon.ts`・`agents/…` は `center/src/` の下の file。

基点では端末（pty）の道でエージェントを起こさない。`launch`（`remote-control.ts:603`）が起動を必ず断り、`remote-control.ts` に `e.child` へ子を入れる箇所が無い（`:483` の `null` のまま）。以下は基点に残る操作と、その時点での到達可否の記録。

| 位置 | 呼出元 | 目的 | 入力 | 結果・副作用 | 失敗 | タイミング |
|---|---|---|---|---|---|---|
| `remote-control.ts:615`（`start`）、呼ぶのは `sessions.ts:878`・`:1429`・`:2305` | session の起動・復元・起床 | エージェントを起こす／続きから起こす | `resume`・`prompt`・`conversationId` | 基点では必ず断る。`launch`（`remote-control.ts:603`）が子を起こさず、state を `error`、`lastError` を「端末の道は 0.1.102 で無くなった」にして `RcStatus` を返す | 同左（例外は投げない） | 断る前に孤児の回収（`reap`）は走る |
| `remote-control.ts:710`（`conversationLaunch`）の中の `:766`（`adapter.buildLaunch`） | `sessions.ts:627`・`:881`・`:924`（会話の起動。A.2） | command・args・env・止め方・pty の要否を組む | `LaunchInput`（session・cwd・mode・startupPrompt・model・agentConfig・systemInstructions・addDirs） | `LaunchPlan` | 例外 | 起動のたび |
| `remote-control.ts:685`・`:1020`（wrapper の stdin へ `encodeStop`）、`:130`〜`:139`・`:1022`（process group へ signal）、呼ぶのは `sessions.ts:1063`・`:2683`・`:2992`・`:3047` | 停止・眠り・リセッション・削除 | エージェントを止める | 止め方（signal・close-pty） | `RcStatus`。基点で到達しない（`e.child` が `null` のままなので、stdin への書き込みも signal も走らず、state の記録だけが変わる）。残っている code の意図は「子と孫を残さない」 | 止められない時は log | code の上では wrapper は閉じて待つ 5 秒 + SIGTERM 3 秒、その後に SIGKILL |
| `daemon.ts:610`・`:659`（`killAllSync("SIGKILL")`）、`:632`（`supervisor.shutdown()`。全部に `stop`） | center の終了 | 残さず止める | signal | 同期で全部止める（端末の道の子は基点に無いので、`remote-control.ts:1017` の `if (!e.child) continue` で何もしない） | 無し | 終了の時 |
| `remote-control.ts:435`（`reap`）、`agents/claude/reap.ts:50`、`agents/claude/adapter.ts:108` | 起動の前 | 同じ session の孤児の process を回収 | session の名前 | 回収した数 | 無し | 起動の前 |
| `remote-control.ts:938`・`:959`（`enqueueNotice`）、呼ぶのは `daemon.ts:486`。実体は `agents/codex/notice.ts:67`・`agents/codex/queue.ts:26`（`codex queue` を spawn） | center の知らせ | 知らせを会話へ入れる | text・作業の状態・`route`（queue・terminal）・`nudge`・`enterOnly` | `NoticeResult`（`queued`・`delivered`・`recheck`・`viaQueue`） | `queued:false` と理由（`not-supported` など）、`unknown`（入ったか分からない） | queue の子は 30 秒（`QUEUE_TIMEOUT_MS`）で SIGKILL |
| `remote-control.ts` の `status`・`list`（`sessions.ts:861`・`:1078`・`:1512`・`:1922` ほか） | session の一覧・画面 | 状態・会話の id・起動の番号を読む | session の名前 | `RcStatus` | 無し | いつでも |
| `remote-control.ts` の `noticeProbe`・`hasNotice`・`beginNotice`・`pastNotice`・`markReady`・`noteEvents`・`noteScreenBlock` | 知らせの届けの確かめ | 画面・記録から「届いたか」「turn が始まったか」を見る | text・会話の id・時刻 | 真偽・判定 | 分からない時は undefined | 知らせのたび |
| `remote-control.ts` の `add`・`remove`・`setInstructions`・`setAddDirs`・`setOutputStyle`・`setMemory`・`setAgent`・`setAgentConfig`・`effectiveModel` | session の設定 | 次の起動に使う設定を覚える | 設定の値 | 記録だけ（動いている物には効かない） | 無し | 次の起動から |
| `remote-control.ts` の `resetLogin`・`loginCodePrompted`・`endLogin`、`agents/claude/login.ts` | ログインの画面 | 端末の出力からログインの状態を見る | session の名前 | 状態 | 無し | ログインの間 |

既存テスト: `center/test/remote-control.test.ts`・`remote-control-conversation-launch.test.ts`・`service-supervisor.test.ts`・`agents-codex-adapter.test.ts`・`agents-codex-launch.test.ts`・`agents-codex-notice.test.ts`・`agents-codex-delivery.test.ts`・`agents-codex-signals.test.ts`・`jai-adapter.test.ts`・`claude-notice-*.test.ts`・`notice-*.test.ts`・`held-notice-wake.test.ts`・`session-sleep*.test.ts`・`sleep-gate-*.test.ts`・`resession.test.ts`・`resession-description.test.ts`・`session-model*.test.ts`。
