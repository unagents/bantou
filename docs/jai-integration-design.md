# bantou の JAI 連携：全体設計と実装計画（2026-12-18）

正本の計画は `docs/jai-integration-plan.md`、再開入口は `docs/jai-integration-handoff.md`。この文書は設計の正本。
確認の根拠は 2026-12-18 の `origin/develop` と `feat/jai-agent`（0270e94a）の読み。fetch はしていない。
「仮説」と書いた所は未確認で、実装の前に確かめる。

## 0. 要点

- codex は `origin/develop` に実装済み。「claude 専用」という過去の記述は、`feat/jai-agent` の分岐点 `1bf6b0e`（agent の部品が入る前）を読んだ結果で、今の develop には当たらない。
- JAI は 3 つ目の種類として `agents/jai/` に閉じる。先に、種類ごとの差分を記述表へ寄せる（動きは変えない）。JAI を足すのはその後。
- `feat/jai-agent` の `agentProvider`（設定項目に `claude | jai`）は採らない。develop の `SavedSession.agent`・`AgentId`・名前付き agent と二重になる。`jai-jsonl.ts` と test だけ持っていく。
- jai-tui 側には、1 行 1 JSON の橋（bridge）と、選べるオプションを答える口（describe）が要る。jai-tui のソースは未読のため、契約は仮説。

## 1. 今の develop の形（確認した事実）

- 部品の口: `packages/center/src/agents/types.ts` の `InteractiveAgentAdapter` と `AgentCapabilities`。`AgentId` は string。
- 登録: `agents/registry.ts`。`listAgents`・`createAdapters`・`WORDINGS`・`executableFor`・`probeAgents` が claude と codex の直書き。
- 会話の道: `ConversationSupervisor`（start・send・interrupt・setModel・setPermissionMode・stop）。codex は自前の driver と normalizer で実装し、`ConversationEventBody` を hub に流す。
- `agents/` の外から呼ばれている adapter の口は `buildLaunch`・`defaultHome`・`enqueueNotice`（すべて `remote-control.ts`）。`createSignals`・`sendText` などの呼び出しは、`agents/` と test を除いた検索では見つからなかった。
- model の流れ: `agentConfig.model` → `modelFor` → `conversationLaunch` が `buildLaunch` で引数を組む → plan の型付き `options`（Issue #126。`agents/launch-options.ts`）を各 agent の `createConversation` が `codexAppServerOf` / `claudeStreamOptsOf` で CLI/SDK の形へ直す（argv の拾い直しは Issue #126 で廃止）。動いている会話へは `setSessionModel` → `supervisor.setModel`。
- `agentConfig` は `Record<string, unknown>`。今使われている鍵は `model`。

### 種類の名前で分岐している所（`agents/claude`・`agents/codex` の外）

| 場所 | 中身 | 寄せ先 |
|---|---|---|
| `registry.ts` listAgents・createAdapters・WORDINGS・executableFor・codexProbe | 2 種類の直書き | 記述表の配列 |
| `named-agents.ts` 51・224・275・548 | 種類の判定、home の場所、`CLAUDE_CONFIG_DIR` / `CODEX_HOME` | 記述表 `home` |
| `agent-login.ts` 19・164・267・304・318・381・382・409 | login・logout・status の引数と結果の読み、env の除外 | 記述表 `login` |
| `daemon.ts` 220 | 実行 file の選び | 記述表 `executable` |
| `remote-control.ts` 711–759 | `isCodex`: 会話の起動で center が MCP と system 指示を組んで渡すか | 能力 `launchContext` |
| `sessions.ts` 530・592・617 | supervisor の選択が codex か否かの二択、引数の拾い直し | 記述表 `createConversation` |
| `sessions.ts` 742・1694 | 会話の表示を持つ種類か | 能力 `conversation` |
| `sessions.ts` 456 | 一時チャットは claude だけ | 能力 `tempChat` |
| `sessions.ts` 796・812・834 | codex 以外の時だけ行う resume 周りの処理（意味は要確認） | 段 1 で読んで能力にする |
| UI `api/center.ts` 201 `NamedAgentKind`、`NamedAgentsSection.vue` | 種類の選択肢の直書き | `agents` query の結果 |

