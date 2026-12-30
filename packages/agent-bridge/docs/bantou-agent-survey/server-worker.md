# Server Worker

調査元: #103（PR #104・#106）、基点 `e4cc39e9d94eccd4af820b9c0164bdc38dfe082f`。ここは**現行コードの調査事実**を保管する。新しいクラス・I/Fへの割り当ては別の設計文書で扱う。行番号は調査時の基点を指し、現在のdevelopでの一致を保証しない。

[調査目次](./README.md)

この節の `worker.ts` は `server/server/utils/bantou/worker.ts`。

| 位置 | 呼出元 | 目的 | 入力 | 結果・副作用 | 失敗 | タイミング |
|---|---|---|---|---|---|---|
| `server/server/utils/bantou/worker.ts:226`（`inst.start`） | Worker の queue | 1 回の実行を始める | `instructions`（`:233`）・`outputSchema`（`:235`）・`resumeRef`／`newSessionId`（`:242`）・`timeoutMs`（`:244`）・cwd・モデル・許可 | handle | 起動の失敗は結果の error | 実行ごと |
| `worker.ts:262`（`for await (const ev of handle.events)`） | 同上 | 出力を読み、構造化の結果・最後の文・会話の id を取る | 無し | `run_end` の結果 | `timed_out`・`crashed`・`output_invalid` ほか | `timeoutMs` まで |
| `worker.ts:127`（`agentAbort`）・`:191`（子が終わるまで枠を返さない） | 中止・時間切れ | 実行を止め、終わりを待つ | 無し | queue の枠を返す | 無し | 子の終わりまで |
| `worker.ts:269`（`handle.close`） | 実行の終わり | 後始末 | 無し | 無し | 握りつぶす | `DEFAULT_CLOSE_GRACE_MS` |
| `worker.ts:367`（`providerSessionId` を state へ） | 次の実行 | 続きに使う会話の id を覚える | 無し | state の保存 | 無し | 実行の終わり |
| `server/server/utils/bantou/agents.ts:57` | 実行の中 | 問いを全部 deny する | 無し | deny | 無し | 問いのたび |
| `server/server/utils/bantou/running.ts:92`（`ps -o lstart= -p`） | 実行中の記録 | pid の使い回しを見分ける | pid | 起動の時刻 | 読めない時は不明 | 起動・復帰の時 |

既存テスト: `server/test/server/utils/bantou/worker.test.ts`・`worker-pin.test.ts`・`worker-log-chain.test.ts`・`agent-abort.test.ts`・`agent-switch.test.ts`・`agent-switch-more.test.ts`・`agents-probe.test.ts`・`agents-capabilities.test.ts`・`running.test.ts`・`orphan-agents.test.ts`・`queue.test.ts`、`agent-bridge/test/plugins/claude/worker*.test.ts`・`codex/run*.test.ts`。
