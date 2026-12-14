# Claude Code の hooks の使用箇所（現状の調べ）

> **0.1.102 の注**: 端末の道（pty・pty-wrapper・TerminalView・端末の画面の読み取り・statusLine の受け口を使う起動）は 0.1.102 で消えた。全 session が会話の道（claude は stream-json、codex は app-server）で動く。`packages/pty-wrapper` は外れ、`externalBin` は `bantou-center` だけ。以下の pty・wrapper・端末の画面・TerminalView の記述は、0.1.102 より前の設計の記録であり、今の作りではない。今の決定は `docs/design/conversation-view.md` の「0.1.102 の決定」。

- これは**現状の調べ**で、決定ではない。決まっているのは、利用者の基本方針（2026-12-08、原文「まず、設計の前提としてhooksは利用しない。例外はありうるが原則。これは、基本方針として設計反映必須」）だけ（`docs/concept.md` の原則 7）。
- **未決**: 例外の条件。今ある hook をいつ・どの順で無くすか。代わりの手段の採用。以下の「代わりの候補」は候補で、採用の決定ではない。
- 調べた日: 2026-12-07。基準: origin/develop 29b1906。コードは変えていない。
- 「hook」= Claude Code の hooks（settings の `hooks`、plugin の hooks）。statusLine は hooks ではない（0.1.102 の会話の道の起動は statusLine を渡さない）（別の仕組み。下の「hook ではない物」）。

## 今の形（段 1・task 1.2 の後）

- **hook を読むのは claude の部品（`packages/center/src/agents/claude/`）だけ**。hook の POST は `daemon.ts` の `onHook` が受け、`eventsFromHook`（`agents/claude/hook-events.ts`）で正規化 event（`AgentEvent`）の列にして、`agents/events-hub.ts` が session ごとに、購読した順に配る。hook の設定の組み立て材料（`HOOK_EVENTS`・`SYNC_HOOK_EVENTS`・`HOOK_TS_FIELD`）は `agents/claude/hook-config.ts`。
- 本体の機能は event だけを見る。下の表の「見ている hook」は、今は「claude の部品が、その hook から出す event」と読み替える。

| 機能 | 前に見ていた物 | 今見ている物（event） |
|---|---|---|
| U1 作業状態・裏の作業の数 | 全 12 hook（tracker） | 全 event（`reduceActivity`。`session-activity.ts` の store が起動ごとに持つ）。`idle_prompt` は `idle`（待機）、SessionStart は `ready` + `background` 0 |
| 最後の応答（GET /events の session-message） | `Stop` の `last_assistant_message` | `turn-ended` の `lastMessage` |
| 外部記憶 | `UserPromptSubmit` の `prompt`・`Stop` の `last_assistant_message`（`prompt_id`） | `turn-started` の `user`（本文・promptId）・`turn-ended`（complete）の `lastMessage`・`promptId` |
| 承認の知らせ直し（U5） | `SessionStart` の `source` が startup / resume | `ready` の `origin` が startup / resume |
| リセッション・スリープ（U3） | `Stop`・`UserPromptSubmit` | `turn-ended`（complete）・`turn-started` の `user`。`idle` では動かさない |
| U4（app 再起動後の確認） | （hook に依らない） | 同じ |


## 調べ方

- 範囲: `packages/*`（center・center-app・center-client・desktop・memory・plugin・protocol・pty-wrapper・server・ui・web）、`docs/design`、`docs/*.md`、`CLAUDE.md`、`README.md`。除外: node_modules・Cargo.lock・bun.lock・build 出力・`docs/history`。
- 検索語（大文字小文字を区別しない）: `hook`、`SessionStart`、`SessionEnd`、`UserPromptSubmit`、`PreToolUse`、`PostToolUse`、`PreCompact`、`Notification`、`SubagentStop`、`"Stop"`、`hooks.json`。495 行が当たり（【未確認】件数は今回の確認では数え直していない）、`signal-hook`・`nuxtApp.hook`・`nitro.hooks`・macOS の NSNotification・テスト用 hook などの無関係を除いて読んだ。
- 【事実】`packages/plugin/bantou/`（Claude Code の plugin）は消えた。repo に plugin の hooks は無い。
- 【事実】`.claude/settings*.json`・`hooks*.json` は repo に無い。

## 付け方（全 hook の共通の元）

