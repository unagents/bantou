# 会話の表示へ作り替える設計（端末の画面をやめ、構造の有る入出力で claude を動かす）

- 作成: 2026-12-13（S1 の spike の下書き）。改訂: 2026-12-13（S3: login 済みの実測で直し、実装できる細かさにした）
- 基点: `develop` 0726a6b（code を読んだ版）
- 実測の環境: (S1) login 無しの host、claude 2.1.333。(S3 の元) 別の host、claude 2.1.346、subscription の login 済み。
- 書き方: 【実測】= command を流して確かめた事。【code】= repo を読んで確かめた事。【docs】= 公式の docs の記述。【未確認】= 確かめていない事（推測を含む）。【決定】= 利用者に見えない事として、この文書で決めた事。
- 実装の計画（作業の単位）は `docs/design/conversation-view-plan.md`。

## 0. 目標と利用者の決定

症状: 同じ session を desktop の app と web（スマホ）で同時に見ると、pty の大きさを画面の間で取り合い、表示が崩れる（今は「最後に大きさを送った client に合わせる」: `master-cap-session.md` 決定 11。スマホで keyboard が出ている間は大きさを送らない暫定の手当て = `TerminalView` の prop `holdSize` が在る。新しい作りで不要）。

| # | 利用者の決定（原文の趣旨） |
|---|---|
| 1 | 接続する経路によって出力制御の機構は分割し、client が複数ある場合はそれに応じて出力制御も数を増やす。ただし session 自体は同一の session を参照する事は必須 |
| 2 | 幅は直さない。全ての画面でそれぞれ適切に表示し、別々の client それぞれが同時に使用可能にする |
| 3 | 全ての画面を一度に会話の表示へ作り替え、端末の画面（claude の TUI を pty で動かし出力を配る方式）をやめる。利用者に見える切り替えは 1 回 |

目標: center が claude を stream-json で動かし、会話（発言、応答の文、道具の呼び出しと結果、許可・選択肢・plan の問い、進み）を event として全 client に配る。各 client は自分の幅で描く。発言・返事・割り込みは、どの client からも center 経由で 1 つの session（1 つの claude の process）に届く。

## 1. 実測の結果（段 0 = login 済みの環境での測り直しは済み）

起動の形（以下「stream の process」）:

```
claude -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages \
  --permission-prompt-tool stdio [--resume <id>] [--settings …] [--mcp-config …] [--append-system-prompt …] [--plugin-dir …] [--include-hook-events]
```

