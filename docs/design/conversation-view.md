# 会話の表示へ作り替える設計（端末の画面をやめ、構造の有る入出力で claude を動かす）

- 作成: 2026-12-13（S1 の spike の下書き）。改訂: 2026-12-13（S3: login 済みの実測で直し、実装できる細かさにした）。改訂: 2026-12-13（S4: 利用者の指示「表示し直す時は最新から画面に出せる分だけ逆順で取り、scroll で巻き戻したら溜めた分を順に出す」を 3.4・3.5 に入れ、決め 2 を (a) で確定）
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
                                                    │  query conversationPage(before / latest) + subscription conversation(session, after = 表示した時点の最新)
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
| `event-log.ts` | session ごとの event の log | 連番 `seq`（session ごと、center の再起動をまたいで続く）。memory の ring（直近の分）+ file（JSON 行の追記、seg に分けて回す、逆向きに読む索引付き）。口は `latest(n)`・`before(seq, n)`・`after(seq)`・`headSeq()`・`oldestSeq()`。形の細部は 3.4.5。保存は 7 節 決め 2 で (a) に決まり |
| `conversation-hub.ts` | 頁の問い合わせと live の購読 | **頭からの再生をしない**（S4）。`page(session, {latest \| before}, limit)` で最新から / ある seq より前を新しい方から N 件（境で道具の対を切らない。3.4.2）。`subscribe(session, after)` は `after` より後の live だけ（`after` は普通は頁の `headSeq`。つなぎ直しの小さな差分だけ埋め、差分が上限を越えたら `resync` を出して client に頁を取り直させる）。進行中の block は購読の始めに今の姿を 1 回出す。client ごとの状態は持たない（cursor は client が持つ） |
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
  | { kind: "resync" }   // live の購読で、after からの差分が大きすぎる / after が log に無い。client は latest の頁から取り直す（S4。旧 gap を置き換え）
);
// log に入れない（live だけ）: { kind: "partial"; messageId; index; textDelta }
```

- `seq` は session ごと（今の chunk id と同じく cursor に使う。`before` / `after` の両方向）。
- 進行中の文は `partial` で live だけ配り、block が閉じたら `assistant_block` を 1 つ log に入れる。

### 3.2 GraphQL に足す物【決定】

```graphql
type Query {
  # 表示し直す時の最初の 1 回は before を付けない（= 最新から）。巻き戻しは before = 手元の一番古い seq。
  conversationPage(session: String!, before: Int, limit: Int = 40): ConversationPage!
}
type ConversationPage {
  events: [ConversationEventGql!]!   # 古い → 新しい の順で返す（取るのは新しい方から。画面は上に足すだけ）
  oldestSeq: Int                      # この頁の一番古い seq（次の before）。events が空なら null
  headSeq: Int!                       # 問い合わせた時点の最新の seq（live の購読の after に使う）
  hasOlder: Boolean!                  # false = これより前は残っていない（保存の上限で消えた / 会話の始まり）
  truncatedBefore: Boolean!           # hasOlder=false の理由が「保存の上限で消えた」の時 true（画面に「ここより前は残っていない」）
  partial: [PartialGql!]!             # 進行中の block の今の姿（latest の頁だけ）
}
type Subscription { conversation(session: String!, after: Int!): ConversationEventGql! }   # after より後の live だけ。payload は kind と JSON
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

- `limit` の上限は 200（越えたら 200 に丸める）。1 頁の大きさの上限は 1 MiB（JSON）で、越える所で頁を切る（`hasOlder` は true のまま）。道具の結果が大きい物は 3.4.2 の切り詰めを効かせる。
- 添付は今の `attachToSession` で保存し、返る id を `sendMessage` に付ける（今は path を端末に貼っている物）。
- `terminalOutput / terminalInput / terminalResize` は切り替えの版でも残す（codex と、古い client の為）。

### 3.3 古い client・古い center との互換【決定】

| 組 | 起きる事 | 手当て |
|---|---|---|
| 新しい center + 古い desktop / web | claude の session の `terminalOutput` は byte が流れない | center は claude の session の `terminalOutput` に、購読の始めに 1 回「この session は新しい画面で表示します。bantou を更新してください」の文（ANSI 無しの 1 行）を流す。`terminalInput` は false を返す。session の一覧・承認・最後のメッセージの窓は今のまま動く |
| 古い center + 新しい desktop / web | `conversation` の subscription が無い | client は `CenterStatus.protocolFeatures` に `conversation-v1` が無ければ「center を更新してください」を出す（端末の画面は新しい client に残さない。決定 3）。center の更新は今の `centerUpdate` で出来る |
| desktop の app は center を同梱 | 同じ版で揃う | 揃わないのは web と remote の center だけ |

