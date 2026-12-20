# 会話の表示への作り替え: 実装の計画

- 作成: 2026-12-13。設計は `docs/design/conversation-view.md`（以下「設計」）。改訂: 2026-12-13（S4: 表示し直す時の逆向きの paging = 設計 3.4 を B5・B6・C1・UI1・UI2 に入れ、B20・C4・UI10 を足した。下の「S4 の変化」）。改訂: 2026-12-13（S5: 会話の履歴は memory の中だけの buffer に。file の保存・索引・再起動の後の巻き戻しを消し、B5・B20・C4・UI1 を直した。下の「S5 の変化」）
- 1 単位 = worker 1 人が 13〜20 分で終える大きさ。各単位は 1 commit（+ test）。
- 利用者に見える切り替えは段 D の 1 回だけ。切り替えは D1 で、center の設定 `conversationView` の既定を true にした。`false` にすると今までの端末の表示に戻せる。
- 前提: `feat/session-model-agent-switch`・`feat/named-agents` が develop に入っている事（B 段の driver から）。

## 段と単位

### 段 A: 調べ（並列）

| # | 内容 | 触る file | 完了の条件 | test | 前提 |
|---|---|---|---|---|---|
| U0 | remote の cap・server の側の worker が pty / remote-control に依るかを読む | 読むだけ。設計 4 節の該当行を直す | 設計の「remote の cap」の行が【code】に替わる（**済み**。下の「U0 の結果」） | — | — |
| U1 | codex の構造の道を調べる（help・docs。実行は codex の有る host で） | 設計 5 節 | 1.1 の 7 が答えに替わる | — | — |
| U2 | 実機の確かめ（login 済みの host）: 信頼の確認・持ち主の確認・login 後の process・remote control の実際の操作 | 設計 1.1 | 1.1 の 1・2・8 が実測に替わる | — | — |
| U3 | 【U0 で足した】messenger の未読が stream の process に届くか（実機）: turn の無い待機中の `claude -p --input-format stream-json` に、`@unagents/messenger` の MCP へ pull の message が来た時、claude が自分で turn を始めるか。始めなければ center が「未読がある」の発言を送る要る（server からの worker の結果・質問、承認の知らせ、server の範囲の変更の知らせが全部この道） | 設計 1.1（10 を足す） | 「自分で気づく / center が発言で起こす要る」のどちらかに替わる | — | — |

### 段 B: center（順の鎖 B1→B2→B3→B6、他は並列）

> 下の表は作った時の計画。B2・B3・B9・B10 の file は、Issue #8 で `packages/agent-bridge/src/plugins/claude/` と `conversation/agent-conversation.ts` へ移った（今の置き場は `conversation-view.md` 2.1）。

| # | 内容 | 触る file | 完了の条件 | test | 前提 |
|---|---|---|---|---|---|
| B1 | 型: `ConversationEvent`・stream の行の型（緩く） | `conversation/types.ts` | 型が build に通る | 型の test | — |
| B2 | driver: 起動・JSON 行の読み書き・止める | `conversation/claude-stream-driver.ts`、`agents/claude/launch.ts`（`buildClaudeStreamArgs`） | 偽の claude（test の script）で行の往復と停止が通る | unit（偽の子 process） | B1 |
| B3 | control の対応づけ・timeout・unsupported | `conversation/control-channel.ts`、`capabilities.ts` | 偽の claude で initialize・interrupt・unsupported が型どおり返る | unit | B2 |
| B4 | normalize（block の合成・partial・task・notice） | `conversation/normalize.ts` | 実測の行（fixture、本文は作り物）から期待の event 列 | unit（fixture） | B1 |
| B5 | 【S5 で直した】event の buffer（memory だけ、設計 3.4.5）: session ごとの配列・`seq`・`latest(n)` / `before(seq, n)` / `after(seq)`（二分探索）・上限 2 MiB / 2000 件で古い方から捨て `droppedBefore` を覚える・64 KiB 超の `tool_result` / `tool_call.input` は先頭 16 KiB と `truncated` だけ・disk と log に本文を出さない。同じ commit で `agents/claude/transcript.ts` の頭の注記と `docs/design/external-memory.md` に「disk・log には出さない。画面へ配るのは memory の buffer だけ」を足す（設計 7.2 決め 2） | `conversation/event-log.ts`、`transcript.ts`（注記だけ）、`external-memory.md` | 1 万件を流した後、件数・大きさが上限の中。`before` を繰り返すと境で `truncated` に当たる。100 KiB の結果が 16 KiB で入る。file を 1 つも作らない（test で作業 dir を見る） | unit | B1 |
| B20 | 【S5 で替えた。旧: file の逆向きの索引】center の起動ごとの `epoch`・全体の上限 64 MiB（眠っている・止まっている session の古い方から捨てる）・process の起こし直し（resume）で buffer を残し `divider(restart)` を入れる・session を消したら捨てる・眠らせても残す | `conversation/event-log.ts`（`buffer-budget.ts` に分けてよい） | 合計が 64 MiB を越えると眠っている session から捨てる。resume の後も seq が続き前の分が読める。新しい buffer の集まり（center の起動を模す）は別の `epoch` で空から | unit | B5 |
| B6 | 【S4 で直した】hub: `page(session, latest \| before, limit)`（新しい方から N 件・古い → 新しいの順で返す・道具 / 問い / subagent の対を境で切らない・`limit + 50` の上限・1 MiB の頁の切り詰め・`hasOlder` / `truncatedBefore` / `headSeq` / `epoch`・latest の頁に partial）と `subscribe(session, after)`（after より後の live だけ。差分が buffer に無い / 大きすぎる / `epoch` が違う時 `resync`）。頭からの再生をしない。進行中の block | `conversation/conversation-hub.ts` | 1 万件の session で、表示し直しの最初の問い合わせが最新の 40 件（+ 対の分）だけを返し、頭からの再生が無い。`before` を繰り返すと重ならず抜けずに始まりまで届き、最後に `hasOlder = false`。2 つの購読者が同じ live を受ける。after が古い時 resync | unit | B4・B20 |
| B7 | ask-broker（最初の 1 つで確定・確定済みの返事） | `conversation/ask-broker.ts` | 同時の 2 返事で 1 つだけ control_response、他は already_resolved | unit | B3 |
| B8 | process-guard（map・lock file・残った pid の片づけ） | `conversation/process-guard.ts`、`agents/claude/reap.ts` を使う | 同じ session の 2 回目の起動が断られる | unit | B2 |
| B9 | supervisor（起動→initialize→最初の発言、落ちたら resume 1 回、/clear の id） | `conversation/conversation-supervisor.ts` | 偽の claude で落ちた後 `--resume <id>` で起こし直す | unit | B3・B6・B8 |
| B10 | context-poll（【U0 で直した】値は今の `usage` の `AgentEvent` にして `agentEvents` に流す。`usage-wiring.ts` の `contextUsage` がそのまま受け、`events` の `context` も今のまま出る。statusLine（`daemon.ts` の `onStatusLine` → `claudeUsage.applyStatusLine`）と transcript の読み取りは stream の session では使わない） | `conversation/context-poll.ts`、`usage-wiring.ts` | result の後に get_context_usage を呼び Session の値が替わる | unit | B3 |
| B11 | sessions.ts の入口を設定で振り分け | `sessions.ts`、`config.ts` | 設定 on の新しい session が supervisor で起きる。off は今のまま | 既存の sessions の test が通る + 1 本 | B9 |
| B12 | 最初の指示・input-lock（【U0 で足した】今は指示を `-- <prompt>` の引数で渡し（`agents/claude/launch.ts:159`、長さの上限 `canPassPromptAsArg`）、transcript に出たら解く（`remote-control.ts:560` `promptDeliveredNow`）。stream では initialize の後の `user` の 1 行にし、引数の上限と transcript 待ちを外す。app 再起動の確認（`restart-check.ts`）・リセッション・起床の指示も同じ口） | `startup-input.ts`・`first-input.ts`（stream の分岐）、`input-lock.ts`、`restart-check.ts` | 最初の turn が始まるまで locked、その後 ok。長い引継ぎも引数の上限で切られない | unit | B11 |
| B13 | resession / sleep / wake（【U0 で足した】スリープの依頼の貼り付け `resession.ts:398-403` `pasteInput`（bracketed paste + 400 ms 後の Enter、`:446` から）を発言に、区切りの `core.push(RESESSION_DIVIDER / WAKE_DIVIDER)`（`:333`・`:555`）を `divider` の event に。`startupStalled`（画面の読み取り）の確かめは supervisor の状態に替える） | `resession.ts` | 依頼の発言 → turn_end → 新しい process に引継ぎ、`divider` が出る | unit | B11 |
| B18 | 【U0 で足した】承認の知らせ直しを発言に: `approval-notify.ts:97` の `submitFirstInput`（`agents/claude/first-input.ts:6-10`。bracketed paste + Enter。claude で使うのはここだけ）を supervisor の発言に替え、`blocked`（`daemon.ts:393` の `startupStalled`）を supervisor の状態に替える。ついでに `agents/claude/adapter.ts:147` の `sendText`（未使用の貼り付けの plan）を stream の session で使わない | `approval-notify.ts`、`daemon.ts` | 起こし直した stream の session（ready の origin = startup / resume）に、ack の無い承認の知らせが発言で 1 回入る | unit | B15 |
| B19 | 【U0 で足した】U3 の結果が「center が起こす要る」の時だけ: messenger の未読を center が知り（`link` の broker の表か、cap の peer の未読の数）、待機中の stream の session に「未読がある。check_messages で読む」の発言を送る | `conversation/unread-kick.ts`（新）、`server-link.ts` | 待機中の session に pull の message が届くと turn が始まる | unit | U3・B15 |
| B14 | 添付（画像は base64） | `attachments.ts`、supervisor | 画像の id 付きの発言が image の content で書かれる | unit | B11 |
| B15 | 【U0 で直した】stream → 今の `AgentEvent` の橋: normalize の出力から `ready`（origin は supervisor が startup / resume を知っている）・`conversation`・`turn-started`（user）・`turn-ended`（lastMessage = 最後の text の block）・`awaiting-user` / `awaiting-cleared`（can_use_tool と確定）・`background`（task）・`usage`（get_context_usage）を作り、`daemon.ts` の `agentEvents.publish` に流す。作業状態・最終メッセージの窓・外部記憶・承認の知らせ直し・リセッション・未読の引き渡し（`wireReadyHandoff`）・会話の id の記録は、今の購読者のまま動く | `conversation/agent-events.ts`（新）、supervisor | 偽の claude の 1 turn で、今の購読者（activity・publishLastMessage・resession.onEvents）が hooks 無しで動く | unit | B4・B9 |
| B16 | 【U0 で直した】hooks の二重を止める: 外部記憶の為に `--settings` の hooks を残すと `http.ts` の `onHook` → `eventsFromHook` からも同じ turn-ended 等が出る。stream の session では `onHook` の event を `agentEvents` に流さない（外部記憶へだけ渡す）か、hooks を付けない。承認の台帳の通知に「許可待ち」（AskBroker）を足す | `daemon.ts`（`onHook`）、`approval-notify.ts` | stream の session で sessionMessage が 1 turn に 1 回だけ出る。許可待ちで通知 | unit | B15・B7 |
| B17 | login 切れ → notice → 短命の pty の login → 起こし直し | supervisor、named-agents の login の部品 | 偽の claude の authentication_failed で notice、login の完了で起こし直す | unit | B9 + named-agents |

