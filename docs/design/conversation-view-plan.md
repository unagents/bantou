# 会話の表示への作り替え: 実装の計画

- 作成: 2026-12-13。設計は `docs/design/conversation-view.md`（以下「設計」）。
- 1 単位 = worker 1 人が 13〜20 分で終える大きさ。各単位は 1 commit（+ test）。
- 利用者に見える切り替えは段 D の 1 回だけ。それまでは center の設定 `conversationView: false`（既定）で隠す。
- 前提: `feat/session-model-agent-switch`・`feat/named-agents` が develop に入っている事（B 段の driver から）。

## 段と単位

### 段 A: 調べ（並列）

| # | 内容 | 触る file | 完了の条件 | test | 前提 |
|---|---|---|---|---|---|
| U0 | remote の cap・server の側の worker が pty / remote-control に依るかを読む | 読むだけ。設計 4 節の該当行を直す | 設計の「remote の cap」の行が【code】に替わる | — | — |
| U1 | codex の構造の道を調べる（help・docs。実行は codex の有る host で） | 設計 5 節 | 1.1 の 7 が答えに替わる | — | — |
| U2 | 実機の確かめ（login 済みの host）: 信頼の確認・持ち主の確認・login 後の process・remote control の実際の操作 | 設計 1.1 | 1.1 の 1・2・8 が実測に替わる | — | — |

### 段 B: center（順の鎖 B1→B2→B3→B6、他は並列）

| # | 内容 | 触る file | 完了の条件 | test | 前提 |
|---|---|---|---|---|---|
| B1 | 型: `ConversationEvent`・stream の行の型（緩く） | `conversation/types.ts` | 型が build に通る | 型の test | — |
| B2 | driver: 起動・JSON 行の読み書き・止める | `conversation/claude-stream-driver.ts`、`agents/claude/launch.ts`（`buildClaudeStreamArgs`） | 偽の claude（test の script）で行の往復と停止が通る | unit（偽の子 process） | B1 |
| B3 | control の対応づけ・timeout・unsupported | `conversation/control-channel.ts`、`capabilities.ts` | 偽の claude で initialize・interrupt・unsupported が型どおり返る | unit | B2 |
| B4 | normalize（block の合成・partial・task・notice） | `conversation/normalize.ts` | 実測の行（fixture、本文は作り物）から期待の event 列 | unit（fixture） | B1 |
| B5 | event-log（seq・ring・file・回し・消し） | `conversation/event-log.ts` | 再起動を模した読み直しで seq が続く。上限で古い file が消える。mode 0600 | unit（作業 dir の一時 dir） | B1 |
| B6 | hub（subscribe(after)・再生・gap・進行中の block） | `conversation/conversation-hub.ts` | 2 つの購読者が同じ列を受ける。after が古い時 gap | unit | B4・B5 |
| B7 | ask-broker（最初の 1 つで確定・確定済みの返事） | `conversation/ask-broker.ts` | 同時の 2 返事で 1 つだけ control_response、他は already_resolved | unit | B3 |
| B8 | process-guard（map・lock file・残った pid の片づけ） | `conversation/process-guard.ts`、`agents/claude/reap.ts` を使う | 同じ session の 2 回目の起動が断られる | unit | B2 |
| B9 | supervisor（起動→initialize→最初の発言、落ちたら resume 1 回、/clear の id） | `conversation/conversation-supervisor.ts` | 偽の claude で落ちた後 `--resume <id>` で起こし直す | unit | B3・B6・B8 |
| B10 | context-poll | `conversation/context-poll.ts`、`context-usage.ts` | result の後に get_context_usage を呼び Session の値が替わる | unit | B3 |
| B11 | sessions.ts の入口を設定で振り分け | `sessions.ts`、`config.ts` | 設定 on の新しい session が supervisor で起きる。off は今のまま | 既存の sessions の test が通る + 1 本 | B9 |
| B12 | 最初の指示・input-lock | `startup-input.ts`・`first-input.ts`（stream の分岐）、`input-lock.ts` | 最初の turn が始まるまで locked、その後 ok | unit | B11 |
| B13 | resession / sleep / wake | `resession.ts` | 依頼の発言 → turn_end → 新しい process に引継ぎ、`divider` が出る | unit | B11 |
| B14 | 添付（画像は base64） | `attachments.ts`、supervisor | 画像の id 付きの発言が image の content で書かれる | unit | B11 |
| B15 | 作業状態を stream から | `session-activity.ts`、`agents/activity.ts` | running / idle / 許可待ちが hooks 無しで替わる | unit | B6・B7 |
| B16 | 最終メッセージの窓・承認の通知に許可待ち | `events.ts`（session-message）、`approval-notify.ts` | turn_end で sessionMessage が出る。許可待ちで通知 | unit | B15 |
| B17 | login 切れ → notice → 短命の pty の login → 起こし直し | supervisor、named-agents の login の部品 | 偽の claude の authentication_failed で notice、login の完了で起こし直す | unit | B9 + named-agents |

### 段 C: protocol / GraphQL（B6・B7 の後、並列）

