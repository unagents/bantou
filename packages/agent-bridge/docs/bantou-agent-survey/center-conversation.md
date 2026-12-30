# Centerの会話・一時チャット・JAI

調査元: #103（PR #104・#106）、基点 `e4cc39e9d94eccd4af820b9c0164bdc38dfe082f`。ここは**現行コードの調査事実**を保管する。新しいクラス・I/Fへの割り当ては別の設計文書で扱う。行番号は調査時の基点を指し、現在のdevelopでの一致を保証しない。

[調査目次](./README.md)

会話 1 つの外形は `center/src/conversation/conversation-supervisor.ts` の `ConversationSupervisor`。作るのは `center/src/conversation/agent-conversation.ts`（契約の plugin の上）と `center/src/agents/jai/supervisor.ts`。

| 位置 | 呼出元 | 目的 | 入力 | 結果・副作用 | 失敗 | タイミング |
|---|---|---|---|---|---|---|
| `center/src/sessions.ts:761`（`s.start()`） | session の起動・起こし直し・起床 | 会話を始める／続きから始める | cwd・profile・モデル・追加の指示・許可・MCP・続きの会話の id・最初の発言 | `SupervisorStartResult`。state が starting → ready。lock file を取る（`center/src/conversation/process-guard.ts:59` の `claim`） | `running`・`locked`・`spawn`・`initialize`・`state`・`gate`（`code` は `RunErrorCode`） | 起動が済むまで待つ。最初の turn までは `inputLocked` |
| `center/src/sessions.ts:881`・`:924`・`:627`（`conversationLaunch`） | 同上 | 起動に使う command・args・env・cwd を組む | session の名前 | 起動の spec | `ok:false` と理由 | 起動のたび |
| `center/src/sessions.ts:576`・`:3007`（`s.send`） | center（知らせ・main への送り） | 発言を会話へ入れる | text・送り手 | 受け取ったかの真偽。`user_message` を hub に入れる | 入らない時は false（`:576` は理由の文を返す） | 入力の lock では止めない |
| `center/src/graphql/resolvers/conversation.ts:148`（`supervisor.send`） | 画面の `sendMessage` | 発言・追加の発言・添付を送る | text・添付 | `ok`・`not_running`（`sendOutcome` が在れば `interrupted`・`refused` も）。busy 中は `steer` で今の turn に入るか列に積む | `:136` 動いていない、入力の lock は `locked` | 返事の上限は `DEFAULT_SEND_TIMEOUT_MS` |
| `center/src/graphql/resolvers/conversation.ts:207`（`supervisor.interrupt`） | 画面の中断 | 今の turn を止める | 無し | `ControlResult` | `unsupported`・`error`・`timeout`・`exited`・`cancelled`・`not_sent` | turn が始まる前は渡らない（`undelivered`） |
| `center/src/graphql/schema-mutation.ts:53`（`setSessionModel`）、`center/src/graphql/resolvers/conversation.ts:192`（`supervisor.setModel`）、`center/src/agents/jai/supervisor.ts:294` | 画面のモデルの変更 | モデルを変える | モデル・`restart`・`interrupt` | 効く時は `capabilities.setModel`（`now`・`next_turn`）。未対応は続きからの起こし直し | `not_sent`（`set_model`）ほか `ControlResult` | 同上 |
| `center/src/graphql/resolvers/conversation.ts:179`（`supervisor.setPermissionMode`。`:176` は一時チャットの断り） | 画面の許可の変更 | 許可の mode を変える | mode | `ControlResult` | 一時チャットは `temp_chat_fixed_…` で断る（Bantou の決まり） | 同上 |
| `center/src/graphql/resolvers/conversation.ts:82`（`askBroker.pending`）・`:166`（`askBroker.answer`） | 画面の問いの表示・答え | 承認・質問・計画の問いを出し、答えを返す | askId・答え（allow・deny・answer・remember） | 最初の 1 回が効く。誰が答えたかを記録 | 無い問い・片付いた問い | 実行が終わると残りは取り消し（`ASK_RUN_ENDED`） |
| `center/src/sessions.ts:797`（`s.stop`） | 停止・眠り・再起動・リセッション | 会話を止める | `restarting`（続きから起こし直す為か） | state が stopped。途切れた turn に印 | 投げずに済ませる | 穏やかに待つ上限は `CONVERSATION_CLOSE_GRACE_MS` |
| `center/src/sessions.ts:3003`（`inputLocked`）・`:3127`（`convSup.state`。`:3126` で会話の supervisor を取る） | 画面・GraphQL | 状態と入力の可否を出す | 無し | `SupervisorState`・真偽 | 無し | 状態が変わるたび |
| `agent-conversation.ts:218`（`provider_session`） | 会話の記録 | 続きに使う会話の id を覚える | 無し | session の記録に保存 | 無し | 起動の後・変わった時 |
| `center/src/temp/temp-chats.ts:314`（`sup.start`）・`:328`（`sup.pid ?? 0`）・`:334`（`sup.stop`） | 一時チャット（`temp-registry`） | 一時の会話を始め、置き場の記録に載せ、止める | main の起動の spec（役割 sub の token 入り） | registry に pid と kill を渡す | 起動の失敗 | 一時チャットの寿命 |
| `center/src/agents/jai/supervisor.ts:203`（`createJaiSession`）・`:246`（`session.send`）・`:278`（`session.start`） | JAI の会話 | 契約の plugin を通さない別の作り（SDK の session） | `resumeSessionId`・text・添付 | 上と同じ `ConversationSupervisor` の形 | 同上 | 同上 |
| `center/src/conversation/process-guard.ts:43`（`ProcessGuardOptions`）・`:59`（`claim`） | 会話の起動 | 同じ session の二重起動と残った process を防ぐ | session の名前・pid | lock の取得・残りの回収 | 取れない時は `locked` | 起動の前 |

既存テスト: `center/test/agent-conversation.test.ts`・`agent-conversation-control-map.test.ts`・`conversation-supervisor.test.ts`・`conversation-agent-events.test.ts`・`conversation-agent-events-supervisor.test.ts`・`conversation-ask-broker.test.ts`・`conversation-first-message-b12.test.ts`・`conversation-approval-renotice-b18.test.ts`・`conversation-process-guard.test.ts`・`conversation-close-frames.test.ts`・`conversation-parity.test.ts`・`conversation-parity-w137.test.ts`・`conversation-codex-supervisor.test.ts`・`conversation-codex-normalize.test.ts`・`conversation-model-restart-e2.test.ts`・`conversation-resession-b13.test.ts`・`graphql-conversation-c2.test.ts`・`graphql-conversation-c3.test.ts`・`jai-supervisor.test.ts`・`temp-registry.test.ts`・`temp-graphql.test.ts`・`temp-gate.test.ts`、`agent-bridge/test/runtime/guard*.test.ts`・`test/plugins/send-order.test.ts`・`close-contract.test.ts`・`claude/interactive*.test.ts`・`codex/interactive.test.ts`・`jai/session-*.test.ts`。
