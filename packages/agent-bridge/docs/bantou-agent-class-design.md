# BantouAgent のクラス設計（#107）

## 1. 目的と範囲
- [bantou-agent-interface.md](./bantou-agent-interface.md)（#103。以下「I/F 文書」）が決めた外部I/Fを、Bantou の中のどのクラスが実装し、現行の利用箇所がどのクラスのどのメソッドへ置き換わるかを決める。
- 決める事: クラスの構成、責務、依存と所有、公開する物と隠す物、メソッドの名前・引数・戻り値、状態を持つ属性と持ち主、生成と破棄、同時に呼ばれた時の扱い、エラーと event の扱い、現行の利用箇所の置換先。
- 決めない事: 実装のコード、`exports`・`package.json` の変更、実行基盤そのもの、エージェントの取得・ロード・manifest の解釈、CLI／SDK ごとの変換、process の管理。この文書はそれらを作り直さず、構成時に注入される物として扱う。
- 型と操作の意味は I/F 文書の 4 章・5 章が正本。この文書の TypeScript は設計の証拠で、実装のコードではない。I/F 文書と食い違う時は I/F 文書が正しい（この Issue で直した 3 点は 10 章）。
- 位置（`file:行`）は I/F 文書の付録A と同じ基点 `e4cc39e9` の行。確かめた develop の基点は `df0dae40`。

## 2. クラスの構成
```
Center / Server（それぞれの process の構成の根）
    └── BantouAgent : BantouAgents            host の process 1 つに 1 個
          ├── auth : BantouAgentAuthService   BantouAgent 1 個に 1 個
          └── start(...) -> BantouAgentRun : AgentRun
                 └── 論理の実行 1 つの状態・入出力・寿命（start 1 回に 1 個）
```

| クラス | 実装する契約（I/F 文書） | 数 | 作る所 | 利用側が受け取る型 |
|---|---|---|---|---|
| `BantouAgent` | `BantouAgents`（4.1） | host の process に 1 個 | Center・Server の構成の根で 1 回 | `BantouAgents` |
| `BantouAgentRun` | `AgentRun`（4.3） | `start` 1 回に 1 個 | `BantouAgent.start` の中だけ | `AgentRun` |
| `BantouAgentAuthService` | `BantouAgentAuth`（4.6） | `BantouAgent` に 1 個 | `BantouAgent` の構成の時 | `BantouAgentAuth`（`agents.auth`） |

- クラスは 3 つだけ。画面・GraphQL・Worker・共通コードの為の、実行の方式ごとのクラスは作らない。エージェントが替わっても、利用側が触る型は上の 3 つの契約のまま。
- 利用側はクラスの名前を知らない。構成の根が作った 1 個を、契約の型（`BantouAgents`）で注入してもらう。`new` を呼ぶのは構成の根（生成窓口の中）と `BantouAgent` だけ。
- 所有: `BantouAgent` が `BantouAgentAuthService` と、生きている `BantouAgentRun` の表を持つ。`BantouAgentRun` を操作する参照は、`start` を呼んだ利用側が持つ（session・一時チャット・Worker の実行の記録と結び付けるのは Bantou。I/F 文書 7章）。

構成の根に当たる今の位置（実行部を作っている所）: Center は `center/src/agents/registry.ts:45`（`sharedRegistry`）、Server は `server/server/utils/bantou/agents.ts:95`。どちらも `createBuiltinRegistry` を呼んでいる。

### 2.1 置く場所と公開の範囲（予定。この Issue では file を作らない）
| 予定の path（`packages/agent-bridge/src/bantou-agent/`） | 中身 | 外へ出すか |
|---|---|---|
| `types.ts` | I/F 文書 4 章・5 章の型（`BantouAgents`・`AgentRun`・`BantouAgentAuth`・`AgentStartRequest`・`AgentEvent`・`AgentErrorCode` など） | 出す（利用側の契約） |
| `bantou-agent.ts` | `BantouAgent` | クラスは出さない |
| `agent-run.ts` | `BantouAgentRun` | クラスは出さない |
| `agent-auth.ts` | `BantouAgentAuthService` | クラスは出さない |
| `index.ts` | 契約の型の再 export と、生成窓口 1 つ | 出す |

```ts
// index.ts（予定）。外から見えるのはこれだけ。
export type * from './types';
/** 構成の根が 1 回だけ呼ぶ。deps は実行に要る機能の注入で、形はこの文書で決めない。 */
export function createBantouAgent(deps: BantouAgentDeps): BantouAgents;
```
- 外には `./bantou-agent` の契約の型と生成窓口だけを出す。既存の実行部（`runtime/`・plugin）への繋ぎ方は 3 クラスの private に閉じ、利用側から import できない形にする。
- `BantouAgentDeps` は、実行に要る機能を構成の時に渡す為の型。中身（何を幾つ渡すか）は実装の Issue と実行基盤の側で決まり、この文書は決めない。利用側の操作ではないので契約にも入らない（I/F 文書 6.1 の `CliLauncher`・`HostFs`・`AgentDeps` と同じ扱い）。

## 3. クラスごとの定義

### 3.1 BantouAgent（公開の操作の窓口）
```ts
class BantouAgent implements BantouAgents {
  readonly auth: BantouAgentAuth;                 // 実体は BantouAgentAuthService

  availability(agentId: string, opts?: { profile?: string; env?: Record<string, string> }): Promise<AgentAvailability>;
  models(agentId: string, opts?: { profile?: string }): Promise<Result<AgentModelList>>;
  start(request: AgentStartRequest, signal?: AbortSignal): AgentRun;      // 実体は BantouAgentRun
  terminate(runToken: string): Promise<Result<{ wasRunning: boolean }>>;
  history(agentId: string, query: { conversationRef: string; cwd: string; profile?: string; maxBytes?: number }): Promise<Result<AgentHistory>>;

  // private
  #deps: BantouAgentDeps;                         // 注入された実行の機能
  #liveRuns: Map<string, BantouAgentRun>;         // runToken → この host で生きている run
}
```
| 項目 | 決め |
|---|---|
| 責務 | I/F 文書 4.1 の 6 つ（`availability`・`models`・`start`・`terminate`・`history`・`auth`）を全部実装する。host が決めた値（`agentId`・モデル・`profile` の参照・env・追加の指示・MCP・許可）を引数で受け、そのまま使う |
| 持たない責務 | 設定・選択・同期。モデルや許可の選び方、env の filter、結果の覚え、session、queue、lock は Bantou の側（I/F 文書 7章）。自分へ移さない |
| 依存 | 注入された実行の機能（`#deps`）だけ。Center・Server・画面の code を import しない |
| 状態 | `#liveRuns`（`terminate` が「この host で生きている run なら `close()` と同じ」を満たす為）。`availability`・`models` の結果は覚えない（覚えは呼ぶ側） |
| 生成 | 構成の根が `createBantouAgent` を 1 回呼ぶ。Center と Server は別の process なので、それぞれ 1 個 |
| 破棄 | 公開の破棄の操作は足さない（I/F 文書 4.1 に無い）。host が終わる時は、利用側が自分の持つ run を全部 `close` し、`released` を待つ。落ちて残った実行は、次の起動で保存済みの `runToken` を `terminate` に渡して止める。process が終わる時の同期の止め（現行 `center/src/daemon.ts:610`・`:659` の `killAllSync`）は公開の操作にせず、注入された実行の機能の側の終了の処理に置く（I/F 文書 A.3 の「同期の止めは BantouAgent の終了の処理」） |
| エラー | 予期できる失敗は投げずに値で返す（I/F 文書 2章 3）。`availability` は `available:false`、`models`・`terminate`・`history` は `Result`、`start` の失敗は投げずに run の `ready`（`ok:false`）と `run_end` で返す |