| # | 項目 | 結果 |
|---|---|---|
| 1 | 置き換えの可否 | 【実測】model が答える所（応答の文・道具・結果）は全部通った |
| 2 | 発言 | 【実測】1 つの process に何度でも送れる。応答の途中で送った発言は claude の側の待ち行列に入り、今の turn の後に別の turn として実行される |
| 3 | 割り込み | 【実測】control_request `interrupt` で今の turn だけ止まる（result `error_during_execution` / `terminal_reason: aborted_streaming`）。process は生き、待っていた発言は続けて実行される |
| 4 | 許可の問い | 【実測】`--permission-prompt-tool stdio` で stdout に control_request（subtype `can_use_tool`: `request_id, tool_name, input, description, permission_suggestions, tool_use_id`）。stdin の control_response で allow / deny / 入力の書き換え（`updatedInput`）/ 今後も許可（`updatedPermissions`）が全部効いた。**返事をしないと無期限に待つ** |
| 5 | AskUserQuestion・ExitPlanMode | 【実測】同じ `can_use_tool` で届く。AskUserQuestion は `updatedInput.answers` で答える。plan を承認すると mode は自動で default に戻る |
| 6 | 許可の口が無い時 | 【実測】`--permission-prompt-tool` 無しでは問いは出ず `system/permission_denied` で即拒否。→ 必ず付ける |
| 7 | 継続 | 【実測】`--resume <id>` で前の会話を覚えている。`--continue --fork-session` は新しい id で内容を引き継ぐ |
| 8 | 履歴 | 【実測】resume しても過去の message は流れず、取り直す control も無い（6 つの名前を試し全部 `unsupported_request`）。→ **center が event を溜める**。【docs】Agent SDK に `getSessionMessages` は在る（使わない。17 を参照） |
| 9 | 二重の起動 | 【実測】同じ session を 2 つの process で resume しても CLI は止めず、同じ jsonl に両方書く。→ **center が 1 session = 1 process を守る** |
| 10 | context の使用量 | 【実測】control `get_context_usage` で取れる（`totalTokens, percentage`、分類ごとの内訳）。`result.usage` は turn の合計で使えない。statusLine は `-p` では 1 回も呼ばれない |
| 11 | slash command | 【実測】`/context /cost /model /compact /clear` と plugin の command は発言として送ると動く。`/clear` は同じ process のまま session_id が替わる。model は control `set_model`、permission mode は `set_permission_mode` でも替えられる |
| 12 | 添付・設定 | 【実測】画像（content に base64 の image）は読めた。`--settings` の hooks・permissions、`--mcp-config`、`--append-system-prompt`、`--plugin-dir` は全部効く。hooks の event は `--include-hook-events` で stream に出る |
| 13 | subagent | 【実測】system `task_started / task_updated / task_notification` と、`parent_tool_use_id` 付きの assistant / user で出る。子の途中の文は出ない |
| 14 | remote control | 【実測】起動の引数 `--remote-control` は `-p` では何も起きない。control `remote_control`（`enabled: true`）で `bridge_state: connected` になり session の URL が返った。claude.ai からの実際の操作は【未確認】。→ S1 の「失う」を「control で有効にできる見込み、要確認」に直す |
| 15 | login の見分け | 【実測】この版の initialize の答えの `account` に `tokenSource` は**無い**（S1 の想定と違う）。`email, organization, subscriptionType, apiProvider` 等と init の `apiKeySource` で見分ける。login 切れは発言ごとに assistant に `error: "authentication_failed"`、result `is_error: true` |
| 16 | thinking・単位 | 【実測】thinking の本文は空で、見積り（`system/thinking_tokens`）だけ。assistant は message 単位でなく **content の block 単位**で来る（S1 の想定と違う） |
| 17 | Agent SDK | 【docs】中で同じ CLI の実行物を起こす。bun の単一実行物は「そのままでは同梱の CLI を見つけられない」と明記。→ **CLI の子 process にする【決定】**。docs に「第三者の製品で claude.ai の login を提供してはならない」の注記（自分で使う道具が対象かは判断できない。今の bantou も利用者自身の login の claude を動かしている）→ 7 節の残件 |
| 18 | control の形 | 【docs】control の message の形は docs に無い。版の上げで変わる危うさ。→ initialize の答えの `capabilities` と `unsupported_request` で見分ける |
| 19 | 副作用 | 【実測】「今後も許可」は cwd の `.claude/settings.local.json` に rule を書く。plan mode は `~/.claude/plans/`（agent ごとの置き場なら `CLAUDE_CONFIG_DIR` の下【未確認】）に file を書く |

### 1.1 残る未確認（実装の中か、切り替えの前の実機で確かめる）

