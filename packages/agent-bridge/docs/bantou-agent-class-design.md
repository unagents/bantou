# #107 エージェント接合部の設計

**設計問答中（2026-12-22 17:45 JST）**。LoadAgentでエージェント・モデルの定義を取得し、Bantouの既存会話管理からKurocoの実行インスタンスを直接利用する。詳細な型や未定項目・実装は今後決定する。

- [現行利用箇所の対応表](./bantou-agent-current-usage.md)：28分類の調査・再確認結果。設計とは独立して維持する。
- 境界調査は別成果物（PR #115）。
- [旧設計書](https://github.com/unagents/bantou/blob/38f979e3b94b1a80855cde7e2687eab0a2c5ec9d/packages/agent-bridge/docs/bantou-agent-class-design.md)・[旧I/F文書](https://github.com/unagents/bantou/blob/38f979e3b94b1a80855cde7e2687eab0a2c5ec9d/packages/agent-bridge/docs/bantou-agent-interface.md)は履歴として保持する。旧設計を新しい定義として流用しない。[17:34の第1イメージ](https://github.com/unagents/bantou/blob/c524c8cf556219087192165092e391a08fb8c0c3/packages/agent-bridge/docs/bantou-agent-class-design.md)も履歴として参照できる。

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

## 2. Kuroco によるエージェント実行

### 2.1 責務境界

```text
Bantou の既存設定／会話管理
    │  repo・agent名・model名に基づく選択
    ▼
LoadAgent
    │  選択された model の定義
    ▼
Kuroco の実行インスタンス
    │  query() の構造化された出力メッセージ
    ▼
Bantou ConversationHub
    │  既存の履歴・購読配信
    ▼
Desktop / Web 等のUI
```

- **LoadAgent**：配布物の取得、検証、ロードと、エージェント・モデル定義の照会。
- **Bantou**：どのエージェント・モデルを使うかをBantouの設定に基づいて選ぶ。実行設定を組み立て、Kurocoに渡す。出力を既存の会話管理・履歴・UIへ接合する。cap／workerはBantou側の利用上のロールであり、エージェント実体を分けない。
- **Kuroco**：エージェント実装ごとの差を吸収する共通の実行I/Fを提供する。モデルへの入力・メッセージの受信・中断等の実行処理を提供する。プロセス制御、認証方式、出力の正規化をBantouへ持ち込まない。

### 2.2 実行インスタンスの生成

LoadAgentで選択したモデル定義をKurocoのインスタンス生成へ渡す。

```text
createKuroco(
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
| `systemInstruction` | システム指示。第1イメージでは空文字列。 |
| `permissionMode` | 未指定（具体定義は未決）。 |
| `mcp` | 未定。 |
| `params` | 未定。 |

生成構文は設計イメージであり現行SDKにこのI/Fがあることを意味しない。モデル定義が実行対象のエージェント情報をどのように参照するかは、詳細I/F設計時に決める。

### 2.3 入出力

入力は `query(prompt)` の共通窓口に一本化する。Bantouはエージェント固有のCLI出力をparseするのではなく、Kurocoが返す構造化メッセージを受け取り、必要なBantou側の処理を行って既存の `ConversationHub` へ渡す。

```text
kuroco.query(
  prompt: [
    { type: 'text', text: 'この画像を確認' },
    { type: 'image', data: base64, mediaType: 'image/png' }
  ]
)
```

`query()` が非同期にメッセージを返す設計を基本案とする。利用イメージ（詳細な戻り値の型は未定）：

```ts
for await (const message of kuroco.query({ prompt })) {
  // Bantou側でメッセージの種類に応じた既存処理と
  // ConversationHubへの接続を行う
}
```

- `prompt` は順序を保持した型付きブロックの配列とする。`type: 'text'` は `text`、`type: 'image'` はBase64の `data` と `mediaType` を持つ。テキストとBase64を同一文字列に混ぜて検出・分離しない（2026-12-22 17:57 JST合意）。独立した `attachments` パラメータは設けない。
- 通常ファイルはBantouの実行環境に置いてテキストブロックからパス参照する。画像入力の下層SDKごとの差異（Base64ブロックやローカルファイルパス等）は各プラグインが吸収する。適切なファイルアクセスと保存・片付けの詳細は後続設計で定義する。
- `outputSchema`：現行の構造化結果のための追加候補。
- `signal`：UI停止に対応するAbortSignalの候補。実行を止める責務はKuroco側。ストリームを読まなくなるだけでは裏の処理を終了したことにならない。

`outputSchema` と `signal` の引数型・必須/任意・適用条件は未確定。Bantouが独自の子プロセス制御用 `interrupt()` を持つ必要はない。実際の処理中断を成立させる共通I/FはKuroco側の設計として扱う。

ターンの終了とストリームの寿命を同一視しない。ターン終了後のサブエージェント等の出力の扱いを後続のKuroco I/F設計で明確にする。

### 2.4 利用順序

```text
loader.load(repo)
loader.listAgents()
agent = loader.getAgent(name)

agent.listModels()
model = agent.getModel()       // 組み込み既定を使う場合
model = agent.getModel(model)  // 指定モデルを使う場合（いずれか一方）

kuroco = createKuroco({ model, systemInstruction, permissionMode, mcp, params })
kuroco.query({ prompt })
→ 構造化された出力メッセージをBantouの既存会話管理へ
→ ConversationHub
→ UI
```

今回の変更は設計方針の文章化のみ。Kurocoの実装自体の変更、Bantouの実装、現行機能の削除、リリースは行わない。
