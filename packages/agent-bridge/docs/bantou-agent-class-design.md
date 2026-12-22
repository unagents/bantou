# #107 エージェント接合部の設計

設計問答中。詳細の型・未確定項目は今後決定する。

[現行利用箇所の対応表（28分類）](./bantou-agent-current-usage.md)／[新設計との対応表](./agent-execution-usage-mapping.md)／[境界調査](https://github.com/unagents/bantou/pull/115)

## 1. LoadAgent

### 1.1 責務

プラグイン配布物の取得・検証・ロード、取得した単一アセット内に含まれる複数のエージェント定義・モデル定義の提供。

### 1.2 I/F

| メソッド | 内容 |
|---|---|
| `load(repo)` | 指定された配布元からプラグインのアセットを1件取得する。そのアセット内の全エージェント定義を参照可能にする。 |
| `listAgents()` | アセットに含まれるエージェント名の一覧。 |
| `getAgent(name)` | 指定名のエージェント定義。 |

取得されたエージェント定義（`agent`）：

| メソッド | 内容 |
|---|---|
| `agent.listModels()` | モデルの表示名と実名のkey/value一覧。 |
| `agent.getModel()` | 組み込み既定モデルのインスタンス。 |
| `agent.getModel(model)` | keyで指定されたモデルのインスタンス。 |

### 1.3 モデルの取得

エージェント単位で入口ファイルを分け、manifestに対応するファイルとモデルの表示名・実名・組み込み既定モデルを定義する。ファイルはモデルのkeyに対応する生成関数を直接named exportする。

`getModel(modelKey)` は対応するファイルを動的importし、keyに対応する関数を直接呼び出す。`getModel()` はmanifestのdefaultModel（key）で同じ処理を行う。

```ts
const model = (await import(agentFileURL))[modelKey]()
```

返されたmodelはプラグインから取得したモデルインスタンスで、createKurocoへDIする。

### 1.4 詳細仕様（独立検証での実装・受入範囲）

2026-12-22 の検証結果（[Kuroco #21](https://github.com/unagents/kuroco/issues/21)、[Draft PR #22](https://github.com/unagents/kuroco/pull/22)）を基準とする。以下は最小接合の確認結果とコード照合による詳細であり、本番統合・配布方式の確定を意味しない。

#### 1.4.1 LoadAgent の境界・型

```ts
// 配布元を指定する値。具体的な型・指定形式は未確定。
type LoadSource = unknown

interface LoadAgent {
  load(repo: LoadSource): Promise<LoadedAgentInfo>
  listAgents(): string[]
  getAgent(name: string): AgentDefinition
}

interface AgentDefinition {
  name: string
  listModels(): Array<{ key: string; value: string }>
  getModel(modelKey?: string): Promise<Model>
}
```

- `repo` はプラグイン配布元を指定する。`versions.json` は持たない。配布元がその時点で提供する配布物を取得し、配布物内の `manifest.json` の `version` をその配布物の版として扱う。過去の版一覧・選択・遡及管理は行わない。配布元の指定形式と検証情報取得方法は未確定。`load` は配布物の取得・検証・配置を行い、そのアセット内の定義を参照可能にする。複数回loadして登録を蓄積する方式ではなく、モデル生成も行わない。
- `LoadedAgentInfo` は取得したアセットのsource、version、target、sha256、archiveのメタデータ。エージェント名・既定モデルはエージェント定義の情報であり、アセット全体のメタデータではない。`version` は取得した配布物のmanifest.versionである。`models` は `agent.listModels()` から取得し、`entry` はLoadAgent内部の配布物解決情報とする。`LoadedAgentInfo` には `models` と `entry` を返さない。検証実装の補助参照 `agent.info()` と `localNodeModules` は検証用であり、上記の必須I/Fには含めない。現行の検証コードが返す `models` と `entry` は、今回の設計修正に合わせて正式実装時に削除する（修正後の返却型は未検査）。
- `Model` はプラグインの生成関数から戻る実体。LoadAgent内でprovider固有のオブジェクトを作り直したり、実行・認証・会話を管理したりしない。型の内部構造は実行側との共通契約で定義する。

#### 1.4.2 配布物の構造

配布物自体に `manifest.json` を1つ持ち、その時点の `version` を記載する。別途 `versions.json` や過去版の一覧を設けない。対応OS/CPU/runtime・検証用digestの取得方法は別途決定する。

アーカイブ直下の manifest.json の構造例（アセット単位のversion、複数のエージェント名と各定義）：

```json
{
  "version": "1.0.0",
  "agents": {
    "agent-a": {
      "entry": "./agent-a.mjs",
      "models": [
        { "key": "Model A", "value": "model-a" },
        { "key": "Model B", "value": "model-b" }
      ],
      "defaultModel": "Model A"
    },
    "agent-b": {
      "entry": "./agent-b.mjs",
      "models": [
        { "key": "Model C", "value": "model-c" }
      ],
      "defaultModel": "Model C"
    }
  }
}
```

- 1アセットに複数のエージェント定義を含める。1回の `load(repo)` の後で `listAgents()` がそのアセットの全エージェント名を返し、`getAgent(name)` が該当する定義を返す。各エージェントは自身の入口ファイル・モデル一覧・組み込み既定モデルを持つ。上記JSONのフィールド表現は構造例であり、複数エージェント入りの実機検査は未実施。
- `version` はその配布物自身の版を示す。エージェント名の検証規則は検証実装の単体agentと同様に、小文字英数字で始まる英数字・ドット・_・- の最大64文字とする候補。入口は配布物内の .mjs、親ディレクトリ参照は禁止。`models` は `{ key: string, value: string }` の配列。`key` は表示名を兼ねる参照キー（同一エージェント内で一意）、`value` は実モデル名。 `value` の重複は許容する。同一実モデルに異なるkeyを複数定義することで別名を用意できる。各keyに対応するnamed exportの内部実装はプラグインの責務とし、規定しない。`defaultModel` は models 内のいずれかのkeyを指定する。実モデル名の変更が参照先の選択に影響しないよう、実行する生成関数はkeyで解決する。入口ファイルの存在も検証する。
- 入口ファイルはモデルのkeyと同じ named export を持つ。default export やプラグイン固有の取得分岐は使用しない。

#### 1.4.3 取得から参照までの処理順序

| 順序 | 処理 | 条件 |
|---:|---|---|
| 1 | 配布元の解決 | `repo` から配布元を解決する。専用の版一覧ファイルは設けない。具体的な取得元I/Fは未確定。 |
| 2 | 配布物の取得対象 | 配布元がその時点で提供するホスト対応の配布物。過去版の一覧取得・選択は行わない。 |
| 3 | アーカイブ取得・SHA-256照合 | 許可済みの取得元から配布物を取得し、実バイトと配布元から得た検証用digestの一致を確認してから展開。 |
| 4 | 展開・manifest検証 | 既存Kurocoのgunzip/tar処理、展開先外へのパス拒否、manifestのversionと各エージェント定義の入口/model/既定モデルを確認。 |
| 5 | 配置 | 一時ディレクトリで書き切り、版＋digest別のローカル配置へ移動し、成功後は取得済みアセット内のエージェント定義を参照可能にする。 |
| 6 | 定義の参照 | listAgentsは取得済みアセット内のエージェント名一覧、getAgentは同じアセット内の指定名のエージェント定義、listModelsはそのエージェントのmodels（表示名と実名のペア一覧）を返す。 |

検証実装の既定上限：アーカイブ32 MiB、展開後64 MiB、200エントリ。これらの数値は実装観測値であり製品の固定値としては未確定。取得先の許可判定は呼出側から渡し、既定はHTTPS不許可。

#### 1.4.4 モデルインスタンスの取得

```ts
await loader.load(repo)
const names = loader.listAgents()
const agent = loader.getAgent(names[0])
const models = agent.listModels()
const model = await agent.getModel() // manifest の既定
// const model = await agent.getModel(models[1].key) // keyを指定
const { query, abort } = createKuroco({ model, ...options })
```

明示指定と既定指定は同じ処理を通る。指定keyがmanifestのmodelsのkeyに存在するか確認し、入口を動的import、keyに対応するnamed exportが関数であることを確認した上で呼び出す。戻り値をそのままDIする。モデル照会でSDKの実行開始はしない。

#### 1.4.5 異常時

| 条件 | 検証実装での識別コード |
|---|---|
| 取得元不正・未対応プロトコル・取得失敗 | invalid_source / unsupported_source / fetch_failed |
| SHA-256不一致 | digest_mismatch |
| manifest不正・agent不一致・展開先外参照 | invalid_manifest / agent_mismatch / unsafe_path |
| サイズ超過 | too_large |
| アセット内にないagent・未知モデル | agent_not_found / model_not_found |
| モデル生成関数のnamed export不足 | model_export_missing |

取得・展開・manifest検証に失敗したアセットは参照可能にしない。既存Kurocoの取得・展開エラーおよびimport・生成時の例外は失敗として扱う。検証実装のエラーコードをここに記録するが、製品共通エラー型の最終決定は別途。

#### 1.4.6 検査結果と適用範囲

| 検査 | 結果（#21/#22の報告・試験コード照合） |
|---|---|
| 正常取得、SHA-256表示、期待digest不一致の拒否、未知の取得元の拒否 | 合格 |
| エージェント・モデル一覧、既定モデル、未知モデルの拒否 | 合格 |
| named exportから生成したモデルをcreateKurocoへDIしてチャットを開始 | 合格（模擬2候補、Claude実CLIは1往復） |
| API一巡／実ブラウザ操作 | Claude候補23/23・22/22、追加候補23/23・22/22（いずれも模擬） |

根拠：[検査報告（5e6c093）](https://github.com/unagents/kuroco/issues/21#issuecomment-7949303093)／[LoadAgent実装](https://github.com/unagents/kuroco/blob/ec95ea53b0bd5ce9ddb569542bce5994ef9ae5fb/examples/verification-web/src/load-agent.mjs)／[API試験](https://github.com/unagents/kuroco/blob/ec95ea53b0bd5ce9ddb569542bce5994ef9ae5fb/examples/verification-web/scripts/e2e-mock.mjs)。検査報告版からPR head ec95ea53への差分ではLoadAgent本体とAPI試験は変更されていない。

**設計修正：** #21/#22の検証コードでは版一覧JSONを利用したが、正式仕様には `versions.json` を採用せず、取得物自身が記載する `manifest.version` を利用する。検証コードは1アーカイブ＝1エージェントをロードしてMapに登録する実装だったが、この方式も正式仕様には採用せず、1アセット内の複数エージェント定義を直接参照する。修正後の複数エージェント取得・manifest検証・返却型について再検査が必要であり、上記の検証結果を変更後の合格とは扱わない。

**未確定・未検査：** Kuroco本体への取り込み、本番同等Bantouへの移植（Bantou #123）、実配布元の取得・更新／再起動後の復元・同時ロード・旧版保持、別OS／CPU／runtime、追加候補の実SDK実行。ローカル依存へのsymlinkは検証限定であり、本番の配布仕様ではない。検証実装はexample内で、Kuroco packagesの正式な実装に昇格していない。個々の異常系・上限値を全網羅で合格したとの扱いにはしない。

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
### 2.5 詳細仕様（Kuroco と agent.mjs の接合）

今回の独立検証環境の実装を基に記載し、ユーザーによる修正を反映する。第1章のアセット構造・モデルkey/valueによる取得およびモデル単位abortに改めた共通契約は別途再検査する。

#### 2.5.0 Kurocoの2つの提供物と依存方向（確定済み規約）

[Kurocoの設計原則 #18](https://github.com/unagents/kuroco/issues/18)および[architecture.md](https://github.com/unagents/kuroco/blob/main/docs/architecture.md)に従う。

| 提供物 | 利用者と依存関係 |
|---|---|
| Kuroco SDK（利用者向け、現runtimeを発展） | Bantou等の利用側がimport。取得・ロード・DI・共通実行I/Fの提供。 |
| Kuroco Plugin Framework（作者向け、現contractを発展） | エージェントpluginがimportし、Kurocoが正本を持つ作者向けI/F、実装支援、共通型、契約適合の検査を利用する。型定義を合わせるだけでは不可。 |

**検査判定の訂正：依存方向は不合格。** 今回のClaude候補および追加候補はPlugin Frameworkをimportしていない。各候補が共通I/Fを独自定義しており、検証WebのKurocoもexample内の試作である。第2.5節の試験結果は接合形状・模擬応答等だけの確認であって、上述の規約の受入合格ではない。正式な作者向けFrameworkの接合、両候補の修正と再検査が必要。Frameworkの具体的なexport名・実装支援I/Fは別途決定する。

#### 2.5.1 agent.mjs（プラグインの入口）

| 項目 | 仕様 |
|---|---|
| モジュール | エージェントごとのESM入口。manifestのentryから取得する。 |
| 公開export | modelsの各keyに対応する生成関数をnamed exportする。default exportや共通getModelを持たせない。 |
| 依存 | Kuroco Plugin Frameworkをimportし、その共通契約・実装支援を使用する（今回の試作は未対応）。 |
| 生成関数 | 引数なしでモデルインスタンスを返す。 |
| モデルインスタンス | 共通のqueryを提供する。各エージェントの実行方式・設定・メッセージとの差分はこの内側で吸収する。 |

```ts
// agent.mjs の外形例（生成関数の内部実装は規定しない）
export function sonnet(): Model {
  // モデルインスタンスを返す
}

// LoadAgent内
const model = (await import(agentFileURL))[modelKey]()
```

```ts
interface Model {
  query(args: {
    prompt: Prompt
    options: Options
  }): AsyncIterable<Message>
  abort(): Promise<void>
}
```

- `Prompt`・`Options`・`Message` は第2.2、2.3節および[メッセージ定義](./agent-message-formats.md)の共通I/F。共通の中断操作はモデルに対する `abort()` のみ。試作のQuery側の中断操作を正式仕様には採用しない。
- `query` の戻りはメッセージを逐次取得できるAsyncIterable。出力の組み立てやSDK出力との差分吸収は各プラグイン内で行い、Kuroco側では加工しない。

#### 2.5.2 Kuroco（薄いラッパー）の処理

```ts
const { query, abort } = createKuroco({ model, ...options })
```

| 操作 | 採用する接合I/F（修正後・再検査前） |
|---|---|
| createKuroco({ model, ...options }) | model.queryを備えたモデル実体を受け取り、optionsを保持する。モデル名やエージェントの種類による分岐はない。 |
| query({ prompt }) | model.query({ prompt, options })を呼び、返されたメッセージストリームをそのまま返す。 |
| abort() | 同じモデルインスタンスのabort()を呼ぶ。Kuroco自体ではプロセスの停止やイベント変換を行わない。 |

処理の接合関係（呼出順）:

```text
Bantou → LoadAgent.getAgent(name).getModel(key)
       → createKuroco({ model, ...options })
       → query({ prompt })
           └─ model.query({ prompt, options })
              └─ 各プラグインが実行・入力変換・出力変換
       ← AsyncIterable<Message>（Kurocoがそのまま返す）
Bantou → abort() → model.abort()
```

#### 2.5.3 ストリームの扱い

- 単発入力は1回の応答の結果で終了。継続入力は `prompt` にAsyncIterableを渡すことで、開いた入力ストリームから追加入力を受け付ける。
- 入力1回ごとの完了は `kind: 'result'`、セッション全体の終了は出力ストリームの終端。中断後も同じセッションで入力できることを模擬環境で確認した。
- Web検証側の `openInput()` はテストのための入力ストリーム作成ヘルパーであり、Kurocoやagent.mjsの必須公開I/Fには含めない。
- 並行queryの制御、異常終了・ストリームの後始末に関する詳細、未対応optionの扱いは各プラグインの接合と実環境での検査を経て判断する。Kuroco側に個別のCLIやSDKを操作する処理は追加しない。

#### 2.5.4 検査結果

| 対象 | 確認結果 |
|---|---|
| Claude候補のagent.mjs | 模擬CLIで7/7、既存CLI実行部の回帰28/28、型検査成功。実CLIで1往復成功。 |
| Kuroco最小接合＋Claude候補 | 模擬API23/23、実ブラウザ22/22。実CLIの小さな1往復成功。 |
| Kuroco最小接合＋別エージェント候補 | 模擬API23/23、実ブラウザ22/22。実SDKへの会話送信未実施。 |

実装・試験の根拠：[Kuroco最小接合](https://github.com/unagents/kuroco/blob/ec95ea53b0bd5ce9ddb569542bce5994ef9ae5fb/examples/verification-web/src/kuroco.mjs)、[Kuroco #21の試験結果](https://github.com/unagents/kuroco/issues/21#issuecomment-7949303093)、[Claude候補PR #121](https://github.com/unagents/bantou/pull/121)。

**未検査：** 本番Bantouへの移植、実環境の継続入力・承認／質問・中断・resume、全モデル・全OS/CPU、画像入力と全optionsの網羅。Claude候補ではsystemPromptのappendのみ対応・画像入力未対応。Codex候補の実検査はない。現在の検証はDraft内の限定試作であり、正式配布版や本番受入の合格を意味しない。

### 2.6 Plugin Frameworkのメッセージ生成I/F（設計案・レビュー対象）

#### 2.6.1 共通モデルと作者向けI/F

Kuroco Plugin Frameworkを実行時にimportして使用する。作者はエージェント固有の実行／イベント変換と中断だけを `PluginImplementation` として実装する。Frameworkはそれを基に `Model` インスタンスの生成関数を提供し、共通messageを生成・検査する処理と出力ストリームを一度だけ実装する。既存の[9種類のMessage型](./agent-message-formats.md)を正本とする。

```ts
interface QueryInput {
  prompt: Prompt
  options: Options
}

interface Model {
  query(input: QueryInput): AsyncIterable<Message>
  abort(): Promise<void>
}

interface PluginImplementation {
  query(input: QueryInput, context: QueryContext): Promise<void>
  abort(): Promise<void>
}

interface QueryContext {
  messages(sessionId: string): MessageWriter
  signal: AbortSignal
}

interface PluginFramework {
  defineModel(create: () => PluginImplementation): () => Model
}
```

- defineModelの戻りは各モデルkeyに対応するnamed export用の生成関数。呼び出されたとき個別のPluginImplementationを生成する。モデルの状態・中断対象はモデルインスタンスごとに分離する。
- Model.queryはFrameworkが作るAsyncIterableを返し、PluginImplementation.queryを開始する。pluginはベンダー固有処理を共通フォーマットへ変換してMessageWriterへ渡す。
- queryの入力には既に合意済みのPrompt/Optionsを用いる。独自引数は追加しない。abortは現在のターンを中断する意思をPluginImplementation.abortへ伝える。queryの出力ストリームや継続入力を閉じる操作ではない。
- context.signalは出力ストリームの終了・消費中止を実装へ伝える内部の通知であり、ユーザーのabortと混同しない。

#### 2.6.2 MessageWriter（9種類のmessageを提供する具体I/F）

```ts
type Payload<T> = Omit<T, 'kind' | 'sessionId'>

interface MessageWriter {
  user_message(body: Payload<UserMessageBody>): Promise<void>
  assistant_block(body: Payload<AssistantBlockBody>): Promise<void>
  tool_call(body: Payload<ToolCallBody>): Promise<void>
  tool_result(body: Payload<ToolResultBody>): Promise<void>
  task(body: Payload<TaskBody>): Promise<void>
  status(body: Payload<StatusBody>): Promise<void>
  context(body: Payload<ContextBody>): Promise<void>
  result(body: Payload<ResultBody>): Promise<void>
  notice(body: Payload<NoticeBody>): Promise<void>
}
```

`*Body`の詳細は[共通message定義](./agent-message-formats.md)を参照し、Framework内で型を一元管理する。以下は既存定義におけるkindと必須情報、各kindの役割。

| kind／メソッド | pluginが提供する必須フィールド（共通kind/sessionIdを除く） | 意味・確認 |
|---|---|---|
| user_message | text, from, queued | ユーザー入力の事実。添付・undeliveredは実情報がある場合だけ。 |
| assistant_block | messageId, index, block, text | text/thinkingの出力、順序とmessageIdを維持。 |
| tool_call | toolUseId, name, input | 実際のツール呼び出し。 |
| tool_result | toolUseId, content, isError | tool_callとの対応IDを維持。拒否・中断・background等は実情報を使用。 |
| task | taskId, phase | taskの開始・更新・通知。実際の関連ツールID等を維持。 |
| status | state | セッション状態。model、permissionMode等は実値がある場合のみ。 |
| context | totalTokens, percentage | 実際のトークンと比率。取得できなければ生成しない。 |
| result | type | success / error / interruptedのターン結果。実測された結果・usage・error等のみ付与。 |
| notice | level, code, text | 情報・警告・エラー通知。 |

- `context.messages(sessionId)` が実際のセッションIDを束縛したMessageWriterを返す。各メソッドはkindとsessionIdを自動付加し、既存の該当Message型の必須フィールド・値の形式を実行時に検査した上で、queryの出力ストリームへ渡す。plugin作者はkind/sessionIdを各messageに手で付与しない。
- 非同期のWriterを呼出順にawaitすることで逐次出力を維持する。型・構造違反は検査失敗として扱い、不足データの推測や偽の成功を生成しない。
- sessionIdは実行実体から確定した値を渡す。セッションID未確定の失敗を架空のIDで補わない。実行時のツールID、タスクID、メッセージIDは改変せず保持する。
- `result` はターン完了を表すだけで出力ストリームを自動終了させない。PluginImplementation.queryが終了した時に出力ストリームを終了させる。入力AsyncIterableが開いている間は追加入力が可能。abortは現ターンの中断を実装へ伝え、以後の入力の処理を可能にする。消費側がストリームを終了した場合はcontext.signalで実行の後始末を通知する。

#### 2.6.3 プラグイン入口での利用方法（外形、内部実装は規定しない）

```ts
import { defineModel } from '@kuroco/contract' // 現行名（正式公開名未確定）

export const sonnet = defineModel(() => ({
  async query(input, context) {
    // provider固有SDKで実行・逐次イベントを受信
    const writer = context.messages(sessionId)
    // 実受信データを共通型へマッピングし、該当kindへ渡す
    await writer.assistant_block({ messageId, index, block: 'text', text })
    await writer.result({ type: 'success', finalText })
    // 継続入力の場合はこの結果の後も入力を処理する
  },
  async abort() {
    // 同じ実行インスタンスの現在のターンを中断
  }
}))
```

上は成功時の出力I/Fを示す外形例であり、provider固有のコードや実際の変数生成は省略している。pluginは所定のkindのbodyを供給し、出力用AsyncIterator・queueを自作しない。

#### 2.6.4 Kuroco SDK（利用側）のI/F

```ts
interface Kuroco {
  query(input: { prompt: Prompt }): AsyncIterable<Message>
  abort(): Promise<void>
}

function createKuroco(options: Options & { model: Model }): Kuroco
```

SDKはDIされたModelのqueryにoptionsを渡し、そのoutput streamを返す。abortはmodel.abortへ委譲するだけ。プラグインごとの実行・出力の処理は作者向けFrameworkとpluginの境界内で完結し、BantouやSDKに個別provider分岐を設けない。SDKの取得・照会I/Fは第1章を使用する。

#### 2.6.5 再検査

両プラグインが作者用Frameworkを実行時にimportし、defineModelが作るModelを入口から返すこと、9種類の出力経路が共通Writerを通ること、kindの型不一致拒否・ID維持・結果とストリーム終端の区別・abort後の継続入力を確認する。実機で未提供のkindやフィールドは未対応として扱い、合成の値で合格を装わない。Kuroco SDK側にはエージェント別の分岐がないことも検査する。

本節は設計レビュー中であり、現実装や合格済みとの扱いはしない。