1. claude.ai / アプリから、control `remote_control` で有効にした session を実際に操作できるか（14）。
2. 信頼の確認（workspace trust）・持ち主の確認など、今 TUI に画面で出て `remote-control.ts`・`setup-screens.ts` が自動で答えている物が、stream の process でどうなるか（出ずに進む / error で止まる / control で来る）。
3. 長時間の process（数日）と subscription の扱い・制限（17 の注記を含む）。
4. `--include-hook-events` の event の形の細部（作業状態の元に使うかは 3.8 で「使わない」と決めたので、外部記憶の hooks を残す場合だけ要る）。
5. control の `get_context_usage` を turn 中に呼んだ時の答え（turn の後だけ呼ぶ設計にするので必須ではない）。
6. `/clear` で session_id が替わった後の `--resume` の id（新しい id を記録すればよい見込み）。
7. codex の構造の有る出力の mode（`codex exec --json`・`codex app-server` 等）の有無と、許可の問いを構造で受けられるか。この host に codex は無い。
8. login が切れた時、`claude auth login` を短命の pty で済ませた後、生きている stream の process がそのまま通るか（process の起こし直しが要るか）。
9. 画像以外の添付（PDF 等）を content で渡せるか（今は path を文で渡す形にする）。
10. 【U0 で足した】待機中（turn の無い）の stream の process に messenger の pull の message が届いた時、claude が自分で turn を始めるか（今の TUI で未読に気づく仕組みは `@unagents/messenger` の中で、repo の外）。始めなければ center が「未読がある」の発言を送る（計画 U3・B19）。

## 2. 新しい作りの全体

```
client (desktop / web PC / スマホ) × N ── GraphQL ──┐  各 client は自分の幅で描く（決定 1・2）
                                                    │  subscription conversation(session, after)
center ─ ConversationHub ─ EventLog(session ごと) ─ Normalizer ─ ControlChannel ─ ClaudeStreamDriver ─ claude -p (1 session = 1 process)
                         └ AskBroker（許可・問いの最初の 1 つで確定）            └ ProcessGuard
```

### 2.1 center の部品（新しい file は `packages/center/src/conversation/`）【決定】

| file | 役 | 要点 |
|---|---|---|
| `claude-stream-driver.ts` | claude を子 process で起こし、stdin に JSON 行を書き stdout の JSON 行を読む | 起動の引数は `agents/claude/launch.ts` の stream 版（`buildClaudeStreamArgs`）。pty も pty-wrapper も使わない。stderr は log へ（本文を含み得るので先頭 N byte・level debug）。process group で起こし、止める時は `stdin` を閉じ → 猶予 → SIGTERM（今の `groupKill` を流用） |
| `control-channel.ts` | control_request / control_response の対応づけ | `request_id` を center が振る（`c-<連番>`）。待ちの map と timeout（initialize 30 s、他 10 s）。`unsupported_request` は型付きの失敗にする。claude から来る control_request（`can_use_tool`）は AskBroker に渡す |
| `capabilities.ts` | initialize の答えを読む | `commands, models, agents, account, capabilities, remote_control_available` を保存。知らない版でも落ちない（足りない機能は UI に出さない） |
| `normalize.ts` | stream の行 → `ConversationEvent`（3.1） | block 単位で来る assistant を block の id でまとめる。`stream_event` の部分の文は「進行中の block」として配り、block が閉じたら確定の event 1 つにする（log には確定だけ入れる）。知らない type は `notice`（debug）で素通し |
| `event-log.ts` | session ごとの event の log | 連番 `seq`（session ごと、center の再起動をまたいで続く）。memory の ring（8 MiB、今の `CORE_QUEUE_MAX_BYTES` を流用）+ file（JSON 行）。file は session の状態の dir に mode 0600、上限 32 MiB で古い方の file から回す（2 本）。session の削除で消す。保存の可否は 7 節 決め 2 |
| `conversation-hub.ts` | 購読と再生 | `subscribe(session, after)`: `after` より後を ring → 足りなければ file から再生し、以降は live。`after` が ring と file の両方より古い時は `gap` の event を先に出す。進行中の block は購読の始めに今の姿を 1 回出す |
| `ask-broker.ts` | 許可・AskUserQuestion・ExitPlanMode の問い | 問いを `pending` に置き全 client に配る。**最初に届いた返事 1 つで確定**し control_response を書く。後の返事は「確定済み（誰が・何を）」を返す。返事が来ない間は無期限に待つ（claude も待つ）。今の承認（`approvals.ts`・`approval-notify.ts`）の通知の経路に「許可待ち」を出す |
| `process-guard.ts` | 1 session = 1 process | session 名 → 動いている driver の map と、session の dir の lock file（pid と claude の session_id）。起動の前に lock を見て、生きた pid が在れば起こさない。center の再起動後は残った pid を `agents/claude/reap.ts` の決まりで片づけてから起こす |
| `conversation-supervisor.ts` | session の一生 | 起動 → initialize → 最初の発言 → 動作 → 止める / 起こし直す。process が落ちたら `--resume <最後の session_id>` で 1 回だけ自動で起こし直し、続けて落ちたら `error` の状態で止めて知らせる。`/clear` で session_id が替わったら記録を替える。`remote-control.ts` の supervisor の役（状態 `RcStatus`、`AuthState`、起動の止まり `StartupStall`）を claude について引き継ぐ |
| `context-poll.ts` | context の使用量 | turn の終わり（result）ごとに `get_context_usage` を呼び、今の `context-usage.ts` の出力の形（Session の値）に入れる |

