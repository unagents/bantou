# #107 エージェント接合部の設計（再整理中）

**未承認・構成整理のみ。** 旧設計の採用または実装を承認するものではない。

設計は以下の2章のみで管理する。公開I/F、責務、利用例を同じ章に集約し、別の文書に同じ定義を書かない。元の現行利用箇所との対応表は [bantou-agent-current-usage.md](./bantou-agent-current-usage.md) に独立させる（担当が切り出し・再検証中。このブランチの時点では未作成で、リンク先は無い）。境界調査は別成果物のまま（PR #115 の `packages/agent-bridge/docs/bantou-agent-survey/`。このブランチには無い）。旧設計の履歴は [元の設計書](https://github.com/unagents/bantou/blob/38f979e3b94b1a80855cde7e2687eab0a2c5ec9d/packages/agent-bridge/docs/bantou-agent-class-design.md) および [元のI/F文書](https://github.com/unagents/bantou/blob/38f979e3b94b1a80855cde7e2687eab0a2c5ec9d/packages/agent-bridge/docs/bantou-agent-interface.md) に残る。

旧成果物に在り、この文書へ移していない内容（参照は上の固定コミット。採用・不採用は未決）:

- 寿命と所有（旧設計書 §2.1）、識別子（旧I/F文書 §3）、出力の種類ごとの表（旧I/F文書 §4.3、旧設計書 §4）、状態・操作・エラーの意味（旧I/F文書 §5）
- 操作ごとの対応表・28項目・付録Aの再分類（旧設計書 §3・§5・§6、旧I/F文書 §6・付録A）。対応表の独立ファイルの担当範囲
- 責務の境界の表（旧I/F文書 §7）、既に決まっている機能要件3件（旧設計書 §7、旧I/F文書 §4.6）、既存互換の受入条件（旧I/F文書 §8）
- 未検証・判断を仰ぐ事5点（旧設計書 §8.2）、独立レビューの結果（旧設計書 §9）

## 1. LoadAgent

### 1.1 責務

エージェントの配布物を取得し、検証し、ロードする loader。実行インスタンスの操作やモデルからのメッセージの処理とは分離する。

旧 #107 の設計成果物に `LoadAgent`・loader の名称は無い。対応する記述は、旧I/F文書 §7 の表で「配布物の取得・検証・ロード」を実行部の責務に置いた1か所だけ。上の責務文は旧成果物からの移記ではなく、光部さんが確定した説明（2026-12-22、サム経由）。I/F と利用例は下のとおり未定義。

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
| 生成 | `createBantouAgent` | `options: BantouAgentOptions` → `BantouAgent` |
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

上の語のうち `run.release`・`run.usage` は、旧成果物の2文書にその名前では出てこない。旧成果物が足さない物・撤回した物として挙げていた名前は、`query`・`answerAsk`・`pendingAsks`・`runId`・`runToken`・`turnId`・`state`・`usage()`・`conversationRef`・`ready`・`released`・`availability`・`models`・`auth`・`history`・`terminate`、独自の event・結果・エラーコードの型（旧設計書 §2.3）と、`BantouAgentRun`・`BantouAgentAuthService`・`BantouAgentDeps`・`AgentRunState`・`AgentErrorCode`（旧設計書 §8.1）。旧成果物での `instructions` は生成の引数 `request.instructions`（旧設計書 §5 #17）と、Bantou 側の session 設定 `setInstructions`（旧設計書 §6.2、旧I/F文書 付録A.3）で、BantouAgent の操作としては挙げていない。

旧候補のうち、追加の設計決定（#107 のコメント、2026-12-22 16:27・16:28 JST）と突き合わせて未決のまま残る点。ここでは決めない。

- `request`（`RunRequest`）は既存の契約で `mode` を含み（`agent-bridge/src/runtime/contract.ts:115`）、旧案は生成時に `mode: "interactive"`／`mode: "worker"` を渡していた（旧設計書 §1.1・§1.2、旧I/F文書 §4.1）。これは旧案の歴史上の記載で、2.1 の役割と実体の分離を表す物ではない。
- 旧案は `request.hooks`（`onSpawn`・`onExit`・`onRawLine`）で子の pid と子の終わりを利用側へ渡していた（旧設計書 §3）。後始末を共通実行部の責務とする決定との整合は未決。
- 旧案の外形は既存の `AgentHandle` とほぼ同じ形で、別の型として置く価値は判断待ちだった（旧設計書 §8.2 の 4）。
- 問い（承認・質問・計画）には公開の操作が無く、所有者が `instance` を作る時に渡す `ToolApproval` が答えの道だった（旧設計書 §3 の末尾、旧I/F文書 §4.4）。

### 2.3 利用例

旧案の利用例は2つ（旧設計書 §1.1 Center の会話、§1.2 Server の Worker）。会話は生成後に `agent.send` で入力して `agent.events` を読み、要る時に `interrupt`・`setModel`・`setPermissionMode`、止める時に `close` を呼ぶ形。Worker は最初の入力を生成時の `request.input` で渡して `send` を呼ばず、`agent.events` を `run_end` まで読んで `close` する形だった。この2つは旧案の歴史上の例として記すだけで、2.1 の役割と実体の分離を表す物ではなく、採用する利用例でもない。生成時と実行中の責務・操作の妥当性は未承認。現在の利用箇所との対応と置換後の呼出例は、独立した対応表の確認後に改めて定義する。旧案のコード抜粋は上記の元の設計書 §1 を参照する。
