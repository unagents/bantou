# 利用箇所の棚卸し: Desktop・Web・共有 UI・center-client（Issue #103 作業 1・2・4 の一部）

- 基: develop `e4cc39e9d94eccd4af820b9c0164bdc38dfe082f`（branch `docs/103-inv-clients`）
- 調べた範囲: `packages/desktop`（src・src-tauri・e2e）、`packages/web`（app・server・e2e）、`packages/ui`（api・composables・components・types・test・e2e）、`packages/center-client`（src・test）
- 範囲外（`packages/center`・`center-app`・`agent-bridge`・`server`・`protocol`・`memory`）は、spawn 系の grep の結果を file:line だけ「他の範囲」に並べた。中身は読んでいない。
- 調べ方: (1) 全 packages に `child_process|Bun.spawn|spawn(|execFile|.stdin|kill(|claude-agent-sdk|spawnSync|execSync` を grep。(2) 自分の範囲は、`ui/api/graphql-docs.ts`・`ui/api/conversation.ts`・`ui/api/center.ts`・`ui/api/sessions.ts` の GraphQL 文書と、その呼出元（`grep` で関数名から逆引き）を読んだ。(3) 表示側は `ui/composables/conversationView.ts`・`toolRun.ts`・`conversationAsk.ts`・`conversationStore.ts`・`ui/components/conversation/*` の event の扱いを grep で拾った。(4) エージェント名の分岐は `"claude"|"codex"|"jai"` を grep。
- 動かしてはいない（読んだだけ）。
- 追加の確かめ（U2）: (5) `RESESSION_TEXT` は `ui/composables/conversationInput.ts:278` の定数を読み、使う側 `Composer.vue:440` と test を grep。(6) `packages/desktop/src-tauri/src/*.rs` 14 file は、冒頭のコメントと `#[tauri::command]`・`Command::new`・`.spawn()`・`kill`・`Duration`・`timeout` を grep し、`attachment.rs`・`center_graphql.rs` の test 関数名を全部拾った。`center.rs`・`center_key.rs` の中身は spawn・kill・timeout の周りだけ。(7) `packages/web/server` 全 file（api・plugins・utils）の一覧と、エージェント操作に関わる file の本文を読んだ。`center-client/src/{events,settings,center-settings,secrets,redact}.ts` は冒頭と、events.ts の timeout・session-message の部分を読んだ。(8) test の列は、test の題（`test(`・`it(`・`describe(` の文字列）を全部拾い、その題と、一部は本文（resession の test、graphql.test.ts:92、conversation-ask.test.ts）で「何を確かめているか」を書き直した。test 本文の全行を読んだわけではない（題だけで書いた所は、題の言い換え）。desktop/e2e は題の先頭 3 件、web/e2e は 144 file の名前の一覧を全部見て、agent 操作の request を assert する物と画面の配置だけの物（`pc-*`・`phone-*`・`keyboard-hide*`・`viewport-fit` 等）に分けた。
- 「他の範囲」の節（§3）は、(1) の grep の結果から、import・comment・type 宣言・liveness の `kill(pid, 0)`・`--version`/`ps`/`ioreg` 等の周辺の呼出し・scripts を除き、spawn・signal 付きの kill・stdin への write/end の行だけを残した。行の文字列で選んだもので、前後の文脈は読んでいない。
- 行番号は基の SHA の物。

## 0. 結論（先に）

- この範囲に、エージェントの直接 spawn・stdin/stdout・pid・kill・各エージェントの SDK の import は **無い**。Desktop の spawn は Center の sidecar 起動だけ（`packages/desktop/src-tauri/src/center.rs:706`）。
- 全てのエージェント操作は Center の GraphQL（`/graphql`、mutation・query・subscription）か、Center の MCP tool（`center_call`）を通る。Desktop は Rust の gateway（`center_graphql.rs`）、Web は backend の relay（`center-client/src/graphql.ts`）が中継する。中継は文書を解釈せず転送する。ただし Web は mutation の許可表（`center-client/src/graphql-guard.ts:12` `WEB_ALLOWED_MUTATIONS`）で制限する。
- エージェント名の分岐は少数ある（U-40〜U-44）。

## 1. 利用箇所の表

共通: 呼出元の `ui/...` は `packages/ui/...`。入力・結果は GraphQL の変数・戻り。「失敗の時」は読んだ範囲での挙動。