### 2.2 今の file のどこを置き換え、どこを残すか

| file | 扱い | 内容 |
|---|---|---|
| `core.ts` | 作り直す | byte の Queue（`CoreEvent`）を event-log / hub に置き換える。`userInput` の打鍵の扱い（`applyDraftInput`、`SubmitTracker`）は消す。`UserInputResult`（ok / not_running / locked）は発言の mutation の結果に流用 |
| `remote-control.ts` | claude の分は消す | 役は conversation-supervisor へ。画面の読み取り・確認への自動応答・URL の読み取りは消す。codex を当面 pty に残す場合（7 節 決め 1 の案 b）は codex の分だけ残す |
| `wrapper.ts`・`packages/pty-wrapper` | claude では使わない | 中継に残さない【決定】（理由: stream は JSON 行なので pty の変換が要らない。process group と終了の扱いは center で足りる）。codex を残す間は残す。codex も移ったら消す |
| `sessions.ts` | 残す | 起動の入口を supervisor に向ける。`agentId`・model（並行の branch）と合わせる |
| `resession.ts` | 残して中身を替える | 引継ぎを書かせる依頼は「発言を 1 つ送る」になる。新しい会話は「今の process を止め、`--resume` 無しで新しい process」。区切りの文（`RESESSION_DIVIDER` の ANSI）は `divider` の event に替える |
| `input-lock.ts` | 残す | 発言の mutation の受付で効かせる（最初の指示を送り終えるまで locked）。解く契機は「最初の発言の turn が始まった（system/status requesting）」 |
| `attachments.ts` | 残す | 保存はそのまま。画像は content の base64 image として発言に付ける。他の型は保存した path を文で渡す（今と同じ） |
| `status-line.ts` | statusLine の分は消す | `-p` では呼ばれない（実測 10）。hook の URL（`hookPath`・`runHook`）は外部記憶に hooks を残す間は残す |
| `first-input.ts`・`startup-input.ts`・`startup-prompt.ts` | 単純にする | 画面を見て貼る処理を消し、initialize の後に `user` の 1 行を送る。transcript で届いたかを確かめる処理（`transcript.ts`）は不要（stream の `user` の echo か turn の始まりで分かる） |
| `agents/claude/screen.ts`・`setup-screens.ts`・`wording.ts` の画面の文 | 消す | 1.1 の 2 を確かめた後 |
| `agents/claude/login.ts`・`center/src/login.ts` | 部品に分ける | `claude auth login` を短命の pty で（named-agents の設計の側）。stream の process は login の結果を待って起こし直す |
| `agents/claude/launch.ts` | 足す | `buildClaudeStreamArgs`（settings・mcp・plugin・system prompt・agent の置き場の env は今の物を共用。`--remote-control` は外す） |
| `agents/claude/context-usage.ts`・`transcript.ts` | 縮める | jsonl を読む処理は使わなくなる。transcript.ts の頭の決め（本文を保存しない）は 7 節 決め 2 で替わる |
| `session-activity.ts`・`agents/activity.ts`・`hook-events.ts` | 元を替える | 作業状態は stream の event から（3.8） |
| `graphql/*` | 足す | 3.2 |
| `session-changes.ts` | 残す | Changes の view は OpenSpec の MCP の `list` から取る作り（git ではない）で、端末に依らないので影響無し【code: U0】 |

