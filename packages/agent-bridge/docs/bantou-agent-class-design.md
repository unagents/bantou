# #107 エージェント接合部の設計

Bantouの現行機能に必要な接合設計。

[現行利用箇所の対応表（28分類）](./bantou-agent-current-usage.md)／[新設計との対応表](./agent-execution-usage-mapping.md)／[境界調査](https://github.com/unagents/bantou/pull/115)

## 1. LoadAgent

### 1.1 責務

プラグイン配布物の取得・検証・ロード、エージェント定義・モデル定義の提供。

### 1.2 I/F

| メソッド | 内容 |
|---|---|
| `load(repo)` | 指定された配布元からプラグインのアセットを取得する。 |
| `listAgents()` | アセットに含まれるエージェント名の一覧。 |
| `getAgent(name)` | 指定名のエージェント定義。 |

取得されたエージェント定義（`agent`）：

| メソッド | 内容 |
|---|---|
| `agent.listModels()` | モデル名の一覧。 |
| `agent.getModel()` | 組み込み既定モデルの定義。 |
| `agent.getModel(model)` | 指定されたモデルの定義。 |

## 2. Kuroco によるエージェント実行

### 2.1 責務

- **Bantou**：エージェント・モデルの選択、実行設定の組み立て、既存の会話管理・履歴・UIへの接続。cap／workerのロールは共通のエージェント実体を利用する。
- **Kuroco**： [Claude Agent SDK（TypeScript）](https://code.claude.com/docs/en/agent-sdk/typescript) の設計に寄せた薄い共通ラッパー。DIされたエージェント実装を共通I/Fで利用可能にする。
- **各エージェントプラグイン**：共通I/Fと自エージェント実装の差分を吸収する。Claudeは同SDKのI/Fが基準となるため接合に必要な変換は最小限となる。Codex・JAIはそれぞれのプラグイン内で変換を担う。
- プラグインの取得・モデル選択・DIはLoadAgentとKurocoの生成処理が担う。

### 2.2 インスタンスの生成・制御

引数・入力ストリーム・中断・終了・承認コールバックの型定義は [共通実行SDK I/F](./agent-execution-sdk-contract.md) を正とする。

```ts
const { query, abort, close } = createKuroco({
  model, sessionId, cwd, systemInstruction, permissionMode,
  allowedTools, disallowedTools, sandbox, mcp, env,
  outputFormat, settings, canUseTool
})
```

モデルまたはpermissionModeを変更する場合は、既存sessionIdと変更後の設定を指定してインスタンスを生成する。

### 2.3 入出力

対話ではBantouの入力を非同期列として `query` へ渡し、セッション終了まで出力を受信する。単発のworkerは1つのpromptを渡す。promptは順序を保持したテキスト・画像のブロック配列。

```ts
for await (const message of query({ prompt: inputQueue.messages() })) {
  // message.kind に応じて処理し、ConversationHubに渡す
}
```

#### 受信メッセージ

確定本文のメッセージ、ツール・タスク・質問・状態・使用量等を発生順に受信する。既存のkindとフィールドを引き継ぎ、受信ごとに `message.kind` で処理を分岐する。

| kind | Bantou側の現行処理目的 |
|---|---|
| `user_message` | ユーザー発言の記録、ターン開始 |
| `assistant_block` | 確定した本文・思考の表示、履歴 |
| `tool_call` | ツール開始の表示、実行状態の追跡 |
| `tool_result` | ツール呼出IDとの対応、結果表示・状態更新 |
| `task` | サブエージェント・バックグラウンド作業の進捗 |
| `ask` | 承認・質問・計画を画面に表示し回答待ちへ |
| `ask_resolved` | 対応する問いの回答済み・取消の反映 |
| `status` | セッションの起動・稼働・待機等の状態管理 |
| `context` | コンテキスト使用量の表示 |
| `provider_session` | エージェント側セッションIDの保存・引継ぎ |
| `divider` | 会話の区切り、再起動等の表示 |
| `turn_end` | 1回の応答の完了／失敗／中断 |
| `run_end` | 実行の終端と最終結果 |
| `notice` | 通知・警告・エラーの表示 |

既存型：[runtime/events.ts](https://github.com/unagents/bantou/blob/develop/packages/agent-bridge/src/runtime/events.ts)。

#### ConversationHub

Bantouが受信メッセージを処理し、ConversationHubに渡す。Hubはイベントに連番を付け、履歴へ記録し、購読者へ配信する。再接続時は未受信のイベントを履歴から取り直す。

### 2.4 利用順序

```text
loader.load(repo)
loader.listAgents()
agent = loader.getAgent(name)

agent.listModels()
model = agent.getModel()       // 組み込み既定
model = agent.getModel(model)  // 指定モデル

const { query, abort, close } = createKuroco(options)
query({ prompt: inputQueue.messages() })
→ Bantouの既存会話管理
→ ConversationHub
→ UI

// UIの停止操作時
abort()
// セッション終了時
close()
```
