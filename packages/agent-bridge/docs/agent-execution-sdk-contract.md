# 共通実行SDK I/F

対象はBantouの[現行28分類](./agent-execution-usage-mapping.md)で必要な実行機能。公開I/Fは [Claude Agent SDK（TypeScript）](https://code.claude.com/docs/en/agent-sdk/typescript) に寄せる。各プラグインがこの共通I/Fに適合し、Kurocoは検証済みプラグインのDIと操作の接続を担う。

## 1. 生成

```ts
type Prompt = ReadonlyArray<
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mediaType: string }
>
type McpServer =
  | { type: 'stdio'; command: string; args?: string[]; env?: Record<string, string> }
  | { type: 'http' | 'sse'; url: string; headers?: Record<string, string> }
type CreateOptions = {
  model: AgentModel
  sessionId?: string
  cwd: string
  systemInstruction?: string
  permissionMode?: string
  allowedTools?: string[]
  disallowedTools?: string[]
  sandbox?: boolean
  mcp?: Record<string, McpServer>
  env?: Record<string, string>
  outputFormat?: { type: 'json_schema'; schema: Record<string, unknown> }
  settings?: Record<string, unknown>
  canUseTool?: CanUseTool
}
function createKuroco(options: CreateOptions): AgentControls
```

| 引数 | 意味・現行の参照 |
|---|---|
| `model` | LoadAgentが取得した実行対象・版と紐付くモデル定義。モデル差替え時は新しい定義を渡す。 |
| `sessionId` | 既存のprovider側セッションID。省略すると新規。Bantouの管理IDとは区別する。 |
| `cwd` | 作業ディレクトリ。現行の対話・worker共通。 |
| `systemInstruction` | 既存system promptへの追加指示。ClaudeはSDKの追加指示設定、各プラグインは相当する実装に接続する。 |
| `permissionMode` | 既存の選択値。各プラグインで対応する動作に変換し、未対応なら明示的に拒否する。 |
| `allowedTools`・`disallowedTools`・`sandbox` | 現行の権限設定を渡す。プラグインが自身の実行系で強制する。 |
| `mcp` | 名前をキーにした現行MCPサーバー設定。SDKの `mcpServers` に相当する。 |
| `env` | 実行に必要なBantouで解決済みの環境変数。配布物取得用の認証は含まない。 |
| `outputFormat` | 現行workerのJSON Schema出力。選択されたプラグインがschemaに適合することを検証し、`run_end.result.structuredOutput` に返す。 |
| `settings` | 現行の起動設定のうち共通引数に該当しない設定を、プラグインが定義する型・既定値に沿って渡す。新しい設定は追加しない。 |
| `canUseTool` | §3の非同期コールバック。 |

既存の `RunRequest`（[contract.ts](https://github.com/unagents/bantou/blob/develop/packages/agent-bridge/src/runtime/contract.ts)）と [worker.ts](https://github.com/unagents/bantou/blob/develop/packages/server/server/utils/bantou/worker.ts#L226-L260) を参照。設定値の組み立てはBantouの既存処理、エージェント別の変換はプラグイン。モデル・permissionMode変更は同じsessionIdで再生成する。新規リセッションではsessionIdを省略する。生成時には実行を開始せず、初回queryで選択済みプラグインをロードして起動する。

## 2. 入力・メッセージ・制御

```ts
type UserInput = { id: string; prompt: Prompt }
type AgentControls = {
  query(input: { prompt: Prompt | AsyncIterable<UserInput> }): AsyncIterable<AgentMessage>
  abort(): Promise<void>
  close(): Promise<void>
}
const { query, abort, close } = createKuroco(options)
```

対話：入力キューをBantouに置き、Claude SDKの[streaming input](https://code.claude.com/docs/en/agent-sdk/streaming-vs-single-mode)と同様に入力の非同期列を1回のqueryに渡す。画面からの追加発言は同じ入力列に投入する。

```ts
const stream = query({ prompt: inputQueue.messages() })
for await (const message of stream) {
  handleMessage(message) // 既存会話管理 → ConversationHub
}
// 発言時: inputQueue.push({ id, prompt })
// ターン中断時: await abort()
// セッション停止・再生成時: await close()
```

- `inputQueue` はBantouの入力管理。IDは発言ごとに生成し、受理・開始・未配信の既存管理と紐付ける。
- 入力の受理確認と処理開始を区別する。プラグインが受理を確認した時に `user_message`（`inputId` を含む）を返す。未配信は同じIDで `undelivered: true`。プラグイン固有のIDは対応するプラグイン内で変換し、Bantouは表示メタデータ・sent-logを元の入力から補う。Claudeは入力UUIDとSDKのuser-message replayを使用する。
- `turn_end` はターンの終了。入力列が開いている間は出力を読み続け、サブエージェント・バックグラウンドのtaskを既存のkindで随時受信する。
- 1インスタンスに同時に1つの出力ストリーム。別セッションは別インスタンス。
- `abort()` は現在のターンの中断。成功時は実際の処理停止を確認し `turn_end`（interrupted）で確定する。対話ストリームとセッションは保持する。待機中・既に中断済みなら処理なし。
- `close()` はセッション自体の終了。入力・保留中の質問・エージェントの実行を終了し、最終メッセージまで読み取り可能にする。終了は `run_end` を1回返して確定する。後続の再生成はその終了を待って行う。
- 有限入力のqueryでは `run_end` が1回返り、ストリームは閉じる。中断後もcloseしていないインスタンスは次のqueryをセッションの続きとして実行できる。
- 各プラグインが実際の停止、子プロセスがある場合の後始末、結果変換、再開を実装する。停止の成否を隠さない。予期しない終了はBantouの既存復帰処理が扱う。

Worker：同じ生成・queryを有限入力で使用。既存のworkerタイマーが期限でabortとcloseを行い、run_endの結果を既存のServer処理で利用する。

```ts
const { query, abort, close } = createKuroco({
  ...options,
  outputFormat: { type: 'json_schema', schema: workerSchema }
})
try {
  for await (const message of query({ prompt })) {
    if (message.kind === 'run_end') {
      useResult(message.result)
      break
    }
  }
} finally {
  await close()
}
```

メッセージ型は [Bantouの現行runtime/events.ts](https://github.com/unagents/bantou/blob/develop/packages/agent-bridge/src/runtime/events.ts) の確定メッセージ14分類を共通契約側に移植（[設計本体](./bantou-agent-class-design.md)の受信メッセージ表）。フィールド・意味は維持し、入力ID照合に必要な項目のみ追加する。各プラグインがSDK出力または実行系の出力から変換する。Bantouが作るask・ask_resolvedやユーザー表示属性は会話管理が補う。実行系を入れ替えてもUI向けkindは変わらない。

## 3. 承認・質問

`canUseTool` は [Claude SDKのCanUseTool](https://code.claude.com/docs/en/agent-sdk/typescript#canusetool) と同じ非同期コールバックの考え方を使う。

```ts
type CanUseTool = (
  toolName: string,
  input: Record<string, unknown>,
  options: {
    requestId: string
    kind: 'permission' | 'question' | 'plan'
    signal: AbortSignal
    suggestions?: readonly unknown[]
    description?: string
  }
) => Promise<
  | { behavior: 'allow'; updatedInput?: Record<string, unknown>; updatedPermissions?: readonly unknown[] }
  | { behavior: 'deny'; message?: string }
>
```

| kind | 入出力 |
|---|---|
| permission | 確認対象のツール名・入力。許可／拒否で回答。今後も許可する選択時は当該要求のsuggestionsに対応するupdatedPermissionsを返す。 |
| question | input.questionsは質問文・見出し・選択肢（label・description）・multiSelectを持つ現在の質問形式。選択または自由記述をupdatedInput.answers（質問文→回答／複数回答）に返す。拒否は質問の取消。 |
| plan | 現行の計画確認。許可／拒否で回答する。 |

ClaudeはSDKのcanUseTool・AskUserQuestion等に接続し、Codex・JAIは自身の承認／質問形式を変換する。許可に関する判断はBantouの既存AskBrokerが行う。

```ts
const canUseTool: CanUseTool = async (toolName, input, request) => {
  // 既存のapprovalBridge / AskBrokerで表示・回答・取消を管理
  return askBrokerAnswer(toolName, input, request)
}
```

既存実装：[approvalBridge](https://github.com/unagents/bantou/blob/develop/packages/center/src/conversation/agent-conversation.ts#L73-L105)、[GraphQLの回答操作](https://github.com/unagents/bantou/blob/develop/packages/center/src/graphql/resolvers/conversation.ts#L166)。 callbackは実行を待機させるが出力の読み取りを止めない。Bantouがask・ask_resolvedをHubへ1回ずつ送る。requestIdとsignalで重複・取消を扱い、終了後の回答を適用しない。無人workerの確認要求は既存の方針どおり拒否する。承認の永続化をプラグインが対応する場合は提示されたsuggestionsだけを適用する。

## 最小受入条件

- Claude・Codex・JAIで同一I/Fにより対話、新規／再開、モデル・権限変更、追加指示、MCP、画像が現行機能と同じ結果になる。
- 同一対話に追加発言でき、ターン終了後のtask通知も消えない。中断後に会話を続けられる。停止時には保留中の入力・質問・実行が残らない。
- 許可／拒否・質問の選択／自由記述・取消と現行の今後も許可の処理が反映される。
- Serverのworkerで構造化結果、期限、中止、異常終了、既存の結果報告が維持される。現行のプロセス管理・診断ログ・再開について実際の置換経路を通して確認する。
- UIと既存履歴を使い、3エージェントの共通動作を比較する。現行28分類以外のSDK機能追加は対象にしない。