| ID | file:line | 呼出元 | 目的 | 入力 | 結果 | 副作用 | 失敗の時 | タイミング | 既存の test | Center の受け口 | エージェント固有の依存 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| U-01 | ui/api/conversation.ts:90（文書 :14） | ui/composables/conversationStore.ts:396 ← ui/components/conversation/Composer.vue:197（`sendWithAttachments` ui/composables/conversationAttachments.ts:35） | 発言の送信・追加送信（busy 中は Center が queue）・添付 id を載せる | session, text, attachmentIds | `result`: ok / not_running / locked | 画面側は送れた添付だけ下書きから外す | not_running・locked は知らせを出し文は残す（Composer.vue:5 のコメント、conversationInput.ts:90 `sendNoticeOf`） | 利用者が送信 | ui/test/conversation-attachments.test.ts（「saved ids go with the next sendMessage…」送った時だけ添付 id を外す、「not sent (not_running): the attachments are kept」）; conversation-input.test.ts（sendNoticeOf・sendBlockOf の文）; web/e2e/conversation-session.shared.ts（送った文が sendMessage で出て返答が描かれる）; web/e2e/composer-web.spec.ts（Enter では送らず釦で 1 回送る）; desktop/e2e/conversation-session.spec.ts（同上）。conversation-store.test.ts は sendMessage 自体の test 無し（頁・購読・partial の test） | mutation `sendMessage` | 無し |
| U-02 | ui/components/conversation/Composer.vue:440 | Composer.vue（再セッションの文 `RESESSION_TEXT` を発言として送る） | 再セッション（リセッション）を発言で行う | RESESSION_TEXT | U-01 と同じ | 発言として会話に載る | U-01 と同じ | 利用者の操作 | ui/test/conversation-input.test.ts（`resessionBlockOf` の押せない理由のみ。RESESSION_TEXT の中身は test 無し）; web/e2e/resession-button.spec.ts・desktop/e2e/conversation-session.spec.ts（確かめを出し、承諾で RESESSION_TEXT を 1 回だけ送る・取消は送らない。文の中身は定数との同値のみ） | `sendMessage` | 特定のエージェント名・Tool 名は無い。文は Center の MCP tool `session_resession` を呼ぶ前提（conversationInput.ts:279）で、「worker・サブエージェント」の語を含む。エージェントが Center の MCP を呼べることが要る |
| U-03 | ui/api/attachment.ts:25（文書 graphql-docs.ts:82） | ui/components/conversation/Composer.vue:14,91,95 | 画像の貼付け・添付を Center に保存し path を得る | session, type, dataB64 | `{ path }` | Center 側に file が出来る | `AttachOutcome` に断りを載せる（attachImageProblem attachment.ts:44） | 貼付け・選択・drop | ui/test/conversation-attachments.test.ts（保存 id の扱い・画像 URL）; web/e2e/composer-image-input.shared.ts, composer-large-images.spec.ts（3MB 2 枚＋文を送信中に 1 通・1 回）, pc-attach-check.spec.ts（drop の検査は貼付と同じ）, composer-clipboard.shared.ts（貼付）。attachToSession の GraphQL の失敗の test は無し | mutation `attachToSession`（Web 許可表に在る） | 無し |
| U-04 | center-client/src/graphql.ts:12 `MAX_GRAPHQL_BYTES` | Web の中継 | 画像 20MB の base64 を通す上限 | body | 超えると 413 | — | 413 | — | center-client/test/graphql.test.ts:92（`MAX_GRAPHQL_BYTES + 1` の本文は 413 になる） | `/graphql` | 無し |
| U-05 | ui/api/conversation.ts:83（文書 :13） | ui/composables/conversationStore.ts:193（subscribe）| 逐次出力・確定済みの event を受ける（購読） | session, after(seq), epoch | `kind seq at sessionId data` の列。`partial` は seq・at が null | store に溜め、画面へ | 接続状態は `onStatus`。epoch が違えば `resync`（conversationStore.ts:222-264） | session を開いた時〜閉じる | ui/test/conversation-store.test.ts（latest の頁→after で続きから受け重ならない・epoch 違いは取り直す・上限で捨てる・partial の合成）; conversation-status-live.test.ts（event だけで待機→作業中→問い待ち→待機）; real-stream-rows.test.ts（中断・拒否・背景 Bash の event 列から行）。conversation-follow.test.ts は scroll の追従のみで購読とは無関係 | subscription `conversation` | event の kind の語彙（`ui/types/conversation.ts:12-52`）は Center の物。Claude 寄りの語（Claude の形の `answers` 等）が型の注釈に在る（:93） |
| U-06 | ui/api/conversation.ts:9,70-80 | conversationStore.ts（open :335, loadOlder :372） | 履歴の取得（頁。最新から遡る）。partial（途中の文・thinking）も返る | session, before, limit | `events oldestSeq headSeq epoch hasOlder truncatedBefore partial` | store に追加 | 古い Center が `thinking` を知らない時は `Q_CONVERSATION_PAGE_OLD` に落とす（:75-79） | 開く・上へ scroll | ui/test/conversation-older.test.ts（最新 40 件→上へ scroll で古い分・取得中は重ねない・省略の印）; conversation-history-k1.test.ts（system 行の隠し・待ちの印）; conversation-store-loading.test.ts（時間切れは error・遅れた答えを使わない・epoch を巻き戻さない）; web/e2e/conversation-loading.shared.ts（loading→履歴・失敗で再試行・購読が切れても履歴は残る）。`Q_CONVERSATION_PAGE_OLD` への落ちは conversation-thinking.test.ts（thinking を知らない古い center には項目なし） | query `conversationPage` | 無し |
| U-07 | ui/api/conversation.ts:36-44 `fromGql` | conversation.ts | 逐次出力（partial の textDelta、thinking）の写し | ConversationEventGql | 画面の型 | — | — | 購読の都度 | ui/test/conversation-thinking.test.ts（fromGql が partial の thinking を写す・文が空でも「考え中」の行・文も thinking も無い partial は行にしない） | `conversation` / `conversationPage.partial` | 無し |
| U-08 | ui/composables/conversationView.ts:141-171 | conversationStore → ConversationView.vue:152 | メッセージ確定（assistant_block を messageId:index で partial と突き合わせ、確定したら partial を消す :176）、user_message、queued | events, partials | rows | — | — | 描画の都度 | ui/test/conversation-view.test.ts（partial を 1 行に足し、確定で落とす）; real-stream-rows.test.ts。queued の行の test は conversation-history-k1.test.ts（turn の途中の queued は待ち） | `conversation` | 無し |
| U-09 | ui/composables/conversationView.ts:77-78,128,157, :558-560,650 | ConversationView.vue | Tool Call と Tool Result の対（toolUseId）を 1 行にする。複数結果・`truncated`・`outcome: denied/interrupted`・`backgrounded` の扱い | tool_call, tool_result | row | — | 結果が頁外なら呼出行だけ | 描画の都度 | ui/test/conversation-tool.test.ts（call と result が 1 行・結果が無ければ running・頁外の結果は event 行・truncated の印）; real-stream-rows.test.ts（denied・interrupted・backgrounded の見せ方）。複数結果の test は未確認 | `conversation` | **Tool 名・input の形で分岐**（U-40 参照） |
| U-10 | ui/composables/toolRun.ts:14-134,177,295-306 `groupToolRuns` | ConversationView.vue:152 → ToolRun.vue / ToolCall.vue | Tool Call の畳み（連続する呼出を 1 組に）、ask 等で区切る、`task`（subagent）、種類別の見せ方（command / read / edit / search / web / subagent） | rows | 畳んだ rows | — | — | 描画の都度 | ui/test/tool-run.test.ts（連続する呼出を 1 組・assistant 文で区切る・thinking の吸収・ask で区切る・run の key が安定・running/failed）。`KIND_OF` の個別の Tool 名の test は未確認（conversation-tool.test.ts の「one-line summary: Bash, Read, Edit, unknown tool」のみ） | `conversation` | Tool 名 → 種類の表 `KIND_OF`（toolRun.ts:~195-215、Bash/Read/Edit/MultiEdit/Write/NotebookEdit/Grep/Glob/WebFetch/WebSearch/Task/Agent）、`mcp__` 接頭辞は mcp、他は other（:217-220）。**Claude の Tool 名に依存** |
| U-11 | ui/api/conversation.ts:98（文書 :16） | conversationStore.ts:399 ← ui/components/conversation/AskCard.vue:33 | 承認 yes/no（permission）・plan の承認・差し戻し | session, askId, reply{decision: allow/deny/answer, remember?, message?, updatedInput?} | `result`: ok / already_resolved / unknown / invalid, decision, by | ask_resolved が event に出る | already_resolved 等を画面に反映（conversationStore.ts:400 付近） | 利用者が押す | ui/test/conversation-ask.test.ts（permission の返事 allow/deny/今後も許可、plan は承認=allow・差し戻し=deny+理由、question の answers の形、gate の文、ask と ask_resolved を 1 行）; web/e2e/conversation-session.shared.ts（permission ask に答えると answerAsk が出る） | mutation `answerAsk` | `reply.answers` の写し（claude の形 "a, b"）は Center が行う（types/conversation.ts:93） |
| U-12 | ui/components/conversation/AskQuestion.vue（呼出は AskCard.vue:33） | AskCard | 選択型／自由記述の質問に答える | `answers: {質問文: [label…]}`（単一選択も配列）、`message` | U-11 と同じ | — | U-11 と同じ | 利用者が答える | ui/test/conversation-ask.test.ts（question の返事: answers は 質問文→label の配列）。AskQuestion.vue 自体の e2e は未確認 | `answerAsk` | AskBody.type=question |
| U-13 | ui/api/conversation.ts:102（文書 :17） | conversationStore.ts:292 | 開いた時に待ちの問いを引く（`pendingAsks`）。event の ask と重なる物は除く | session | `{askId, data}[]` | store.pendingAsks | 失敗は握りつぶして event に任せる（conversationStore.ts:288-295） | session を開く | ui/test/conversation-ask.test.ts（「store: 開くと pendingAsks を引き、event の ask と重ならない」「rowsOf: pendingAsks と event の ask が重ならない」） | query `pendingAsks` | 無し |
| U-14 | ui/components/conversation/AskSendToMain.vue:26 | 一時チャット（temp chat）の「main へ送る」 | 一時チャットの許可を `answerAsk` で返す | allow/deny | `queued`, `resolution`（sent/declined/…） | main へ発言が送られる | resolution=failed 等 | 利用者 | web/e2e/send-to-main.shared.ts（カードを 1 回押すと main へ印つきの発言が行く・取消は何も送らない・main 停止の理由）, temp-chat.shared.ts（一時チャットの開閉・下書き）; ui/test/temp-open-retryable.test.ts（開けなかった時に再試行できるかを reason/code で決める）。AskSendToMain の answerAsk 呼出し自体の unit test は無し | `answerAsk` | 一時チャットは claude だけ（ui/composables/tempChat.ts:22） |
| U-15 | ui/api/conversation.ts:94（文書 :15） | conversationStore.ts:397 ← Composer.vue:109, StatusBar.vue:106 | 中断（現在の turn を止める） | session | boolean | `turn_end` result=interrupted が出る | 失敗は知らせ（Composer.vue:109 付近） | 利用者が押す・Esc（`escInterrupts` conversationInput.ts） | web/e2e/composer-interrupt.spec.ts（待機中は押せず送らない・作業中は 1 回 interrupt・終われば押せない）, composer-interrupt-guard.spec.ts（誤タップ防止）; ui/test/conversation-input.test.ts（interrupt 釦は作業中のみ・待機中は subagent 実行中のみ） | mutation `interrupt` | 無し |
| U-16 | ui/api/stop-session.ts:8（文書 graphql-docs.ts:68） | ui/composables/useSessionBoard.ts:106（sessions.ts:244） | 停止（handoff 無しでエージェントを止める。会話は残る） | name | void | state=stopped | 二重送信を防ぐ（useSessionBoard.ts:43） | 利用者が押す | ui/test/session-stop.test.ts（押せる条件・確かめ→承諾で stop・stopSession の mutation を name つきで送る）; session-board-sleep-failed.test.ts（stop の二重送信を防ぐ・旧い Center の文を toast に出す） | mutation `stopSession` | 無し |
| U-17 | ui/api/sessions.ts:240（文書 graphql-docs.ts:66-67） | useSessionBoard.ts:93-95 | スリープ（handoff を書いて止める。背景作業が不明なら確認） | name, acknowledgeUnknownBackground | `accepted sleeping pending` | handoff が書かれる | 失敗の知らせ（ui/composables/sleepNotice.ts） | 利用者が押す | ui/test/sleep-button.test.ts（作業中は押せず理由・待機中は押せる）, sleep-notice.test.ts（sleepFailed の toast）, session-board-sleep-failed.test.ts（購読の sleepFailed）; desktop/e2e/session-sleep.spec.ts（釦で sleep が送られ行が「スリープ」・作業中は押せない）。acknowledgeUnknownBackground の test は未確認 | mutation `sleepSession` | 無し |
| U-18 | ui/api/sessions.ts:247 / ui/composables/useSessionBoard.ts:116-150 | useSessionBoard.ts | 再開（起こす）。停止（sleep ではない）の session は wake が何もしないので restart する | name | Session | 起動 | 失敗の知らせ | 利用者 | ui/test/wake-marks.test.ts（走行中の印・時間切れで印が外れる）; session-board-sleep-failed.test.ts（止めた後の起こすは wakeSession でなく restartSession）; web/e2e/session-wake.spec.ts（phone 幅で、開いた session だけを起こす・一覧は何も起こさない） | mutation `wakeSession` / `restartSession` | 無し |
| U-19 | ui/api/center.ts:114（文書 graphql-docs.ts:75） | LoginDialog.vue:106, ProjectSettingsDialog.vue:112, AgentReloginDialog.vue:77 | 再起動（設定・ログイン後に新しい設定で起動し直す） | name | void | 起動し直し | 画面に出す | 設定の保存後・ログイン後 | desktop/e2e/login.spec.ts（再ログインで URL→コード送信→ダイアログが閉じる）, named-agents-relogin.spec.ts（ログイン後に LOGIN_REQUIRED の session だけ再起動・失敗は「やり直す」）。設定保存後の restartSession の test は未確認 | mutation `restartSession` | 無し |
| U-20 | ui/api/center.ts:129（文書 graphql-docs.ts:77-81）、呼出 ui/components/SessionModelField.vue:104 | SessionModelField | モデルの変更（保存のみ／今すぐ再起動／`interrupt` 付き）。古い Center は `_OLD`・`_INTERRUPT` の文書へ切替 | name, model, restart, interrupt | `SessionModelAnswer` | 再起動すると会話が起こし直される | 画面に出す | 利用者が選ぶ | ui/test/session-model-text.test.ts（拒否の文・自動移行の通知・_OLD の文書に落ちる）, agent-model-logic.test.ts（一覧に無い保存値は孤児・agent を変えると既定に）; desktop/e2e/session-model.spec.ts（保存で name/model/restart が送られる）, session-model-pick.spec.ts, session-model-center.spec.ts; web/e2e/session-model*.spec.ts・agent-model.shared.ts | mutation `setSessionModel` | モデル一覧は `Q_AGENT_MODELS`（graphql-docs.ts:35、ui/api/center.ts:422） |
| U-21 | ui/api/agent-options.ts:39,49（文書 graphql-docs.ts:32,38,39） | ui/components/SessionAgentOptionsField.vue | エージェントごとの設定項目（許可の方式など。`key label kind choices`）を読み、1 項目ずつ保存。次の起動から有効（再起動しない） | name, key, value | `agentOptions` | — | 項目ごとに失敗を出す | 利用者が選ぶ | ui/test/agent-options.test.ts（extraOptionsOf・optionValueMap・文書が別の問合せ）。保存の失敗の挙動の test は未確認 | query `agents.options` / `session.agentOptions`、mutation `setSessionAgentOption` | 項目の語彙は Center（エージェント）が決める。画面は key を知らない作り |
| U-22 | ui/api/agent-instructions.ts:22（文書 graphql-docs.ts:41-42） | 設定画面 | 追加指示（エージェントごと `agentInstructions`） | name, settings | text | 次の起動から有効 | 古い Center は該当の項目だけ断られる | 保存 | ui/test/agent-instructions.test.ts（map・patch・上限・別の問合せ）; desktop/e2e/session-instructions.spec.ts（center 共通の指示を center から読み 1 回の保存で書く） | `sessionSettings.agentInstructions` / `updateSessionSettings` | エージェント id をキーにした map |
| U-23 | ui/api/sessions.ts:263,267（文書 graphql-docs.ts:24,48,70） | ProjectSettingsDialog.vue:70 | セッションの設定（instructions・addDirs・outputStyle・mcpServers・memory・mcp・mcpSecrets・coordinator）の取得・更新 | name, settings | ProjectSettings | 次の起動で有効（必要なら U-19） | 画面に出す | 保存 | ui/test/session-fields-util.test.ts（Session の任意 field を全部頼む・古い center の拒否で model の群だけ落とす）; desktop/e2e/session-instructions.spec.ts, settings-mcp-servers.spec.ts（stdio・Bearer http の MCP server を保存して再表示） | `sessionSettings` / `updateSessionSettings` | `outputStyle` は capabilities で出し分け（graphql-docs.ts:12） |
| U-24 | ui/api/sessions.ts:190-209（文書 graphql-docs.ts:60-63） | ui/components/AddSessionDialog.vue:155 | セッション作成（起動はここでは別。agent / agentId / model を渡せる） | name, path, settings, agent, agentId, model | Session | session が出来る | 画面に出す | 利用者 | ui/test/add-session-target.test.ts（作成先が在るかの無効の理由のみ）; desktop/e2e/session-add.spec.ts（作成して一覧に出る・遅い create は 1 回）, session-agent.spec.ts（name/agentId を送る）; web/e2e/session-agent.shared.ts, session-model-create.shared.ts | mutation `createSession` | agent 選択（名前付きエージェント id） |
| U-25 | ui/api/sessions.ts:78-80（文書 graphql-docs.ts:19-28 `sessionFields`） | useSessionRefresh.ts 等 | 状態・進捗・使用量の取得（`state activity activityAt background contextUsage inputLocked auth loginUrl agent capabilities` ほか） | — | `sessions{reachable reason sessions}` | cache | reachable=false で理由を出す（ui/api/session-list-notice.ts） | 画面表示・購読後 | ui/test/session-status.test.ts（cap の 3 状態・作業中の印）, session-status-unknown.test.ts（activity が読めない時）, session-list-notice.test.ts（読めない一覧の理由）, sessions-stream.test.ts; desktop/e2e/session-activity.spec.ts（3 状態の印と集計・activity の SSE で一覧を取り直す）, context-usage.spec.ts | query `sessions` | `agent`・`capabilities`（label, remoteUrl, backgroundCount, outputStyle, instructions） |
| U-26 | ui/api/sessions-stream.ts:35（文書 graphql-docs.ts:86-90） | ui/api/sessions.ts:125 | 一覧の変化の通知。古い Center は `cause`・`detail` 無しの文書へ落とす | — | `reason name detail cause` | 一覧の取り直し | 再接続 | 常時 | ui/test/sessions-stream.test.ts（detail を頼む文書で開く・detail の検証 error で detail 無しに開き直す・他の失敗では切替えない） | subscription `sessionsChanged` | 無し |
| U-27 | ui/api/sessions.ts:142（文書 graphql-docs.ts:91） | sessions.ts | turn 末の最後の発言（通知用）を受ける | — | `session text at` | 通知 | — | 常時 | test 無し（ui/test に sessionMessage の題は無い。web/e2e/message-drawer.spec.ts は引出しの配置のみ、pc-message-drawer.spec.ts も同様。web/e2e/stack.ts:852 と desktop/e2e/mock/bantou.ts:515 は mock が流す側） | subscription `sessionMessage` | turn 末の最後の発言 = エージェントの出力の写し（本文はエージェント由来、画面側に分岐は無い） |
| U-28 | ui/components/conversation/StatusBar.vue:3-60（`statusOf` 等 conversationInput.ts） | StatusBar | 状態の表示: 会話の event（`status`・`context`）を先に、無ければ Session の field。背景作業（subagents/tasks）、queued 数、要ログイン | events, Session | 表示 | — | — | 描画 | ui/test/conversation-input.test.ts（status bar: event が Session の field に勝つ・event 無しは Session.activity にフォールバック・subagent 数）, conversation-status-live.test.ts | `conversation` の status/context、`sessions` | context の `percentage`・`totalTokens` |
| U-29 | ui/components/ContextUsage.vue:18-49, StatusBar.vue:22-29, ui/composables/jaiContext.ts | SessionBar.vue:50,78 | 使用量の表示。**jai は別の形**（`jaiContextView`、percent を出さず警告も出さない） | contextUsage | 表示 | — | — | 描画 | ui/test/jai-context.test.ts（1,000 単位の短縮・値が無ければ空・Claude/Codex の形は変えない）; desktop/e2e/context-usage.spec.ts（42% 表示・80% 以上は警告・window 不明は token のみ）。jai の e2e は無し | `sessions.contextUsage` | **jai 固有**（U-41） |
| U-30 | ui/composables/conversationView.ts:89,544 / toolRun.ts:54 | ConversationView | ターン終了（`turn_end` result=success/error/interrupted）と実行終了（`status` state=stopped/error） | events | 表示（error の強調、success は畳みに含める） | — | — | 描画 | ui/test/conversation-input.test.ts（「real sequence: status running → assistant → turn_end is idle」）, conversation-history-k1.test.ts（turn_end の後は待ちの印が残らない）, real-stream-rows.test.ts（中断・失敗の行）。status state=stopped/error の表示の test は未確認 | `conversation` | 無し |
| U-31 | ui/api/center.ts:96,103（文書 graphql-docs.ts:71-74） | ui/components/LoginDialog.vue:43,78 | 認証: ブラウザのログイン URL を得て、コードを送る（エージェントの `/login`） | name, code | `loginUrl` / コードの結果 | 認証の保存 | 画面に出す（ui/api/login-failure.ts） | 要ログインの時 | ui/test/login-failure.test.ts（失敗の種類は center の reason が勝ち、無い時だけ文を読む）; desktop/e2e/login.spec.ts（login_required で鍵の印・URL を得てコードを送る） | mutation `startSessionLogin`, `submitSessionLoginCode` | claude の `/login` 前提の文言（center.ts:95 コメント）。kind 別の分岐あり（M_SUBMIT_..._KIND） |
| U-32 | ui/composables/agentLogin.ts, agentLoginStep.ts:8-19, ui/components/AgentLoginStep.vue:51, AgentReloginDialog.vue:42 | 名前付きエージェントのログイン | エージェント（名前付き）単位のログインの確認・手順 | agentId | `checkAgentLogin`（graphql-docs.ts:179）, `agents.login`（:36） | — | — | 追加・再ログイン | ui/test/agent-login.test.ts（終わった状態で poll を止める・間隔 1.5 秒）, agent-login-step.test.ts（貼る物・codex は API key が課金される旨・login 後の再起動の条件）; desktop/e2e/named-agents-login.spec.ts（追加→URL とコード→送信→ログイン済み、codex は device code・誤りと取消）, named-agents-relogin.spec.ts | `checkAgentLogin`, `agents{login}` | **codex 固有の手順**（U-42） |
| U-33 | ui/api/approvals.ts:11-26,55（文書 ui/api/approval-docs.ts） | ui/composables/useApprovals.ts, ui/components/ApprovalDialog.vue | cap が利用者に聞く承認台帳（pending/履歴・承認・却下・取消）。エージェントの Tool 許可（U-11）とは別の経路 | id, option | `Approval` | 台帳の更新 | FORBIDDEN・既に解決済み・台帳無しの古い Center を区別（approval-util.ts:63-86） | 常時購読 | ui/test/approval-util.test.ts（残す物・取消を出す条件・approved を承認と書かない）; desktop/e2e/approval.spec.ts（待ちの数がヘッダに出る・選択肢 1 押しで決まる） | `pendingApprovals`/`approvals`/`approvalsChanged`、`resolveApproval`/`rejectApproval`/`revokeApproval` | 無し |
| U-34 | ui/api/graphql-docs.ts:19-28 / ui/api/session-changes-util.ts / ui/composables/sessionChangesPoller.ts（文書 :43-47） | useSessionChanges.ts | 変更ファイル一覧 | session | `name title status` | — | 古い Center は項目を落として再問合せ | 周期 | ui/test/session-changes-poller.test.ts（15 秒ごと・隠れている間は取らない・失敗で前の一覧を保つ）, session-changes-util.test.ts（title/status を拒否する古い center は項目を落として再問合せ）; desktop/e2e/session-changes.spec.ts | query `sessionChanges` | 無し |
| U-35 | ui/composables/workerArgs.ts:1-37 / ui/api/graphql-docs.ts:49 | Center 設定画面 | Worker（remote）に渡す追加引数 `workerArgs`（Center 全体） | text | — | 次の起動から有効 | — | 保存 | ui/test/worker-args.test.ts（読込は center の 1 行・変えた時だけ保存・空は削除）。引数が claude 向けかの検証は無し | `centerSettings.workerArgs` / `updateCenterSettings` | 引数は claude 向けとコメントに在る（workerArgs.ts:2） |
| U-36 | ui/api/graphql-docs.ts:54-56,158-159 / ui/api/remote-agents.ts / ui/api/remote-agent-docs.ts / center-client/src/remote-agents.ts | board・設定 | Worker（remote）の一覧・状態・server の max_parallel・rc の状態 | — | `remotes`, `servers`, `rcStatus`, `serverMaxParallel` | — | brokerError を表示 | 周期・開いた時 | ui/test/remote-agent-text.test.ts（Center の各 state の短文・知らない state は Center の文）, server-max-parallel.test.ts（1〜32 の検査）; desktop/e2e/server-max-parallel.spec.ts, remote-send-refusal.spec.ts（拒否理由が読める）, session-remote-agent.spec.ts・session-remote-agent-more.spec.ts（題は未確認）; web/e2e/session-remote-agent.shared.ts | query `remotes` ほか | `model`・`state` の語彙は Worker 側 |
| U-37 | center-client/src/mcp.ts（`center_call`、commands.ts:122-126）、tool-policy.ts | Web の rpc `web/server/api/rpc/[cmd].post.ts` | Center の MCP tool を呼ぶ（session_create/list/sleep/wake/settings_*、center_info）。許可表に無い tool は 404（commands.ts:105） | name, arguments | JSON | — | 404/400/502（commands.ts:99-107） | Web の旧 command 経路 | center-client/test/commands.test.ts（許可表・404/400/502）, mcp.test.ts（呼出し・secret の scrub）, sessions.test.ts（題は未確認） | MCP tool `session_*` | 無し |
| U-38 | center-client/src/graphql.ts:97-190（`forward`）| web/server/api/graphql.post.ts | Web の relay: 許可表・Center 専用設定の拒否・秘密の伏せ・SSE の転送 | GraphQL body | 応答 | token を足す | 502/503/499/413 の固定文 | 全 GraphQL | center-client/test/graphql.test.ts（forward の転送・413 等）, graphql-guard.test.ts（mutation の許可表）, graphql-secrets.test.ts（応答の secret を伏せる） | `/graphql` | 無し |
| U-39 | desktop/src-tauri/src/center_graphql.rs:135（fetch_graphql）, :396, :805 | Desktop の UI | Desktop の GraphQL 中継（Rust。購読は task で流す） | GraphQL body | event 列 | — | 到達不能の文言（:106-135） | 全 GraphQL | Rust: center_graphql.rs の #[cfg(test)]（401 で新しい key を 1 度だけ再送・redirect は追わない・event stream が到着順に届き途中で切れた文字を壊さない・到達不能は読める文・probe は data でだけ通る・window の再 load で自分の request だけ止める）; desktop/e2e/* は mock（desktop/e2e/mock/bantou.ts）に対する画面の test で、gateway 自体は通らない | `/graphql` | 無し。timeout は `CONNECT_TIMEOUT` 5 秒（:21）・`PROBE_TIMEOUT` 10 秒（:23, :194）。購読には全体の時間切れが無い（Center との通信の物でエージェントの実行ではない） |
| U-40 | ui/composables/toolRun.ts:295-306, ui/components/conversation/ToolCall.vue | ConversationView | Tool 名（command/read/edit/search/web/subagent）で見せ方を変える | tool_call.name, input | 表示 | — | — | 描画 | ui/test/conversation-tool.test.ts（「one-line summary: Bash, Read, Edit, unknown tool」のみ）, tool-run.test.ts。`toolKindOf` の各 Tool 名・`SUBAGENT_TOOLS`・input の field 名ごとの test は未確認 | `conversation` | **Tool 名（Claude の名前）に依存**: `toolKindOf`（toolRun.ts:217）、`SUBAGENT_TOOLS = Task/Agent`（conversationView.ts:53,159）、input の field 名 `command/description/file_path/notebook_path/pattern/query/url/prompt`（toolRun.ts:294-310） |
| U-41 | ui/components/ContextUsage.vue:18-49, SessionBar.vue:50, StatusBar.vue:22, ui/composables/jaiContext.ts | 表示 | `agent === "jai"` の分岐（使用量の見せ方） | session.agent | 表示 | — | — | 描画 | ui/test/jai-context.test.ts（U-29 と同じ）。`agent === "jai"` の分岐を通した component の test は未確認 | `Session.agent` | **jai** |
| U-42 | ui/composables/agentLoginStep.ts:8,19, AgentLoginStep.vue:51 | ログイン | `kind === "codex"` のログイン手順 | kind | 手順 | — | — | ログイン | ui/test/agent-login-step.test.ts（「what to paste; codex says the API key is billed」「codex: the conve…」） | `agents.login`, `checkAgentLogin` | **codex** |
| U-43 | ui/composables/agentView.ts:6,26,53,183, namedAgents.ts:9, tempChat.ts:22, conversationAsk.ts:123-129, ui/api/sessions.ts:156, AddAgentWizard.vue:18,44-45, SessionModelMark.vue:19 | 各所 | 既定 `claude`、表示名（Claude/Codex/JAI）、model の例文、一時チャットは claude のみ、古い Center の代替 agent 一覧が claude のみ、追加画面の kind 一覧、ask の `from` の kind | agent id | 表示・可否 | — | — | 描画 | ui/test/agent-view.test.ts（選択肢が在る時だけ picker・capabilities の無い agent は使えない）, named-agents.test.ts（label・kind の選択肢）, named-agents-compat.test.ts, agent-capabilities-extras.test.ts（canOpenTemp は center の capabilities.tempChat、無ければ旧挙動）。tempChat.ts の claude 限定・conversationAsk.ts:123-129 の test は未確認 | `agents`, `namedAgents` | **claude / codex / jai の直書き** |
| U-44 | ui/api/agent-plugin-docs.ts:4-9 / ui/api/agent-plugins.ts / center-client/src/agent-plugins.ts / ui/composables/agentPlugins.ts | 設定画面 | エージェントのプラグイン（catalog・追加・有効化・削除・実行方式）の管理 | pluginId, source, enabled, execution | catalog | Center にプラグインが入る | desktop 種別の key でないと FORBIDDEN | 設定画面 | ui/test/agent-plugins.test.ts（文書が center-client と同じ文・一覧に id/enabled/source/version/state/失敗理由・同じ配布物の 2 ID は別行）; desktop/e2e/agent-plugins.spec.ts（一覧・URL から追加・有効/無効と確認つきの削除）; web/e2e/agent-plugins.shared.ts | `agentPluginCatalog`, `addAgentPlugin`, `setAgentPluginEnabled`, `removeAgentPlugin`, `setAgentPluginExecution`, `agentPluginCatalogSync` | プラグイン = エージェントの実装の登録 |
| U-45 | desktop/src-tauri/src/center.rs:706（`cmd.spawn()`）, :725-843 | Desktop 起動時 | Center の sidecar を spawn し、終了を監視して再起動（エージェントではない） | — | `running` event（:23） | プロセス | 終了検知・世代管理（:491） | アプリ起動 | Rust: center.rs の #[cfg(test)]（題は start_own_when_gone の猶予等を確認。再起動の間隔・世代管理の test は未確認）; desktop/e2e/center.spec.ts（設定の表示・貼った remote の接続先・center on で sidecar を使う）は mock | — | 無し（参考） |
| U-46 | desktop/src-tauri/src/attachment.rs:17,137,181,188（`UPLOAD_TIMEOUT` 120 秒、`session_attach_paths`・`session_attach_pick`） | ui/api/attachment.ts（Desktop）← Composer.vue | 画像（drop した path・file dialog）を Center の `POST /sessions/<name>/attachments` に上げ、保存 path と `attached`（会話の添付 id）を返す。端末への入力はしない（1〜4 行目のコメント） | session, paths / dialog, conversation | `AttachOutcome` | Center に file が出来る | 20MB 超・型違いは理由を返す | 貼付・選択・drop | Rust: attachment.rs の test（4 型の判別・20MB 境界・outcome が添付 id を持つ・URL は MCP origin・upload が型と token を送り応答を読む・Center の拒否理由を返す） | `POST /sessions/<name>/attachments`（REST） | 無し |
| U-47 | center-client/src/events.ts:21（`READ_TIMEOUT_MS` 45 秒）, :250-257 `toMessage`, :294 `subscribeMessage`; web/server/api/events.get.ts:6 | web の backend が 1 本の SSE（`GET /events`）を持ち全ブラウザへ配る | Center の `sessions` event と `session-message` event（session の turn 末の最後の発言 = エージェントの出力）を受けて配る。旧 command 経路（U-27 は GraphQL の購読、これは SSE） | token | `{session, text, at}` | listener に配る | 45 秒無音で切って再接続（1・2・4・8・15 秒）、token の拒否は 60 秒待つ | 常時 | center-client/test/events.test.ts（`toMessage` が session/text/at を読み不正は捨てる・session-message は session の変化に見えない・無音は read timeout で切る・閉じたら繋ぎ直す・拒否は長く待つ）; web/e2e/message-drawer.spec.ts は配置のみ | `GET /events` | 無し |
| U-48 | web/server/api/sessions/[name]/attachments.post.ts, attachments/uploads.post.ts, uploads/[id]/parts/[index].post.ts, attachments/[file].get.ts; web/server/utils/terminal/uploads.ts:9,13（`UPLOAD_TTL_MS` 5 分・`DONE_KEEP_MS` 1 分）, handlers.ts | Web の UI（U-03 の Web 側） | 画像の添付を分割で受け、Center の `attachments` へ渡す／保存した画像を返す | session, type, 分割 | 保存 path | upload を 5 分保持 | 期限切れは掃除 | 添付の操作 | web/e2e の添付系（composer-image-input.shared.ts, composer-large-images.spec.ts, pc-attach-check.spec.ts, attach-pick-cancel.spec.ts）。server/utils/terminal 自体の unit test は web に見当たらない | `POST /sessions/<name>/attachments` | 無し |
| U-49 | desktop/src-tauri/src/center.rs:44（`STOP_GRACE` 15 秒）, :679（`CommandChild::kill()` = SIGKILL）, :960（`kill -TERM`） | Desktop の終了・設定変更・再起動 | Center の sidecar を SIGTERM し、15 秒待って kill。エージェントを直接止める操作ではない（子のエージェントの後始末は Center 側。この範囲では読んでいない） | pid | — | Center が止まる | — | アプリ終了・設定変更 | Rust: center.rs の test 群（停止の猶予・再起動間隔の題は未確認） | — | 無し（参考） |