| # | 内容 | event | file:行 |
|---|---|---|---|
| A1 | session 起動の `--settings` に hooks を足す。command は center 自身の `hook` サブコマンド。利用者の hooks とは足し合わせ。`Stop`・`StopFailure` だけ同期、他は `async: true`、timeout 10 | 下記 12 event（`SessionStart`・`UserPromptSubmit`・`PreToolUse`・`PostToolUse`・`PostToolUseFailure`・`PermissionRequest`・`PermissionDenied`・`Notification`・`Stop`・`StopFailure`・`SubagentStart`・`SubagentStop`） | `packages/center/src/remote-control.ts:552-553`、`packages/center/src/status-line.ts:35-50`、`packages/center/src/session-activity.ts:9-26` |
| A2 | `bantou-center hook --url <url>` サブコマンド: stdin の JSON に発火時刻 `bantou_ts` を足し、center に POST（常に exit 0） | 全 event | `packages/center/src/cli.ts:20-24`（サブコマンドの分岐）、`packages/center/src/status-line.ts:113-128`（`addHookTimestamp`・`runHook`）、`:73-111`（POST する `runStatusLine`。statusLine と共用） |
| A3 | 受け口 `POST /sessions/<name>/hook`（session token 認証、204） | 全 event | `packages/center/src/http.ts:37`、`:496`、`:593-594`、`packages/center/src/status-line.ts:9-16` |
| A4 | 受けた payload を 6 か所へ順に配る（起動中の session だけ）: 作業状態（`:332`）、最後の応答（`:334`）、外部記憶（`:336`）、承認の知らせ直し（`:340`）、app 再起動の確認（`:341`）、リセッション・スリープ（`:343`） | 全 event | `packages/center/src/daemon.ts:330-343` |

【事実】付く対象は `mcpUrl` がある session（wrapper 経由で起動した session。`session_create` で作った物）。条件は `packages/center/src/remote-control.ts:553`（`mcpUrl ?`）。`packages/center/README.md:394,418,425-426`。

## 使用箇所と、その hook で動く機能