`start` の中で行う事（順）: `runId` と `runToken` を振る → `BantouAgentRun` を作る → `#liveRuns` に入れる → run を返す（ここまで同期で、起動を待たない）。起動は run の中で進み、結末は `ready`。`released` が決まった時に `#liveRuns` から外す。

`terminate(runToken)`: `#liveRuns` に在れば、その run の `close()` と同じ（`run_end` は 1 回、`outcome` は `closed`）で `wasRunning:true`。無ければ、前の host の process が残した実行として注入された機能に止めさせる。止める物が無ければ `ok`（`wasRunning:false`）。札から実行をどう探すかは実行の機能の側で、利用側にも、この設計にも出さない。

### 3.2 BantouAgentRun（論理の実行 1 つ）
```ts
class BantouAgentRun implements AgentRun {
  readonly runId: string;
  readonly runToken: string;
  readonly ready: Promise<Result<{ capabilities: AgentCapabilities }>>;
  get state(): AgentRunState;
  get capabilities(): AgentCapabilities | null;
  get conversationRef(): string | null;
  readonly events: AsyncIterable<AgentEvent>;
  readonly result: Promise<AgentRunResult>;
  readonly released: Promise<void>;

  send(input: AgentInput): Promise<SendReceipt>;
  interrupt(): Promise<Result<void>>;
  setModel(model: string | null): Promise<Result<{ effective: 'now' | 'next_turn' }>>;
  setPermissionMode(mode: string): Promise<Result<{ effective: 'now' | 'next_turn' }>>;
  pendingAsks(): AgentAsk[];
  answerAsk(askId: string, answer: AskAnswer): Result<void>;
  usage(): AgentUsage | null;
  close(how?: { restarting?: boolean }): Promise<void>;

  // private（外から触れない。持ち主はこの run）
  #state: AgentRunState;
  #capabilities: AgentCapabilities | null;
  #conversationRef: string | null;
  #pendingAsks: Map<string, AgentAsk>;
  #usage: AgentUsage | null;
  #ended: boolean;                 // run_end を出したか（1 回だけ）
  #closing: Promise<void> | null;  // 進行中の close（何度呼んでも同じ物）
}
```
| 項目 | 決め |
|---|---|
| 責務 | 実行 1 つの状態・入出力・寿命。I/F 文書 4.3 の readonly の属性 9 つと操作 8 つを全部持つ |
| 識別 | `runId` と `runToken` は論理の実行の識別子。会話の id（`conversationRef`）とも turn の id（`turnId`）とも別。1 つの run に turn は幾つも在る。process の寿命と turn の寿命を同じに扱わない（自動の起こし直しで process が替わっても run は同じ。I/F 文書 5.1） |
| 状態の持ち主 | `state`・`capabilities`・`conversationRef`・残っている問い・最新の使用量・終端の印は run が持つ。利用側は読むだけ。session との結び付け、Hub の `seq`・`epoch`、問いの回答者と先着、入力の lock は run が持たない（Bantou） |
| 依存 | 構成の時に `BantouAgent` から渡された実行の機能だけ。共通の形になった状態・event・結果を受け取り、契約の形で出す |
| 持たない責務 | 生の出力の解析、PID の管理、エージェントごとの分岐。これらは注入される実行の機能の内側で、run の公開の面にも、利用側のクラスにも入れない |
| 生成 | `BantouAgent.start` だけが作る。利用側は作れない |
| 終わり | 終端（`closed`・`failed`）で `run_end` を 1 回出し、`result` が同じ値で決まる。資源が全部片付いた時に `released` が決まる（`run_end` より後になり得る） |
| 再利用 | しない。終端の run は二度と動かない。続けたい時は、利用側が `conversationRef` を `resume` に入れて `BantouAgent.start` を呼び、新しい run を得る。終端の後も属性（`state`・`conversationRef`・`result`）は読める |
| エラー | 操作の失敗は値（`SendReceipt` の `accepted:false`、`Result` の `ok:false`）。実行の失敗は `turn_end`・`run_end` の `error`。code は I/F 文書 5.2・5.3 のとおり |

event の約束（I/F 文書 4.4 の順序、結果の無い Tool Call を閉じる事、`run_end` が 1 回である事）を満たして出すのは、この run の公開の契約。利用側のクラスは Tool Call をまとめ直したり閉じたりしない。

### 3.3 BantouAgentAuthService（ログインの 1 回ずつの操作）
```ts
class BantouAgentAuthService implements BantouAgentAuth {
  status(agentId: string, profile: string): Promise<Result<{ loggedIn: boolean; account?: string }>>;
  beginLogin(agentId: string, profile: string): Promise<Result<AuthAttempt>>;
  submitCode(attemptId: string, code: string): Promise<Result<AuthAttempt>>;
  cancelLogin(attemptId: string): Promise<Result<AuthAttempt>>;
  attempt(attemptId: string): AuthAttempt | null;
  submitCredential(agentId: string, profile: string, credential: string): Promise<Result<void>>;
  logout(agentId: string, profile: string): Promise<Result<void>>;

  // private
  #attempts: Map<string, AuthAttempt>;   // attemptId → 今の状態（終わった試みは attempt() が読める間だけ）
}
```
| 項目 | 決め |
|---|---|
| 責務 | I/F 文書 4.6 の 7 つを全部持つ。ログインの試み 1 回の実行をまとめる |
| 独立 | session・run と関わらない。`BantouAgentRun` を参照しない |
| 持たない責務 | 試みの同時の数と上限、`profile`（置き場）の登録と削除、画面の為の状態と期限の管理、結果の覚え。これらは Bantou の既存のログイン管理（`AgentLoginManager`・名前つき agent）に残す |
| 秘密 | 資格情報の本体を、結果・`message`・`log`・`notice` に出さない。`deviceCode` と `expiresAt` は画面へ返す為だけの値で、診断の log・保存する記録・会話の出力に出さない（I/F 文書 4.6） |
| エラー | `ok:false` は未対応・`unknown_agent`・`invalid_request`・`permission_denied`・`internal_error` だけ。試みの失敗・時間切れ・取り消しは `ok:true` と `AuthAttempt.state` |
| 生成・破棄 | `BantouAgent` と一緒に 1 個。host が終わる時、動いている試みを止めるのは `AgentLoginManager.shutdown`（試みごとに `cancelLogin`） |

