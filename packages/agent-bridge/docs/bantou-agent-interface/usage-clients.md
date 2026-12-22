# 利用箇所の棚卸し: Desktop・Web・共有 UI・center-client（Issue #103 作業 1・2・4 の一部）

- 基: develop `e4cc39e9d94eccd4af820b9c0164bdc38dfe082f`（branch `docs/103-inv-clients`）
- 調べた範囲: `packages/desktop`（src・src-tauri・e2e）、`packages/web`（app・server・e2e）、`packages/ui`（api・composables・components・types・test・e2e）、`packages/center-client`（src・test）
- 範囲外（`packages/center`・`center-app`・`agent-bridge`・`server`・`protocol`・`memory`）は、spawn 系の grep の結果を file:line だけ「他の範囲」に並べた。中身は読んでいない。
- 調べ方: (1) 全 packages に `child_process|Bun.spawn|spawn(|execFile|.stdin|kill(|claude-agent-sdk|spawnSync|execSync` を grep。(2) 自分の範囲は、`ui/api/graphql-docs.ts`・`ui/api/conversation.ts`・`ui/api/center.ts`・`ui/api/sessions.ts` の GraphQL 文書と、その呼出元（`grep` で関数名から逆引き）を読んだ。(3) 表示側は `ui/composables/conversationView.ts`・`toolRun.ts`・`conversationAsk.ts`・`conversationStore.ts`・`ui/components/conversation/*` の event の扱いを grep で拾った。(4) エージェント名の分岐は `"claude"|"codex"|"jai"` を grep。
- 動かしてはいない（読んだだけ）。test の列は file 名の対応で、中身の網羅は確認していない。
- 行番号は基の SHA の物。

## 0. 結論（先に）

- この範囲に、エージェントの直接 spawn・stdin/stdout・pid・kill・各エージェントの SDK の import は **無い**。Desktop の spawn は Center の sidecar 起動だけ（`packages/desktop/src-tauri/src/center.rs:706`）。
- 全てのエージェント操作は Center の GraphQL（`/graphql`、mutation・query・subscription）か、Center の MCP tool（`center_call`）を通る。Desktop は Rust の gateway（`center_graphql.rs`）、Web は backend の relay（`center-client/src/graphql.ts`）が中継する。中継は文書を解釈せず転送する。ただし Web は mutation の許可表（`center-client/src/graphql-guard.ts:12` `WEB_ALLOWED_MUTATIONS`）で制限する。
- エージェント名の分岐は少数ある（U-40〜U-44）。

## 1. 利用箇所の表

共通: 呼出元の `ui/...` は `packages/ui/...`。入力・結果は GraphQL の変数・戻り。「失敗の時」は読んだ範囲での挙動。