| # | 内容 | 触る file | 完了の条件 | test | 前提 |
|---|---|---|---|---|---|
| C1 | schema と resolver: `conversation`・`sendMessage`・`interrupt` | `graphql/schema-*.ts`、`resolvers/*` | 偽の claude の session に GraphQL で発言し、subscription に event が流れる | 結合 | B11 |
| C2 | `answerAsk`・`setPermissionMode`・`setSessionModel` を set_model に | 同上 | 2 client の同時の返事で 1 つ ok・1 つ already_resolved | 結合 | C1・B7 |
| C3 | 互換: 古い client への 1 行・`protocolFeatures`・`Session.view`・`commands` | 同上、`core.ts` | 古い client の購読で案内の 1 行、`terminalInput` が false | 結合 | C1 |

### 段 U: ui（C1 の型が決まれば並列。偽の event 列で作れる）

| # | 内容 | 触る file | 完了の条件 | test | 前提 |
|---|---|---|---|---|---|
| UI1 | store と api（seq・gap・partial の合成、つなぎ直し） | `ui/src/conversation/useConversationStore.ts`、`api/conversation.ts` | 切れて after で続きから受けて重ならない | unit | B1（型） |
| UI2 | 発言・応答（Markdown・streaming）・仮想 scroll | `ConversationView.vue`、`MessageUser.vue`、`MessageAssistant.vue` | 偽の 2000 event を描いて scroll が滑らか（storybook か test の page） | component | UI1 |
| UI3 | 道具・subagent の折りたたみ | `ToolCall.vue`、`SubagentGroup.vue` | 開閉で高さが合う | component | UI2 |
| UI4 | 問い 3 種（許可・選択肢・plan）と確定の表示 | `AskPermission.vue`、`AskQuestion.vue`、`AskPlan.vue` | 返事の mutation が送られ、確定で「誰が・何を」 | component | UI1 |
| UI5 | 入力欄・添付・`/` の補完・割り込み・状態の帯 | `Composer.vue`、`StatusBar.vue` | locked で送れない、待ち n 件の表示 | component | UI1 |
| UI6 | desktop の session の画面を差し替え（設定 on の時） | desktop の session の page、`TerminalView` の使い所 | 設定 on の session が会話の表示で開く | e2e（偽の center） | UI2〜UI5・C1 |
| UI7 | web の PC の幅・スマホの差し替え、`holdSize` を外す | web の `PhoneSessionPage.vue` 等 | スマホの幅で崩れず、keyboard で入力欄が隠れない | web の test | UI6 |
| UI8 | 古い center への案内（`protocolFeatures` 無し） | ui の session の page | 案内が出る | unit | C3 |

### 段 D: 切り替え（順）

| # | 内容 | 完了の条件 | 前提 |
|---|---|---|---|
| D1 | 既定を `conversationView: true` に。release note | 新しい session が全て会話の表示 | 全部 + 利用者の実機の確認 |
| D2 | claude の pty の道を消す（screen・setup-screens・remote-control の claude の分・statusLine・TerminalView の claude の使い所）。codex を残す場合（決め 1 b）は pty-wrapper を残す | build と test が通る。claude の session で pty が起きない | D1 の後 1 版 |

## 並列と順

- 順の鎖: B1 → B2 → B3 → B9 → B11 → C1 → UI6 → UI7 → D1 → D2（最短で 10 単位分の時間）。
- 並列の組: {U0, U1, U2} / {B4, B5, B8}（B1 の後）/ {B7, B10}（B3 の後）/ {B12, B13, B14, B15}（B11 の後）/ {C2, C3} / {UI1〜UI5}（B1 の後、C と並行）/ {UI8}。
- 単位の数: A 3 + B 17 + C 3 + UI 8 + D 2 = **33 単位**。worker 1 人で約 33 × 17 分 ≈ 9.5 時間。3 人の並列で約 4 時間（鎖が律速）。
- review の入れ所: (1) B3・B4 の後（control と event の型。版の上げに効く所）、(2) B9・B7 の後（1 session = 1 process と最初の 1 つで確定）、(3) C3 の後（互換）、(4) UI7 の後（3 つの幅）、(5) D2 の前（消す範囲）。

## 切り替えの前に利用者が実機で確かめる項目

1. desktop とスマホで同じ session を同時に開き、両方がそれぞれの幅で崩れずに表示される。
2. 両方から発言できる。応答の途中の発言が「待ち」と出て、次の turn で実行される。
3. 許可の問いが両方に出て、片方で答えるともう片方が「確定済み（誰が）」になる。
4. 選択肢の問い（AskUserQuestion）と plan の承認が出来る。承認の後 permission mode が default に戻る。
5. 割り込みで今の turn だけ止まり、待ちの発言は続く。
6. 画像の添付が読まれる。
7. context の使用量が turn ごとに替わる。`/compact`・`/context`・`/clear` が動く。
8. model の切り替え（set_model）と permission mode の切り替え。
9. master-cap の新しい session に最初の指示が入る。リセッション・スリープ・起こしが出来、区切りが出る。
10. center を再起動した後、会話が続き（resume）、過去の表示が残る（決め 2 が (a) の時）。
11. login 切れの知らせと、login の後に続けられる。
12. 外部記憶・messenger・bantou の MCP が今どおり使える。
13. 古い desktop / web で開いた時に「更新して」の案内が出る。
14. 長い会話（数百 turn）で scroll が重くない（スマホ）。
15. （決め 3 が (a) の時）claude.ai / アプリから操作できる。
16. codex の session が決め 1 のとおりに動く。