### 2.3 並行の branch との合わせ

- `feat/session-model-agent-switch`（`setSessionModel`、`Session.model / effectiveModel`）: stream の process では control `set_model` で起こし直さずに替える。`effectiveModel` は initialize の答えと `system/init` の `model` で埋める。
- `feat/named-agents`（agents.json、実行 file の path、`CLAUDE_CONFIG_DIR` / `CODEX_HOME`、`createSession(agentId)`、`setSessionAgent`）: driver は agent の実行 file の path と env をそのまま使う。agent の切り替えは process の起こし直し（`--resume` で会話は続く。置き場が替わると jsonl が無いので resume できない → 新しい会話になる【未確認】）。
- この 2 つが develop に入ってから driver の単位に入る（計画の前提）。

## 3. protocol と GraphQL

### 3.1 会話の event【決定】

```ts
type ConversationEvent = { seq: number; at: number; sessionId: string /* claude の */ } & (
  | { kind: "user_message"; text: string; attachments?: AttachmentRef[]; from: ClientRef; queued: boolean }
  | { kind: "assistant_block"; messageId: string; index: number; block: "text" | "thinking"; text: string /* thinking は空 */; thinkingTokens?: number; parentToolUseId?: string }
  | { kind: "tool_call"; toolUseId: string; name: string; input: unknown; parentToolUseId?: string }
  | { kind: "tool_result"; toolUseId: string; content: unknown; isError: boolean; parentToolUseId?: string }
  | { kind: "ask"; askId: string; type: "permission" | "question" | "plan"; toolName: string; input: unknown; description?: string; suggestions?: unknown }
  | { kind: "ask_resolved"; askId: string; decision: "allow" | "deny" | "answered" | "cancelled"; by: ClientRef }
  | { kind: "task"; taskId: string; phase: "started" | "updated" | "notification"; summary?: string }
  | { kind: "status"; state: "starting" | "idle" | "running" | "waiting_ask" | "stopped" | "error"; permissionMode?: string; model?: string }
  | { kind: "turn_end"; result: "success" | "error" | "interrupted"; reason?: string }
  | { kind: "context"; totalTokens: number; percentage: number }
  | { kind: "divider"; reason: "resession" | "wake" | "clear" | "restart" }
  | { kind: "notice"; level: "info" | "warn" | "error"; code: string; text: string }   // login 切れ = code "auth_required"
  | { kind: "gap" }
);
// log に入れない（live だけ）: { kind: "partial"; messageId; index; textDelta }
```

- `seq` は session ごと（今の chunk id と同じく `after` に使う）。
- 進行中の文は `partial` で live だけ配り、block が閉じたら `assistant_block` を 1 つ log に入れる。

### 3.2 GraphQL に足す物【決定】

```graphql
type Subscription { conversation(session: String!, after: Int): ConversationEventGql! }   # payload は kind と JSON
type Mutation {
  sendMessage(session: String!, text: String!, attachmentIds: [String!]): SendResult!       # ok | not_running | locked
  answerAsk(session: String!, askId: String!, decision: AskDecision!, updatedInput: JSON, remember: Boolean): AnswerResult!  # ok | already_resolved(by, decision) | unknown
  interrupt(session: String!): Boolean!
  setPermissionMode(session: String!, mode: String!): Boolean!
  setRemoteControl(session: String!, enabled: Boolean!): RemoteControlResult!   # 1.1 の 1 を確かめてから出す
}
type Session { view: SessionView! /* TERMINAL | CONVERSATION */ commands: [SlashCommand!]! contextUsage: ContextUsage }
type CenterStatus { protocolFeatures: [String!]! }   # "conversation-v1"
```

- 添付は今の `attachToSession` で保存し、返る id を `sendMessage` に付ける（今は path を端末に貼っている物）。
- `terminalOutput / terminalInput / terminalResize` は切り替えの版でも残す（codex と、古い client の為）。