### 3.4 公開の操作とクラスの対応（全 30）
| 契約 | 操作・属性 | 属するクラス |
|---|---|---|
| `BantouAgents`（4.1） | `availability`・`models`・`start`・`terminate`・`history`・`auth`（6） | `BantouAgent` |
| `AgentRun`（4.3）の属性 | `runId`・`runToken`・`ready`・`state`・`capabilities`・`conversationRef`・`events`・`result`・`released`（9） | `BantouAgentRun` |
| `AgentRun`（4.3）の操作 | `send`・`interrupt`・`setModel`・`setPermissionMode`・`pendingAsks`・`answerAsk`・`usage`・`close`（8） | `BantouAgentRun` |
| `BantouAgentAuth`（4.6） | `status`・`beginLogin`・`submitCode`・`cancelLogin`・`attempt`・`submitCredential`・`logout`（7） | `BantouAgentAuthService` |

I/F 文書に在って、どのクラスにも属さない公開の操作は無い。3 クラスが、I/F 文書に無い公開の操作を足す事も無い。

## 4. 所有と呼び出しの関係（利用側）
利用側のどの file が何を持ち続け、どのクラスを呼ぶか。画面と GraphQL はクラスを参照せず、今の I/F のまま。

| 利用側 | 持ち続ける物（Bantou） | 呼ぶ物 |
|---|---|---|
| Center `conversation/agent-conversation.ts` | session の管理、入力の lock、preflight、`ConversationHub`、sent-log、問いの先着（`AskBroker`）、二重起動の lock | `BantouAgent.start` → `run.ready` → `run.send`・`interrupt`・`setModel`・`setPermissionMode`・`answerAsk`・`close`。`run.events` を consumer 1 つで読み、Hub の形へ変えて保存する |
| Center `temp/temp-chats.ts` | 一時チャットだけの sandbox・添付・保存、temp-registry の記録 | 同じ `start`・`close`・`terminate`。`runToken` を一時チャットの記録に保存し、復旧の時にそのまま `terminate` へ渡す。実行の物理の識別（pid など）は受け取らない |
| Server `server/utils/bantou/worker.ts` | queue、永続の state、log file、送信箱、tracker・報告 | 同じ `BantouAgent.start`（`mode: worker`・`input`・`outputSchema`）。`events` と `result` を既存の tracker・報告へ変える。queue の枠は `released` で返す。利用者の承認を待つ Worker の実行は作らない（今の deny の決まりのまま。I/F 文書 4.5） |
| `agents/registry.ts`・`named-agents.ts`・`agent-catalogs.ts`、Server `agents.ts` | 一覧・覚え・既定の選び・置き場 | `BantouAgent.availability`・`models` |
| Center `agent-login.ts`（`AgentLoginManager`）・`agent-credential.ts` | 試みの上限と同時 1 本、状態の覚え、画面の為の状態と期限、置き場の登録と削除 | `agents.auth` の 7 つ（5.3） |
| Center `conversation/history-import.ts` | Hub が空かの判断、取り込み、添付と送った発言の突き合わせ | `BantouAgent.history` の結果を Hub の形へ変える |

呼び出しの決まり:
- 起動の順: Bantou の session の管理が二重起動の lock と起動前の関門を先に済ませてから `start` を呼ぶ。資源の枠（lock・queue の枠）は `released` の後に返す。`run_end` では返さない。
- 読み手: run 1 つに `events` の読み手は 1 つ。画面の複数の購読と繋ぎ直しは Hub の責務で、run の読み手を増やして受けない。
- 4 つの時点を混ぜない: 受け取った（`send` の `accepted`）、始まった（`started`・`turn_start`）、終わった（`turn_end`・`run_end`・`result`）、片付いた（`released`）。
- turn の終わりは run の終わりではない。`turn_end` の後も run は続き、次の `send` を受ける。
- エージェントが替わっても、上の表の利用側の code は変えない（`agentId` と不透明な値が替わるだけ）。

## 5. 状態・同時呼び出し

### 5.1 run の状態
状態と遷移は I/F 文書 5.1 のまま（`starting`・`idle`・`busy`・`closed`・`failed`）。この文書が足すのは持ち主だけ。

| 状態・値 | 持ち主 | 変える契機 | 利用側の読み方 |
|---|---|---|---|
| `state` | `BantouAgentRun` | I/F 文書 5.1 の表 | `run.state` と `state` の event。現行の `SupervisorState` へは `idle` → ready、`closed` → stopped で写す |
| `capabilities` | `BantouAgentRun` | `ready` が ok になった時に確定 | `run.capabilities`（起動の前の見込みは `availability`） |
| `conversationRef` | `BantouAgentRun` | `conversation` の event のたび | `run.conversationRef`。保存するのは Bantou |
| 残っている問い | `BantouAgentRun` | `ask` で足し、`ask_resolved` で外す | `run.pendingAsks()`。誰が答えたか・先着は `AskBroker` |
| 最新の使用量 | `BantouAgentRun` | `usage` の event のたび | `run.usage()` |
| 終端の印・`result` | `BantouAgentRun` | `run_end` を出す時に 1 回 | `run.result`・`run_end` |
| 生きている run の表 | `BantouAgent` | `start` で入れ、`released` で外す | 読めない（`terminate` の中で使う） |
| ログインの試み | `BantouAgentAuthService` | `beginLogin`・`submitCode`・`cancelLogin` と試みの進み | `auth.attempt(attemptId)` |

### 5.2 同時に呼ばれた時
| 場面 | 扱い | 根拠（I/F 文書） |
|---|---|---|
| `ready` の前の `send`・`setModel`・`setPermissionMode` | `ready` だけを待ってから行う。待つ間に `ready` が失敗した・`close` された時は `not_running` | 5.2 |
| `ready` の前の `close`・`signal` の abort | `ready` は `ok:false` の `not_running`、`run_end` の `outcome` は `closed`。`ready` は `released` を待たない | 4.2 |
| 同じ run への `send` の重なり | 呼ばれた順に渡す。busy の間は `steer` が true なら今の turn に入り、false なら後ろに積む（`queued`） | 5.2、6.1（`send_wait` の目的） |
| `send` と `interrupt` の重なり | 渡す前に `interrupt` が来た `send` は `send_interrupted` と `interrupted: true`。渡した後で turn が始まる前の `interrupt` は `turn_starting` | 5.2 |
| `close` の重なり、`close` と `terminate`、`close` と abort | 全部が同じ 1 つの止めになる。`run_end` は 1 回、`outcome` は `closed`。後から来た `close` は同じ終わりを待つ | 5.2 |
| 終端の後の操作 | `close` は何もしない。`send`・`interrupt`・`setModel`・`setPermissionMode` は `not_running`。`answerAsk` は `unknown_ask`（残った問いは `run_ended` で閉じてある） | 5.1・5.2・4.5 |
| `answerAsk` の重なり | 最初の 1 回だけ効く。2 回目からは `unknown_ask`。複数の画面の先着は、run を呼ぶ前に `AskBroker` が決める | 4.5 |
| 自動の起こし直しの最中の `send` | 状態は `starting` に戻っているので、`ready` の前の `send` と同じに扱う | 5.1・5.2 |
| `events` の 2 つ目の読み手 | 作れない。呼ぶ側の作りの誤りで、2 つ目を取ろうとした所で例外にする（値では返さない。操作の結果ではなく、利用側の構成の誤りの為）。利用側は run 1 つに consumer を 1 つだけ作る（4 章） | 4.3 の「読み手は 1 つ」をクラスの決めにした物（10.2） |