### 3.4 表示し直す時の読み込み: 最新から逆向きに取る（S4、利用者の指示）【決定】

利用者の指示（趣旨）: 「今はやり取りの stream を全部上から流している。メインでやり取りしている session 以外（別の session から戻った時等）は、最新から画面に出せる分を逆順で取り、scroll で巻き戻した時に溜めた分を順に出す」。

#### 3.4.1 流れ

1. 画面が session を表示する（別の session から戻る、後から開く、app を開き直す、つなぎ直し）時、client は `conversationPage(session)`（`before` 無し = 最新から、`limit` 既定 40）を 1 回問い合わせる。center は log の新しい方から N 件を取り、古い → 新しいの順に並べて返す。**頭からの再生はしない**。
2. 同時に `conversation(session, after = headSeq)` の subscription を張り、以降の event を live で受ける。頁の問い合わせと購読の間に入った event は `after = headSeq` で埋まる（hub は `after` より後を ring から出してから live に移る。ring に無ければ `resync`）。
3. 取った分で画面が埋まらなければ（3.4.2）、`before = oldestSeq` で続けて取り足す。
4. 利用者が上へ scroll して上の端に近づいたら、`before = 手元の一番古い seq` で次の頁を取り、上に足す（3.4.3）。`hasOlder = false` になったら止め、`truncatedBefore` なら「ここより前は残っていない」、そうでなければ「会話の始まり」を出す。
5. 今 表示して使っている session は live を受け続ける（今までどおり）。表示を離れた session は subscription を切る（今の `detach` と同じ）。

#### 3.4.2 「画面に表示できる分」の決め方

- event の数は高さに比例しない（長い応答 1 つで画面が埋まる、道具の 1 行は低い）。center は画面の高さを知らない（決定 2: 幅・高さは client だけの物）。→ **最初は固定の件数（既定 40 件の確定した event）を取り、client が描いた高さが「見える高さ × 1.5」に足りなければ同じ口で取り足す**。取り足しは 1 回の表示で最大 5 頁（それでも足りないのは会話が短い時だけ）。
- 数える単位は「確定した event」（log に入る物）。`partial`（進行中の block）は数えず、latest の頁の `partial` に今の姿を 1 つずつ付ける。client はそれを一番下に置き、live の `partial` / `assistant_block` で続ける。
- 境で切らない: 頁の一番古い端が `tool_result` / `ask_resolved` / `parentToolUseId` 付きの event の時、対になる `tool_call` / `ask` / 親の `tool_call` まで頁を広げる（`limit` を越えてよい。上限は `limit + 50` 件、越えたら切って `hasOlder = true`。client は対の片方が無い `tool_result` を「前の続き」として 1 行で出す）。`assistant_block` は block 単位で確定しているので途中で切れない。
- 大きい event: 1 頁の JSON の上限 1 MiB。`tool_result.content` が 64 KiB を越える物は頁では先頭 64 KiB と `truncated: true` にし、開いた時に `conversationEvent(session, seq)` で全体を取る（log には全体が在る）。

#### 3.4.3 画面の側（`ui/src/conversation/`）

- 表示は下に寄せる（短い会話でも入力欄の上から積む）。新しい event が来た時、利用者が一番下に居れば下に付いて行き、上を読んでいれば位置を動かさず「新しい発言 n 件」の印を出す。
- 上の端から 1 画面分の所まで来たら次の頁を取る（取り中は重ねて取らない）。上に足しても見ている位置が動かないよう、足す前の `scrollHeight` と `scrollTop` を覚え、足した後に差を `scrollTop` に足す（仮想 scroll では、先頭に足した行の数だけ index をずらし、見えている先頭の行の offset を保つ。`@tanstack/vue-virtual` の `scrollToIndex` + `measureElement` で行う）。
- 仮想 scroll との関係: 頁で取り足した event は store の配列の先頭に足す。描くのは見える範囲 ± α だけなので、取った数が多くても描く量は増えない。
- 覚えておく量（memory の上限）: store は session ごとに「取った event の連続した範囲（`oldestSeq`〜`headSeq`）」を持つ。上限は全 session の合計 5000 件 / 8 MiB の目安で、越えたら「今表示していない session のうち最後に見たのが古い物」から丸ごと捨て、表示中の session は古い側（画面の上の方）から捨てる（捨てた分は `hasOlder = true` に戻し、また scroll で取れる）。
- 別の session から戻った時: 覚えている分を即座に描き、`conversation(session, after = 手元の headSeq)` で差分だけ受ける（頁の問い合わせ無し）。差分が大きすぎて `resync` が来たら、覚えている分を捨て、latest の頁から取り直す。
- 覚えていない session（初めて開く・捨てた後）は 3.4.1 の 1 から。

#### 3.4.4 複数の client

