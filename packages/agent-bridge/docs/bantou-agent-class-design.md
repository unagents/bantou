# #107 エージェント接合部の設計

**設計問答中（第1イメージ、2026-12-22 17:34 JST）**。以下は光部さんが指定した外形。詳細な型・未定項目・実装は今後決定する。

- [現行利用箇所の対応表](./bantou-agent-current-usage.md)：28分類の調査・再確認結果。設計とは独立して維持する。
- 境界調査は別成果物（PR #115）。
- [旧設計書](https://github.com/unagents/bantou/blob/38f979e3b94b1a80855cde7e2687eab0a2c5ec9d/packages/agent-bridge/docs/bantou-agent-class-design.md)・[旧I/F文書](https://github.com/unagents/bantou/blob/38f979e3b94b1a80855cde7e2687eab0a2c5ec9d/packages/agent-bridge/docs/bantou-agent-interface.md)は履歴として保持する。旧設計を新しい定義として流用しない。

## 1. LoadAgent

### 1.1 責務

プラグイン配布物を取得・検証・ロードする loader。取得したアセットに含まれるエージェント定義を選択できるようにする。エージェント実行インスタンスとは別。

### 1.2 I/F

| メソッド | 内容 |
|---|---|
| `load(repo)` | `repo` を指定し、プラグインのアセットを取得する。 |
| `listAgents()` | 取得したアセットに含まれるエージェント名の一覧を取得する。 |
| `getAgent(name)` | 指定した名前のエージェント定義を取得する。 |

取得されたエージェント定義（`agent`）の操作：

| メソッド | 内容 |
|---|---|
| `agent.listModels()` | エージェントのモデル名一覧を取得する。 |
| `agent.getModel()` | エージェントに組み込まれている既定モデルの定義を取得する。 |
| `agent.getModel(model)` | 指定されたモデルの定義を取得する。 |

## 2. BantouAgent

### 2.1 責務

個別のエージェント実行インスタンス。LoadAgentで取得したエージェント定義から選択したモデル定義を生成時に渡す。cap／workerは利用上のロールであり、実体・I/Fは共通。認証・ロード・プロセスの後始末は責務外。

### 2.2 生成パラメータ

```text
BantouAgent(
  model: model,
  systemInstruction: "",
  permissionMode: 未指定,
  mcp: 未定,
  params: 未定
)
```

| パラメータ | 内容 |
|---|---|
| `model` | `agent.getModel()` または `agent.getModel(model)` で取得したモデル定義。 |
| `systemInstruction` | システム指示。初期イメージでは空文字列。 |
| `permissionMode` | 未指定（具体の定義は未決）。 |
| `mcp` | 未定。 |
| `params` | 未定。 |

### 2.3 利用順序（第1イメージ）

```text
loader.load(repo)
loader.listAgents()
agent = loader.getAgent(name)

agent.listModels()
model = agent.getModel()       // 組み込み既定
model = agent.getModel(model)  // 指定モデルの場合

BantouAgent(
  model: model,
  systemInstruction: "",
  permissionMode: 未指定,
  mcp: 未定,
  params: 未定
)
```

これは呼出し順序のイメージであり、具体的な生成構文・同期/非同期・型は未確定。BantouAgentの生成後の操作は別途定義する。