## 2. #103 作業 4 の項目ごとの利用箇所

| 項目 | この範囲での利用箇所 |
|---|---|
| 起動 | U-18（再開・restart）、U-19、U-24（作成。起動は Center が行う）。画面側から「エージェントを起動せよ」と直接言う操作は無い（`createSession`・`wakeSession`・`restartSession` を通る） |
| 送信・追加送信・添付 | U-01, U-02, U-03, U-04, U-46（Desktop の添付）, U-48（Web の添付） |
| 逐次出力 | U-05, U-06（partial）, U-07。U-47（SSE の session-message = turn 末の発言） |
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
| タイムアウト | エージェントの実行のタイムアウトは、この範囲では未使用。根拠: `timeout` を ui・center-client・web/server・desktop/src で grep。あるのは (a) 履歴取得 15 秒 `HISTORY_TIMEOUT_MS`（conversationStore.ts:62,132,144, `HistoryTimeoutError` :69）→ U-06 の失敗の扱い、(b) 停止・起こすの印の解除 `WAKE_MARK_TIMEOUT_MS`（ui/composables/wakeMarks.ts:9, stopButton.ts:48。hung job 対策）、(c) Center への接続・POST の時間（center-client/src/terminal.ts:8-9 `CONNECT_TIMEOUT_MS` 5 秒・`POST_TIMEOUT_MS` 10 秒、mcp.ts:102 `shortTimeoutMs`、graphql.ts の設定の事前取得 10 秒）。いずれも Center との通信の物 。追加（U2）: Rust 側の timeout は全て Center との通信: attachment.rs:17 `UPLOAD_TIMEOUT` 120 秒（U-46）、center_graphql.rs:21,23 `CONNECT_TIMEOUT` 5 秒・`PROBE_TIMEOUT` 10 秒（U-39）、center_key.rs:37 `REQUEST_TIMEOUT` 10 秒、terminal.rs:8 `CONNECT_TIMEOUT` 5 秒、center.rs:44 `STOP_GRACE` 15 秒（sidecar の停止、U-49）・:462 の 3 秒（port の確認）。center-client の `READ_TIMEOUT_MS` 45 秒（events.ts:21、U-47）、`UPLOAD_TIMEOUT_MS` 120 秒（attachment.ts:15）、web/server の `RELAY_IDLE_MS` 60 秒（relay-stream.ts:4）・添付の保持 `UPLOAD_TTL_MS` 5 分（uploads.ts:9）。エージェントの実行の長さを決める物は無い |
| 履歴取得 | U-06, U-13 |
| ほか見つけた物 | U-33（承認台帳）, U-34（変更一覧）, U-44（エージェントのプラグイン）, U-43（名前付きエージェントの選択）, U-45（sidecar の spawn）, U-49（sidecar の停止） |