- client ごとに「どこまで取ったか」（手元の範囲と cursor）を持つ。center は client ごとの状態を持たず、問い合わせの `before` と購読の `after` だけで答える。desktop・web の PC・スマホが同じ session を別々の範囲で見てよい。
- 発言・問いへの返事は今までどおり session に 1 つ。どの client で起きた事も event として全員の live に届く。

#### 3.4.5 event-log の file の形

| 項目 | 決め |
|---|---|
| 置き場 | center の session の状態の dir の下 `conversation/`。dir 0700・file 0600（本人だけが読める）。決め 2 (a) |
| 形 | 追記だけの JSON 行（1 行 = 1 event、`seq` 付き）。seg file `events-<最初の seq>.jsonl` に分け、1 本 4 MiB で次の seg へ |
| 連番 | session ごとに 1 から。center の再起動の後は最後の seg の末尾の行から `seq` を読み、続きから付ける（末尾が壊れていれば 1 つ前の完全な行） |
| 逆向きに読む索引 | seg ごとに `events-<最初の seq>.idx`（固定長: `seq` と byte の offset を 64 件ごとに 1 つ）。`before(seq, n)` は索引で seg と offset を引き、そこから後ろ向きに block（64 KiB）単位で読んで行に割る。索引が無い / 壊れている時は seg を前から読み直して作り直す |
| 回す大きさ | session ごとに合計 32 MiB（seg 8 本）。越えたら一番古い seg と索引を消し、`truncatedFrom = 消した seg の最後の seq + 1` を `meta.json` に書く（`truncatedBefore` の元） |
| 壊れた行 | 読む時に JSON として読めない行は飛ばして log（本文は出さず seg 名と offset だけ）。書く時は 1 行を 1 回の write で書き、center の落ちで書きかけた末尾の行は起動の時に切り捨てる |
| memory との境 | ring に直近の 2 MiB（目安 数千件）を持つ。`latest` と最近の `before`・`after` は ring から、ring より古い分は file から。ring は file の写しで、正本は file |
| session を消した時 | `conversation/` を丸ごと消す |
| 改名 | 置き場は session の状態の dir に付くので、今の改名（状態の dir の付け替え）にそのまま付いて行く。中の event に session 名は書かない（`sessionId` は claude の id） |
| 移動（別の center へ） | 持って行かない（今の session の移動の範囲に会話は入っていない）。移った先では空から |

#### 3.4.6 巻き戻しの限り

- 保存の上限（32 MiB）を越えて消えた分より前は、`hasOlder = false`・`truncatedBefore = true` で返し、画面に「ここより前は残っていない（保存の上限）」を出す。
- 保存を始める前（この作りへ切り替える前）の会話は無い。切り替えの後に始めた / resume した session の event からだけ在る（claude から過去を取り直す道は無い: 実測 8）。

### 3.5 今の作り（端末の画面）で同じ事が出来るか【code: `develop` b9f26c6】

- 利用者の理解「今は全部上から流している」は**ほぼ合っている**。正確には:
  - center（`core.ts:370-382` `subscribe`）は session ごとに出力の byte を chunk の Queue（上限 `CORE_QUEUE_MAX_BYTES` = 8 MiB、`:286` で古い chunk から捨てる）に持ち、購読の `after` が Queue の中に在ればその後だけ、無ければ（初めて開く・`after` が古い）`reset` の後に **Queue に残っている全部（最大 8 MiB）を頭から**流す。GraphQL の `terminalOutput(session, after)`（`graphql/resolvers/subscription.ts:134-150`）がそのまま中継する。
  - 画面（`ui/components/TerminalView.vue:350-363` `open`）は session を開く度に `term.reset()` し、`ui/composables/useTerminalStore.ts:58-66` `attach` が手元の buffer（`terminalBuffer.ts`、session ごと 2 MiB）を全部 xterm に書き直してから、`lastId` の後を購読する。つまり**別の session から戻った時も、手元の最大 2 MiB を頭から xterm に書き直し**、手元に無ければ center の最大 8 MiB を頭から受ける。
  - 「全部」は会話の始まりからではなく、上限で切った残り（center 8 MiB / 画面 2 MiB）の頭から。
