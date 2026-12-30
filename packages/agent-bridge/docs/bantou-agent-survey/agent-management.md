# モデル・認証・使用量・履歴

調査元: #103（PR #104・#106）、基点 `e4cc39e9d94eccd4af820b9c0164bdc38dfe082f`。ここは**現行コードの調査事実**を保管する。新しいクラス・I/Fへの割り当ては別の設計文書で扱う。行番号は調査時の基点を指し、現在のdevelopでの一致を保証しない。

[調査目次](./README.md)

| 位置 | 呼出元 | 目的 | 結果・失敗 |
|---|---|---|---|
| `center/src/agents/registry.ts:73`、`server/.../agents.ts:123`・`:176`、`center/src/named-agents.ts:338`（`--version` を spawn。空に近い env・shell 無し・時間切れで group ごと止める） | エージェントの一覧・設定の画面 | 使えるか・使えない理由・版 | `RunErrorCode` の理由 |
| `agent-bridge/src/runtime/model-list.ts`・`catalog.ts`、`server/.../agents.ts:154` | モデルの選択 | モデルの一覧・mode ごとの能力 | 取れない時は固定の一覧 |
| `center/src/graphql/schema-mutation.ts:15`（`startAgentLogin`）・`:23`（`submitAgentCredential`） | ログインの画面 | ログインの開始・code の貼り付け・資格情報の登録 | 試みの状態。値は結果に出さない |
| `center/src/usage-wiring.ts:12`（`wireContextUsage`）、`center/src/conversation/agent-events.ts:17`（claude は `get_context_usage` の答え、codex は `thread/tokenUsage/updated`） | 画面の使用量 | context の使用量 | 取れない時は出さない |
| `center/src/conversation/history-import.ts:35`（`findClaudeTranscript`）・`:453`・`:475` | 会話の画面の復元 | エージェントの側の記録から過去の会話を読む | 無い時は空 |
| `center/src/graphql/schema-mutation.ts:40`（`sleepSession`）・`:51`（`restartSession`）・`:55`（`setSessionAgentOption`） | 画面 | 眠り・再起動・エージェントの option | session の状態 |

既存テスト: `center/test/agent-auth.test.ts`・`agent-login.test.ts`・`agent-credential.test.ts`・`login.test.ts`・`named-agents.test.ts`・`agent-model.test.ts`・`agent-model-graphql.test.ts`・`agent-default-model.test.ts`・`context-usage.test.ts`・`usage-wiring.test.ts`・`usage-parity.test.ts`・`jai-context-usage.test.ts`・`conversation-history-import-e1b.test.ts`・`conversation-history-sent-m1.test.ts`・`conversation-history-images-k1.test.ts`、`agent-bridge/test/runtime/catalog*.test.ts`・`registry.test.ts`・`plugins/claude/auth-url.test.ts`・`jai/auth-*.test.ts`。