### 5.3 ログインの状態の対応
現行の画面の状態（`center/src/agent-login.ts:30` の `AgentLoginState` と、`AgentLoginAttemptView`）は、`AuthAttempt` と、`AgentLoginManager` が自分で持つ記録から元どおりに組める。GraphQL の `AgentLoginAttempt` の値と形は変えない。

| 現行の `AgentLoginState` | `AuthAttempt.state` | 見分け方（`AgentLoginManager` の側） |
|---|---|---|
| `starting` | `in_progress` | `url` も `deviceCode` もまだ無く、`submitCode` を呼んでいない |
| `waiting-code` | `needs_code` | そのまま。`url` は無い事も在る（code を待つ文だけが出た時。現行 `agent-login.ts:361-362` で `loginUrl` は null のまま） |
| `waiting-device` | `in_progress` | `deviceCode` が在る（利用者が browser に code を入れるのを待つ間だけ返る。I/F 文書 4.6） |
| `verifying` | `in_progress` | 次のどれか。(a) `submitCode` が受け付けられた後（現行 `agent-login.ts:639`）。(b) 前に `needs_code` を見た試みが、`submitCode` 無しで `in_progress` に戻った（ログインの子が終わった。現行 `:613` → `:484`）。(c) 前に `deviceCode` を見た試みで、`deviceCode` が返らなくなった（同じく子が終わった） |
| `succeeded` | `succeeded` | そのまま |
| `failed` | `failed` | そのまま（理由は `message`） |
| `cancelled` | `cancelled` | そのまま |
| `timeout` | `timed_out` | そのまま |

| 現行の `AgentLoginAttemptView` | 出どころ |
|---|---|
| `attemptId` | `AuthAttempt.attemptId` |
| `agentId`・`kind`・`startedAt` | `AgentLoginManager` が `beginLogin` を呼んだ時に自分で持つ（`AuthAttempt` に無い） |
| `state` | 上の表 |
| `loginUrl` | `AuthAttempt.url` |
| `deviceCode` | `AuthAttempt.deviceCode`（10 章で足した）。`AgentLoginManager` は最後に見た値を memory に持ち、`verifying` から後も現行どおり view に載せる（保存・log には出さない） |
| `expiresAt` | `AuthAttempt.expiresAt`（10 章で足した） |
| `reason` | `AuthAttempt.message` |

| 現行の `AgentLoginManager` の操作 | 置換先 |
|---|---|
| `startAgentLogin` | `auth.beginLogin` |
| `submitAgentLoginCode` | `auth.submitCode` |
| `cancelAgentLogin`・`shutdown` | `auth.cancelLogin`（`shutdown` は動いている試みごと） |
| `agentLoginAttempt` | `auth.attempt` |
| `checkAgentLogin`・`probeAgentLogin`・`probeWith`・`confirmWith` | `auth.status`。覚え・同時 1 本・直後の確かめ直しの回数は `AgentLoginManager` に残す |
| `logoutForRemoval` | `auth.logout`。外す agent かどうか・既定の agent を除く判断は Bantou |
| `hasActiveAttempt`・`beginPaste`・`onAttemptEnd`・`cachedAgentLogin`・`forgetAgentLoginCheck` | 置き換えない（Bantou の記録だけで済む） |
| `agent-credential.ts:136`（資格情報の投入） | `auth.submitCredential` |

新しい機能は足していない。`deviceCode` と `expiresAt` は現行に在って外部I/Fに欠けていた表現を補っただけ。

見分けられない場合が 1 つ残る。URL も code も出ないうちにログインの子が終わった時、現行は `starting` から直に `verifying` へ移る（`agent-login.ts:484`）が、`AuthAttempt` ではどちらも `url`・`deviceCode` の無い `in_progress` で、画面は終端の状態が来るまで `starting` のままになる。終了 code が 0 でない時はすぐ `failed` になるので、差が出るのは code 0 で終わってログイン済みを確かめている間だけ。状態を足して見分けるかは実装の Issue で決める（12 章）。

### 5.4 背景の task の閉じ方
- `task` は turn をまたぐ（`turnId` を持たない）。通常の `turn_end` では、続いている `task` を閉じない。次の turn へ残る。
- `turn_end` の前に閉じるのは、その turn の結果の来ていない `tool_call` だけ（`interrupted` の `tool_result`）。
- 終わっていない `task` を終わりの `task`（`stopped`）で必ず閉じるのは 2 つの時だけ: run が終わる時（`run_end` の前）と、予期しない終了から起こし直す時（`restarted` の前）。
- 利用側（Hub への変換）は、`turn_end` を見て `task` を消さない。`task` の終わりは `task` の event だけで決める。

## 6. 28 項目の対応表
I/F 文書 6 章の 28 行と 1 対 1。「現行の呼出元」の path の縮め方は I/F 文書 6 章の凡例と同じ。`run` は `BantouAgentRun`、`auth` は `BantouAgentAuthService`。