### 段 C: protocol / GraphQL（B6・B7 の後、並列）

| # | 内容 | 触る file | 完了の条件 | test | 前提 |
|---|---|---|---|---|---|
| C1 | schema と resolver: `conversationPage`（S4）・`conversation(after: Int!)`・`sendMessage`・`interrupt` | `graphql/schema-*.ts`、`resolvers/*` | 偽の claude の session に GraphQL で発言し、subscription に event が流れる。`conversationPage` の `limit` が 200 に丸まる | 結合 | B11 |
| C4 | 【S4 で足し、S5 で軽くした】結合: 1 万件の event を流した session で `conversationPage`（before 無し）→ `conversation(after: headSeq, epoch)` → `conversationPage(before)` を繰り返す。center を作り直した（再起動を模す）後に古い `epoch` と cursor で購読する | `graphql/*`、`conversation/*` の結合 test | buffer が上限の中。最初の問い合わせが最新の N 件だけ。頁の間と購読の始めで event が重ならず抜けない。巻き戻すと `truncatedBefore = true`（「ここより前は残っていない」）に当たる。再起動の後は空から始まり、古い `epoch` の購読に `resync` が来る | 結合 | C1・B20 |
| C2 | `answerAsk`・`setPermissionMode`・`setSessionModel` を set_model に | 同上 | 2 client の同時の返事で 1 つ ok・1 つ already_resolved | 結合 | C1・B7 |
| C3 | 互換: 古い client への 1 行・`protocolFeatures`・`Session.view`・`commands`（【U0 で足した】入力の口は GraphQL の `terminalInput`（`graphql/resolvers/mutation.ts:156`）の他に REST の `POST /sessions/<n>/input`（`http.ts:499`。desktop の Rust の添付が使う）が在る。stream の session では両方とも 409 / false にする。`attachToSession` の `requireTerminal`（`mutation.ts:57`、`core.has`）を session の有無の確かめに替える） | 同上、`core.ts`、`http.ts` | 古い client の購読で案内の 1 行、`terminalInput` と REST の input が断る。stream の session に添付できる | 結合 | C1 |

### 段 U: ui（C1 の型が決まれば並列。偽の event 列で作れる）

| # | 内容 | 触る file | 完了の条件 | test | 前提 |
|---|---|---|---|---|---|
| UI1 | 【S4 で直した】store と api: session ごとの取った範囲（`oldestSeq`〜`headSeq`）・頁を上に足す・partial の合成・つなぎ直し（after = 手元の headSeq）・`resync` で取り直し・memory の上限（【S5】合計 3000 件 / 4 MiB、表示していない古い session から捨てる）・別の session から戻った時は覚えている分 + 差分・`epoch` が違えば手元を捨てる | `ui/src/conversation/useConversationStore.ts`、`api/conversation.ts` | 切れて after で続きから受けて重ならない。戻った時に頁の問い合わせが出ない。上限で捨てた session・`epoch` の違う session は latest から取り直す | unit | B1（型） |
| UI2 | 発言・応答（Markdown・streaming）・仮想 scroll・下寄せ・一番下に居る時だけ付いて行く・「新しい発言 n 件」 | `ConversationView.vue`、`MessageUser.vue`、`MessageAssistant.vue` | 偽の 2000 event を描いて scroll が滑らか（storybook か test の page）。上を読んでいる時に live が来ても位置が動かない | component | UI1 |
| UI10 | 【S4 で足した】上の端での取り足し: 端から 1 画面の所で `before` の頁を取る（重ねて取らない）、足した後に位置を保つ（仮想 scroll の index と offset）、最初の表示で高さ × 1.5 に足りなければ最大 5 頁取り足す、`hasOlder = false` で「会話の始まり」/「ここより前は残っていない」。長い出力の省略の印 | `ConversationView.vue`、`useConversationStore.ts` | 1 万件の偽の session を開くと最初の問い合わせは最新の 40 件だけ。上へ scroll すると古い分が足され、見ていた行の画面上の位置が 1 px も動かない（test で測る）。端まで行くと印が出る | component | UI2 |
| UI3 | 道具・subagent の折りたたみ | `ToolCall.vue`、`SubagentGroup.vue` | 開閉で高さが合う | component | UI2 |
| UI4 | 問い 3 種（許可・選択肢・plan）と確定の表示 | `AskPermission.vue`、`AskQuestion.vue`、`AskPlan.vue` | 返事の mutation が送られ、確定で「誰が・何を」 | component | UI1 |
| UI5 | 入力欄・添付・`/` の補完・割り込み・状態の帯 | `Composer.vue`、`StatusBar.vue` | locked で送れない、待ち n 件の表示 | component | UI1 |
| UI6 | desktop の session の画面を差し替え（設定 on の時） | desktop の session の page、`TerminalView` の使い所 | 設定 on の session が会話の表示で開く | e2e（偽の center） | UI2〜UI5・UI10・C1 |
| UI7 | web の PC の幅・スマホの差し替え、`holdSize` を外す | web の `PhoneSessionPage.vue` 等 | スマホの幅で崩れず、keyboard で入力欄が隠れない | web の test | UI6 |
| UI8 | 古い center への案内（`protocolFeatures` 無し） | ui の session の page | 案内が出る | unit | C3 |
| UI9 | 【U0 で足した】desktop の Rust の添付: `packages/desktop/src-tauri/src/attachment.rs:166` は保存した path を ` <path> ` の文にして `POST /sessions/<s>/input`（pty の打鍵、Enter 無し）に送る。stream の session では保存の id を返し、入力欄（`Composer.vue`）の添付に載せて `sendMessage` で送る形に替える。`terminal.rs` の `post`・`session_url` は添付の為だけに残っているので、その口を合わせて直す（`center_url` は `center_mcp.rs:171` も使うので残す） | `attachment.rs`、`terminal.rs`、`lib.rs`、`ui/api/attachment.ts` | desktop から drop した file が次の発言の添付になり、pty に文が入らない | Rust の unit + e2e（偽の center） | C3・UI5 |

### 段 D: 切り替え（順）

| # | 内容 | 完了の条件 | 前提 |
|---|---|---|---|
| D1 | 【済み 567cf0cb。0.1.101 で公開】既定を `conversationView: true` に（false で今までの端末の表示に戻る）。release note | 新しい session が全て会話の表示 | 全部 + 利用者の実機の確認 |
| D2 | 【済み 0.1.102 の E2・E3a。会話の道の起動は statusLine を渡さない（launch.ts で除く）】claude の pty の道を消す（screen・setup-screens・remote-control の claude の分・statusLine・TerminalView の claude の使い所、`agents/claude/first-input.ts`・`adapter.ts` の `sendText`、`resession.ts` の `pasteInput`）。codex を残す場合（決め 1 b）は pty-wrapper を残す | build と test が通る。claude の session で pty が起きない | 0.1.101（D1）が動くのを確かめた後の 0.1.102 |
| D3 | 【済み 0.1.102 の E4 e054b607】【U0 で足した】codex も pty を離れた時だけ（決め 1 a、または codex の移行の後）: pty-wrapper の同梱を外す。`desktop/src-tauri/tauri.conf.json:20-22`・`center-app/src-tauri/tauri.conf.json:18-21` の `externalBin`、`desktop/scripts/build-sidecar.ts:58-65`、`center-app/scripts/update-center.sh:705`（app の差し替えで `bantou-pty-wrapper` を回す。`externalBin` と**同じ commit で**直さないと更新が壊れる）、`center-app/test/update-center-world.mjs:28`、README | 更新の test（update-center-world）が通る。古い版からの center-app の更新が通る | D2 + codex の移行 |