- 端末の画面で「最新から逆向き」は**出来ない**。理由: 流れているのは TUI の画面を描く byte（ANSI の cursor の移動・部分の描き直し・alt screen）で、ある chunk の意味はそれより前の全部の byte で作られた画面の状態に依る。途中の chunk から書いても画面は合わない（だから今も `after` が Queue に無い時は `reset` して頭から流している）。後ろ向きに取って上に足す事も、byte の列では「前の行」が定まらないので出来ない。出来るのは「center が今の画面の写し（xterm の headless で描いた結果）を作って送る」形だが、それは幅の取り合い（決定 2）を残し、scroll の巻き戻しも写しの scrollback の範囲だけになるので採らない。→ 逆向きの paging は会話の表示（event の単位で意味が閉じている）で初めて出来る。
- codex を当面 端末の画面に残す場合（決め 1 b）、codex の session は今のまま頭から流す。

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
  - `ConversationView.vue`（外枠。最新の頁・live の購読・下寄せ・上の端での取り足しと位置の保持。3.4.3）、`useConversationStore.ts`（session ごとの取った範囲・partial の合成・`resync`・memory の上限で捨てる）、`api/conversation.ts`（頁の query・subscription・mutation）
  - `MessageUser.vue`（待ちの印つき）、`MessageAssistant.vue`（Markdown・streaming）、`ToolCall.vue`（名前と要約の 1 行、開くと入力と結果。長い結果は先頭 N 行）、`SubagentGroup.vue`（parent_tool_use_id でまとめる）
  - `AskPermission.vue`（許可 / 拒否 / 今後も許可、入力の書き換えは出さない【決定: 最初は出さない】）、`AskQuestion.vue`（選択肢）、`AskPlan.vue`（plan の Markdown と承認 / 差し戻し）。確定後は「誰が・何を」を出す
  - `StatusBar.vue`（作業状態・context・model・permission mode・割り込みの button）、`Composer.vue`（入力欄・添付・`/` の補完）
- Markdown: 既存の依存を確かめ、無ければ `markdown-it` + code の色づけは `shiki` を遅延で読む【決定】。HTML の生の埋め込みは無効。
- 長い会話: 仮想 scroll（既存の依存を確かめ、無ければ `@tanstack/vue-virtual`）。高さの変わる行（開閉）に対応。先頭に足した時の位置の保持は 3.4.3。
- 置き換える: `TerminalView.vue`・`useTerminalStore.ts`・`api/terminal.ts`（claude の session）、web の `PhoneSessionPage.vue` の端末の部分、`holdSize` の手当て。

## 7. 守る物と、利用者に決めてもらう点

### 7.1 守る物（決めた事）【決定】

- 許可の問いに答えられるのは、その session を操作できる client（今の session の操作の権限と同じ。web は今の pair 済みの client）。最初の返事で確定し、確定は全 client に配る。
- web からの操作: 今の GraphQL の認証の上に足すだけ。新しい経路は作らない。
- 「今後も許可」は cwd の `.claude/settings.local.json` を書き換える（実測 19）。UI の button に「この dir の設定に書く」と出す。
- center の log（`log.ts`）には会話の本文を出さない（今の決めのまま）。event-log だけが本文を持つ（file は 0600、3.4.5）。

### 7.2 利用者に決めてもらう点（推奨を先頭に）

1. **codex の session**
   - 推奨 (b) 当面 端末の画面のまま: 切り替えが遅れない。codex だけ desktop とスマホの幅の取り合いが残る。理由: codex の構造の道が未確認で、claude の切り替えを止めない為。
   - (a) 一緒に移す: 全部の session が会話の表示になるが、codex の道が無ければ切り替え全体が遅れる。
2. **会話の本文を center に残すか** → **(a) で決まり**（S4。利用者の指示「scroll で巻き戻したら溜めたストリームを吐き出す」が溜めて持つ事を前提にしている為。master-cap の決め）
   - center の session の状態の dir に保存（本人だけが読める 0600、session ごと上限 32 MiB、session を消すと消える）。center を再起動しても、後から開いた client でも巻き戻せる。形は 3.4.5。
   - 関わる今の決めの直し方（実装の単位 B5 の commit で一緒に直す）:
     - `packages/center/src/agents/claude/transcript.ts` の頭の注記「会話の本文は保存・配布・log に出さない」: この file は transcript の一致を見るだけで、stream の session では使わなくなる（2.2）。注記を「この file は本文を保存・配布・log に出さない。会話の本文の保存と配布は `conversation/event-log.ts`（0600、session の削除で消す）と `conversation-hub.ts` だけが行い、log には出さない」に替える。D2 で file ごと消す時に注記も消える。
     - `docs/design/external-memory.md` の「書き込み（bantou → memory）」の 2（利用者の発言は hook の payload、応答の本文は `Stop` の `last_assistant_message`、transcript は読まない、pty の text は素材にしない）: 「stream の session では event-log の `user_message` と `turn_end` の直前の `assistant_block` を素材にできる。どちらを元にするかは外部記憶への渡しを event-log から行うかの決め（下）の後で直す。それまで hooks の元のまま」の注記を足す。本文を center の disk に置く事（0600、session の削除で消す）を「何を決めたか」に 1 行足す。
   - 外部記憶に event-log から渡すかは別に後で決める（それまで hooks のまま。計画 B16）。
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