| # | 機能 | 現行の呼出元 | 新クラス・メソッド | Bantou に残る処理 |
|---|---|---|---|---|
| 1 | 使えるかの確かめ | `center/src/agents/registry.ts:73`、`server/.../agents.ts:123`・`:176`、`center/src/named-agents.ts:338` | `BantouAgent.availability` | 結果の覚え、一覧の表示、置き場（`profile`）の選び、env の filter |
| 2 | モデルの一覧 | `runtime/model-list.ts:125`、`runtime/catalog.ts:33`、`center/src/agent-catalogs.ts:17`、`server/.../agents.ts:154` | `BantouAgent.models`、`availability` の `modes`・`capabilities` | 取得済みの一覧の覚え、既定モデルの選び、保存済みの値の移行、取れない時の表示（自由入力に落とさない。10 章） |
| 3 | 対話の起動 | `agent-conversation.ts:424`、`supervisor.ts:203`・`:278` | `BantouAgent.start`（interactive）→ `run.ready` | session、二重起動の lock、preflight・関門、引数の値の選び |
| 4 | 続きから・新しい会話の id | `agent-conversation.ts:123`、`worker.ts:242`、`supervisor.ts:210` | `start` の `resume`・`newConversationRef` | `conversationRef` の保存、引き継げない時に新しい会話にする判断 |
| 5 | 逐次出力・確定・Tool・task | `agent-conversation.ts:283`・`:188-191`・`:218-275` | `run.events`（`message_delta`・`message`・`tool_call`・`tool_result`・`task`） | Hub の形への変換、保存、`seq`・`epoch`、購読 |
| 6 | 会話の id の知らせ | `agent-conversation.ts:218`、`descriptor.ts` の `onSessionId` | `run.events` の `conversation`、`run.conversationRef` | session の記録への保存 |
| 7 | 状態 | `agent-conversation.ts:255`、`onStateChange` | `run.events` の `state`、`run.state` | `SupervisorState` への写し、入力の lock |
| 8 | 発言・追加の発言・添付 | `resolvers/conversation.ts:136-148`、`supervisor.ts:246` | `run.send` | 添付の保存と id、sent-log、入力の lock（`locked`）、`SendResult` への写し |
| 9 | 最初の発言 | `descriptor.ts` の `firstMessage`・`onFirstMessage` | `run.send`（`starting` の間に呼んでよい）と `SendReceipt.started` | いつ送るか、入力の lock を解く時 |
| 10 | 中断 | `resolvers/conversation.ts:207` | `run.interrupt` | GraphQL の結果への写し |
| 11 | 承認・質問・計画 | `agent-conversation.ts:73`、`resolvers/conversation.ts:82`・`:166` | `run.events` の `ask`・`ask_resolved`、`run.pendingAsks`、`run.answerAsk` | 回答者・先着・履歴（`AskBroker`）、`AnswerAskResult` への写し |
| 12 | 許可の mode の変更 | `resolvers/conversation.ts:179`（`:176` は一時チャットの断り）、`schema-conversation.ts:86` | `run.setPermissionMode` | 一時チャットの断り、mode の選び方 |
| 13 | モデルの変更 | `schema-mutation.ts:53`、`resolvers/conversation.ts:192`、`supervisor.ts:294` | `run.setModel`。未対応は `run.close({ restarting: true })` → `run.released` → `BantouAgent.start`（`resume`） | 起こし直すかの判断、`restart`・`interrupt` の引数の扱い |
| 14 | 停止・起こし直し・眠り・リセッション | `agent-conversation.ts:385`、`schema-mutation.ts:40-51`、`sessions.ts:797`・`:972-989` | `run.close`、`BantouAgent.start`（`resume`、または新しい会話） | 眠り・起床・リセッションの判断、区切り（divider） |
| 15 | 予期しない終了からの復帰 | `supervisor.ts:13`、`onRestart` | `run.events` の `restarted`・`state` | 画面への知らせ（回数の上限は BantouAgent の中。I/F 文書 5.1） |
| 16 | 使用量 | `agent-events.ts:17`、`descriptor.ts` の `onJaiUsage`、`usage-wiring.ts:12` | `run.events` の `usage`、`run.usage` | 画面への運び |
| 17 | 追加指示・MCP | `worker.ts:233-234`、`RunRequest.instructions`・`mcpServers` | `start` の `instructions`・`mcpServers` | 設定からの値の組み立て |
| 18 | Worker の実行・構造化結果 | `worker.ts:226`・`:235`・`:262-263`・`:367-373` | `BantouAgent.start`（worker・`input`・`outputSchema`）、`run.events`、`run.result` | queue、tracker・報告、state の保存 |
| 19 | Worker の中止・時間切れ | `worker.ts:127-132`・`:244`・`:269` | `start` の `signal`・`timeoutMs`、`run.close` | 中止の判断 |
| 20 | 子の終わりを待つ | `worker.ts:191` | `run.released` | queue の枠を返す |
| 21 | 診断の記録 | `RunHooks.onRawLine` | `run.events` の `log` | Worker の log file へ書く（中は解釈しない） |
| 22 | 残った実行の後始末 | `temp/temp-chats.ts:328-334`、`ConversationSupervisor.pid`、`server/.../running.ts:92` | `run.runToken`、`BantouAgent.terminate` | `runToken` の保存、host の起動の時に呼ぶ事 |
| 23 | 一時チャット | `temp/temp-chats.ts:314`、`schema-conversation.ts:88-90` | `BantouAgent.start`（interactive・`permission.sandbox`）、`run.close`、`BantouAgent.terminate` | sandbox・添付・保存、temp-registry |
| 24 | ログイン | `center/src/agent-login.ts:388`・`:592`・`:715`、`schema-mutation.ts:15-21` | `auth.status`・`beginLogin`・`submitCode`・`cancelLogin`・`attempt`・`logout` | `AgentLoginManager`（上限・同時 1 本・覚え・画面の状態。5.3） |
| 25 | 資格情報の投入 | `center/src/agent-credential.ts:136`、`schema-mutation.ts:23` | `auth.submitCredential` | 入力の受け口、値を残さない事 |
| 26 | 履歴の取り込み | `history-import.ts:35`・`:453`・`:475`、`ProviderOptions.codex.onResumed` | `BantouAgent.history` | Hub が空かの判断と取り込み、添付・送った発言との突き合わせ |
| 27 | エージェント固有の起動の設定 | `ProviderOptions`、`schema-mutation.ts:55` | `start` の `agentOptions`・`additionalDirs` | 設定の保存（key を名指ししない・値を作らない） |
| 28 | 画面（UI・Web・Desktop） | `schema-conversation.ts:66-91`（Center の GraphQL だけを呼ぶ） | 無し（クラスを参照しない） | GraphQL の schema と値を変えない（Center の中で #3〜#16 に繋ぐ） |

I/F 文書 6.1（現行に在って I/F に出さない物）は、そのままクラスの公開の面にも出さない。`running`・`locked`・`gate` は `start` の前に Bantou が決める。

### 6.1 既存の依存を利用側から外せるか
| 現行の依存 | 在る所 | 外し方 | 外せるか |
|---|---|---|---|
| PID・開始時刻 | `temp/temp-chats.ts:328-334`、`ConversationSupervisor.pid`、`server/.../running.ts:92` | `run.runToken` を保存し、`BantouAgent.terminate` へ渡す。生き死には `state`・`run_end` | 外せる |
| エージェントごとの作り（JAI だけ別の supervisor） | `center/src/agents/jai/supervisor.ts` | 同じ `BantouAgent.start`・`run.send` に寄せる（#3・#8） | 外せる |
| エージェントごとの使用量の読み | `agent-events.ts:17`、`descriptor.ts` の `onJaiUsage` | `usage` の event | 外せる |
| エージェントごとの履歴の読み | `history-import.ts:35`・`:453`・`:475` | `BantouAgent.history` の共通の結果 | 外せる |
| ログインの子 process の起動と出力の読み | `center/src/agent-login.ts:388`・`:592`・`:715` | `auth` の 7 つ | 外せる |
| 版の確かめの子 process | `center/src/named-agents.ts:338` ほか | `BantouAgent.availability` | 外せる |
| 型付きの `ProviderOptions` | 起動の引数の組み立て | `agentOptions`（不透明） | 外せる。利用者の設定の key は残るが、共通コードは名指ししない |
| 許可の mode の語彙 | 画面・設定 | `permission.mode`（不透明） | 共通コードの分岐は外せる。語彙の選び方は Bantou の設定に残る（I/F 文書 7章） |
| 生の出力の行 | `RunHooks.onRawLine` | `log` の event（保存・表示だけ） | 外せる |