| ID | file:line | 呼出元 | 目的 | 入力 | 結果 | 副作用 | 失敗の時 | タイミング | 既存の test | Center の受け口 | エージェント固有の依存 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| U-01 | ui/api/conversation.ts:90（文書 :14） | ui/composables/conversationStore.ts:396 ← ui/components/conversation/Composer.vue:197（`sendWithAttachments` ui/composables/conversationAttachments.ts:35） | 発言の送信・追加送信（busy 中は Center が queue）・添付 id を載せる | session, text, attachmentIds | `result`: ok / not_running / locked | 画面側は送れた添付だけ下書きから外す | not_running・locked は知らせを出し文は残す（Composer.vue:5 のコメント、conversationInput.ts:90 `sendNoticeOf`） | 利用者が送信 | ui/test/conversation-input.test.ts, conversation-attachments.test.ts, conversation-store.test.ts; web/e2e/conversation-session.shared.ts:73（sendMessage を検証）, composer-web.spec.ts, pc-composer-*.spec.ts; desktop/e2e/conversation-session.spec.ts | mutation `sendMessage` | 無し |
| U-02 | ui/components/conversation/Composer.vue:440 | Composer.vue（再セッションの文 `RESESSION_TEXT` を発言として送る） | 再セッション（リセッション）を発言で行う | RESESSION_TEXT | U-01 と同じ | 発言として会話に載る | U-01 と同じ | 利用者の操作 | 未確認 | `sendMessage` | 文の中身が特定エージェントの命令を想定しているか **未確認** |
| U-03 | ui/api/attachment.ts:25（文書 graphql-docs.ts:82） | ui/components/conversation/Composer.vue:14,91,95 | 画像の貼付け・添付を Center に保存し path を得る | session, type, dataB64 | `{ path }` | Center 側に file が出来る | `AttachOutcome` に断りを載せる（attachImageProblem attachment.ts:44） | 貼付け・選択・drop | ui/test/conversation-attachments.test.ts; web/e2e/pc-composer-clipboard.spec.ts, composer-image-input.spec.ts, composer-large-images.spec.ts, pc-attach-check.spec.ts | mutation `attachToSession`（Web 許可表に在る） | 無し |
| U-04 | center-client/src/graphql.ts:12 `MAX_GRAPHQL_BYTES` | Web の中継 | 画像 20MB の base64 を通す上限 | body | 超えると 413 | — | 413 | — | center-client/test/graphql.test.ts | `/graphql` | 無し |
| U-05 | ui/api/conversation.ts:83（文書 :13） | ui/composables/conversationStore.ts:193（subscribe）| 逐次出力・確定済みの event を受ける（購読） | session, after(seq), epoch | `kind seq at sessionId data` の列。`partial` は seq・at が null | store に溜め、画面へ | 接続状態は `onStatus`。epoch が違えば `resync`（conversationStore.ts:222-264） | session を開いた時〜閉じる | ui/test/conversation-store.test.ts, conversation-follow.test.ts, conversation-status-live.test.ts, real-stream-rows.test.ts | subscription `conversation` | event の kind の語彙（`ui/types/conversation.ts:12-52`）は Center の物。Claude 寄りの語（Claude の形の `answers` 等）が型の注釈に在る（:93） |
| U-06 | ui/api/conversation.ts:9,70-80 | conversationStore.ts（open :335, loadOlder :372） | 履歴の取得（頁。最新から遡る）。partial（途中の文・thinking）も返る | session, before, limit | `events oldestSeq headSeq epoch hasOlder truncatedBefore partial` | store に追加 | 古い Center が `thinking` を知らない時は `Q_CONVERSATION_PAGE_OLD` に落とす（:75-79） | 開く・上へ scroll | ui/test/conversation-older.test.ts, conversation-history-k1.test.ts, conversation-store-loading.test.ts; web/e2e/conversation-loading.shared.ts | query `conversationPage` | 無し |
| U-07 | ui/api/conversation.ts:36-44 `fromGql` | conversation.ts | 逐次出力（partial の textDelta、thinking）の写し | ConversationEventGql | 画面の型 | — | — | 購読の都度 | ui/test/conversation-thinking.test.ts | `conversation` / `conversationPage.partial` | 無し |
| U-08 | ui/composables/conversationView.ts:141-171 | conversationStore → ConversationView.vue:152 | メッセージ確定（assistant_block を messageId:index で partial と突き合わせ、確定したら partial を消す :176）、user_message、queued | events, partials | rows | — | — | 描画の都度 | ui/test/conversation-view.test.ts, real-stream-rows.test.ts | `conversation` | 無し |
| U-09 | ui/composables/conversationView.ts:77-78,128,157, :558-560,650 | ConversationView.vue | Tool Call と Tool Result の対（toolUseId）を 1 行にする。複数結果・`truncated`・`outcome: denied/interrupted`・`backgrounded` の扱い | tool_call, tool_result | row | — | 結果が頁外なら呼出行だけ | 描画の都度 | ui/test/conversation-tool.test.ts, tool-run.test.ts | `conversation` | **Tool 名・input の形で分岐**（U-40 参照） |
| U-10 | ui/composables/toolRun.ts:14-134,177,295-306 `groupToolRuns` | ConversationView.vue:152 → ToolRun.vue / ToolCall.vue | Tool Call の畳み（連続する呼出を 1 組に）、ask 等で区切る、`task`（subagent）、種類別の見せ方（command / read / edit / search / web / subagent） | rows | 畳んだ rows | — | — | 描画の都度 | ui/test/tool-run.test.ts | `conversation` | Tool 名 → 種類の表 `KIND_OF`（toolRun.ts:~195-215、Bash/Read/Edit/MultiEdit/Write/NotebookEdit/Grep/Glob/WebFetch/WebSearch/Task/Agent）、`mcp__` 接頭辞は mcp、他は other（:217-220）。**Claude の Tool 名に依存** |
| U-11 | ui/api/conversation.ts:98（文書 :16） | conversationStore.ts:399 ← ui/components/conversation/AskCard.vue:33 | 承認 yes/no（permission）・plan の承認・差し戻し | session, askId, reply{decision: allow/deny/answer, remember?, message?, updatedInput?} | `result`: ok / already_resolved / unknown / invalid, decision, by | ask_resolved が event に出る | already_resolved 等を画面に反映（conversationStore.ts:400 付近） | 利用者が押す | ui/test/conversation-ask.test.ts, conversation-store.test.ts; web/e2e/conversation-session.shared.ts:80（answerAsk を検証）, send-to-main.shared.ts, temp-chat.shared.ts; desktop/e2e/conversation-session.spec.ts | mutation `answerAsk` | `reply.answers` の写し（claude の形 "a, b"）は Center が行う（types/conversation.ts:93） |
| U-12 | ui/components/conversation/AskQuestion.vue（呼出は AskCard.vue:33） | AskCard | 選択型／自由記述の質問に答える | `answers: {質問文: [label…]}`（単一選択も配列）、`message` | U-11 と同じ | — | U-11 と同じ | 利用者が答える | ui/test/conversation-ask.test.ts | `answerAsk` | AskBody.type=question |
| U-13 | ui/api/conversation.ts:102（文書 :17） | conversationStore.ts:292 | 開いた時に待ちの問いを引く（`pendingAsks`）。event の ask と重なる物は除く | session | `{askId, data}[]` | store.pendingAsks | 失敗は握りつぶして event に任せる（conversationStore.ts:288-295） | session を開く | ui/test/conversation-store.test.ts | query `pendingAsks` | 無し |
| U-14 | ui/components/conversation/AskSendToMain.vue:26 | 一時チャット（temp chat）の「main へ送る」 | 一時チャットの許可を `answerAsk` で返す | allow/deny | `queued`, `resolution`（sent/declined/…） | main へ発言が送られる | resolution=failed 等 | 利用者 | ui/test/conversation-ask.test.ts, temp-open-retryable.test.ts; web/e2e/send-to-main.shared.ts, temp-chat.shared.ts | `answerAsk` | 一時チャットは claude だけ（ui/composables/tempChat.ts:22） |
| U-15 | ui/api/conversation.ts:94（文書 :15） | conversationStore.ts:397 ← Composer.vue:109, StatusBar.vue:106 | 中断（現在の turn を止める） | session | boolean | `turn_end` result=interrupted が出る | 失敗は知らせ（Composer.vue:109 付近） | 利用者が押す・Esc（`escInterrupts` conversationInput.ts） | ui/test/conversation-input.test.ts; web/e2e/composer-interrupt.spec.ts, composer-interrupt-guard.spec.ts | mutation `interrupt` | 無し |
| U-16 | ui/api/stop-session.ts:8（文書 graphql-docs.ts:68） | ui/composables/useSessionBoard.ts:106（sessions.ts:244） | 停止（handoff 無しでエージェントを止める。会話は残る） | name | void | state=stopped | 二重送信を防ぐ（useSessionBoard.ts:43） | 利用者が押す | ui/test/session-stop.test.ts | mutation `stopSession` | 無し |
| U-17 | ui/api/sessions.ts:240（文書 graphql-docs.ts:66-67） | useSessionBoard.ts:93-95 | スリープ（handoff を書いて止める。背景作業が不明なら確認） | name, acknowledgeUnknownBackground | `accepted sleeping pending` | handoff が書かれる | 失敗の知らせ（ui/composables/sleepNotice.ts） | 利用者が押す | ui/test/sleep-button.test.ts, sleep-notice.test.ts, session-board-sleep-failed.test.ts; desktop/e2e/session-sleep.spec.ts | mutation `sleepSession` | 無し |
| U-18 | ui/api/sessions.ts:247 / ui/composables/useSessionBoard.ts:116-150 | useSessionBoard.ts | 再開（起こす）。停止（sleep ではない）の session は wake が何もしないので restart する | name | Session | 起動 | 失敗の知らせ | 利用者 | ui/test/wake-marks.test.ts | mutation `wakeSession` / `restartSession` | 無し |
| U-19 | ui/api/center.ts:114（文書 graphql-docs.ts:75） | LoginDialog.vue:106, ProjectSettingsDialog.vue:112, AgentReloginDialog.vue:77 | 再起動（設定・ログイン後に新しい設定で起動し直す） | name | void | 起動し直し | 画面に出す | 設定の保存後・ログイン後 | desktop/e2e/login.spec.ts, named-agents-relogin.spec.ts | mutation `restartSession` | 無し |
| U-20 | ui/api/center.ts:129（文書 graphql-docs.ts:77-81）、呼出 ui/components/SessionModelField.vue:104 | SessionModelField | モデルの変更（保存のみ／今すぐ再起動／`interrupt` 付き）。古い Center は `_OLD`・`_INTERRUPT` の文書へ切替 | name, model, restart, interrupt | `SessionModelAnswer` | 再起動すると会話が起こし直される | 画面に出す | 利用者が選ぶ | ui/test/session-model-text.test.ts, agent-model-logic.test.ts; desktop/e2e/session-model.spec.ts, session-model-pick.spec.ts, session-model-center.spec.ts, agent-model.spec.ts; web/e2e/agent-model.spec.ts | mutation `setSessionModel` | モデル一覧は `Q_AGENT_MODELS`（graphql-docs.ts:35、ui/api/center.ts:422） |
| U-21 | ui/api/agent-options.ts:39,49（文書 graphql-docs.ts:32,38,39） | ui/components/SessionAgentOptionsField.vue | エージェントごとの設定項目（許可の方式など。`key label kind choices`）を読み、1 項目ずつ保存。次の起動から有効（再起動しない） | name, key, value | `agentOptions` | — | 項目ごとに失敗を出す | 利用者が選ぶ | ui/test/agent-options.test.ts | query `agents.options` / `session.agentOptions`、mutation `setSessionAgentOption` | 項目の語彙は Center（エージェント）が決める。画面は key を知らない作り |
| U-22 | ui/api/agent-instructions.ts:22（文書 graphql-docs.ts:41-42） | 設定画面 | 追加指示（エージェントごと `agentInstructions`） | name, settings | text | 次の起動から有効 | 古い Center は該当の項目だけ断られる | 保存 | ui/test/agent-instructions.test.ts; desktop/e2e/session-instructions.spec.ts | `sessionSettings.agentInstructions` / `updateSessionSettings` | エージェント id をキーにした map |
| U-23 | ui/api/sessions.ts:263,267（文書 graphql-docs.ts:24,48,70） | ProjectSettingsDialog.vue:70 | セッションの設定（instructions・addDirs・outputStyle・mcpServers・memory・mcp・mcpSecrets・coordinator）の取得・更新 | name, settings | ProjectSettings | 次の起動で有効（必要なら U-19） | 画面に出す | 保存 | ui/test/session-fields-util.test.ts; desktop/e2e/session-instructions.spec.ts, settings-mcp-servers.spec.ts | `sessionSettings` / `updateSessionSettings` | `outputStyle` は capabilities で出し分け（graphql-docs.ts:12） |
| U-24 | ui/api/sessions.ts:190-209（文書 graphql-docs.ts:60-63） | ui/components/AddSessionDialog.vue:155 | セッション作成（起動はここでは別。agent / agentId / model を渡せる） | name, path, settings, agent, agentId, model | Session | session が出来る | 画面に出す | 利用者 | ui/test/add-session-target.test.ts; desktop/e2e/session-add.spec.ts, session-agent.spec.ts | mutation `createSession` | agent 選択（名前付きエージェント id） |
| U-25 | ui/api/sessions.ts:78-80（文書 graphql-docs.ts:19-28 `sessionFields`） | useSessionRefresh.ts 等 | 状態・進捗・使用量の取得（`state activity activityAt background contextUsage inputLocked auth loginUrl agent capabilities` ほか） | — | `sessions{reachable reason sessions}` | cache | reachable=false で理由を出す（ui/api/session-list-notice.ts） | 画面表示・購読後 | ui/test/sessions-stream.test.ts, session-status.test.ts, session-status-unknown.test.ts, session-list-notice.test.ts; desktop/e2e/session-activity.spec.ts, context-usage.spec.ts, board.spec.ts | query `sessions` | `agent`・`capabilities`（label, remoteUrl, backgroundCount, outputStyle, instructions） |
| U-26 | ui/api/sessions-stream.ts:35（文書 graphql-docs.ts:86-90） | ui/api/sessions.ts:125 | 一覧の変化の通知。古い Center は `cause`・`detail` 無しの文書へ落とす | — | `reason name detail cause` | 一覧の取り直し | 再接続 | 常時 | ui/test/sessions-stream.test.ts | subscription `sessionsChanged` | 無し |
| U-27 | ui/api/sessions.ts:142（文書 graphql-docs.ts:91） | sessions.ts | turn 末の最後の発言（通知用）を受ける | — | `session text at` | 通知 | — | 常時 | **未確認** | subscription `sessionMessage` | 無し |
| U-28 | ui/components/conversation/StatusBar.vue:3-60（`statusOf` 等 conversationInput.ts） | StatusBar | 状態の表示: 会話の event（`status`・`context`）を先に、無ければ Session の field。背景作業（subagents/tasks）、queued 数、要ログイン | events, Session | 表示 | — | — | 描画 | ui/test/session-status.test.ts, conversation-status-live.test.ts | `conversation` の status/context、`sessions` | context の `percentage`・`totalTokens` |
| U-29 | ui/components/ContextUsage.vue:18-49, StatusBar.vue:22-29, ui/composables/jaiContext.ts | SessionBar.vue:50,78 | 使用量の表示。**jai は別の形**（`jaiContextView`、percent を出さず警告も出さない） | contextUsage | 表示 | — | — | 描画 | ui/test/jai-context.test.ts; desktop/e2e/context-usage.spec.ts | `sessions.contextUsage` | **jai 固有**（U-41） |
| U-30 | ui/composables/conversationView.ts:89,544 / toolRun.ts:54 | ConversationView | ターン終了（`turn_end` result=success/error/interrupted）と実行終了（`status` state=stopped/error） | events | 表示（error の強調、success は畳みに含める） | — | — | 描画 | ui/test/conversation-view.test.ts, tool-run.test.ts | `conversation` | 無し |
| U-31 | ui/api/center.ts:96,103（文書 graphql-docs.ts:71-74） | ui/components/LoginDialog.vue:43,78 | 認証: ブラウザのログイン URL を得て、コードを送る（エージェントの `/login`） | name, code | `loginUrl` / コードの結果 | 認証の保存 | 画面に出す（ui/api/login-failure.ts） | 要ログインの時 | ui/test/login-failure.test.ts; desktop/e2e/login.spec.ts | mutation `startSessionLogin`, `submitSessionLoginCode` | claude の `/login` 前提の文言（center.ts:95 コメント）。kind 別の分岐あり（M_SUBMIT_..._KIND） |
| U-32 | ui/composables/agentLogin.ts, agentLoginStep.ts:8-19, ui/components/AgentLoginStep.vue:51, AgentReloginDialog.vue:42 | 名前付きエージェントのログイン | エージェント（名前付き）単位のログインの確認・手順 | agentId | `checkAgentLogin`（graphql-docs.ts:179）, `agents.login`（:36） | — | — | 追加・再ログイン | ui/test/agent-login.test.ts, agent-login-step.test.ts; desktop/e2e/named-agents-login.spec.ts, named-agents-relogin.spec.ts | `checkAgentLogin`, `agents{login}` | **codex 固有の手順**（U-42） |
| U-33 | ui/api/approvals.ts:11-26,55（文書 ui/api/approval-docs.ts） | ui/composables/useApprovals.ts, ui/components/ApprovalDialog.vue | cap が利用者に聞く承認台帳（pending/履歴・承認・却下・取消）。エージェントの Tool 許可（U-11）とは別の経路 | id, option | `Approval` | 台帳の更新 | FORBIDDEN・既に解決済み・台帳無しの古い Center を区別（approval-util.ts:63-86） | 常時購読 | ui/test/approval-util.test.ts; desktop/e2e/approval.spec.ts | `pendingApprovals`/`approvals`/`approvalsChanged`、`resolveApproval`/`rejectApproval`/`revokeApproval` | 無し |
| U-34 | ui/api/graphql-docs.ts:19-28 / ui/api/session-changes-util.ts / ui/composables/sessionChangesPoller.ts（文書 :43-47） | useSessionChanges.ts | 変更ファイル一覧 | session | `name title status` | — | 古い Center は項目を落として再問合せ | 周期 | ui/test/session-changes-poller.test.ts, session-changes-util.test.ts; desktop/e2e/session-changes.spec.ts | query `sessionChanges` | 無し |
| U-35 | ui/composables/workerArgs.ts:1-37 / ui/api/graphql-docs.ts:49 | Center 設定画面 | Worker（remote）に渡す追加引数 `workerArgs`（Center 全体） | text | — | 次の起動から有効 | — | 保存 | ui/test/worker-args.test.ts | `centerSettings.workerArgs` / `updateCenterSettings` | 引数は claude 向けとコメントに在る（workerArgs.ts:2） |
| U-36 | ui/api/graphql-docs.ts:54-56,158-159 / ui/api/remote-agents.ts / ui/api/remote-agent-docs.ts / center-client/src/remote-agents.ts | board・設定 | Worker（remote）の一覧・状態・server の max_parallel・rc の状態 | — | `remotes`, `servers`, `rcStatus`, `serverMaxParallel` | — | brokerError を表示 | 周期・開いた時 | ui/test/remote-agent-text.test.ts, server-max-parallel.test.ts; desktop/e2e/session-remote-agent*.spec.ts, remote-send-refusal.spec.ts, server-max-parallel.spec.ts; ui/e2e/session-remote-agent.shared.ts | query `remotes` ほか | `model`・`state` の語彙は Worker 側 |
| U-37 | center-client/src/mcp.ts（`center_call`、commands.ts:122-126）、tool-policy.ts | Web の rpc `web/server/api/rpc/[cmd].post.ts` | Center の MCP tool を呼ぶ（session_create/list/sleep/wake/settings_*、center_info）。許可表に無い tool は 404（commands.ts:105） | name, arguments | JSON | — | 404/400/502（commands.ts:99-107） | Web の旧 command 経路 | center-client/test/commands.test.ts, mcp.test.ts, sessions.test.ts | MCP tool `session_*` | 無し |
| U-38 | center-client/src/graphql.ts:97-190（`forward`）| web/server/api/graphql.post.ts | Web の relay: 許可表・Center 専用設定の拒否・秘密の伏せ・SSE の転送 | GraphQL body | 応答 | token を足す | 502/503/499/413 の固定文 | 全 GraphQL | center-client/test/graphql.test.ts, graphql-guard.test.ts, graphql-secrets.test.ts | `/graphql` | 無し |
| U-39 | desktop/src-tauri/src/center_graphql.rs:135（fetch_graphql）, :396, :805 | Desktop の UI | Desktop の GraphQL 中継（Rust。購読は task で流す） | GraphQL body | event 列 | — | 到達不能の文言（:106-135） | 全 GraphQL | Rust 内の test（未確認）; desktop/e2e/* | `/graphql` | 無し |
| U-40 | ui/composables/toolRun.ts:295-306, ui/components/conversation/ToolCall.vue | ConversationView | Tool 名（command/read/edit/search/web/subagent）で見せ方を変える | tool_call.name, input | 表示 | — | — | 描画 | ui/test/conversation-tool.test.ts | `conversation` | **Tool 名（Claude の名前）に依存**: `toolKindOf`（toolRun.ts:217）、`SUBAGENT_TOOLS = Task/Agent`（conversationView.ts:53,159）、input の field 名 `command/description/file_path/notebook_path/pattern/query/url/prompt`（toolRun.ts:294-310） |
| U-41 | ui/components/ContextUsage.vue:18-49, SessionBar.vue:50, StatusBar.vue:22, ui/composables/jaiContext.ts | 表示 | `agent === "jai"` の分岐（使用量の見せ方） | session.agent | 表示 | — | — | 描画 | ui/test/jai-context.test.ts | `Session.agent` | **jai** |
| U-42 | ui/composables/agentLoginStep.ts:8,19, AgentLoginStep.vue:51 | ログイン | `kind === "codex"` のログイン手順 | kind | 手順 | — | — | ログイン | ui/test/agent-login-step.test.ts | `agents.login`, `checkAgentLogin` | **codex** |
| U-43 | ui/composables/agentView.ts:6,26,53,183, namedAgents.ts:9, tempChat.ts:22, conversationAsk.ts:123-129, ui/api/sessions.ts:156, AddAgentWizard.vue:18,44-45, SessionModelMark.vue:19 | 各所 | 既定 `claude`、表示名（Claude/Codex/JAI）、model の例文、一時チャットは claude のみ、古い Center の代替 agent 一覧が claude のみ、追加画面の kind 一覧、ask の `from` の kind | agent id | 表示・可否 | — | — | 描画 | ui/test/agent-view.test.ts, named-agents.test.ts, named-agents-compat.test.ts, agent-capabilities-extras.test.ts | `agents`, `namedAgents` | **claude / codex / jai の直書き** |
| U-44 | ui/api/agent-plugin-docs.ts:4-9 / ui/api/agent-plugins.ts / center-client/src/agent-plugins.ts / ui/composables/agentPlugins.ts | 設定画面 | エージェントのプラグイン（catalog・追加・有効化・削除・実行方式）の管理 | pluginId, source, enabled, execution | catalog | Center にプラグインが入る | desktop 種別の key でないと FORBIDDEN | 設定画面 | ui/test/agent-plugins.test.ts, agent-capabilities-extras.test.ts; desktop/e2e/agent-plugins.spec.ts; web/e2e/agent-plugins.spec.ts | `agentPluginCatalog`, `addAgentPlugin`, `setAgentPluginEnabled`, `removeAgentPlugin`, `setAgentPluginExecution`, `agentPluginCatalogSync` | プラグイン = エージェントの実装の登録 |
| U-45 | desktop/src-tauri/src/center.rs:706（`cmd.spawn()`）, :725-843 | Desktop 起動時 | Center の sidecar を spawn し、終了を監視して再起動（エージェントではない） | — | `running` event（:23） | プロセス | 終了検知・世代管理（:491） | アプリ起動 | Rust 内 test（center.rs:1346 付近）; desktop/e2e/center.spec.ts, released-center.spec.ts | — | 無し（参考） |

## 2. #103 作業 4 の項目ごとの利用箇所

| 項目 | この範囲での利用箇所 |
|---|---|
| 起動 | U-18（再開・restart）、U-19、U-24（作成。起動は Center が行う）。画面側から「エージェントを起動せよ」と直接言う操作は無い（`createSession`・`wakeSession`・`restartSession` を通る） |
| 送信・追加送信・添付 | U-01, U-02, U-03, U-04 |
| 逐次出力 | U-05, U-06（partial）, U-07 |
| メッセージ確定 | U-08 |
| Tool Call と結果・複数結果の参照 | U-09, U-10, U-40 |
| 承認 yes/no | U-11, U-14（一時チャット）、U-33（別系: cap の承認台帳） |
| 選択型／自由記述の質問と回答 | U-12, U-13 |
| 状態・進捗・使用量 | U-25, U-26, U-27, U-28, U-29 |
| ターン終了と実行終了 | U-30 |
| 中断・停止 | U-15（中断）, U-16（停止）, U-17（スリープ） |
| 再開・リセッション | U-18, U-19, U-02 |
| モデル・許可・追加指示の変更 | U-20（モデル）, U-21（許可の方式などの項目）, U-22（追加指示）, U-23 |
| Worker での実行・構造化結果 | U-35, U-36（remote の一覧と状態）。「構造化結果」を画面側で受ける所は **この範囲では見つけていない**（`remotes` は `remote_id session server state model createdAt finishedAt` のみ、graphql-docs.ts:54） |
| MCP 設定 | U-23（mcpServers・mcpSecrets・mcp）、U-37（Center の MCP tool を呼ぶ側） |
| 認証参照 | U-31, U-32。台所（keychain）の状態は `auth=login_required/keychain_locked` を StatusBar.vue:150 で表示 |
| タイムアウト | エージェントの実行のタイムアウトは、この範囲では未使用。根拠: `timeout` を ui・center-client・web/server・desktop/src で grep。あるのは (a) 履歴取得 15 秒 `HISTORY_TIMEOUT_MS`（conversationStore.ts:62,132,144, `HistoryTimeoutError` :69）→ U-06 の失敗の扱い、(b) 停止・起こすの印の解除 `WAKE_MARK_TIMEOUT_MS`（ui/composables/wakeMarks.ts:9, stopButton.ts:48。hung job 対策）、(c) Center への接続・POST の時間（center-client/src/terminal.ts:8-9 `CONNECT_TIMEOUT_MS` 5 秒・`POST_TIMEOUT_MS` 10 秒、mcp.ts:102 `shortTimeoutMs`、graphql.ts の設定の事前取得 10 秒）。いずれも Center との通信の物 |
| 履歴取得 | U-06, U-13 |
| ほか見つけた物 | U-33（承認台帳）, U-34（変更一覧）, U-44（エージェントのプラグイン）, U-43（名前付きエージェントの選択）, U-45（sidecar の spawn） |

## 3. 他の範囲（grep で見つけた物。file:line のみ。中身は読んでいない）

packages/center・center-app・agent-bridge・server・protocol・memory・legacy-wrapper-stub の、`child_process|Bun.spawn|spawn(|execFile|.stdin|kill(|claude-agent-sdk|spawnSync|execSync` の一致。test・spec は除外。

- packages/center/src/service-supervisor.ts:1
- packages/center/src/service-supervisor.ts:38
- packages/center/src/service-supervisor.ts:39
- packages/center/src/service-supervisor.ts:68
- packages/center/src/center-update.ts:158
- packages/center/src/center-update.ts:162
- packages/center/src/status-line.ts:70
- packages/center/src/stand-in.ts:9
- packages/center/src/stand-in.ts:192
- packages/center/src/stand-in.ts:280
- packages/center/src/stand-in.ts:632
- packages/center/src/stand-in.ts:647
- packages/center/src/stand-in.ts:648
- packages/center/src/stand-in.ts:649
- packages/center/src/stand-in.ts:763
- packages/center/src/stand-in.ts:786
- packages/center/src/stand-in.ts:791
- packages/center/src/stand-in.ts:792
- packages/center/src/stand-in.ts:807
- packages/center/src/stand-in.ts:826
- packages/center/src/agent-login.ts:5
- packages/center/src/agent-login.ts:325
- packages/center/src/agent-login.ts:330
- packages/center/src/agent-login.ts:388
- packages/center/src/agent-login.ts:391
- packages/center/src/agent-login.ts:392
- packages/center/src/agent-login.ts:397
- packages/center/src/agent-login.ts:592
- packages/center/src/agent-login.ts:604
- packages/center/src/agent-login.ts:649
- packages/center/src/agent-login.ts:715
- packages/center/src/agent-login.ts:718
- packages/center/src/coordinator-mcp.ts:10
- packages/center/src/coordinator-mcp.ts:326
- packages/center/src/coordinator-mcp.ts:347
- packages/center/src/agent-credential.ts:4
- packages/center/src/agent-credential.ts:136
- packages/center/src/agent-credential.ts:140
- packages/center/src/agent-credential.ts:148
- packages/center/src/agent-credential.ts:149
- packages/center/src/path-env.ts:1
- packages/center/src/path-env.ts:29
- packages/center/src/center-name.ts:1
- packages/center/src/center-name.ts:22
- packages/center/src/cli.ts:52
- packages/center/src/daemon.ts:751
- packages/center/src/agents/codex/queue.ts:7
- packages/center/src/agents/codex/queue.ts:43
- packages/center/src/agents/codex/queue.ts:48
- packages/center/src/temp/gate-hook.ts:30
- packages/center/src/temp/temp-sandbox.ts:8
- packages/center/src/temp/temp-sandbox.ts:179
- packages/center/src/temp/temp-sandbox.ts:192
- packages/center/src/temp/temp-refs.ts:9
- packages/center/src/temp/temp-refs.ts:76
- packages/center/src/temp/temp-refs.ts:80
- packages/center/src/temp/temp-ps.ts:5
- packages/center/src/temp/temp-ps.ts:11
- packages/center/src/temp/temp-ps.ts:33
- packages/center/src/temp/temp-ps.ts:35
- packages/center/src/conversation/process-guard.ts:90
- packages/center/src/conversation/process-guard.ts:233
- packages/center/src/conversation/process-guard.ts:240
- packages/center/src/temp/temp-registry.ts:22
- packages/center/src/temp/temp-registry.ts:62
- packages/center/src/temp/temp-registry.ts:172
- packages/center/src/temp/temp-registry.ts:238
- packages/center/src/temp/temp-registry.ts:245
- packages/center/src/named-agents.ts:3
- packages/center/src/named-agents.ts:338
- packages/center/src/named-agents.ts:341
- packages/center/src/remote-control.ts:14
- packages/center/src/remote-control.ts:103
- packages/center/src/remote-control.ts:132
- packages/center/src/remote-control.ts:139
- packages/center/src/remote-control.ts:434
- packages/center/src/remote-control.ts:650
- packages/center/src/remote-control.ts:685
- packages/center/src/remote-control.ts:1020
- packages/center/src/temp/bash-policy.ts:1953
- packages/center/scripts/e2e.ts:8
- packages/center/scripts/e2e.ts:53
- packages/center/scripts/e2e.ts:54
- packages/center/scripts/e2e.ts:119
- packages/center/scripts/e2e.ts:232
- packages/center/scripts/e2e.ts:236
- packages/center/scripts/build-bin.ts:6
- packages/center/scripts/build-bin.ts:30
- packages/agent-bridge/src/plugins/claude/run.ts:1
- packages/agent-bridge/src/plugins/claude/run.ts:54
- packages/agent-bridge/src/plugins/claude/stream-driver.ts:9
- packages/agent-bridge/src/plugins/claude/stream-driver.ts:75
- packages/agent-bridge/src/plugins/claude/worker.ts:1
- packages/agent-bridge/src/plugins/codex/app-server-driver.ts:12
- packages/agent-bridge/src/plugins/codex/app-server-driver.ts:113
- packages/agent-bridge/src/plugins/claude/plugin.ts:1
- packages/agent-bridge/src/plugins/codex/path.ts:2
- packages/agent-bridge/src/plugins/codex/path.ts:24
- packages/agent-bridge/src/plugins/codex/run.ts:144
- packages/agent-bridge/src/plugins/jai/sdk-driver.ts:11
- packages/agent-bridge/src/plugins/jai/sdk-driver.ts:86
- packages/agent-bridge/src/plugins/jai/sdk-driver.ts:110
- packages/agent-bridge/src/plugins/jai/sdk-driver.ts:121
- packages/agent-bridge/src/plugins/jai/sdk-driver.ts:227
- packages/agent-bridge/src/plugins/jai/sdk-driver.ts:249
- packages/agent-bridge/src/plugins/jai/sdk-driver.ts:269
- packages/agent-bridge/src/plugins/jai/sdk-driver.ts:273
- packages/agent-bridge/src/plugins/jai/sdk-driver.ts:289
- packages/agent-bridge/src/runtime/executable/index.ts:1
- packages/agent-bridge/src/runtime/executable/index.ts:36
- packages/agent-bridge/src/runtime/process/child-stdin.ts:13
- packages/agent-bridge/src/runtime/process/child-stdin.ts:62
- packages/agent-bridge/src/runtime/process/child-stdin.ts:72
- packages/agent-bridge/src/runtime/contract.ts:6
- packages/agent-bridge/src/runtime/contract.ts:15
- packages/agent-bridge/src/runtime/process/kill.ts:2
- packages/agent-bridge/src/runtime/process/kill.ts:21
- packages/agent-bridge/src/runtime/process/kill.ts:28
- packages/agent-bridge/src/runtime/process/kill.ts:33
- packages/agent-bridge/src/runtime/process/kill.ts:37
- packages/agent-bridge/src/runtime/process/kill.ts:61
- packages/agent-bridge/src/runtime/process/reap.ts:2
- packages/agent-bridge/src/runtime/process/reap.ts:29
- packages/agent-bridge/src/runtime/process/reap.ts:67
- packages/agent-bridge/src/runtime/process/reap.ts:72
- packages/agent-bridge/src/runtime/process/reap.ts:109
- packages/agent-bridge/src/runtime/process/reap.ts:116
- packages/server/server/utils/bantou/running.ts:5
- packages/server/server/utils/bantou/running.ts:92
- packages/server/server/utils/bantou/running.ts:103
- packages/server/server/utils/bantou/running.ts:122
- packages/server/server/utils/bantou/running.ts:135
- packages/server/server/utils/bantou/running.ts:229
- packages/server/server/utils/bantou/running.ts:282
- packages/server/server/utils/bantou/running.ts:308
- packages/server/server/utils/bantou/running.ts:313
- packages/server/server/utils/bantou/running.ts:335
- packages/server/server/utils/bantou/update.ts:1
- packages/server/server/utils/bantou/update.ts:41
- packages/server/server/utils/bantou/agents.ts:1
- packages/server/server/utils/bantou/agents.ts:37
- packages/server/server/utils/bantou/agents.ts:43
- packages/server/server/utils/bantou/agents.ts:44
- packages/server/server/utils/bantou/worker.ts:1
- packages/server/server/utils/bantou/worker.ts:113
- packages/server/server/utils/bantou/worker.ts:249
- packages/server/server/utils/bantou/workspace.ts:1
- packages/server/server/utils/bantou/workspace.ts:88
- packages/server/server/utils/bantou/workspace.ts:102
- packages/server/server/utils/bantou/name.ts:1
- packages/server/server/utils/bantou/name.ts:19
- packages/agent-bridge/src/plugins/jai/descendants.ts:7
- packages/agent-bridge/src/plugins/jai/descendants.ts:21
- packages/agent-bridge/src/plugins/jai/descendants.ts:53
- packages/agent-bridge/src/plugins/jai/descendants.ts:114
- packages/agent-bridge/src/plugins/jai/session-child.ts:114
- packages/agent-bridge/src/plugins/jai/session-child.ts:210
- packages/server/server/utils/bantou/claude.ts:1

## 4. 未調査（時間内に追えなかった物）

- U-02（`RESESSION_TEXT` の中身が特定エージェント向けか）、U-27（`sessionMessage` の test）、U-39（Rust 側の test の中身）は読み切っていない。「未確認」と書いた箇所は、推測を書いていない。
- 「タイムアウト」: grep は ui・center-client・web/server・desktop/src の ts・vue のみ。Rust（desktop/src-tauri）は見ていない。
- 「構造化結果」: Worker の結果を画面が受ける所を、`ui/types`・`remote-agent-*` の全文で確認していない。
- test の列は file 名の対応のみ。test の中身が当該の挙動を検証しているかは見ていない。desktop/e2e・web/e2e の ask・Tool Call に関する spec の有無は **未確認**（web/e2e の一覧は前半しか見ていない）。
- `packages/desktop/src-tauri/src/*.rs`（gateway 以外）、`packages/web/server/*`、`center-client/src/{events,settings,center-settings,terminal,secrets,redact}.ts` は、エージェント操作に関わるか読んでいない（terminal.ts は冒頭のコメントで、端末の中継は 0.1.102 で廃止済み、添付が `createTerminals().getTarget` を使う、と読めた。残りは未読）。
- 「他の範囲」の節は grep の機械出力で、spawn と無関係な行（コメント等）を含む。選別していない。
