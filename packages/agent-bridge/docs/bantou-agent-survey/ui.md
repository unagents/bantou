# UI・Web・Desktop・center-client

調査元: #103（PR #104・#106）、基点 `e4cc39e9d94eccd4af820b9c0164bdc38dfe082f`。ここは**現行コードの調査事実**を保管する。新しいクラス・I/Fへの割り当ては別の設計文書で扱う。行番号は調査時の基点を指し、現在のdevelopでの一致を保証しない。

[調査目次](./README.md)

基点では、いずれもエージェントを直接起動せず、CenterのGraphQLを呼ぶ。

| 位置 | 使う操作 |
|---|---|
| `ui/api/conversation.ts`・`ui/api/center.ts`・`ui/api/graphql-docs.ts`・`ui/types/conversation.ts` | 会話の GraphQL の文と型 |
| `ui/composables/conversationStore.ts`・`conversationAttachments.ts`、`ui/components/conversation/Composer.vue` | 発言・添付・中断・会話の page と購読 |
| `ui/components/conversation/AskCard.vue`・`AskSendToMain.vue` | 問いの表示と答え、main への送り |
| `ui/composables/tempChat.ts` | 一時チャット |
| `ui/components/SessionModelField.vue`・`ui/api/session-model-text.ts` | モデルの変更 |
| `web/app/tauri/transport.ts`・`session-watch.ts` | Desktop からの同じ GraphQL の運び |
| `center-client/src/graphql-guard.ts` | 操作の名前の門 |

既存テスト: `ui/test/conversation-*.test.ts`・`agent-login*.test.ts`・`agent-model-logic.test.ts`・`session-model-text.test.ts`・`temp-open-retryable.test.ts`・`composer-enter-mode.test.ts`・`login-failure.test.ts`、`web/e2e/composer-*.spec.ts`・`resession-button.spec.ts`・`temp-chat.shared.ts`・`named-agents-login.shared.ts`・`named-agents-relogin.shared.ts`・`send-to-main.shared.ts`・`choices-kept.shared.ts`・`conversation-scroll-anchor.spec.ts`・`released-center.shared.ts`。