## 並列と順

- 順の鎖: B1 → B2 → B3 → B9 → B11 → C1 → UI6 → UI7 → D1 → D2（最短で 10 単位分の時間。S4・S5 で変わらない: B5 → B20 → B6 は B2・B3 と並行で進み、B9 の前に終わる）。
- 並列の組: {U0, U1, U2, U3} / {B4, B5, B8}（B1 の後）/ B20（B5 の後）/ {B7, B10}（B3 の後）/ B15（B4・B9 の後）/ {B12, B13, B14}（B11・B15 の後）/ {B16, B18, B19}（B15 の後）/ {C2, C3, C4} / {UI1〜UI5}（B1 の後、C と並行）/ UI10（UI2 の後、UI6 の前）/ {UI8, UI9}。UI6 の前提に UI10 を足す。
- 単位の数: A 4 + B 20 + C 4 + UI 10 + D 3 = **41 単位**（U0 で U3・B18・B19・UI9・D3 を足した。S4 で B20・C4・UI10 を足した。B19 は U3 の結果しだいで要らない。D3 は codex の移行の後）。S5 で数は変わらない（B20 を差し替え）。worker 1 人で約 41 × 17 分 ≈ 11.6 時間。3 人の並列で約 4.8 時間（鎖が律速）。S5 で B5・B20・C4 は file の入出力・索引・壊れた行の扱いが無くなり軽くなる（各 数分の減りの見込み。見積りの数字は据え置く）。
- review の入れ所: (1) B3・B4 の後（control と event の型。版の上げに効く所）、(2) B9・B7 の後（1 session = 1 process と最初の 1 つで確定）、(3) C3 の後（互換）、(4) UI7 の後（3 つの幅）、(5) D2 の前（消す範囲）。

## S4 の変化（2026-12-13、利用者の指示: 表示し直す時は最新から逆向きに取る）

（S5 で file の保存・索引・再起動の後の巻き戻しは取り消した。下の B5・B20・C4 の記述は履歴として残す。今の形は「S5 の変化」と上の表）

- 直した: **B5**（file の形を seg・`meta.json` の `truncatedFrom` に。`transcript.ts` の注記と `external-memory.md` の注記を同じ commit で直す）、**B6**（`subscribe(after)` で頭から再生 → `page(latest / before)` + after より後の live だけ。`gap` を `resync` に）、**C1**（`conversationPage` を足し、`conversation` の `after` を必須に）、**UI1**（取った範囲・memory の上限・戻った時の差分）、**UI2**（下寄せ・付いて行く条件）。
- 足した: **B20**（逆向きの索引と `latest` / `before`）、**C4**（1 万件の結合・再起動の後の巻き戻し）、**UI10**（上の端での取り足しと位置の保持）。
- 順: B6 の前提が B5 から B20 に、UI6 の前提に UI10 が加わった。鎖の長さは変わらない。38 → 41 単位。
- 完了の条件（全体）: 1 万件の event の session を開いた時、最初の問い合わせが最新の N 件だけで、頭からの再生が無い（B6・C4・UI10）。scroll で古い分が取り足され、位置が動かない（UI10）。center の再起動の後も巻き戻せる（B20・C4）。

## S5 の変化（2026-12-13、利用者の決定: 会話の履歴は memory の中だけの buffer）

- 消した: file の保存（`conversation/` の dir・seg・`meta.json`・0600）、逆向きの索引（旧 B20）、center の再起動の後の巻き戻しと seq の続き（旧 B5・C4 の一部）、大きい結果の全体を取る `conversationEvent`。
- 直した: **B5**（memory の配列・上限 2 MiB / 2000 件・捨てた境・16 KiB の先頭だけ）、**B20**（`epoch`・全体の上限 64 MiB・眠っている session・resume で残す）、**B6**（`epoch` で `resync`）、**C4**（再起動の後は空から + `resync`）、**UI1**（合計 3000 件 / 4 MiB、`epoch`）、**UI10**（省略の印）。
- 外部記憶への渡しは今のまま hooks（B16）。buffer から渡す単位は作らない。
- 単位の数は 41 のまま。見込みの時間は据え置き（B5・B20・C4 が軽くなる分だけ早まり得る）。
- 完了の条件（全体、S4 の物を置き換え）: 1 万件の event を流した後、buffer が上限の中に収まる（B5・C4）。表示し直しの最初の問い合わせは最新の N 件だけで、頭からの再生が無い（B6・C4・UI10）。scroll で古い分が取り足され位置が動かず、巻き戻すと「ここより前は残っていない」に当たる（UI10・C4）。center の再起動の後は buffer が空から始まり、client は `epoch` の違いで `resync` して取り直す（B20・C4・UI1）。disk に会話の本文の file が出来ない（B5）。

## U0 の結果（2026-12-13、`develop` b9f26c6 を読んだ）

要点: **remote の cap の仕組み（remote_send / remote_wait / remote_list / worker_reply / remote_stop）は center の session の端末に依っていない**。worker の結果・質問は center を通らず、server → messenger（pull）→ cap の session の messenger の MCP に届く。端末に依るのは、center が session に文を「入れる」所（貼り付け 3 か所 + 起動の指示の引数 1 か所）と、session の状態を画面と hooks から作る所。状態は今も `AgentEvent`（`agents/types.ts:118-`）という正規化の層を通って配られているので、stream から同じ `AgentEvent` を作れば購読者の大半はそのまま動く（B15）。server の側の worker は今すでに headless（pty でない）で、範囲の外。

数: 端末に依る所 = 貼り付け 3（`resession.ts` `pasteInput`、`first-input.ts` `submitFirstInput`、`http.ts` / GraphQL の利用者の入力。desktop の Rust の添付はこの REST を使う）、区切りの出力への積み込み 2（`core.push` の RESESSION / WAKE の区切り）、起動の指示の引数と transcript 待ち 1、画面の読み取り由来の状態 3（`ready`・`startupStall`・`screen-block`）、書きかけの追跡 1（codex だけ）。置き換えが難しい物: (1) messenger の未読に待機中の claude が気づく仕組みが repo の外（`@unagents/messenger`）に在り、stream の process で同じに動くか分からない（U3）。(2) hooks を外部記憶の為に残すと、stream 由来と hooks 由来の `AgentEvent` が二重になる（B16）。

### 1. remote の cap と server の側の worker

| 依っている所 | file と行 | 端末への依り | 新しい作り | 単位 |
|---|---|---|---|---|
| MCP の道具 `remote_list`・`worker_reply`・`remote_wait`・`remote_send`・`remote_stop` | `center/src/tools.ts:272・287（handler :31）・298・380・410` | 無し（MCP の戻り値だけ） | 変わらない | — |
| worker の起動 | `center/src/remotes.ts:455-484` `send` → `link.launch`（`server-link.ts`） | 無し | 変わらない | — |
| worker の動き（running / 止まっている） | `center/src/worker-ws.ts:12`（`SILENT_MS` 60 s）・`:39` `createWorkerTracker`・`:158` `tracker.note`。server の tracker が出力の在る間 5 秒ごとに 1 行。`remotes.ts:258` `stateOf`、`:576-585` `wait` | 無し（ws の最後の書き込みの時刻） | 変わらない | — |
| worker の結果・質問を master-cap へ | server `server/server/utils/bantou/worker.ts:234` `sendToCap` → messenger の pull で peer `<session>-cap` へ。その peer は center が cap の `--mcp-config` に付ける messenger の stdio MCP（`center/src/agents/claude/mcp.ts:47-56`）。claude が `check_messages` で読む（`server-link.ts:148` の注記） | center の端末には依らない。ただし待機中の claude が未読に気づく仕組みは `@unagents/messenger`（repo の外）の中【未確認】 | 道は変わらない。待機中の stream の process が自分で turn を始めない時は、center が「未読がある」の発言を送る | U3・B19 |
| center からの知らせ（server の範囲の変更・スリープ中の転送・承認の動き） | `link.notifyPeer`（`server-link.ts:663`）。呼び元 `daemon.ts:251・275・393` | 無し（messenger の pull） | 変わらない（上と同じ U3 の確かめが要る） | U3・B19 |
| 未返答の質問の数 | `remotes.ts:272` `summarize`（`waitingReply` は 0 固定。center は質問を受けない） | 無し | 変わらない | — |
| server の側の worker の起動 | `server/server/utils/bantou/claude.ts:100-129` `buildClaudeArgs`（`-p --output-format stream-json --verbose … -- <prompt>`）、`:265` `spawn`（`stdio: ["ignore","pipe","pipe"]`、`detached`）。返事は `--resume` で起こし直す（`worker.ts:268`） | 無し。pty でない headless の 1 回実行 | **範囲の外**（今回は触らない。stdin の `--input-format stream-json` も使っていない） | — |
| `packages/protocol` | `protocol/src/terminal-auto-reply.ts` は pty の入力の停止と ui が使う。remote の流れは使わない | remote は無し | 端末の自動応答の部品は D2 で claude の使い所を外す | D2 |
| plugin | develop に `packages/plugin` は無い。参照の plugin は `center/src/agents/claude/reference-plugins.ts` が取ってきて `--plugin-dir` で渡す | 無し | 変わらない（`--plugin-dir` は stream でも効く: 設計 1 の 12） | — |