### 3.3 古い client・古い center との互換【決定】

| 組 | 起きる事 | 手当て |
|---|---|---|
| 新しい center + 古い desktop / web | claude の session の `terminalOutput` は byte が流れない | center は claude の session の `terminalOutput` に、購読の始めに 1 回「この session は新しい画面で表示します。bantou を更新してください」の文（ANSI 無しの 1 行）を流す。`terminalInput` は false を返す。session の一覧・承認・最後のメッセージの窓は今のまま動く |
| 古い center + 新しい desktop / web | `conversation` の subscription が無い | client は `CenterStatus.protocolFeatures` に `conversation-v1` が無ければ「center を更新してください」を出す（端末の画面は新しい client に残さない。決定 3）。center の更新は今の `centerUpdate` で出来る |
| desktop の app は center を同梱 | 同じ版で揃う | 揃わないのは web と remote の center だけ |

## 4. 今の機能の対応（実測で埋めた）

| 機能 | 今 | 新しい作り | 確度 |
|---|---|---|---|
| 最初の指示の送り方 | 画面を見て貼る（first-input） | initialize の後に `user` を 1 行 | 実測（2） |
| master-cap の session | TUI + system prompt + 最初の指示 | `--append-system-prompt`・`--settings`・`--mcp-config` は今の物。最初の指示は上と同じ | 実測（12） |
| resession / sleep | TUI に引継ぎを書かせ、止めて新しい会話 | 引継ぎの依頼を発言で送り、turn_end を待って process を止め、新しい process（resume 無し）に引継ぎの指示を送る。sleep から起こす時は同じ。区切りは `divider` | 実測の部品で組める（2・7） |
| 入力の排他（input-lock） | 打鍵を止める | `sendMessage` を locked で返す | 設計 |
| 添付 | path を端末に貼る | 画像 = content の base64、他 = path を文で | 実測（画像）/ 未確認（PDF 等） |
| 割り込み | Esc の byte | control `interrupt`。待っている発言は残る（UI に「待ち n 件」を出す） | 実測（3） |
| 発言の待ち行列 | TUI の中 | claude の待ち行列。center は `user_message.queued` で見せる。待ちの取り消しは出来ない（control が無い）【決定: UI に取り消しは出さない】 | 実測（2） |
| context の使用量 | statusLine・jsonl | turn ごとに `get_context_usage` | 実測（10） |
| 作業状態と進み | hooks 由来（hooks-inventory.md） | stream から: running / idle（status・turn_end）、許可待ち（can_use_tool）、道具の名前と進み（tool_call / tool_result）、subagent（task）。hooks が要る物は無い【決定: 作業状態に hooks を使わない = 原則 7】 | 実測（4・13） |
| 外部記憶への渡し | hooks | center が event-log から渡す（本文を扱う事になる → 7 節 決め 2）。決まるまでは今の hooks を `--settings` で残す（効く: 実測 12） | 設計 |
| remote の cap | center の session を MCP の窓口で。worker の結果・質問は server → messenger の pull → cap の messenger の MCP（`check_messages`） | 【code】`remote_*`・`worker_reply` の道具（`tools.ts`）・起動（`remotes.ts` → `link.launch`）・worker の動き（`worker-ws.ts` の最後の書き込みの時刻）は center の session の端末に依らず、変わらない。server の側の worker は今すでに headless の `claude -p --output-format stream-json`（`server/server/utils/bantou/claude.ts:100-129・265`、pty でない）で範囲の外。待機中の stream の process が messenger の未読で自分で turn を始めるかは repo の外（`@unagents/messenger`）で【未確認】（1.1 の 10。始めなければ center が発言で起こす） | code（U0）。未読の気づきだけ未確認 |
| 確認の画面（信頼・持ち主の確認） | 画面を読んで自動で答える | 【未確認】（1.1 の 2）。出ない見込みなら消す。control で来れば AskBroker に載せる | 未確認 |
| login | TUI の login 画面 | `notice(auth_required)` を出し、`claude auth login` を短命の pty（named-agents の部品）。済んだら process を起こし直す | 作り直す（未確認 1.1 の 8） |
| /command | 端末に打つ | 発言として送る。補完は initialize の `commands`。`/model` は `set_model`、permission mode は `set_permission_mode` で UI の部品にする。`/config`・`/login` の様な画面の command は使えない | 実測（11） |
| Changes の view | git ではなく OpenSpec の MCP（`openspecUrl`）の `list`（`store = session 名`、`session-changes.ts:52-91`） | 変わらない（session 名だけを使い、端末・core に依らない） | code（U0） |
| 最終メッセージの窓 | turn の終わりの最後の応答（`sessionMessage`）。元は hooks の `Stop` の `last_assistant_message` → `AgentEvent` の `turn-ended` → `publishLastMessage`（`session-activity.ts:9`） | `turn_end` の直前の `assistant_block`（text）から `turn-ended` の `AgentEvent` を作り、今の `publishLastMessage` に流す。hooks を残すなら二重を止める（計画 B15・B16） | 設計 + code（U0） |
| statusLine | 呼ばれる | 呼ばれない。値は context・status の event から | 実測（10） |
| remote control（claude.ai / アプリ） | 起動の引数 | control `remote_control` で有効にできる見込み。実際の操作は要確認 | 一部実測（14） |
| permission mode | TUI の Shift+Tab | `set_permission_mode`。plan の承認で default に戻る | 実測（5・11） |
| thinking の表示 | TUI | 本文は出ない。「考え中（約 n tokens）」だけ | 実測（16） |