## 7. 付録A との対応
I/F 文書の付録A の各行は「新I/F」の列に操作・event の名前を持つ。その名前から 3.4 の表でクラスが 1 つに決まる。下は節ごとの置換先。

### 7.1 A.2 会話（14 行）
| 位置 | 新クラス・メソッド | Bantou に残る処理 |
|---|---|---|
| `center/src/sessions.ts:761`（`s.start()`） | `BantouAgent.start` → `run.ready` | `running`・`locked`・`gate` の判断、lock（`process-guard.ts:59`） |
| `sessions.ts:881`・`:924`・`:627`（`conversationLaunch`） | `start` の中（利用側は引数を組まない） | 起動に渡す値（cwd・モデル・許可・env）の選び |
| `sessions.ts:576`・`:3007`（`s.send`） | `run.send` | 送り手の記録、Hub への `user_message` の保存 |
| `resolvers/conversation.ts:148`（`supervisor.send`） | `run.send` | 入力の lock、`SendResult` への写し |
| `resolvers/conversation.ts:207`（`supervisor.interrupt`） | `run.interrupt` | 結果の写し |
| `schema-mutation.ts:53`、`resolvers/conversation.ts:192`、`agents/jai/supervisor.ts:294` | `run.setModel`（未対応は #13 の起こし直し） | 起こし直しの判断 |
| `resolvers/conversation.ts:179`（`:176` は断り） | `run.setPermissionMode` | 一時チャットの断り |
| `resolvers/conversation.ts:82`・`:166`（`askBroker`） | `run.events` の `ask`・`ask_resolved`、`run.answerAsk` | `AskBroker`（先着・記録） |
| `sessions.ts:797`（`s.stop`） | `run.close`（`restarting` はそのまま渡す） | 眠り・再起動・リセッションの判断 |
| `sessions.ts:3003`・`:3127` | `run.state`・`state` の event | `inputLocked` |
| `agent-conversation.ts:218`（`provider_session`） | `conversation` の event・`run.conversationRef` | session の記録への保存 |
| `temp/temp-chats.ts:314`・`:328`・`:334` | `BantouAgent.start`・`run.runToken`・`run.close`・`BantouAgent.terminate` | temp-registry の記録（pid の代わりに `runToken`） |
| `agents/jai/supervisor.ts:203`・`:246`・`:278` | `BantouAgent.start`・`run.send` | 無し（別の作りを残さない） |
| `process-guard.ts:43`・`:59` | 残った実行の回収だけ `BantouAgent.terminate` | 二重起動の lock（session の名前で持つ） |

### 7.2 A.3 端末の道
この節の file は `center/src/`。端末の道の起動は基点で到達しない（`launch` が必ず断る）が、同じ file に残る操作には置換先が在る。

| 位置 | 新クラス・メソッド | Bantou に残る処理 |
|---|---|---|
| `remote-control.ts:615`（`start`） | 無し（基点で必ず断る経路。エージェントの起動は 7.1 の `BantouAgent.start` だけ） | 無し |
| `remote-control.ts:710`・`:766`（`adapter.buildLaunch`） | `BantouAgent.start` の中（実行引数は利用側に出ない） | 起動に渡す値の選び |
| `remote-control.ts:685`・`:1020`・`:130`〜`:139`・`:1022`（止め） | `run.close`・`run.released`（子と孫を残さない） | 停止・眠り・リセッション・削除の判断 |
| `daemon.ts:610`・`:659`（`killAllSync`）・`:632`（`supervisor.shutdown()`） | 利用側が持つ run を全部 `run.close`。process が終わる時の同期の止めは公開の操作にしない（3.1） | 終了の順 |
| `remote-control.ts:435`（`reap`）、`agents/claude/reap.ts:50`、`agents/claude/adapter.ts:108` | `BantouAgent.terminate`（保存した `runToken`） | `runToken` の保存、起動の前に呼ぶ事 |
| `remote-control.ts:938`・`:959`（`enqueueNotice`） | `run.send`（`cause` は center）。届いたかは `user_message` の event | 知らせの道の選びと再送の判断 |
| `remote-control.ts` の `status`・`list` | `run.state`・`run.conversationRef` | session の一覧、起動の番号 |
| `remote-control.ts` の `noticeProbe`・`hasNotice`・`beginNotice`・`pastNotice`・`markReady`・`noteEvents`・`noteScreenBlock` | `run.events`（`user_message`・`state`・`turn_end`） | 再送の判断 |
| `remote-control.ts` の `add`・`remove`・`setInstructions` ほかの設定 | 無し（値は次の `BantouAgent.start` の引数で渡す） | session の設定の記録 |
| `remote-control.ts` の `resetLogin`・`loginCodePrompted`・`endLogin`、`agents/claude/login.ts` | `auth`（`BantouAgentAuthService`） | ログインの画面の状態（5.3） |

### 7.3 A.4 Worker（7 行）
| 位置 | 新クラス・メソッド | Bantou に残る処理 |
|---|---|---|
| `worker.ts:226`（`inst.start`） | `BantouAgent.start`（worker） | queue、引数の値の選び |
| `worker.ts:262`（`for await`） | `run.events`・`run.result` | tracker・報告への変換 |
| `worker.ts:127`・`:191` | `start` の `signal`・`run.close`・`run.released` | queue の枠 |
| `worker.ts:269`（`handle.close`） | `run.close` | 無し |
| `worker.ts:367` | `run.conversationRef`・`result.conversationRef` | state の保存 |
| `server/.../agents.ts:57`（全部 deny） | `BantouAgentRun` の中（worker は `ask` を出さない） | 無し |
| `server/.../running.ts:92` | `run.runToken`・`BantouAgent.terminate` | `runToken` の保存 |

### 7.4 A.5 確かめ・モデル・認証・使用量・履歴（6 行）
| 位置 | 新クラス・メソッド | Bantou に残る処理 |
|---|---|---|
| `registry.ts:73`、`server/.../agents.ts:123`・`:176`、`named-agents.ts:338` | `BantouAgent.availability` | 覚え・一覧 |
| `model-list.ts`・`catalog.ts`、`server/.../agents.ts:154` | `BantouAgent.models`・`availability` | 覚え・既定の選び |
| `schema-mutation.ts:15`・`:23` | `auth.beginLogin`・`submitCode`・`submitCredential` | `AgentLoginManager`、GraphQL の値 |
| `usage-wiring.ts:12`、`agent-events.ts:17` | `usage` の event・`run.usage` | 画面への運び |
| `history-import.ts:35`・`:453`・`:475` | `BantouAgent.history` | Hub への取り込み |
| `schema-mutation.ts:40`・`:51`・`:55` | `run.close` と `BantouAgent.start` の組み合わせ、`agentOptions` | 眠り・再起動・option の保存 |