| # | 受け先（file:行） | hook の event | 動いている機能 | hook をやめた時、利用者から見て動かなくなる事 | hook 無しの代わりの候補 |
|---|---|---|---|---|---|
| U1 | `packages/center/src/session-activity.ts:41-66`（状態の決定）、`:154-` 以降（追跡。`:162-` 以降が event ごとの処理）、`daemon.ts:332`、`sessions.ts:64-67,298`、`coordinator.ts:53-54` | `SessionStart`・`UserPromptSubmit`・`PreToolUse`・`PostToolUse`・`PostToolUseFailure`・`PermissionRequest`・`PermissionDenied`・`Notification`・`Stop`・`StopFailure`・`SubagentStart`・`SubagentStop` | 作業状態（idle / working / needs-input / unknown）と、subagent・background の数。desktop の session 一覧（`packages/desktop/src/pages/index.vue`、`packages/web/app/pages/index.vue`）、master-cap への session 一覧（`tools.ts:211`、`coordinator.ts`）、GraphQL の activity（`graphql/schema-types.ts:64`、`graphql/resolvers/enums.ts:6`）、`GET /events` の `activity` | 作業状態の表示が常に「不明」になる。承認待ち（needs-input）が見えなくなる。subagent・background の数が出ない。U3・U4 の前提（idle の判定）も崩れる | 【推測】`claude -p` の stream-json 出力（`concept.md` の「今は」に、生存を見る手段として既に在る）。ただし対話の session（pty）では出力形式が違い、同じ物が取れるか【未確認】。【推測】transcript の jsonl の更新（`context-usage.ts:136`（`findNewestTranscript`）・`:240` が既に最新の jsonl を探す）から working / idle を推定。承認待ち・subagent の数は取れるか【未確認】。【推測】bantou の MCP tool 呼び出し（agent が自分で状態を申告）。agent 任せになる |
| U2 | `packages/center/src/session-activity.ts:70-82`（`lastMessageFromHook` / `publishLastMessage`）、`daemon.ts:334` | `Stop`（`last_assistant_message`） | turn の終わりの最後の応答を desktop へ流す（`GET /events` の `session-message`。`events.ts:10`） | desktop に最後の応答が出なくなる | 【推測】transcript の jsonl の最後の assistant 発言を読む（`external-memory.md:55` は「transcript は読まない」と決めた経緯がある。その理由を再確認する必要）。【推測】MCP の道具で agent が申告 |
| U3 | 【2026-12 更新: 「起動し直した直後に引継ぎを渡す」は SessionStart に依らなくなった。起動の引数（`-- <指示文>`）で渡し、transcript に書かれた事で渡し終えを見る。残る hook 依存は `Stop`（turn の終わりで再起動・停止）と `UserPromptSubmit`（スリープの依頼の turn の開始）だけ。】 `packages/center/src/resession.ts:455-495`（`onHook`）、`:4-12,27-30,75,104-105,172,219,270,392`、`:445`（スリープの Stop 待ちの印）、`daemon.ts:342-343`、`sessions.ts:219`。設計: `docs/design/resession.md` 3.3（`:117-119`）・10.3（`:428`）・10.4（`:432-`）・U12（`:321-322`）、`docs/design/sleep-resession.md:42,63,72` | `Stop`（次の turn の終わりで再起動・スリープ）、`SessionStart` の `source=startup`（起動し直した claude に最初の入力で引継ぎを渡す）、`UserPromptSubmit`（スリープの依頼の turn の開始） | リセッション（`session_resession`）、スリープ・起こし（`session_sleep` / `session_wake`）の「turn の終わりを待って止める」「起動し直した直後に引継ぎを渡す」 | リセッション・スリープ・起こしが進まない（Stop・SessionStart を待ち続け、期限で印が古くなる）。引継ぎが新しい会話に渡らない | 【推測】「turn の終わり」は U1 と同じ代わり（stream-json、jsonl、MCP の申告。`session_resession` の tool 呼び出し自体は既に MCP）。「起動し直した直後」は、起動の引数でプロンプトとして渡す案（【推測】`claude` の起動引数の初期入力。現在の起動手段で使えるか【未確認】）、または pty に入力を送る既存の経路（`/sessions/<name>/input`）。pty 入力が確定されず欄に残った事例は `app-restart-check.md:41` に書かれている（`resession.md:360` の S3 は未実測の確認項目） |
| U4 | 【2026-12 更新: hook に依らなくなった。app 再起動後の確認は restore が起動の引数で渡す。SessionStart は使わない。】 `packages/center/src/restart-check.ts:66-76`（`onHook`）、`:4,20-21`、`daemon.ts:175-176,341`。設計: `docs/design/app-restart-check.md` 1.2 | `SessionStart`（`startup` / `resume`） | app（center）再起動後に、起動し直した session の最初の入力で「app が再起動した」と知らせ、状況の確認を促す | app 再起動後の確認が届かない | U3 の「起動し直した直後」と同じ。起動の引数で渡す案（【未確認】）。`app-restart-check.md` 1.2（`:35-41`）は、これが hook の経路と同じ最初の入力を使うと書く |
| U5 | 【2026-12 更新: 引き受けのある起動（指示を引数で渡した起動）の判定は startup-input の pending と resession.pending。引き受けが無い起動し直しの単独の知らせだけ、今も SessionStart（startup / resume）の hook に依る。】 `packages/center/src/approval-notify.ts:29-30,79-96`、`daemon.ts:337-340`。設計: `docs/design/approval-via-center.md:297` | `SessionStart`（`startup` / `resume`） | 起動し直した session に、承認の知らせを出し直す（他の最初の入力が無い時だけ単独で） | 起動し直した後、未処理の承認の知らせが再送されない | U4 と同じ。【推測】承認は MCP の `approval_get` で取れるので、agent が起動時に自分で確認する手順（system instructions）に寄せる案 |
| U6 | `packages/center/src/memory-events.ts:41-42,124-146`、`daemon.ts:336`、`packages/center/README.md:198`。設計: `docs/design/external-memory.md:52-56,86`、`memory-requirement-spec.md:70,84` | `UserPromptSubmit`（`prompt`）、`Stop`（`last_assistant_message`） | 外部記憶へ、利用者の発言と応答本文を event として書く | 外部記憶に、利用者の発言と master-cap の応答が溜まらなくなる（外部記憶の記録の基になる物。他の書き込み（引継ぎ・報告）は MCP 経由で別） | 【推測】transcript の jsonl を読む（案 (A)。`external-memory.md:86` で不採用にした経緯あり。再検討が要る）。【推測】MCP の道具の処理に埋め込む案 (B) は発言だけ既存 hook を使うとしているので、発言の取得は別の手段が要る。【未確認】pty 入力は生のキーで使えないと `external-memory.md:53` が書く |
| U7 | 作業状態を判断に使う所: `packages/center/src/resession.ts:249-250`（`check`: needs-input ・Stop 時に idle でなければ断る）、`:376`（スリープ: working・subagent・background があれば断る）、`packages/center/src/coordinator.ts:53-54`（master-cap への一覧の「作業状態 不明」） | U1 と同じ（作業状態の元） | リセッションの申告の安全確認、スリープの可否、master-cap が見る作業状態 | 作業状態が常に不明になると、Stop 時の `check`（`:250`）が `idle` でないと断り続け、リセッションが実行されない。スリープの `working` 判定（`:376`）は不明のため素通りし、作業中でも眠らせうる【推測。コードの条件から。実機は未確認】 | U1 と同じ代わり。この判断も代わりの情報の質に依存する |
| U8 | 画面側: `packages/ui/composables/sessionStatus.ts:21-24,40-42,59`、`sleepButton.ts:18-37`、`useBoard.ts:144,174,186-192`、`useSessionBoard.ts:8-13,101-111`、`packages/ui/components/SessionActivityMark.vue`、desktop `packages/desktop/src/pages/index.vue:153-173,207`、web `packages/web/app/pages/index.vue:79-97,120`、`packages/center-client/src/sessions.ts:105-107` | U1 と同じ（作業状態の元） | 一覧の作業状態の印、状態ごとの絞り込みチップ（返答待ち・待機）、進行中の表示、スリープボタンの無効化の理由（入力待ち・作業中） | 印とチップが出なくなる（不明は表示しない）。スリープボタンは作業中・入力待ちでも無効にならない【推測】。進行中の判定に使う subagent・background の数が 0 のまま | U1 と同じ |