### 2. 統括・身代わり・未読・app 再起動・リセッション・スリープ

| 依っている所 | file と行 | 端末への依り | 新しい作り | 単位 |
|---|---|---|---|---|
| 統括の session | `center/src/coordinator.ts:48` `buildSessionBrief`・`:100-`、`coordinator-mcp.ts`（center の `/mcp` の `session_list` 等を呼ぶ） | 無し（`session_list` の `activity` を読むだけ） | 変わらない（`activity` は B15 の橋で今の値が出る） | B15 |
| messenger の身代わり（stand-in） | `stand-in.ts`・`stand-in-bridge.ts`・`notice-delivery.ts`・`notice-store.ts`。対象は `capabilities.messenger === "stand-in"` の部品だけ（codex）。claude は `"in-session"`（`agents/claude/adapter.ts:26`） | codex では端末の道（`remote-control.ts:1404-1455` `enqueueNotice` → `core.input` `:1450`）と書きかけの追跡（`core.userInputCount` 等 `:771・885・1365・1439`、`sessions.ts:296-301`） | claude には関係しない。codex を pty に残す間（決め 1 b）はそのまま | — |
| 未読の引き取り・渡し | `unread-handoff.ts:35` `createUnreadHandoff`、`:82` `wireReadyHandoff`（`ready` を待って渡す）、`sleep-gate.ts:383` `kick` | 渡しは messenger（端末に依らない）。契機の `ready` は今 画面の読み取り由来（`agents/claude/screen.ts:237・283`） | `ready` を stream の initialize / `system/init` から出す | B15 |
| app 再起動の最初の入力 | `restart-check.ts:42-50` `prepare` → `startup-input.ts` → 引数 `-- <prompt>`（`agents/claude/launch.ts:159`）。届いた事は transcript（`remote-control.ts:560` `promptDeliveredNow`）、それまで input-lock | 貼り付けではなく引数。ただし長さの上限（`canPassPromptAsArg`）・transcript 待ち・確認の画面（`startupStall`）に依る | initialize の後の `user` の 1 行。届いた事は turn の始まり | B12 |
| リセッションの引継ぎの渡し | `resession.ts:357-` `buildStartup` → 起動の指示（引数）。区切りは `core.push(RESESSION_DIVIDER)`（`:333`） | 引数 + 出力の Queue への ANSI の文 | 最初の発言 + `divider` の event | B12・B13 |
| スリープの依頼（引継ぎを書かせる） | `resession.ts:446` → `pasteInput` `:398-403`（`\x1b[200~…\x1b[201~` → 400 ms → `\r`、`core.input`）。`startupStalled` の確かめ `:399` | **bracketed paste と Enter** | 発言を 1 つ送る | B13 |
| スリープからの起こし | `resession.ts` の wake の `buildStartup`（引数）、区切り `core.push(WAKE_DIVIDER)`（`:555`）、`sleep-gate.ts` の `onReady` | 引数 + 出力の Queue + 画面由来の `ready` | 最初の発言 + `divider` + stream 由来の `ready` | B12・B13・B15 |

### 3. 承認・最終メッセージの窓・Changes の view・作業状態・context・入力の排他

| 機能 | 今の元と口 | core / remote-control / screen への依り | 作り替えで | 単位 |
|---|---|---|---|---|
| 承認（approval-via-center）の台帳 | `approvals.ts`（`approvals.jsonl`、道具 `approval_*`） | 無し | **残る** | — |
| 承認の知らせ | `approval-notify.ts:56-65` `send` → `link.notifyPeer`（messenger の pull、`daemon.ts:393`） | 無し | **残る**（U3 の確かめは要る） | U3 |
| 承認の知らせ直し | `approval-notify.ts:86-105` `onEvents`: `ready`（origin startup / resume）で `submitFirstInput`（`agents/claude/first-input.ts:6-10`、bracketed paste + Enter）。起動の指示が在る時は `suffixFor` で指示に足す（`resession.ts:360`、`daemon.ts:192`）。`blocked` は `startupStalled`（画面） | **壊れる**（`core.input`、画面由来の `ready` と `startupStalled`） | 発言で送る。`ready` の origin は supervisor が知っている | B18 |
| 最終メッセージの窓（MessageDrawer の元） | `session-activity.ts:9-12` `publishLastMessage` ← `agentEvents` の `turn-ended.lastMessage` ← hooks の `Stop` の `last_assistant_message`（`agents/claude/hook-events.ts:61-67`）。購読は `daemon.ts:356`、配るのは `events.ts:11-` `SessionMessage` → GraphQL `sessionMessage`（`graphql/resolvers/subscription.ts:131`）と SSE | core・screen には依らない（hooks 由来） | 口（`publishMessage`・`sessionMessage`）は**残る**。元を stream の `turn-ended` に替える。hooks を残すなら二重を止める | B15・B16 |
| Changes の view（`sessionChanges`） | `session-changes.ts:52-91` `listSessionChangesWithStatus`: **git ではなく OpenSpec の MCP**（`openspecUrl`）の `list`（`store = session 名`、`artifact: requirement`）を呼ぶ。`daemon.ts:482`（`coalesceBySession`）→ `graphql/resolvers/query.ts:39` | 無し（session 名と OpenSpec の MCP だけ） | **変わらない** | — |
| 作業状態と進み | `daemon.ts:346-351` `activityTracker.applyEvents` ← `agentEvents`。元は hooks（`http.ts` の `onHook` → `eventsFromHook`、`daemon.ts:466-473`）と画面（`remote-control.ts:871` `onAgentEvents(…, "screen")`、`:976-1057`） | 画面の分が壊れる。hooks の分は残せる | 元を stream に替える（B15）。口（`SessionActivity`・`events` の `activity`）は残る | B15・B16 |
| context の使用量 | `usage-wiring.ts`（`wireContextUsage`、`daemon.ts:176`）← `usage` の `AgentEvent` ← statusLine（`daemon.ts:462-465` `onStatusLine`）と transcript の末尾（`agents/claude/context-usage.ts:87-141`） | core には依らない。statusLine は `-p` で呼ばれない（設計 1 の 10） | 口は残る。元を `get_context_usage` の `usage` event に | B10 |
| 入力の排他（input-lock） | `input-lock.ts`。効かせる所は `core.ts:344-359` `userInput`（locked なら自動応答の部分だけ通す）。解く所は `remote-control.ts:517・528・555・590・611・784・931`（login・指示の到達・error・信頼の画面） | **壊れる**（core の打鍵の口と、画面・transcript の契機） | 発言の mutation の受付で効かせ、解く契機は最初の turn の始まり | B12 |
| 書きかけの追跡 | `core.ts:112-140` `applyDraftInput`、`:421-` `SubmitTracker`、`remote-control.ts:237・771・885・1365・1439` | core の打鍵 | claude では消える（発言の単位になる）。読む側は codex の `agents/codex/notice.ts:94` と `sessions.ts:296-301`（codex の会話の id 待ち）だけ | D2 |
| 利用者の入力の口 | GraphQL `terminalInput`（`graphql/resolvers/mutation.ts:156`）、REST `POST /sessions/<n>/input`（`http.ts:499`）、`attachToSession` の `requireTerminal`（`mutation.ts:57`、`core.has`） | core | stream の session では断り、`sendMessage` と添付の id にする | C3・UI9 |
| login のコードの入力 | `agents/claude/login.ts:63` `core.input` | core | 短命の pty（named-agents）へ | B17 |

### 4. desktop（Tauri の Rust）と bantou-center.app

| 物 | file と行 | 影響 | 単位 |
|---|---|---|---|
| 添付の path を pty に打つ | `desktop/src-tauri/src/attachment.rs:3-4・21・67`（` <path> ` を Enter 無し）、`:166` `post(app, session, "input", {data})` → center の REST の input | **直す**（pty に文が入らなくなる） | UI9 |
| 添付の為の REST の部品 | `desktop/src-tauri/src/terminal.rs:1-6`（添付の為だけに残る）、`:27` `session_url`、`:61` `post`、`:32` `center_url`（`center_mcp.rs:171` も使う） | 直す（`center_url` は残す） | UI9 |
| command の登録 | `desktop/src-tauri/src/lib.rs:11・70・84-85`（`mod terminal`、`Terminals`、`session_attach_paths` / `session_attach_pick`） | terminal.rs を縮めれば合わせて直す | UI9 |
| center の起動・claude の path | `desktop/src-tauri/src/center.rs:27・239`（sidecar の起動）、`:102-104・167-170・220-221・265`（設定 `remoteControl.claude` の path） | 影響無し（設定の key を変えなければ） | — |
| GraphQL の中継 | `desktop/src-tauri/src/center_graphql.rs`（汎用の fetch / SSE の中継） | 影響無し（`conversation` の subscription もそのまま通る） | — |
| pty-wrapper の同梱 | `desktop/src-tauri/tauri.conf.json:20-22` `externalBin`、`desktop/scripts/build-sidecar.ts:58-65`、`desktop/scripts/bundle-center-app.sh:6`（注記）、`launch.rs:6`（注記） | codex も pty を離れた時に消す | D3 |
| bantou-center.app | `center-app/src-tauri/tauri.conf.json:18-21` `externalBin`（pty-wrapper）、`center-app/scripts/update-center.sh:705`（差し替えで pty-wrapper を回す）、`center-app/test/update-center-world.mjs:28`、`README.md:60` | 同上。`externalBin` と `update-center.sh` は同じ commit で | D3 |
| claude の親の印を消す env | `center-app/src-tauri/src/center.rs:126-152`（`CLAUDE_PARENT_SESSION_ENV`、`packages/center/src/claude-parent-env.ts` の写し）、`:262・366`、`update_run.rs:65` | 影響無し（`claude -p` でも要る） | — |
| statusLine・hooks | Rust の側には無い | 影響無し | — |
| 画面の側（`packages/desktop/src` には端末の部品は無い。全部 `packages/ui`） | `ui/components/TerminalView.vue`・`MainBoard.vue`、`ui/composables/useTerminalStore.ts`、`ui/api/terminal.ts`・`terminal-events.ts`・`graphql-docs.ts`・`attachment.ts`、`ui/types/index.ts` | 差し替え | UI6・UI9・D2 |