### 7.5 A.6 画面、A.7〜A.9
- A.6（7 行）: どれも Center の GraphQL を呼ぶだけで、置換先のクラスは無い。変えない。
- A.7（エージェントを動かさない子 process）: 対象外のまま。3 クラスは関わらない。
- A.8（エージェントに関わるが利用側の操作ではない子 process）: 3 クラスの公開の面に出さない。
- A.9（agent-bridge を import する残りの source。53 file）: 利用側が呼ぶ実行の操作ではない。A.9 の「新I/Fでの扱い」に操作の名前が在る行は、3.4 の表でクラスが決まる（`models` → `BantouAgent.models`、`usage` の event と `run_end` の結果 → `BantouAgentRun`、`close`・`terminate` → `run.close`・`BantouAgent.terminate`）。残りは実行基盤の内側か対象外で、import の向き先は実装の Issue が変える。この設計が足す操作は無い。

## 8. シーケンス
矢印の右向きは呼び出し、破線は戻り値と event。`S` は利用側の code（Center の会話）。

### 8.1 対話: start → ready → send → event → turn_end、追加の発言
```mermaid
sequenceDiagram
  participant S as Center の会話
  participant A as BantouAgent
  participant R as BantouAgentRun
  participant H as ConversationHub
  Note over S: 二重起動の lock と起動前の関門を先に済ませる
  S->>A: start(request)
  A-->>S: run（すぐ返る。起動は待たない）
  S->>R: events を読み始める（consumer は 1 つ）
  R-->>S: state starting
  S->>R: send(最初の発言)（ready の前に呼んでよい）
  R-->>S: ready ok（capabilities が確定）
  R-->>S: state idle
  R-->>S: send の戻り accepted true・turnId・queued false
  R-->>S: turn_start・user_message・state busy
  S->>H: 変換して保存
  R-->>S: started ok
  R-->>S: message_delta（幾つか）→ message
  R-->>S: tool_call → tool_result
  S->>R: send(追加の発言)
  R-->>S: accepted true・queued true（steer が false の時）
  R-->>S: turn_end completed
  Note over R: 積んだ発言が在るので idle に戻らない
  R-->>S: turn_start・user_message（積んだ発言）
  R-->>S: message
  R-->>S: turn_end completed
  R-->>S: state idle
  Note over S,R: run は終わっていない。次の send を受ける
```
`state` と `turn_start` の前後、`conversation` の event の位置は I/F 文書 4.4 の順序の約束に無いので、この図は決めない。`steer` が true の時、追加の発言は今の turn に入る（`queued: false`）。

### 8.2 承認の問いと答え
```mermaid
sequenceDiagram
  participant U as 画面（複数）
  participant B as AskBroker
  participant S as Center の会話
  participant R as BantouAgentRun
  R-->>S: tool_call
  R-->>S: ask（askId・kind permission）
  S->>B: 問いを載せる
  B-->>U: 問いの表示
  U->>B: 答え（先に届いた 1 つを採る）
  B->>R: answerAsk(askId, allow)
  R-->>B: ok（受け付けたかを同期で返す）
  R-->>S: ask_resolved answered
  R-->>S: tool_result
  U->>B: 遅れて届いた答え
  B-->>U: already_resolved（run は呼ばない）
```
答えを相手へ渡せなかった時は、`answerAsk` の戻りではなく `turn_end`・`run_end` の `error` に出る。

### 8.3 close と released
```mermaid
sequenceDiagram
  participant S as Center の session の管理
  participant R as BantouAgentRun
  S->>R: close()
  S->>R: close()（重なっても同じ止め）
  R-->>S: tool_result interrupted（結果の無い tool_call）
  R-->>S: task stopped（終わっていない task）
  R-->>S: ask_resolved run_ended（残った問い）
  R-->>S: turn_end（途中の turn が在れば）
  R-->>S: state closed
  R-->>S: run_end（outcome closed。1 回だけ）
  R-->>S: close の Promise が決まる
  R-->>S: released が決まる（資源が全部片付いた時）
  Note over S: lock と資源の枠は released の後に返す
```
起こし直す時は `close({ restarting: true })` → `released` → `BantouAgent.start`（`resume` に `conversationRef`）で、新しい run になる。

### 8.4 Worker
```mermaid
sequenceDiagram
  participant Q as Worker の queue
  participant W as worker.ts
  participant A as BantouAgent
  participant R as BantouAgentRun
  Q->>W: 実行 1 件
  W->>A: start(mode worker・input・outputSchema・timeoutMs, signal)
  A-->>W: run
  R-->>W: state starting → busy
  R-->>W: turn_start → message・tool_call・tool_result・log
  Note over R: 問いは出さず、中で全部 deny する
  R-->>W: turn_end completed
  R-->>W: state closed（idle を経ない）
  R-->>W: run_end（outcome completed・finalText・structuredOutput・conversationRef）
  W->>R: close()（終端の後なので何もしない）
  R-->>W: released
  W->>Q: 枠を返す・結果を報告
```
中止は `signal` の abort（`close` と同じ。`outcome` は `closed`）。時間切れは状態が `failed`、`outcome` が `timed_out`。どちらも枠を返すのは `released` の後。

### 8.5 ログイン
```mermaid
sequenceDiagram
  participant U as ログインの画面
  participant M as AgentLoginManager
  participant X as BantouAgentAuthService
  U->>M: startAgentLogin(agentId)
  Note over M: 上限・同時 1 本を先に確かめる
  M->>X: beginLogin(agentId, profile)
  X-->>M: ok・AuthAttempt（needs_code と url、または in_progress と deviceCode・expiresAt）
  M-->>U: AgentLoginAttemptView（waiting-code または waiting-device）
  U->>M: submitAgentLoginCode(attemptId, code)
  M->>X: submitCode(attemptId, code)
  X-->>M: ok・AuthAttempt（in_progress）
  M-->>U: verifying
  M->>X: attempt(attemptId)
  X-->>M: AuthAttempt（succeeded）
  M->>X: status(agentId, profile)
  X-->>M: ok・loggedIn true
  M-->>U: succeeded（覚えを更新）
```

### 8.6 履歴の取り込み
```mermaid
sequenceDiagram
  participant S as history-import
  participant A as BantouAgent
  participant H as ConversationHub
  S->>H: 空かを確かめる
  S->>A: history(agentId, conversationRef・cwd・profile・maxBytes)
  A-->>S: ok・items（古い順。4 種だけ）・truncated
  S->>H: 添付・送った発言と突き合わせて取り込む
```
会話が無ければ `session_missing`、履歴を読めないエージェントは `unsupported_operation`。どちらも取り込まずに済ませる。

### 8.7 起動の直後の abort
```mermaid
sequenceDiagram
  participant S as 利用側
  participant A as BantouAgent
  participant R as BantouAgentRun
  S->>A: start(request, signal)
  A-->>S: run
  S->>R: send(発言)（ready を待っている）
  S->>R: signal を abort（close と同じ）
  R-->>S: ready ok false・not_running
  R-->>S: send の戻り accepted false・not_running
  R-->>S: state closed
  R-->>S: run_end（outcome closed）
  R-->>S: released
```
`ready` は `released` を待たない。