`isDefaultAgent` での分岐（既定 = claude）は別に多数ある。段 1 では、3 つ目の種類で誤る所だけを能力へ移す。

## 2. 層の構成

```
L5 画面       packages/ui      agents query の結果だけで種類と項目を出す
L4 API        graphql          agents（種類・能力・オプションの記述）
L3 本体       sessions / remote-control / named-agents / agent-login
                               記述表と能力だけを見る。種類の名前を書かない
L2 記述表     agents/registry  AgentDescriptor の配列（部品を足す所はここだけ）
L1 部品       agents/<id>/     adapter・supervisor・normalizer・driver
L0 外の process               claude / codex app-server / jai の橋
```

規則: L3 より上に `=== "jai"` を書かない。足りない区別は能力か記述表の項目を足す。

### AgentDescriptor（案）

```ts
interface AgentDescriptor {
  id: AgentId;
  capabilities: AgentCapabilities;
  wording: AgentWording;
  createAdapter(deps): InteractiveAgentAdapter;
  /** 実行 file の確かめ（今の codexProbe を一般化） */
  probe(): Promise<{ ok: true; path: string; source: string } | { ok: false; reason: string }>;
  home: { envName: string | null; defaultDir(env): string };
  /** null = bantou から login を扱わない */
  login: { status: string[]; login: string[]; logout: string[]; readStatus(code, out): "OK" | "NONE" | "UNKNOWN"; stripEnv(key): boolean } | null;
  /** 会話の道。null = 会話の表示を持たない */
  createConversation: ((spec, rec, deps) => ConversationSupervisor) | null;
  /** 設定画面に出す項目。静的な物と、部品に聞いて得る物 */
  options(ctx): Promise<AgentOptionSpec[]>;
}
```

`createConversation` が、起動の引数から supervisor の設定を作る所まで持つ。`codexThreadOf` と `claudeStreamOptsFromArgs` はそれぞれの部品の中へ移し、`sessions.ts` に 3 つ目の拾い直しを足さない。（Issue #126 以降: 拾い直し自体を廃止し、plan の型付き `options` を渡す。`claudeStreamOptsFromArgs`・`codexAppServerFromArgs` は src に無い。）

### 能力に足す項目（案）

- `conversation: boolean` — 会話の表示を持つ。
- `tempChat: boolean` — 一時チャットを使える。
- `launchContext: "self" | "center"` — center が MCP と system 指示を組んで渡すか（今の `isCodex`）。
- `login: boolean` — bantou から login を扱えるか（記述表 `login` の有無を画面へ出す）。
- `modelExample?: string` — model の名前の例（「、」区切り）。画面が model の入力欄の助けに出す。省略 = 例を持たない（画面は一般の文を出す）。実装の時に足した項目。

画面は `tempChat` と `modelExample` を session の `capabilities` から読む（session の項目の組 `agentExtras`）。この 2 項目を知らない center には組だけ外して問い直し、その時は今までの見分け（claude だけ一時チャット、直書きの例）を使う。

## 3. JAI の部品（`packages/center/src/agents/jai/`）

| file | 役目 |
|---|---|
| `jsonl.ts` | `feat/jai-agent` の `jai-jsonl.ts` を移す（1 行 1 JSON、1 MiB 上限、fail closed） |
| `protocol.ts` | 橋との message の型と zod の検証、版の確かめ |
| `driver.ts` | 橋の process の起動・停止、stdin / stdout、stderr は診断の log へ |
| `normalizer.ts` | 橋の event → `ConversationEventBody` |
| `supervisor.ts` | `ConversationSupervisor` の実装 |
| `adapter.ts` | `InteractiveAgentAdapter`。要るのは `buildLaunch`・`defaultHome`・`resolveExecutable`・`canResume`。`sendText`・`canPassPrompt`・`resumeFailed` は型が必須なので最小の実装。`enqueueNotice` は supervisor の send へ渡す |
| `path.ts` | 実行 file の確かめ |
| `wording.ts` | 画面の語 |

