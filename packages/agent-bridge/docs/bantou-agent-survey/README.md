# 現行Bantou エージェント実行境界の調査（#103）

調査と設計を分離するため、#103で収集した現行コードの証拠をこのディレクトリに切り出した。調査基点: `e4cc39e9d94eccd4af820b9c0164bdc38dfe082f`。#104/#106でdevelopへ反映した元の全記録は [分離前の文書](https://github.com/unagents/bantou/blob/df0dae40aced47342b3737fb6cf01c1ac64283f7/packages/agent-bridge/docs/bantou-agent-interface.md)。設計案は [外部I/F v1](../bantou-agent-interface.md) に分離し、#107は停止中。

## 調査対象
- 対象の package は基点に在る `agent-bridge`・`center`・`center-app`・`center-client`・`desktop`・`server`・`ui`・`web`・`protocol`・`memory`・`legacy-wrapper-stub`。独立した CLI の package は基点に無い。
- 追った物: `spawn`・`execFile`、stdin への書き込み、stdout の読み、process の状態・終了・pid、契約の `AgentHandle`、会話の `ConversationSupervisor`、端末の道の `RemoteControlSupervisor`、エージェントごとの SDK・プロトコル。
- 位置は `package/…:行`（基点での行）。調査事実と新規I/Fへの割り当てを区別する。

## 領域別記録
- [Centerの会話・一時チャット・JAI](./center-conversation.md)
- [Centerの端末経路](./center-remote-control.md)
- [Server Worker](./server-worker.md)
- [モデル・認証・使用量・履歴](./agent-management.md)
- [UI・Web・Desktop・center-client](./ui.md)
- [子プロセス・依存importの調査](./process-and-import-audit.md)

## 現行機能の28項目索引
この表は path を縮めて書く。`agent-conversation.ts`・`agent-events.ts`・`history-import.ts` は `center/src/conversation/` の下、`supervisor.ts` は `center/src/agents/jai/supervisor.ts`、`resolvers/conversation.ts`・`schema-conversation.ts`・`schema-mutation.ts` は `center/src/graphql/` の下、`sessions.ts` は `center/src/sessions.ts`、`descriptor.ts` は `center/src/agents/descriptor.ts`、`usage-wiring.ts` は `center/src/usage-wiring.ts`、`contract.ts` は `agent-bridge/src/runtime/contract.ts`、`temp/…` は `center/src/temp/` の下、`worker.ts` と `server/.../` は `server/server/utils/bantou/` の下、`runtime/…` は `agent-bridge/src/runtime/` の下。縮めない path は領域別記録を参照。

| # | 機能 | 現行（基点での位置） |
|---|---|---|
| 1 | 使えるかの確かめ | `center/src/agents/registry.ts:73`（`plugin.create().probe`）、`server/.../agents.ts:123`（`inst.probe`）・`:176`（`check`）、`center/src/named-agents.ts:338`（`--version` を spawn） |
| 2 | モデルの一覧 | `runtime/model-list.ts:125`（`extendCatalogFromModelList`）、`runtime/catalog.ts:33`（`resolveSelection`）、`center/src/agent-catalogs.ts:17`（`manifest(kind).catalog`）、`server/.../agents.ts:154`（`workerCapabilities`） |
| 3 | 対話の起動 | `conversation/agent-conversation.ts:424`（`inst.start`。`mode: interactive`・`input` 空）、`agents/jai/supervisor.ts:203`（`createJaiSession`）・`:278` |
| 4 | 続きから・新しい会話の id | `agent-conversation.ts:123`（`resumeRef`）、`worker.ts:242`、`supervisor.ts:210` |
| 5 | 逐次出力・確定・Tool・task | `agent-conversation.ts:283`（`for await h.events`）・`:188-191`・`:218-275` |
| 6 | 会話の id の知らせ | `agent-conversation.ts:218`（`provider_session`）、`descriptor.ts` の `onSessionId` |
| 7 | 状態 | `agent-conversation.ts:255`（`status`）、`onStateChange` |
| 8 | 発言・追加の発言・添付 | `graphql/resolvers/conversation.ts:136-148`（`sendMessage`）、`supervisor.ts:246` |
| 9 | 最初の発言 | `descriptor.ts` の `firstMessage`・`onFirstMessage` |
| 10 | 中断 | `resolvers/conversation.ts:207` |
| 11 | 承認・質問・計画 | `agent-conversation.ts:73`（`approvalBridge`）、`resolvers/conversation.ts:82`（`pending`）・`:166`（`answer`） |
| 12 | 許可の mode の変更 | `resolvers/conversation.ts:179`（`supervisor.setPermissionMode`。`:176` は一時チャットの断り）、`schema-conversation.ts:86` |
| 13 | モデルの変更 | `schema-mutation.ts:53`（`setSessionModel`。`restart`・`interrupt`）、`resolvers/conversation.ts:192`（`supervisor.setModel`）、`supervisor.ts:294` |
| 14 | 停止・起こし直し・眠り・リセッション | `agent-conversation.ts:385`（`handle.close`）、`schema-mutation.ts:40-51`、`sessions.ts:797`（`s.stop`）・`:972-989`（区切りと、引き継げない時の新しい会話での起こし直し） |
| 15 | 予期しない終了からの復帰 | `supervisor.ts:13`（resume で 1 回）、`onRestart` |
| 16 | 使用量 | `conversation/agent-events.ts:17`（`context`）、`descriptor.ts` の `onJaiUsage`、`usage-wiring.ts:12` |
| 17 | 追加指示・MCP | `worker.ts:233-234`、`RunRequest.instructions`・`mcpServers` |
| 18 | Worker の実行・構造化結果 | `server/.../worker.ts:226`（`inst.start`）・`:235`（`outputSchema`）・`:262-263`（`run_end` まで読む）・`:367-373` |
| 19 | Worker の中止・時間切れ | `worker.ts:127-132`（`agentAbort`）・`:244`（`timeoutMs`）・`:269` |
| 20 | 子の終わりを待つ | `worker.ts:191`（`onExit` で queue の枠を返す） |
| 21 | 診断の記録 | `RunHooks.onRawLine`（worker の log に書く生の行） |
| 22 | 残った実行の後始末 | `temp/temp-chats.ts:328-334`（pid・開始時刻・kill）、`ConversationSupervisor.pid`、`server/.../running.ts:92` |
| 23 | 一時チャット | `temp/temp-chats.ts:314`（`sup.start`）、`schema-conversation.ts:88-90` |
| 24 | ログイン | `center/src/agent-login.ts:388`（状態）・`:592`（login）・`:715`（logout）を spawn、`schema-mutation.ts:15-21` |
| 25 | 資格情報の投入 | `center/src/agent-credential.ts:136`、`schema-mutation.ts:23` |
| 26 | 履歴の取り込み | `conversation/history-import.ts:35`・`:453`・`:475`、`ProviderOptions.codex.onResumed` |
| 27 | エージェント固有の起動の設定 | `ProviderOptions`（`claude.extraArgs`・`pluginDirs`・`settings`、`codex.writableRoots` など）、`schema-mutation.ts:55` |
| 28 | 画面（UI・Web・Desktop） | Center の GraphQL だけを呼ぶ（`schema-conversation.ts:66-91`） |

※旧第6章の「新I/F」欄はこの調査文書には含めない。元の設計案に対応する提案は外部I/F文書に残し、最新の設計を確定する根拠として扱わない。