### 8.8 復旧の時の terminate
```mermaid
sequenceDiagram
  participant S as host の起動（Center・Server）
  participant D as Bantou の記録（session・一時チャット・Worker）
  participant A as BantouAgent
  S->>D: 保存済みの runToken を読む
  S->>A: terminate(runToken)
  A-->>S: ok・wasRunning true（残っていた実行を止めた）
  S->>A: terminate(別の runToken)
  A-->>S: ok・wasRunning false（もう無い）
  S->>D: 記録を片付ける
```
利用側は pid も開始時刻も持たない。

### 8.9 予期しない終了からの自動の起こし直し
```mermaid
sequenceDiagram
  participant S as Center の会話
  participant R as BantouAgentRun
  Note over R: 実行が予期せず終わった
  R-->>S: tool_result interrupted（結果の無い tool_call）
  R-->>S: task stopped（終わっていない task）
  R-->>S: ask_resolved withdrawn（残った問い）
  R-->>S: turn_end failed・crashed（途中の turn）
  R-->>S: state starting
  R-->>S: restarted（attempt）
  R-->>S: state idle
  Note over S,R: run は同じ。run_end は出ない
```

## 9. 受入条件の引き継ぎ
I/F 文書 8 章の 9 条件は、そのまま実装の Issue の受入条件になる。クラスの設計として足す確かめ:

| # | 条件 | 確かめる所 |
|---|---|---|
| C1 | 利用側が import するのは `./bantou-agent` の契約の型と生成窓口だけ。3 クラスと既存の実行部を直接 import しない | 利用側の import |
| C2 | `BantouAgent` は Center・Server の process にそれぞれ 1 個。利用側は `new` しない | 構成の根 |
| C3 | GraphQL の値が変わらない。`SendResult.result`: `accepted:true` → `ok`、`interrupted:true` → `interrupted`、`not_running` → `not_running`、ほかの `accepted:false` → `refused`、`locked` は `send` を呼ぶ前に Bantou が決める（I/F 文書 5.2）。`AnswerAskResult.result`: `ok`・`already_resolved`・`invalid`・`unknown` の 4 つを保つ。`invalid_request` → `invalid`、`unknown_ask` は「無い」と「既に片付いた」を分けないので、その見分けは `AskBroker` の記録で付ける | `graphql-conversation-c2`・`c3` の test |
| C4 | Hub に入る kind と順序が同じ入力で今と同じ。逐次出力 → 確定、Tool Call → 結果、問い → 答え（I/F 文書 4.4） | `conversation-parity*`・`conversation-agent-events*` の test |
| C5 | Tool Call と子の task: 入れ子は `parentToolUseId` で辿れる。`turn_end` の前に結果の無い `tool_call` が閉じている。続いている `task` は通常の `turn_end` で消えない。`run_end` と `restarted` の前に閉じている（5.4） | `conversation-close-frames` ほか |
| C6 | リセッション・眠りからの起こし・モデル変更の起こし直しは、`close` → `released` → `start`（`resume`）で新しい run になる。終端の run を使い回さない。区切り（divider）は Bantou が入れる | `conversation-resession-b13`・`conversation-model-restart-e2` |
| C7 | 添付: 保存と id は Bantou。`send` へは id と path を渡し、`user_message` の `text` は渡した文のまま（path が足されない） | `conversation-history-images-k1` ほか |
| C8 | 使用量: エージェントごとの読みが利用側に無く、`usage` の event と `run.usage()` だけで画面の値が今と同じ | `context-usage`・`usage-parity`・`usage-wiring` |
| C9 | 認証: 画面の状態（5.3 の 8 つ）と `AgentLoginAttemptView` の全部の項目が元どおりに組める。`deviceCode`・`expiresAt`・資格情報が log・保存する記録・会話の出力に出ない | `agent-login`・`agent-auth`・`agent-credential` の test |
| C10 | run の終端は 1 回。`run_end` が 1 回、`result` が同じ値、`released` はその後。資源の枠は `released` で返す | `close-contract`・`worker` の test |
| C11 | 利用側の記録に pid・開始時刻が無く、`runToken` だけが在る。host の再起動の後に前の実行が残らない | `temp-registry`・`running`・`orphan-agents` の test |
| C12 | モデルの一覧が取れない時に自由入力へ落ちない | `agent-model*` の test |

## 10. I/F 文書との整合

### 10.1 この Issue で I/F 文書を直した 3 点
| 節 | 直す前 | 直した後 | 理由 |
|---|---|---|---|
| 4.1 `models` | 取れない時、利用側は自由入力に落とす | 取得済みの有効な一覧が在ればそこから選ばせ、無ければ選べなくして理由を出す。自由入力へは落とさない | 既定モデルは必須で、定義済みのモデルから選ぶ、という既に決まった仕様と衝突していた。保存済みの値の移行と画面の今の互換は利用側に残す（今回は code・画面を変えない） |
| 4.6 `AuthAttempt` | `deviceCode`・`expiresAt` が無い | 任意の `deviceCode?: string`・`expiresAt?: number`（epoch ms）を足した。`deviceCode` は利用者の入力を待つ間だけ返す（`waiting-device` と `verifying` を見分ける為。5.3）。画面に要る時だけ返し、log・保存する記録・会話の出力に出さない | 現行の `AgentLoginAttemptView` に在る表現が欠けていた。状態の対応は 5.3 |
| 4.4 順序の約束 | 終わる時に、終わっていない `task` を必ず閉じてから `turn_end`・`run_end` | 通常の `turn_end` では続いている `task` を閉じない。閉じるのは `run_end` と起こし直しの時だけ | 「`task` は turn をまたぐ」と読み方が割れていた（5.4） |

ほかは、合意済みの I/F 文書を変えていない。

### 10.2 クラスの設計で足した決め（I/F 文書に書いていなかった物）
| 決め | 節 | I/F 文書との関係 |
|---|---|---|
| 生成窓口（`createBantouAgent`）と、注入の型（`BantouAgentDeps`。中身は決めない） | 2.1 | I/F 文書 1 章が「決めない」とした所を #107 が決めた |
| `BantouAgent` に公開の破棄の操作を足さない。host の終わりは利用側が run を `close` する | 3.1 | 4.1 の操作を増やさない |
| `events` の 2 つ目の読み手は例外 | 5.2 | 4.3 の「読み手は 1 つ」を破った時の扱いを決めた |
| `answerAsk` の `unknown_ask` を GraphQL の `already_resolved`・`unknown` に分けるのは `AskBroker` | 9 章 C3 | 4.5・7 章の責務の分けを値の写しに当てはめた |
| 現行の `AgentLoginManager` の各操作の置換先 | 5.3 | 6 章 #24・#25 を操作の粒で書いた |

## 11. 独立レビューの結果
（レビューの後に記す。）

## 12. 残る未検証の事
- ログインの `starting` から直に `verifying` へ移る場合は、`AuthAttempt` だけでは見分けられない（5.3 の末尾）。実装の Issue で決める。

（ほかはレビューの後に記す。）