### 5. 計画に足した・直した単位

- 足した: **U3**（messenger の未読が stream の process に届くか、実機）、**B18**（承認の知らせ直しを発言に）、**B19**（U3 しだい: 未読を center が発言で起こす）、**UI9**（desktop の Rust の添付）、**D3**（pty-wrapper の同梱を外す。codex の移行の後）。
- 直した: **B15**（作業状態を作り直すのでなく、stream → 今の `AgentEvent` の橋にする。前提を B6・B7 から B4・B9 に）、**B16**（hooks との二重を止める + 許可待ちの通知）、**B10**（`usage` の `AgentEvent` に流す）、**B12**（起動の指示は貼り付けでなく引数。引数の上限と transcript 待ちを外す。`restart-check.ts` を含める）、**B13**（`pasteInput` と区切りの `core.push` を名指し）、**C3**（REST の input と `attachToSession` の `requireTerminal`）、**D2**（`first-input.ts`・`sendText`・`pasteInput` を消す物に足す）。
- 順の誤り: 元の B15 は B6・B7（hub・ask-broker）の後にしていたが、作業状態・最終メッセージの窓・リセッション・承認の知らせ直し・未読の渡しは全部 `AgentEvent` の購読者なので、橋（B15）は normalize（B4）と supervisor（B9）が在れば作れる。B12・B13・B18 の test も B15 の `ready` / `turn-ended` に依るので、B15 を {B12, B13, B14} の前に置くのがよい。

### 読み切れなかった所

- `@unagents/messenger`（repo の外）が、待機中の claude に未読をどう気づかせているか（TUI の claude で動いている仕組みが stream の process でも動くか）→ U3。
- `remote-control.ts`（1479 行）は、claude の分の消す範囲（D2）を決める程には読んでいない。今回読んだのは入力の停止・起動の指示・`onAgentEvents`・`noticeProbe`・`enqueueNotice` の所。

## 進み（2026-12-14、`origin/feat/conversation-view` の log から）

### 足した単位
| # | 内容 | 状態 |
|---|---|---|
| B11b | stream の起動の引数と env を TUI と同じに（conversationLaunch） | 済み（764a04ef） |
| B21 | 起動前の関門（作業フォルダの信頼・`--add-dir`・会話の持ち主。設計 1.1 の 2） | 済み（10838e74、結線 493e5611） |
| B22 | center が始めていない turn（peer）を user_message（from peer）と作業中で出す（設計 1.1 の 10） | 済み（986f1970） |
| X1 | codex の app-server の driver（JSON-RPC） | 済み（82e2d922） |
| X2 | codex の normalize と許可の写し | 済み（6838e7af、1f8fc6db） |
| X3 | codex の supervisor（permission mode の写しの直し 0a7bc2f4） | 済み（e8b6f3c7） |
| X4 | sessions で codex の会話の session を振り分ける | 済み（20079135、test d37a5d7c。`--add-dir` → app-server の `writableRoots` 70b0fbd9） |

### 済んだ単位
- U0〜U3: 調べ（文書。U1 = 374d5b6f を merge。U2・U3 の答えは設計 1.1 の 2・10）
- B1 2619b450 / B2 20210d34 / B3 b858a91a・81370e16 / B4 f867f984 / B5 5789988b / B6 d36ffd28 / B7 aebcb097 / B8 1f1af92c / B9 a9e77da6 / B11 488abf40 / B11b 764a04ef / B15 141178df・15e0610b / B20 9ebdddb7 / B21 10838e74 / B22 986f1970（直し 93d70556）
- C1 1f8b760b / C2 3bb34993（結線 493e5611）
- UI1 64f12468 / UI2 41a84087 / UI3 f02b35f0（直し 52b15e7d）/ UI4 6dccc6f5 / UI5 4460f76a / UI10 49224d0e
- X1 82e2d922 / X2 6838e7af・1f8fc6db / X3 e8b6f3c7

### review
- R33: 中断の判定・壊れた control_request・停止の timer 等を直した（bed7f33c）。lock の競り・生きた center の lock・process group を直した（24cdadc6）。
- R34: H1・M2（会話の session の全部の操作を stream の道に通す）を直した（25d6426e）。起動に失敗した session の test を足した（de11a073）。

### その後に済んだ単位（2026-12-14、`8b256023..origin/feat/conversation-view` の log から）
- B10 0bc3a68d（result の後に get_context_usage を聞き usage の AgentEvent に流す）
- B12 860c38a4・test 8b8e5e23（起動の指示を最初の発言に、最初の turn まで lock）。lock の結線 7c234b95（sendMessage を最初の turn の前は locked で断る）
- B13 f5154d81（リセッション・スリープ・起こし。依頼は center の発言、区切りは hub の divider 1 つ、起こしの失敗は眠りに戻す）
- B14 6f1b6efc（sendMessage の attachmentIds。画像は base64 の image の block、他は path の文）
- B16 fa8a2f89（hooks・statusLine・transcript の二重を止める）。許可待ちの messenger の知らせ（onAwaiting）は e6d77cde で外した（設計 8 節の 2 の決定）
- B18 8860da84（承認の知らせ直しを supervisor の発言で入れる）
- C3 5bdbce6c（protocolFeatures・Session.view・会話の session の端末の口を断る・添付・古い client への案内）
- C4 d4f2ba2e（1 万件の結合 test）
- X4 20079135・test d37a5d7c。codex の `--add-dir` → app-server の sandbox の `writableRoots` 70b0fbd9
- UI6 4f1eaa51・test f761eb57（偽の center に会話の session の口と e2e）
- UI7 1b231678。付いて行く状態の直し 27206bec（利用者の操作で外す・overflow-anchor を外す）・27ef3b04（描き直しの後に本当の一番下へ置き直す・web の e2e の keyboard）
- UI8 034e44c5（古い center への案内・desktop の e2e に窓の大きさの変化）
- UI9 cf932599（desktop の Rust の添付は id を返す）・fe20a91f（Composer の添付の釦）・3d144b1a（drop を入力欄の添付へ）・e2e 7e046bf7

### その後の review と直し
- R34: M1・L1・L2・L4（会話の buffer を改名に付いて行かせ、消す時に hub も捨てる。token の revoke・preflight の resume・web の setPermissionMode）fab6a11e。H1・M2 は上の 25d6426e・de11a073。
- R35: M1 1f70a63f（外部記憶へは橋の event だけ。1 turn に 2 件ずつ入らない）/ M2 e62f8492（古い client の REST output は案内の後も stream を開いたまま）/ M3 17a22f5b（codex の最初の発言は turn/start の結果で確定）/ L1 ba0c1517（止めの後始末は新しい supervisor に触らない）/ L3 69ee42f3（引継ぎの無い wake が関門で拒まれたら眠りに戻す）/ L4 f320bf73（未知の codex の通知は method・type だけを notice に）/ L5 a32e26f4（requireSession が core に無い時に通すのは会話の session だけ）/ L6 98c54688（添付は普通の file だけ）/ L7 18cc290b（codex の networkAccess を config.toml に合わせる）。L2（codex の起動失敗で失敗の知らせが 2 つ出る）は直していない（low。最後の状態は正しい）。L8（claude が result の後に synthetic な user の行を出すと作業中のまま残り得る）は直していない（実機で確かめる項目 24 へ）。
- R36（8 件）: M1 77a2b4e6（close された open は購読を始めない）/ M2 c7da418d（行ごとの ResizeObserver）/ M3 ba52fb5c（スマホの入力欄 16px）/ M4 a7f33e5e（基準の行が消えたら一番近い seq の行へ）/ low5 db3d7c68（添付だけでも送れる）/ low6 f3041188・da3d737a（複数選択の答えを label の配列で送り、center が agent ごとに写す）/ low7 a0a677c4（答えを送った後は ask_resolved まで釦を押せない）/ low9 10a44d6a（許可の問いの題と description を折り返す）
- web の e2e の偽の center: CenterFeatures（centerVersion { protocolFeatures }）の応答と古い center を模す口 f0735c9f、PC の幅の案内の帯の e2e 1669ce9e

### 0.1.101 の公開（2026-12-15）
- 決定 B で公開した（c3c3e1f6 `bantou 0.1.101`、cask b82a9971）。D1（567cf0cb、既定 `conversationView: true`）を含む。
- 0.1.101 の実測: 本物の claude の会話の往復、端末の session の id の引き継ぎの実測（S1）が済んだ。