### 4.1 失う・作り直す物

- 失う: TUI だけの画面（`/config`、`/login` の画面、TUI の差分表示・色）、thinking の本文、待ち行列の発言の取り消し、端末の画面そのもの（claude の session）。
- 作り直す: login（短命の pty）、許可・選択肢・plan の問いの画面、/command の補完、model・permission mode の切り替えの部品、resession / sleep の手順、最初の指示、最終メッセージの窓の元。
- 見込みで残る: remote control（control で有効にする。実際の操作は要確認）。

## 5. codex

- 【code】今の codex は pty の TUI（`agents/codex/osc.ts` で title を読む）と rollout の file を追う（`rollout.ts`・`rollout-file.ts`）作り。rollout は道具の呼び出し・結果を持つので、出力の event の元には使える。
- 入力・許可を構造で渡す道（`codex exec --json`・`codex app-server` 等）の有無は【未確認】（1.1 の 7）。
- 案（7 節 決め 1）:
  - (a) 一緒に移す: codex の session も会話の表示。調べて道が在れば `conversation/codex-driver.ts` を足し、normalize に codex の型を足す。道が無ければ切り替えが遅れる。
  - (b) 当面 端末の画面のまま: codex の session だけ xterm の画面が残り、desktop とスマホで同時に開くと幅の取り合いが残る。TerminalView・pty-wrapper・remote-control.ts の codex の分は残る。

## 6. ui

- 部品は `packages/ui/src/conversation/` に置き、desktop・web の PC の幅・スマホで共用【決定】。幅は client の CSS だけで決め、center に送らない。
  - `ConversationView.vue`（外枠。購読・再生・自動の scroll）、`useConversationStore.ts`（seq・gap・partial の合成）、`api/conversation.ts`（subscription と mutation）
  - `MessageUser.vue`（待ちの印つき）、`MessageAssistant.vue`（Markdown・streaming）、`ToolCall.vue`（名前と要約の 1 行、開くと入力と結果。長い結果は先頭 N 行）、`SubagentGroup.vue`（parent_tool_use_id でまとめる）
  - `AskPermission.vue`（許可 / 拒否 / 今後も許可、入力の書き換えは出さない【決定: 最初は出さない】）、`AskQuestion.vue`（選択肢）、`AskPlan.vue`（plan の Markdown と承認 / 差し戻し）。確定後は「誰が・何を」を出す
  - `StatusBar.vue`（作業状態・context・model・permission mode・割り込みの button）、`Composer.vue`（入力欄・添付・`/` の補完）