能力の値（仮説を含む）: `remoteUrl: false`、`backgroundCount: false`、`outputStyle: false`、`messenger: "stand-in"`、`centerModel: false`、`conversation: true`、`tempChat: false`、`login: false`（認証は jai-tui の保存情報。bantou は扱わない）。`conversationId` と `instructions` は橋の作りで決まる（`agent-assigned`。`instructions` は `every-launch`: 起動のたびに SDK の `systemPrompt` へ渡し、同じ会話の続きでも最初の request から届く。固定の SDK で確かめた。#94）。

## 4. 設定画面のオプションの流れ

```
画面（agents query の options で項目を描く）
  → setSessionModel / session の設定 → SavedSession.agentConfig（鍵は部品が決める）
  → remote-control: LaunchInput（model、他は agentConfig のまま渡す口を足す）
  → adapter.buildLaunch → 橋の起動の引数 / start の message
動いている会話: supervisor.setModel / setPermissionMode → 橋の control message
```

- `AgentOptionSpec`（案）: `{ key, label, kind: "select" | "text", choices?: { value, label }[], default?, applies: "next-launch" | "live" }`。
- JAI の項目（仮説）: `model`、`project`（Studio の project）、`permissionMode`。選択肢は橋の `describe` で得る。得られない時は自由入力にし、理由を出す。
- `agentConfig` の検証は部品が持つ（`descriptor.options` と同じ記述から）。本体は中身を解釈しない。
- 認証の値は `agentConfig`・event・log に入れない。

## 5. jai-tui 側に要る拡張（契約の案。全体が仮説）

**2026-12-18 夜の更新（この章の下の案より優先）**: 橋は jai-tui の mode ではなく、jai-agent-sdk の `jai-host` にした。契約の正本は sdk の `docs/protocol.md` と `docs/contract-ipc.md`。下の `describe`・`user_message`・`turn_started` などの名前は採っていない。実際の形は、frame が `{ protocolVersion, kind: "request" | "response" | "event", id, payload }`、center → 橋の method が hello・start・input・interrupt・configure・close、橋 → center の request が `permission.request`・`callback.cancel`（`appTool.invoke` は center が断る）、event が `query.ready`・`run.started`・`text.delta`・`tool.requested`・`approval.required`・`run.completed` など 17 種（`agents/jai/protocol.ts`）。本物の `jai-host` で確かめたのは hello の往復だけで、start 以降と params の形の照合は未確認。

以下は当初の案（過去の記録）。

確認できている事: `/usr/local/bin/jai-tui` が在り、`--help` に JSON の mode の記載は無かった。ソースは未読。

方式は、本体に非対話の mode を足すか、既存の処理を呼ぶ別の橋を作るかの 2 つ。選ぶのはソースを読んだ後（承認済みの裁量）。どちらでも bantou から見た口は同じにする。

- 起動: `<橋> --protocol 1`。stdin / stdout は UTF-8 の JSON object + LF だけ。診断は stderr。
- center → 橋:
  - `describe` — 版、選べる model・project・許可の方式、対応する機能を答える。認証していなくても答えられる範囲を返す。
  - `start { cwd, conversationId?, model?, project?, permissionMode?, instructions?, mcp? }`
  - `user_message { id, text }`
  - `approval { requestId, decision: "allow" | "deny", reason? }`
  - `interrupt`、`set_model { model }`、`set_permission_mode { mode }`、`shutdown`