## 3. 他の範囲（エージェントの実行に届く行だけ。file:line のみ。中身は読んでいない）

packages/center・agent-bridge・server の、spawn・signal 付きの kill・子の stdin への write/end の行（行の文字列で選んだ。import・comment・type 宣言・liveness 確認（kill(pid, 0)）・`--version`・`ps`・`ioreg`・scripts・e2e は除いた。test・spec も除外）。除いた行の件数は 158 → 64。

- center/src/service-supervisor.ts:39
- center/src/service-supervisor.ts:68
- center/src/stand-in.ts:763
- center/src/stand-in.ts:786
- center/src/stand-in.ts:791
- center/src/stand-in.ts:792
- center/src/stand-in.ts:807
- center/src/agent-login.ts:325
- center/src/agent-login.ts:388
- center/src/agent-login.ts:391
- center/src/agent-login.ts:392
- center/src/agent-login.ts:397
- center/src/agent-login.ts:592
- center/src/agent-login.ts:649
- center/src/agent-login.ts:715
- center/src/agent-login.ts:718
- center/src/coordinator-mcp.ts:326
- center/src/coordinator-mcp.ts:347
- center/src/agent-credential.ts:136
- center/src/agent-credential.ts:140
- center/src/agent-credential.ts:149
- center/src/agents/codex/queue.ts:43
- center/src/agents/codex/queue.ts:48
- center/src/temp/temp-refs.ts:76
- center/src/temp/temp-refs.ts:80
- center/src/temp/temp-ps.ts:33
- center/src/temp/temp-ps.ts:35
- center/src/conversation/process-guard.ts:90
- center/src/conversation/process-guard.ts:233
- center/src/conversation/process-guard.ts:240
- center/src/temp/temp-registry.ts:172
- center/src/temp/temp-registry.ts:238
- center/src/temp/temp-registry.ts:245
- center/src/remote-control.ts:132
- center/src/remote-control.ts:139
- center/src/remote-control.ts:685
- center/src/remote-control.ts:1020
- agent-bridge/src/plugins/claude/run.ts:54
- agent-bridge/src/plugins/claude/stream-driver.ts:75
- agent-bridge/src/plugins/codex/app-server-driver.ts:113
- agent-bridge/src/plugins/codex/run.ts:144
- agent-bridge/src/plugins/jai/sdk-driver.ts:86
- agent-bridge/src/plugins/jai/sdk-driver.ts:121
- agent-bridge/src/plugins/jai/sdk-driver.ts:269
- agent-bridge/src/plugins/jai/sdk-driver.ts:273
- agent-bridge/src/plugins/jai/sdk-driver.ts:289
- agent-bridge/src/runtime/process/child-stdin.ts:72
- agent-bridge/src/runtime/process/kill.ts:21
- agent-bridge/src/runtime/process/kill.ts:28
- agent-bridge/src/runtime/process/kill.ts:33
- agent-bridge/src/runtime/process/kill.ts:37
- agent-bridge/src/runtime/process/reap.ts:67
- agent-bridge/src/runtime/process/reap.ts:109
- agent-bridge/src/runtime/process/reap.ts:116
- server/server/utils/bantou/running.ts:229
- server/server/utils/bantou/running.ts:282
- server/server/utils/bantou/running.ts:308
- server/server/utils/bantou/running.ts:313
- server/server/utils/bantou/running.ts:335
- server/server/utils/bantou/agents.ts:37
- server/server/utils/bantou/agents.ts:43
- server/server/utils/bantou/agents.ts:44
- server/server/utils/bantou/worker.ts:249
- agent-bridge/src/plugins/jai/descendants.ts:114

## 4. 未調査（残った物）

- 「構造化結果」: Worker の結果を画面が受ける所を、`ui/types`・`remote-agent-*` の全文で確認していない（`remotes` の field は graphql-docs.ts:54 で確認済み）。
- Rust の test のうち、center.rs（再起動の間隔・世代管理）・center_key.rs の中身は題・周辺のみ。
- test の列のうち「未確認」と書いた物（U-12・U-21・U-30 の一部・U-40・U-41・U-43 の一部・U-45等）。
- web/e2e の 144 file のうち、題を拾ったのは agent 操作・添付・中断・resession・model に関わる物（上の表に載せた物）で、配置の test（pc-*・phone-*・keyboard-hide* 等）は名前の分類のみ。
- 他の範囲（§3）の各行の前後の文脈（行の文字列で選んだだけ）。