- Markdown: 既存の依存を確かめ、無ければ `markdown-it` + code の色づけは `shiki` を遅延で読む【決定】。HTML の生の埋め込みは無効。
- 長い会話: 仮想 scroll（既存の依存を確かめ、無ければ `@tanstack/vue-virtual`）。高さの変わる行（開閉）に対応。
- 置き換える: `TerminalView.vue`・`useTerminalStore.ts`・`api/terminal.ts`（claude の session）、web の `PhoneSessionPage.vue` の端末の部分、`holdSize` の手当て。

## 7. 守る物と、利用者に決めてもらう点

### 7.1 守る物（決めた事）【決定】

- 許可の問いに答えられるのは、その session を操作できる client（今の session の操作の権限と同じ。web は今の pair 済みの client）。最初の返事で確定し、確定は全 client に配る。
- web からの操作: 今の GraphQL の認証の上に足すだけ。新しい経路は作らない。
- 「今後も許可」は cwd の `.claude/settings.local.json` を書き換える（実測 19）。UI の button に「この dir の設定に書く」と出す。
- center の log（`log.ts`）には会話の本文を出さない（今の決めのまま）。event-log だけが本文を持つ。

### 7.2 利用者に決めてもらう点（推奨を先頭に）

1. **codex の session**
   - 推奨 (b) 当面 端末の画面のまま: 切り替えが遅れない。codex だけ desktop とスマホの幅の取り合いが残る。理由: codex の構造の道が未確認で、claude の切り替えを止めない為。
   - (a) 一緒に移す: 全部の session が会話の表示になるが、codex の道が無ければ切り替え全体が遅れる。
2. **会話の本文を center に残すか**（今の決め「会話の本文は保存・配布・log に出さない」= `transcript.ts` の頭と `external-memory.md` 2 節を変える）
   - 推奨 (a) center の session の dir に保存（本人だけが読める権限、上限 32 MiB、session を消すと消える）: center を再起動しても、後から開いたスマホでも過去の会話が見える。理由: claude から履歴を取り直す道が無い（実測 8）。
   - (b) memory だけ: center を再起動すると過去の会話は見えない（新しい発言から）。
   - どちらでも「配布」（client への配信）は必要になる。外部記憶に event-log から渡すかは別に (a) の後で決める（それまで hooks のまま）。
3. **remote control（claude.ai / アプリからの操作）**
   - 推奨 (a) 切り替えの前に実機で確かめ、動けば session の画面に「claude.ai で開く」の切り替えを置く（既定は今と同じに合わせる）。
   - (b) やめる: claude.ai / アプリから bantou の session は操作できなくなる（bantou の web が代わり）。
4. **Agent SDK の注記（claude.ai の login の扱い）**: 推奨 = 今と同じく利用者自身の login の claude を利用者自身の道具が動かす形を続ける（新しい作りでもこの点は変わらない）。気になる場合は API key の利用に限る案も在る（利用料の形が変わる）。

S1 の未決 #3（再起動をまたぐ履歴）は 2 に、#4（pty-wrapper）は【決定: 残さない】、#5（TUI の command）は【決定: model と permission mode の切り替えだけ部品にする】、#1（login の道）は named-agents の設計の側（短命の pty）に移した。

## 8. 危ない所

1. control の形が docs に無い（実測 18）。版の上げで壊れる。→ capabilities を見て機能を落とす。版ごとの smoke test（実機）を切り替えの前の項目に入れる。
2. 許可の問いは返事が無いと無期限に待つ（実測 4）。誰も見ていない時に止まる → 今の承認の通知（push）に載せる。
3. 二重の起動で jsonl が壊れる（実測 9）→ ProcessGuard。
4. subscription の login で長時間の process（1.1 の 3）。