### 0.1.102 の単位（`feat/conv-0102`、済み。先頭 97f90b2a 以降も同じ branch で続く）
- E0（e7f94638 ほか。notice の直し）、E1（4675d8d1 印の無い端末の session を次に起こす時に会話の道へ引き継ぐ。5595e448 前の会話を transcript から取り込む。d53b062b・5a99ee24・6dfb8e3d・90d64b02 の直し）。
- E2（6dbd7214 session を常に会話の道で起こす・conversationView=false は読み捨てと警告。749048a3 端末の口を古い client への案内 1 行に。78dced69・c6520530 remote-control の launch は門だけ。E2-3 で端末の test を整理・消去）。
- E3a（0682eac2 画面から端末の表示を外す。4fc850dc 再login は会話の表示の conversation-auth）、E3b（1ff584e2・5eca299c Rust・center-client・web の端末の中継を外す）。
- E4（e054b607 pty-wrapper を外す。D3）。E5 = 本 docs の整理（この commit）。
- R38（46f0d61a 範囲）、R39（3613c2a4）、R40 と直し: turn の error を lastError に（51a0407b）、組み立て中の stop（fa30cd0c）、restore の途中の保存で後ろの session の設定が消える件（1aa25613）、reapStale（d72147f5）、update の起動失敗の戻し（1a8e9711）、setAgent・setModel(restart) の動いているかの判定（1b1e63f3）。

### 0.1.102・0.1.103 の公開（2026-12-15）
- 0.1.102 を公開した（D2・D3 = 端末の道と packages/pty-wrapper を消した。既存の session は会話の道へ移る）。
- 0.1.101 → 0.1.102 の更新が、0.1.101 の入れ替え役の必須 file の確かめで失敗した（bantou-center.app から bantou-pty-wrapper を外したため、必須 file が無いと弾かれた）。直しとして bantou-center.app に bantou-pty-wrapper の stub（実行すると警告を出して非 0 で終わる）を戻し、0.1.103 を hotfix として公開した。旧 tag の必須 file 一覧は `check-center-app-compat.sh` が各 tag の update-center.sh から機械的に取って確かめる。
- 残りの整理（端末の部品の残り、設計の文書の本文の書き直し等）は 0.1.104 に回した。

### 残りの単位と順
D1（567cf0cb）・D2（claude の pty の道を消す。E2）・D3（pty-wrapper を外す。E4）は済み。B19 は予備（U3 の実測で socket の道は自分で気づくので、実機で気づかない時だけ作る）。残り: sleep の会話の道への移行の仕上げ（f8ecd8e8 は途中。sleep の test 2 件が未達）、0.1.102 の実機の確かめと公開。決め 3（claude.ai・アプリからの remote control）は失う事を利用者が受け入れた。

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
10. 【S5 で直した】center を再起動した後、claude が会話の続きから話せる（resume）。画面は再起動の後の会話だけが出て、一番上に「ここより前は残っていない」が出る。開いていた画面は自分で取り直す（古い表示が混ざらない）。眠らせた session を（center を止めずに）開くと直近の会話が読める。
11. login 切れの知らせと、login の後に続けられる。
12. 外部記憶・messenger・bantou の MCP が今どおり使える。
13. 古い desktop / web で開いた時に「更新して」の案内が出る。
14. 長い会話（数百 turn）で scroll が重くない（スマホ）。
15. （決め 3 が (a) の時）claude.ai / アプリから操作できる。
16. codex の session が決め 1 のとおりに動く。
17. 【S4】長い会話の session を別の session から開き直すと最新の所がすぐ出る。上へ scroll すると古い分が足され、見ている位置が跳ばない。buffer の上限を越えた session では一番上に「ここより前は残っていない」が出る。長い道具の出力は「省略」と出る。
18. 【B21】信頼の関門: 未信頼の作業フォルダ・`--add-dir`・持ち主違いの会話で問い（`center:trust_folder` / `center:session_owner`）が出て、やめるで起きず、信頼するで起き次は問わない。
19. 【B22】peer の turn: 待機中の session に messenger の発言が届くと、claude が自分で turn を始め、画面に from peer の発言と作業中が出る。
20. 【X1〜X4】codex の session（app-server の login の要る所）: turn の event の並び・許可の往復（permission mode の写しどおりに問いが出るか）・login 切れの形。
21. AskUserQuestion の複数選択の答えの形が claude に正しく届く。
22. （決め 3 は「確かめずに失う事を受け入れる」と決まった。この項目は実機では確かめない）remote control の有効化と claude.ai / アプリからの操作。
23. 【R36 M3】iOS の Safari で入力欄に触れても拡大されない（スマホの入力欄の文字は 16px）。
24. claude が result の後に synthetic な user の行を出して作業中のまま残らないか（割り込みの後に 1 度確かめる）。
25. web からの添付は画像だけ（今までどおり）。
26. 【C3・UI8】古い desktop / web で会話の session を開くと「更新して」が 1 回だけ出る。新しい desktop / web で古い center につなぐと「center を更新して」が出る。
27. 【R35 M1】外部記憶に 1 turn が 1 件ずつ入る。

## 切り替えまでの段取り（利用者の決定、2026-12-15）

1. 公開の段取りは B: 実機の確かめ（上の項目）は飛ばす。0.1.101 から既定で会話の表示（`conversationView: true`）にする（D1。567cf0cb）。
2. 0.1.101 には設定で端末の表示に戻す道（`conversationView: false`）を残す。
3. D2（claude の pty の道を消す）・D3（pty-wrapper を外す）は 0.1.101 では出さない。0.1.101 が動くのを確かめた後の 0.1.102 で出す。
4. 決め 3（claude.ai・アプリからの remote control）は確かめずに失う事を受け入れる。

## 0.1.102 で消す範囲（R38、2026-12-14、`feat/conv-0102` 4cfd050a を読んだ）

D2・D3 の前の review。master-cap の決め（E1 引き継ぎ・conversationView=false は読み捨て＋警告 1 行・terminal 系の口は C3 の案内 1 行で残す・決め 3 は失う・外部記憶の橋と login spawn と claude-parent-env と hooks の --settings は残す）に従う。行数は `wc -l` の実測（file 全体）。**file:行 の細目は E2 以降の worker が着手時に grep で確定する**（この review は file 単位。下の「見ていない範囲」を参照）。

### 全体の見積り

| 単位 | 消す行 | 触る file | 備考 |
|---|---|---|---|
| E2 center | 約 2,000〜2,600 | 約 30 | src の端末の部品 + remote-control.ts の pty の道（約 600〜900 行） |
| E3a ui・web 画面 + e2e | 約 1,000〜1,300 | 約 25 | TerminalView.vue 575 ほか |
| E3b center-client・web server・desktop Rust | 約 700〜900 | 約 15 | terminal.ts 362、handlers.ts 176、terminal.rs 107 ほか |
| E4 pty-wrapper | 約 945（Cargo.lock 318 含む）+ 設定の数行 | 約 12 | package ごと削除 |
| E5 test・docs | test 約 4,000〜6,000 | 約 60 | 下の振り分け |

W141 の概算（3000〜4000 行・80〜100 file）は src だけなら合う。test を含めると超える。

### E2 center の pty の道を消す

**消す file（全体）**: `src/wrapper.ts`（73）のうち下記「残す」を除く部分 / `agents/claude/screen.ts`（319）/ `agents/claude/setup-screens.ts`（39）/ `agents/claude/first-input.ts`（10）/ `agents/claude/transcript.ts`（178。使うのは adapter.ts の prompt 監視だけ。`claudeConfigDir`・`projectDirName` は context-usage.ts 側に在り、消さない）/ `agents/codex/signals.ts`（390）/ `agents/codex/osc.ts`（107）/ `agents/codex/queue.ts`（55。import 元が無い）/ `startup-input.ts`（86）と `input-lock.ts`（94）は pty の入力の排他（利用者の draft）なので消す方向だが、`daemon.ts`・`graphql/resolvers/mutation.ts` が使っているため **E2 の最後に import を外して消す**（先に外さない）。