## hook ではない物（混同しないための記録）

- statusLine: center は同じ `--settings` に statusLine も足す（`packages/center/src/remote-control.ts:551-553`、`status-line.ts:44-50`）。コンテキスト使用量（`context-usage.ts`。受け口 `daemon.ts:326-329` の `onStatusLine`）の元。hooks ではないので、この方針の対象外。ただし同じ `--settings` に載る事と、サブコマンドを共有する事（`status-line.ts` の `runStatusLine`）は、変える時に影響する。
- worker（server が起こす `claude -p`）: `--setting-sources project,local` を付けるので user の hooks は効かない（`packages/server/README.md:118`）。bantou が worker に hook を付ける所は見つからなかった。
- 過去の guardrail（plugin の hooks `guard.mjs`）は 2026-10-31 に廃止済み（`docs/design/guardrail-schema-server.md:30`）。
- macOS の通知・`signal-hook` など、Claude Code と無関係な hook という語は除外した（`packages/desktop/src-tauri/src/os_events.rs`・`workspace.rs`、`packages/center-app/src-tauri/src/center.rs:236` ほか）。

## 試験・文書の側の依存（hook を変えると直す物）

- テスト: `packages/center/test/session-activity.test.ts`、`resession.test.ts`、`restart-check.test.ts`、`restart-check-wiring.test.ts`、`memory-events.test.ts`、`approvals.test.ts`、`http.test.ts`、`remote-control-wrapper.test.ts`。
- e2e: `packages/desktop/e2e/session-activity.spec.ts`、`session-sleep.spec.ts`、`remote-visibility.spec.ts`、`mock/bantou.ts`（作業状態を使う）。
- 文書: `packages/center/README.md:416-440`（作業状態と hook の仕様。`:406-414` は statusLine）、`docs/design/{app-restart-check,resession,sleep-resession,external-memory,memory-requirement-spec,approval-via-center,center-graphql-server,master-cap-session}.md`。

## 【未確認】と残件

- 確認した範囲（A4 の配り先 6 か所の呼び出しをたどった）: messenger・スリープの身代わり（stand-in）・承認（`approvals.ts`）・コンテキスト使用量は、hook の payload を直接は受けない。承認は U5（再送の契機）だけ、コンテキスト使用量は statusLine（hook ではない）。作業状態を介した依存は U7・U8。
- 【未確認】上の「代わりの候補」はどれも、実機で同等の情報（特に承認待ち・subagent の数・起動直後の最初の入力）が取れるかを確かめていない。
- 【未確認】hooks を `--settings` で足す形（A1）と、「settings・plugin で付ける」の範囲。方針の原文は hooks 全般なので、この `--settings` の形も対象に含めて一覧にした（含めるかは利用者の判断）。
- 未決: 例外の条件、廃止の順と時期、代わりの手段の採用。