- 橋 → center:
  - `ready { conversationId, model }`
  - `turn_started { messageId }`、`text_delta { text }`、`message { text }`
  - `tool_request { requestId, name, input, needsApproval }`、`tool_started`、`tool_result { requestId, ok, summary }`
  - `turn_ended { outcome: "complete" | "aborted" | "error", errorClass? }`
  - `usage { ... }`、`error { class: "auth" | "network" | "other", message }`
- 道具の実行は橋の側（jai-tui の既存の処理）。center は承認の返事だけを返す。bantou に別の実行の輪を作らない。
- 再開: `start` に `conversationId` を渡す。過去の道具を再実行しない事は橋が保証し、test で確かめる。
- 認証: jai-tui の保存情報。無い・切れた時は `error { class: "auth" }`。値は出さない。

## 6. 実装計画

各段は、test が通ってから次へ進む。「書いた」「test が通った」「実操作で確かめた」を分けて記録する。

- **段 0 作業場所**: `origin/develop` 起点の新しい branch と worktree を作る（名前の案 `feat/jai-driver`）。`jai-jsonl.ts` と test を移す。`feat/jai-agent` と `.worktrees/jai-agent` は消さずに残す。この文書を `docs/design/` へ移すかは、その時に決める。
- **段 1 記述表へ寄せる（動きは変えない）**:
  1. `AgentDescriptor` を作り、`registry.ts` の直書きを配列にする。
  2. `named-agents.ts`・`agent-login.ts`・`daemon.ts` の種類の分岐を記述表へ。
  3. `sessions.ts` の supervisor の選択と引数の拾い直しを `createConversation` へ。
  4. `remote-control.ts` の `isCodex`、`sessions.ts` の 456・742・1694 を能力へ。796・812・834 は読んでから決める。
  5. UI の種類の選択肢を `agents` query の結果にする。
  - 終わりの条件: center と ui の既存の test が全部通る。`agents/` の外に `"codex"` の文字列での分岐が残らない（検索で確かめる）。
- **段 2 JAI の部品（偽の橋で）**: `agents/jai/` を作る。5 章の契約を話す偽の橋（test 用の script）で、driver・normalizer・supervisor の test を書く。記述表に足すが、実行 file が確かめられるまで `available: false`。
- **段 3 jai-tui のソースの調べ**: 道具が `~/work/tools/jai` を扱えるようになってから。認証・対話・道具・承認・中断・保存の今の処理を読み、機能の比較表を作り、方式を選び、5 章を確定する。
- **段 4 橋の実装（jai-tui 側）**: `describe` → 対話 → 承認と道具 → 中断 → 再開の順。
- **段 5 オプションの追従**: `AgentOptionSpec`、`agents` query の `options`、設定画面の描画、`agentConfig` の検証、`set_model`・`set_permission_mode`。
- **段 6 つなぎと確かめ**: 本物の橋で、選択 → 入力 → 逐次の応答 → 続きの対話、道具の要求 → 承認 / 拒否 → 結果 → 応答の続き、失敗・中断・保存と再開・複数の会話の分離、claude と codex の回帰。計画の完了条件と照らす。

段 1・2 は jai-tui のソースが無くても進められる。段 3 以降は道具の範囲の解決が要る。

## 7. 未確認・未決

- jai-tui のソース（道具が bantou 配下に限られる）。5 章は全体が仮説。
- `ConversationEventBody` に、承認の要求と道具の表示を JAI の event から作れるだけの形が在るか（codex の normalizer を手本に段 2 で確かめる）。
- `sessions.ts` 796・812・834 の分岐の意味。
- `isDefaultAgent` の分岐のうち、JAI で誤る物の洗い出し（段 1）。
- `1bf6b0e` から `origin/develop` までの差の大きさ（未計測）。ルートの `develop` は `origin/develop` より 1112 遅れ、1 先行（e16e16e3、UI の wip）。
- 橋の配り方（jai-tui に同梱か、別の実行 file か）。