**変える file（要点）**
- `remote-control.ts`（1667）: 境は「**supervisor は残し、pty の道だけ消す**」。根拠: supervisor（Entry・状態・再起動・ready・stall）は `conversationLaunch`／`conversationRevoke`（176–178 行）と codex・claude の stream の起動が共有し、sessions.ts が全面で使う。消す: `wrapper`・`livePty`・`screenBlock`・`ReadyVia = "screen"`・`startupStall.cause = "screen"`（42–54, 254–307 行）、`add` の `wrapper` 引数、`encodeInput/encodeResize/encodeStop/parseWrapperLine`、`createSubmitTracker`、`draftBase`、`screen.poll`（1040–1049 行付近）、`onAgentEvents` の `from: "screen"` 枝、`wrapperStopHow`、`close-pty` の猶予（117 行）、`noticeProbe` の `enterPendingAt`、`hasNotice/beginNotice/pastNotice`（pty 用の知らせの入れ方。会話の道は `notice-delivery.ts` が stream へ入れる）。ここが一番大きく、**E2 の中で最後に切る**。
- `core.ts`（459）: 境は「**file ごと消す**」。pty 出力の queue（`push`・`chunks`・`CORE_QUEUE_MAX_BYTES`）、draft の推定（`applyDraftInput`・`SubmitTracker`）、区切りの push は端末だけの物。残す物は `http.ts` の案内に要る `CONVERSATION_VIEW_NOTICE`（C3 の 1 行）の定数だけで、`http.ts`／`conversation-compat.ts` に移す。importer: http.ts・daemon.ts・remote-control.ts・agents/types.ts・agents/claude/login.ts・graphql/context.ts・graphql/resolvers/subscription.ts。
- `http.ts`（807）: 境は「**route は残し、中身を案内の 1 行に**」。`CORE_PATH`（40）の `output|input|resize|attachments` を残す（決めどおり）。output は案内 1 行を流して閉じる（457 行の枝を全 session に）、input・resize は 409 + 案内、attachments は残す（会話の添付で使用）。`core` 引数・`isConversation` 判定・`chunk` の流し（492）・`INPUT_LOCKED_MESSAGE` を消す。
- `sessions.ts`（2181）: 856 行 `wrapper: true`、248 行コメント、`config.conversationView` の分岐（1391）を「常に会話」に。E1・E2 の引き継ぎ（E2 で無条件）をここで。`usage-wiring.ts`・`daemon.ts`・`resession.ts`（690。`pasteInput` を消す）も同様に pty の分を外す。
- `agents/claude/adapter.ts`（157）: `sendText`・screen・transcript の配線を消す。`agents/claude/launch.ts`（279）: wrapper 用の引数（`buildWrapperPrefix` 系）を消し、`buildClaudeStreamArgs` は残す。`agents/claude/login.ts`（127）: screen・core を使う分を消し、**agent-login.ts の spawn は残す**。`agents/claude/mcp.ts`・`mcp-session.ts`: wrapper.ts の `BANTOU_SERVER_KEY`・`MEMORY_SERVER_KEY` の定数 import を維持（残す。下）。`agents/claude/settings.ts`・`status-line.ts`（99）・`cli.ts`・`stand-in.ts`・`coordinator-mcp.ts`: statusLine の設定が **context 使用量の取得に使われていないか**を確かめてから消す（会話の道は stream の usage を使う。判断は E2 の worker が grep で。外すなら `agents/claude/context-usage.ts` の `parseStatusLine`・`StatusLineContext` だけ）。
- `agents/types.ts`（348）・`agents/registry.ts`: `createProjectScreen`・`first-input`・`plan.pty`・`sendText` を型から外す。`config.ts`（114・154 行）: `conversationView` は**消さない**。読み捨て、false なら起動の log に警告 1 行。`graphql/schema-types.ts`・`resolvers/subscription.ts`（195）: terminal 系は残し、中身を C3 の案内に。`notice-delivery.ts`（664）は pty の入れ方の分岐だけ（`livePty`・`enterPending`）を消す。

**残す file と理由**
- `wrapper.ts` の定数（`BANTOU_SERVER_KEY`・`MEMORY_SERVER_KEY`）と、`agents/claude/parent-env.ts`・`agent-login.ts`・`agents/claude/hook-config.ts`・`hook-events.ts`・`conversation/hook-routing.ts`: hooks の `--settings`・橋・login は決めで残す。wrapper.ts の残りを別 file（例 `server-keys.ts`）へ移して `wrapper.ts` を消す案を推奨。
- `agents/claude/context-usage.ts`（301）・`src/context-usage.ts`（94）: 会話の道が使う（`usage-wiring`・`daemon`・`sessions`）。`agents/claude/reap.ts`（157）: `conversation/process-guard.ts:20` が `isPidAlive`・`listProcesses` を使うので残す（`matchesRc`・`reapOrphans` の pty の分が未使用になれば後で削る。今回は触らない）。
- `agents/codex/rollout.ts`・`rollout-file.ts`・`resume.ts`: `agents/codex/past-notice.ts` と `codex/resume.ts` が使う。会話の道（`conversation/codex-launch.ts`・Codex の対話の plugin `agent-bridge/src/plugins/codex/`）が `resume.ts` を使うかを E2 で確認し、使わなければ rollout・past-notice も消す（推奨: 消す。決まっていない点 3）。`agents/codex/{notice,merge,mcp,toml,path,launch,wording,adapter}.ts`: launch・merge・mcp は codex の stream の起動が使う。`adapter.ts` の signals の配線だけ消す。
- `input-lock.ts`: 会話の道の入力の排他は `conversation/` 側に別に在る。pty 用だけなら消す。

**完了の条件**: `bun run build` と center の test が通る。claude・codex の session を起こしても pty・wrapper の process が出ない（`pgrep -f pty-wrapper` が空）。conversationView=false で起動しても落ちず、log に警告 1 行。印の無い既存 session が次の起床で会話の道になる。terminal 系の GraphQL・REST に古い client が繋いでも案内 1 行が返る。

### E3a ui・web の画面と e2e

**消す**: `ui/components/TerminalView.vue`（575）、`ui/composables/{terminalSendQueue(97),useTerminalStore(82),terminalBuffer(41),terminalKeys(28)}.ts`、`ui/api/{terminal(66),terminal-events(37)}.ts`。
**変える**: `ui/api/index.ts`・`sessions.ts`・`types/index.ts`（terminal の型）、`MainBoard.vue`・`SessionBar.vue`・`AppHeader.vue`・`useSessionBoard.ts`・`agentView.ts`（view が terminal の session には「center を更新して」の 1 行）、`web/app/components/PhoneSessionPage.vue`（225）・`PhoneSessionList.vue`（213）・`pages/s/[name].vue`・`web/app/utils/keyboard{Follow,Viewport}.ts`（端末のキーボード追従。会話の入力欄が使うなら残す。要確認）、`web/app/tauri/transport.ts`（terminal の分）。
**残す**: `conversation/Composer.vue`・`composables/conversationInput.ts`・`useConversationDrop.ts`・`ui/api/attachment.ts`（会話の添付）。
**完了**: `bun run build`・ui 単体・web の e2e が通る。画面に端末が出ない。

### E3b center-client・web の server・desktop の Rust

**消す**: `center-client/src/terminal.ts`（362。index.ts の export を外す）、`web/server/utils/terminal/handlers.ts`（176）。`web/server/api/sessions/[name]/{output.get,input.post,resize.post}.ts` は **route を残して案内 1 行を返す**（古い client 対策。決め 3 に準ずる）。`desktop/src-tauri/src/terminal.rs`（107）の `post`・`session_url`（UI9 の注: `center_url` は `center_mcp.rs:171` が使うので残す）。
**変える**: `desktop/src-tauri/src/attachment.rs:166`（pty への打鍵をやめ、保存 id を返す。UI9）、`lib.rs`（command の登録）、`center.rs`（1834）・`launch.rs`（506）・`center_graphql.rs`（910）の terminal の分（要確認）。`center-client/test/rust-parity.test.ts` は Rust との対応表なので同時に直す。
**完了**: `cargo test`・center-client の test・`bun run build`。

### E4 pty-wrapper を外す

**消す**: `packages/pty-wrapper/`（`main.rs` 343・`strip.rs` 159・`proto.rs` 92・`lib.rs`・`Cargo.toml`・`Cargo.lock` 318）。
**変える（同じ commit）**: `desktop/src-tauri/tauri.conf.json:20-22`・`center-app/src-tauri/tauri.conf.json:18-21` の `externalBin`、`desktop/scripts/build-sidecar.ts:58-65`、`desktop/scripts/bundle-center-app.sh`、`center-app/scripts/update-center.sh:705`、`center-app/test/update-center-world.mjs:28`、`README`（root・desktop・center）、`desktop/package.json`、root の workspace 設定、`desktop/scripts/release.sh`。`center/src/wrapper.ts` の `resolveWrapperPath` は E2 で消える。
**注意（更新の互換）**: 古い版の center-app から更新する時、`update-center.sh` が `bantou-pty-wrapper` を回す。`externalBin` と同じ commit で直さないと更新が壊れる。古い版の update-center.sh が新しい bundle に `bantou-pty-wrapper` が無い事で落ちないか、`update-center-world.mjs` の「古い版 → 新しい版」で確かめる。
**完了**: `update-center-world` と `update-center.test.mjs` が通る。bundle に pty-wrapper が入らない。

### E5 test の整理と docs（docs は済み。0.1.102 の今に合わせた）

ここに下の test の振り分けの (i)(ii) を実施し、README・計画・release note を直す。

### 並行と順

1. **E1**（別 worker、sessions.ts・resession.ts を触る）→ **E2**（E1 と同じ file を触るので E1 の後）。
2. E2 の中の順: (a) http.ts・graphql の案内化（先に出せる。他と衝突しない）→ (b) claude/codex の adapter・screen・signals 等を消す → (c) core.ts・startup-input・input-lock → (d) remote-control.ts と sessions.ts の整理。(d) は同じ worker が一続きでやる。
3. **E3a と E3b は E2 と並行可**（ui・web・desktop は center の src に触れない）。ただし E3a・E3b は「古い center に新しい画面」が出ないよう、案内の 1 行（E2 (a)）が出た後に版を出す。E3a と E3b は web の `transport.ts`・`web/server` で触る file が分かれるなら並行可、`web/app/tauri/transport.ts` だけ E3a に寄せる。
4. **E4 は E2 の後**（`wrapper.ts` の import が全部消えてから）。E3b と file は被らない（`desktop/scripts`・`tauri.conf.json` を E3b が触らない約束）。
5. **E5 は各単位の test を各単位の中で直し、残り・docs だけを最後に**。test は src と同じ commit で直す（build が落ちる為）。

