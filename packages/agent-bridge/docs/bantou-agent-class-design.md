# #107 エージェント接合部の設計（再整理中）

**未承認・構成整理のみ。** 旧設計の採用または実装を承認するものではない。

設計は以下の2章のみで管理する。公開I/F、責務、利用例を同じ章に集約し、別の文書に同じ定義を書かない。元の現行利用箇所との対応表は [bantou-agent-current-usage.md](./bantou-agent-current-usage.md) に独立させる（担当が切り出し・再検証中）。境界調査は別成果物のまま。旧設計の履歴は [元の設計書](https://github.com/unagents/bantou/blob/38f979e3b94b1a80855cde7e2687eab0a2c5ec9d/packages/agent-bridge/docs/bantou-agent-class-design.md) および [元のI/F文書](https://github.com/unagents/bantou/blob/38f979e3b94b1a80855cde7e2687eab0a2c5ec9d/packages/agent-bridge/docs/bantou-agent-interface.md) に残る。

## 1. LoadAgent

### 1.1 責務

エージェントの配布物を取得し、検証し、ロードする loader。実行インスタンスの操作やモデルからのメッセージの処理とは分離する。

### 1.2 I/F

旧 #107 の設計成果物では loader の外形、具体的なメソッド名、引数、戻り値は定義されていない。

### 1.3 利用例

未定義。実行側と混ぜて架空の呼出例を作らない。

## 2. BantouAgent

### 2.1 責務

- 個別のエージェント実行インスタンスを扱うための窓口。エージェント本体と、その利用上の役割（cap/worker等）は別であり、役割で実体・I/Fを分けない。
- 既存のCLI実行インスタンスに代わって、Bantou側からエージェントへ入力を渡し、エージェントが返すメッセージ等を受ける。
- 認証、プロセスの後始末、ホスト全体の管理、ロードはこのインスタンスの責務に含めない。

### 2.2 I/F（旧成果物の未承認候補）

下表は旧設計書 §2 と旧I/F文書 §4 に重複していた名前を1か所に移したもの。**この一覧を確定仕様としない。** 引数・戻り値・実行時の意味は、既存利用箇所の対応表と利用例の再設計を通じて決める。

| 分類 | 旧候補の名称 | 旧記載の型・引数 |
|---|---|---|
| 生成 | `createBantouAgent` | `BantouAgentOptions` |
| 生成の引数 | `instance` | `AgentInstance` |
| 生成の引数 | `request` | `RunRequest` |
| 生成の引数 | `signal` | `AbortSignal` |
| 属性 | `capabilities` | `HandleCapabilities` |
| 属性 | `events` | `AsyncIterable<RuntimeEvent>` |
| メソッド | `send` | `input: RunInput` → `Promise<SendReceipt>` |
| メソッド | `interrupt` | `()` → `Promise<void>` |
| メソッド | `setModel` | `modelValue: string \| null` → `Promise<void>` |
| メソッド | `setPermissionMode` | `mode: string` → `Promise<void>` |
| メソッド | `close` | `()` → `Promise<void>` |

認証用操作、役割別実行実体、後始末操作、`run.release`、`instructions` 操作、`run.usage` 等は新しい定義として採用しない。既存機能を削除することを意味しない。

### 2.3 利用例

旧案では生成後に `agent.send` で入力し、`agent.events` を読む形だった。生成時と実行中の責務・操作の妥当性は未承認。現在の利用箇所との対応と置換後の呼出例は、独立した対応表の確認後に改めて定義する。旧案のコード抜粋は上記の元の設計書 §1 を参照する。
