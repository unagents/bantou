# #107 エージェント接合部の設計

設計問答中。詳細の型・未確定項目は今後決定する。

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
| `agent.getModel()` | 組み込み既定モデルのインスタンス。 |
| `agent.getModel(model)` | 指定されたモデルのインスタンス。 |

### 1.3 モデルの取得

エージェント単位で入口ファイルを分け、manifestに対応するファイルとモデル名・組み込み既定モデルを定義する。ファイルはモデル名に対応する生成関数を直接exportする。

`getModel(modelName)` は対応するファイルを動的importし、モデル名の関数を直接呼び出す。`getModel()` はmanifestの既定モデル名で同じ処理を行う。

```ts
const model = (await import(agentFileURL))[modelName]()
```

返されたmodelはプラグインから取得したモデルインスタンスで、createKurocoへDIする。

## 2. Kuroco によるエージェント実行

### 2.1 責務

- **Bantou**：エージェント・モデルの選択、実行設定の組み立て、既存の会話管理・履歴・UIへの接続。cap／workerのロールは共通のエージェント実体を利用する。
- **Kuroco**： [Claude Agent SDK（TypeScript）](https://code.claude.com/docs/en/agent-sdk/typescript) の設計に寄せた薄い共通ラッパー。DIされたエージェント実装を共通I/Fで利用可能にする。
- **各エージェントプラグイン**：共通I/Fと自エージェント実装の差分を吸収する。Claudeは同SDKのI/Fが基準となるため接合に必要な変換は最小限となる。Codex・JAIはそれぞれのプラグイン内で変換を担う。
- プラグインの取得・モデル選択・DIはLoadAgentとKurocoの生成処理が担う。

### 2.2 インスタンスの生成

```ts
const { query, abort } = createKuroco({
  model,
  resume,             // 既存セッションID
  sessionId,          // 新規IDを明示する場合
  systemPrompt,
  permissionMode,
  mcpServers,
  cwd,
  env,
  allowedTools,
  disallowedTools,
  sandbox,
  outputFormat,
  canUseTool
})
```

各項目の名称・型は [Claude SDK Options](https://code.claude.com/docs/en/agent-sdk/typescript#options) に準拠する。modelのみLoadAgentが返すモデルインスタンスを利用する。

| パラメータ | 内容 |
|---|---|
| `model` | LoadAgentで取得したモデルインスタンス。 |
| `resume` | 既存セッションID。 |
| `sessionId` | 新規セッションIDを明示する場合の値。 |
| `systemPrompt` | システム指示。追加指示はSDKのappend方式。 |
| `permissionMode` | 権限モード。 |
| `mcpServers` | MCPサーバー設定。 |
| `cwd` | 作業ディレクトリ。 |
| `env` | 実行環境変数。 |
| `allowedTools` | 許可ツール。 |
| `disallowedTools` | 禁止ツール。 |
| `sandbox` | サンドボックス設定。 |
| `outputFormat` | 構造化結果の形式。 |
| `canUseTool` | Claude SDKと同様の非同期コールバック。承認・質問を処理する。 |

モデルまたはpermissionModeを変更する場合は、既存セッションIDをresumeに指定して変更後の設定でインスタンスを生成する。

生成時に返す操作：

| メソッド | 内容 |
|---|---|
| `query({ prompt })` | 単発入力または継続入力のストリームを受け取り、構造化メッセージを非同期に返す。 |
| `abort()` | 当該インスタンスの現在のqueryを中断する。中断後に同じインスタンスから次のqueryを実行できる。 |

### 2.3 入出力

```ts
const prompt = [
  { type: 'text', text: 'この画像を確認' },
  { type: 'image', data: base64, mediaType: 'image/png' }
]

for await (const message of query({ prompt })) {
  // 受信メッセージを処理し、ConversationHubへ接続する
}
```

- `prompt`：順序を保持した型付きブロック配列、または継続入力のストリーム。通常ファイルは実行環境に配置し、テキストでパスを参照する。画像入力形式の差分はプラグイン側で吸収する。


#### 受信メッセージ

Claude Agent SDKを基準にした確定メッセージの受信I/F。[メッセージフォーマット定義一覧](./agent-message-formats.md)を参照。各messageは `sessionId` を持つ。応答の完了は `kind: 'result'`、セッションの終了はストリームの終端で判断する。

#### ConversationHub

Bantouが受信メッセージを処理し、ConversationHubに渡す。Hubはイベントに連番を付け、履歴へ記録し、購読者へ配信する。再接続時は未受信のイベントを履歴から取り直す。

#### 未確定項目

- 継続入力時の具体的なストリーム運用とバックグラウンド出力の扱い。
- 中断時の実行中ツール／バックグラウンドタスクの具体的な扱い。

### 2.4 利用順序

```text
loader.load(repo)
loader.listAgents()
agent = loader.getAgent(name)

agent.listModels()
model = await agent.getModel()       // 組み込み既定
model = await agent.getModel(model)  // 指定モデル

const { query, abort } = createKuroco({ model, resume, sessionId, systemPrompt, permissionMode, mcpServers, cwd, env, allowedTools, disallowedTools, sandbox, outputFormat, canUseTool })
query({ prompt })
→ Bantouの既存会話管理
→ ConversationHub
→ UI

// UIの停止操作時
abort()
```