### center の test の振り分け（197 file、端末・wrapper に触れる物）

conversationView:false を明示した 24 file は全部下に入れた（567cf0cb の 19 file と 69bd84a3 の 6 file のうち、いま branch に在る物。1 file は重複）。方針: false を消し「会話の道が既定」で確かめる。

**(i) 消す（端末の部品そのもの）**: `remote-control-wrapper.test.ts`（1439）、`core.test.ts`、`setup-screens.test.ts`、`agents-codex-signals.test.ts`（627）、`agents-codex-osc.test.ts`、`agent-claude-golden.test.ts`（608。screen の golden）、`startup-prompt.test.ts`・`startup-prompt-supervisor.test.ts`（pty の初回の指示。会話の初回は `conversation-first-message-b12.test.ts` が確かめる）、`draft-input-random.test.ts`、`codex-paste-hold*.test.ts`（3）、`not-connected-when-stalled.test.ts`、`connected-notify.test.ts`、`input-lock.test.ts`、`remote-control-turn-reset.test.ts`、`codex-live3b.test.ts`、`fake-codex-input.ts`・`helpers/wrapper-binary.ts`・`helpers/codex-replay.ts`（helper）、`agents-codex-launch.test.ts`（pty の引数。stream の分は `conversation-*` に在るか要確認）、`auth-url.test.ts`（login の screen の分のみ。agent-login の分は残す）。**約 20 file**。

**(ii) 会話の道に書き換える（共通の仕様）**: conversationView:false の 24 file のうち、`sessions.test.ts`（false 5 箇所）・`resession.test.ts`・`session-sleep.test.ts`・`session-stopping.test.ts`・`session-model.test.ts`・`session-model-restart.test.ts`・`agent-store.test.ts`・`settings-mcp-servers.test.ts`・`startup-input-wiring.test.ts`（pty の分は消し、会話の入力の分を残す）・`notice-next-user-start.test.ts`・`claude-notice-race.test.ts`・`claude-notice-wiring.test.ts`・`codex-notice-{relaunch,resession,rewake}.test.ts`・`codex-op-races.test.ts`・`agents-codex-{flow,live-flow,supervisor}.test.ts`・`review-agent-codex-flow.test.ts`・`conversation-codex-sessions-x4.test.ts`・`daemon-smoke.test.ts`・`helpers/{lifecycle-scenarios,smoke-center}.ts`（**helper は先に直す**。多数の file が使う）。うち `conversation-resession-b13`・`conversation-approval-renotice-b18`・`conversation-parity-w137`・`conversation-hooks-b16` が既に会話の道で同じ事を確かめているので、`codex-notice-resession`・`notice-next-user-start` の pty 側の分は「名を挙げて消す」でよい。そのほか端末の語を含む共通の spec: `approvals.test.ts`・`graphql{,-query,-mutation,-subscription,-subscription-leak,-ui-docs}.test.ts`・`http*.test.ts`・`remote-control.test.ts`・`remotes.test.ts`・`resession`・`tools.test.ts`・`coordinator.test.ts`・`login.test.ts`・`notice-delivery-{model,random}.test.ts`・`notice-old-format.test.ts`・`agents-codex-{notice,delivery,adapter}.test.ts`・`named-agents-launch.test.ts`・`agent-launch-race.test.ts`・`review-turn-error.test.ts`・`schema-server.test.ts`（語の出方は screen・terminal・pty の混在。**書き換えか残すかは各 file の 1 回の読みで決める**）。**約 24 file（false の 24 を含む）+ 約 25 file（語を含む共通）**。

**(iii) そのまま残す**: `conversation-*.test.ts`・`graphql-conversation-c{2,3}.test.ts`（C3 の案内の test。E2 (a) で期待が変わらないか見る）・`remote-control-conversation-launch.test.ts`・`client-keys`・`request-*`・`session-changes`・`stand-in-bridge`・`mcp-assign`・`daemon-smoke-owner`・`notice-continue-wiring` など、語の出現が 1〜3 でコメント・変数名程度の物（約 110 file）。

### 他の package の test の振り分け

- **ui（単体）**: 消す: `terminal-send-queue.test.ts`・`terminal-events.test.ts`（terminal-keys・buffer の test があれば同様）。書き換え: なし。残す: `conversation-input.test.ts`・`graphql-docs.test.ts`（terminal の document を外すなら期待を直す）ほか。
- **center-client**: 消す: `terminal.test.ts`。書き換え: `rust-parity.test.ts`（Rust の terminal.rs の変更に合わせる）・`client.test.ts`・`events.test.ts`・`sessions.test.ts`（terminal の分のみ）。残す: `mcp`・`center-settings`・`center-error`。
- **web**: 単体 — 消す: `test/server/utils/terminal/output-redact.test.ts`・`output-address.test.ts`（handlers.ts が消えるなら。route を残して案内だけなら redact・address は不要）、書き換え: `nitro-wiring.test.ts`。e2e — 消す: `terminal.spec.ts`・`phone-terminal-scroll.spec.ts`・`phone-keyboard-{hold,bottom,follow}.spec.ts`（端末のキーボード。会話の入力欄で同じ挙動を保つなら書き換え。推奨: 会話の入力欄で同等が既に在るか確認し、無ければ書き換え）。書き換え: `phone-drilldown`・`phone-session-state`・`session-list`・`session-wake`・`session-model`・`message-drawer`・`attach-pick-cancel`・`pc-attach-check`・`pc-board`（偽の center が terminal の session を返す所を会話に）。残す: `phone-conversation-session`・`request-detail`・`settings`・`pc-unknown-url`・`phone-dialogs-fit`。
- **desktop e2e**: 消す: `terminal.spec.ts`・`terminal-keys.spec.ts`・`terminal-buffer.spec.ts`・`fixed-columns.spec.ts`・`input-lock.spec.ts`・`startup-waiting.spec.ts`（端末の列・待ち表示。会話の道に同じ物が在るか E3a で確認）。書き換え: `attachment.spec.ts`（UI9）・`session-add`・`session-bar`・`agents`・`login`・`named-agents-relogin`・`context-usage`・`agent-row-layout`・`session-path`・`session-servers`。残す: `conversation-session.spec.ts`・`center-update`・`settings*`・`request-detail`・`session-changes`・`pane-resize`・`server-max-parallel`・`local-network`・`message-drawer`。
- **center-app**: `update-center-world.mjs`・`update-center.test.mjs` は E4 で書き換え（pty-wrapper の期待を外す）。`settings.test.mjs` は残す。
- **Rust**: `desktop` の `terminal.rs`・`attachment.rs` の unit を E3b で書き換え。`pty-wrapper` の test は package ごと消す。

数の見積り（center）: (i) 約 20、(ii) 約 49、(iii) 約 128（197 の内。端末・wrapper に触れない約 80 を含む）。web・desktop・ui・center-client の個別の数は上の列挙どおり（消す約 17、書き換え約 25、残す約 30）。

### 決まっていない点（計画・決めに無い事）

1. **statusLine の扱い**: claude の statusLine（context 使用量の取り込み）を消すと、会話の道が使う usage が欠けないか。案 A（推奨）: 会話の道は stream の usage を使うので statusLine を消す。案 B: 残す。利用者から見える差: A は session の context 表示が stream 由来だけになる（取れない間は空）、B は差なし。
2. **端末のキーボード追従（web の phone の e2e）**: 端末が消えた後も phone の入力欄でキーボードの高さを追う物が要るか。案 A（推奨）: 会話の入力欄の追従へ書き換え、`keyboardFollow.ts` は残す。案 B: 消す。差: B は phone でキーボードが入力欄に重なる恐れ。
3. **codex の rollout・past-notice**: 会話の道が `resume.ts` を使わないなら消せる。案 A（推奨）: 使われない物は E2 で消す。案 B: 0.1.103 まで残す。差: 利用者に見える差は無い（消す量が違うだけ）。
4. **web の `/api/sessions/[name]/{output,input,resize}`**: 案 A（推奨）: route を残して案内 1 行。案 B: 消して 404。差: B は古い phone/PWA が空の画面ではなく失敗で止まる。
5. **`agents/claude/reap.ts` の `reapOrphans`**: pty の孤児の掃除が会話の道で不要か。案 A: 今回は残す（`process-guard` が使う分があるため）。案 B: 後で削る。差: 無し。
6. **E1 と E2 の順**: E1（別 worker）が `sessions.ts`・`resession.ts` を同時に触っている。E2 の (d) は E1 の merge 後。

### 見ていない範囲

- `remote-control.ts` の 1049 行以降、`sessions.ts`・`resession.ts`・`daemon.ts` の本文（grep と先頭の読みのみ）。行番号は 4cfd050a の物で、E1 の push で動く。
- desktop の Rust（`center.rs`・`launch.rs`・`center_graphql.rs` の terminal の分）、`center-app/src-tauri`、`release.sh` の中身。
- ui の `SettingsDialog.vue`・`useBoard.ts` などの terminal 語の中身（語の一致のみ）。
- center の test の中身（語の出現数と file 名からの振り分け。各 file の読みはしていない）。web・desktop の e2e も file 名と語の一致のみ。
- 約 128 file の (iii) は個別に挙げていない。
