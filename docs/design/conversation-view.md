# 会話の表示へ作り替える設計（下書き。端末の画面をやめ、構造の有る入出力で claude を動かす）

- 作成: 2026-12-13（下書き、S1 の spike の結果を含む）
- 基点: `develop` ec90bf8（bantou 0.1.96）
- 実測の環境: worker の host、`claude --version` = `2.1.333 (Claude Code)`。この host の実行 user は claude に login していない（`apiKeySource: none`、`account.tokenSource: none`）。その為、model が答える所（応答の文、道具の呼び出し、許可の問い）は実測できていない。login は試みていない。
- 書き方: 【実測】は今回 command を流して確かめた事。【code】は repo を読んで確かめた事。【未確認】は実測も docs の確認もしていない事（推測を含む）。

## 0. 目標と利用者の決定

症状: 同じ session を desktop の app と web（スマホ）で同時に見ると、pty の大きさを画面の間で取り合い、表示が崩れる（今は「最後に大きさを送った client に合わせる」: `docs/design/master-cap-session.md` 決定 11）。

| # | 利用者の決定（原文の趣旨） |
|---|---|
| 1 | 接続する経路によって出力制御の機構は分割し、client が複数ある場合はそれに応じて出力制御も数を増やす。ただし session 自体は同一の session を参照する事は必須 |
| 2 | 幅は直さない。全ての画面でそれぞれ適切に表示し、別々の client それぞれが同時に使用可能にする |
| 3 | 全ての画面を一度に会話の表示へ作り替え、端末の画面（claude の TUI を pty で動かし出力を配る方式）をやめる。claude.ai とアプリからの操作（--remote-control）を失う事、login・添付・確認への返事を作り直す事は承知 |

目標: center が claude を構造の有る入出力（stream-json）で動かし、会話（発言、応答の文、道具の呼び出しと結果、確認の問い、進みの状態）を event として全 client に配る。各 client は自分の幅で描く。入力・確認への返事・割り込みは、どの client からも center 経由で 1 つの session（1 つの claude の process）に届く。

## 1. 実測（spike）

試し用の空の dir（作業 dir の中。commit しない）を cwd にした。害の無い prompt（`a.txt` を読む / `say hi`）だけ。process は全て `timeout` 付きで、終わった事を確かめた。

### a. stream-json の出力の event 【実測（login 無しの範囲）】

command:

```
claude -p --output-format stream-json --verbose --include-partial-messages --model haiku --permission-mode default "Read a.txt and tell me its content in one word."
```

受け取った event（login 無しなので 4 行で終わる。exit code 1）:

| 順 | type / subtype | 1 行の例（省略あり） |
|---|---|---|
| 1 | `system` / `init` | key: `session_id, cwd, model, permissionMode, tools, mcp_servers, slash_commands, skills, agents, plugins, output_style, apiKeySource, claude_code_version, capabilities, memory_paths, …` |
| 2 | `system` / `status` | `{"type":"system","subtype":"status","status":"requesting","session_id":"…"}` |
| 3 | `assistant` | `{"type":"assistant","message":{"model":"<synthetic>","content":[{"type":"text","text":"Not logged in · Please run /login"}],"usage":{…}},"error":"authentication_failed"}` |
| 4 | `result` / `success` | `{"type":"result","subtype":"success","is_error":true,"result":"Not logged in · Please run /login","terminal_reason":"api_error","session_id":"…","usage":{…},"modelUsage":{},"permission_denials":[],"total_cost_usd":0}` |

- session_id: 全ての event に `session_id` が付く（init で最初に取れる）。
- usage: `assistant.message.usage`（input / output / cache_creation / cache_read の tokens）と `result.usage`・`result.modelUsage`。context の使用量は、直近の assistant の usage の input + cache 系の和で出せる見込み【未確認: login が要る】。control の `get_usage`（capabilities に `get_usage_detached_v1`）が在るが中身は【未確認】。
- `stream_event`（`--include-partial-messages` の部分の文）・`user`（tool_result）は、model が答えないので【未確認】。

### b. 1 つの process に複数の発言を送る・割り込み 【実測（login 無しの範囲）】

command（stdin に 1 行 1 JSON）:

```
claude -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages --model haiku --permission-prompt-tool stdio
stdin:
{"type":"control_request","request_id":"r1","request":{"subtype":"initialize"}}
{"type":"user","message":{"role":"user","content":[{"type":"text","text":"say hi"}]}}
{"type":"control_request","request_id":"r2","request":{"subtype":"set_permission_mode","mode":"acceptEdits"}}
{"type":"control_request","request_id":"r3","request":{"subtype":"interrupt"}}
```

結果:

- `initialize` → `{"type":"control_response","response":{"subtype":"success","request_id":"r1","response":{commands[52], agents, models, account:{tokenSource, apiProvider}, current_permission_mode, session_state:"idle", capabilities[…], remote_control_available:true, …}}}`。slash command・skill・agent・model の一覧が取れる（画面の補完に使える）。
- `set_permission_mode` → `{"response":{"mode":"acceptEdits"}}` と、`system/status` に `permissionMode:"acceptEdits"`。**process を生かしたまま permission mode を替えられる**。
- `interrupt` → `{"response":{"still_queued":[]}}`、続いて `user` の `"[Request interrupted by user]"`、`result` の `subtype:"error_during_execution"`, `terminal_reason:"aborted_streaming"`。**割り込みは control の message で出来る**（signal 不要）。
- 発言の 1 行の形は上の `{"type":"user","message":{"role":"user","content":[…]}}`。turn の終わりは `result` の event。2 つ目の発言を続けて送って 2 回答えるかは、login 無しで model が答えないので【未確認】（`still_queued` の名から、実行中に送った発言は待ち行列に入る作りと読める【推測】）。

### c. 道具の許可の問いを自前で受ける 【一部実測】

- `--permission-prompt-tool stdio` は受け付けられた（error 無し）。この時、許可の問いは stdout に `control_request`（`can_use_tool` の類）で出て、center が `control_response` で allow / deny（入力の書き換えを含む）を返す作りと読める【未確認: 問いが出るには model の道具の呼び出しが要る】。
- `--permission-prompt-tool <mcp tool 名>`（MCP の tool で受ける形）も help に在る【未確認】。
- AskUserQuestion の届き方【未確認】。init の `host_worded_asks:true` は関係する可能性がある【推測】。
- permission mode: 起動時 `--permission-mode`、途中は `set_permission_mode`（実測で可）。`bypassPermissions` は指定の可否も含め今回試していない。

### d. session の継続と履歴 【一部実測】

- `--resume <id>` + `--input-format stream-json` で `initialize` だけ送って stdin を閉じた所、control_response だけが返り、**過去の message は event として流れなかった**（exit 0）。`--replay-user-messages` は「stdin から来た user message を出力に返す」物で、過去の履歴の再生ではない（help の文）。
- 従って、後から来た client に履歴を渡すのは **center が event を溜めて再生する** のを主にする。center の再起動をまたぐ履歴は、(1) center が自分の event の記録を file に持つ、(2) SDK の session の API（`getSessionMessages` の類）、(3) jsonl を読む（docs で内部の書式とされ頼らない）、の順で検討。(2) は【未確認】。
- 再起動後に `--resume` で会話が続くか（model が前の文脈を覚えているか）は login 無しで【未確認】。

### e. 今 TUI で使っている物 【一部実測 / 未確認】

- `--settings`・`--mcp-config`・`--plugin-dir`・`--append-system-prompt`・`--model`・`--session-id`・`--fork-session`・`--setting-sources`・`--strict-mcp-config` は `-p` でも使える（help）。init に `mcp_servers`・`plugins`・`output_style`・`slash_commands`・`skills` が出るので、効いたかを init で確かめられる【実測: 項目の在る事】。
- `statusLine` は TUI の物なので効かない【推測】。代わりに usage と `system/status` を使う。
- slash command / skill を発言の文として送る（`/compact` 等）の動き【未確認】。`/login`・`/model` の様な画面を出す command は `-p` では使えない見込み【推測】（init の `terminal_slash_commands` が「端末でだけ使える command」の一覧と読める）。
- 画像の添付: 発言の content に `{"type":"image","source":{"type":"base64",…}}` を入れられる見込み（API の形）【未確認】。file は path を文で渡す。
- subagent の進み: event の `parent_tool_use_id` で親の道具に紐づく【実測: 項目が在る事】。
- hooks: init の key `hook_on_failure_supported` 等が在り、`--settings` の hooks は `-p` でも動く見込み【未確認】。

### f. 認証 【実測】

- この host の user は login していない。stream-json では **起動は成功し、発言ごとに** `assistant`（`"error":"authentication_failed"`、本文 `Not logged in · Please run /login`）と `result`（`is_error:true`, `terminal_reason:"api_error"`）が返る。`initialize` の `account.tokenSource:"none"` で発言の前に login 切れを見分けられる。
- 利用者の subscription の login のまま `-p` が動くか: help に「OAuth …」の記述が在り、動く見込みだが、この host では【未確認】。
- `/login` は端末の画面の操作なので、stream-json では出来ない【推測】。**login の時だけ別の道が要る**: 案 L1 = login の時だけ pty で `claude /login`（または `claude setup-token`）を起こして既存の login 画面（agents/claude/login.ts）で済ませる。案 L2 = desktop の端末を開かせる。

### g. Agent SDK（TypeScript）か CLI の子 process か 【未確認（docs も今回は読めていない）】

| 点 | SDK を center に組み込む | CLI を子 process で stream-json |
|---|---|---|
| 依存 | `@anthropic-ai/claude-agent-sdk`（中で claude の実行物を使う作りと理解している【未確認】） | 今の `claude` の実行物と path 探し（agents/claude/path.ts）をそのまま使う |
| bun compile | 同梱する実行物・wasm 等の扱いが要る【未確認】 | 問題無し（今と同じ） |
| login | CLI と同じ資格を使う見込み【未確認】 | CLI の login そのもの |
| 機能 | 型付きの message・`canUseTool` の callback・session の API | 実測した control（initialize / set_permission_mode / interrupt）。型は自前 |

暫定の推奨: **CLI の子 process（stream-json）**。理由: bun の単一実行物に同梱する危うさが無い、今の path・版の扱いを流用できる、今回 control の口が CLI で揃っている事を実測できた。SDK の docs（overview / streaming-vs-single-mode / user-input / sessions）を読んで型を借りるのは次の worker。

### h. codex 【code / 不明】

- この host に `codex` は無い（`which codex` で無し）。`codex --help` は見られない。
- 【code】今の codex の session も pty の TUI（`agents/codex/osc.ts` で端末の title を読む）と、rollout の file を追う（`rollout.ts`・`rollout-file.ts`）作り。rollout は道具の呼び出し・結果を持つので、出力側の event の元には使える見込み。入力・許可を構造で渡す道（`codex exec --json`、`codex app-server` 等）が在るかは【不明】。

## 2. 今の作りのうち pty に縛られている所と置き換え

| 所 | 今（pty） | 置き換え | 根拠 |
|---|---|---|---|
| `agents/claude/launch.ts` buildClaudeArgs | TUI の引数（`--remote-control` 等） | `-p --input-format stream-json --output-format stream-json --verbose --include-partial-messages --permission-prompt-tool stdio` + 今の settings / mcp / plugin / system prompt | b・e |
| `wrapper.ts`・`packages/pty-wrapper` | pty の中継 | 子 process の stdin/stdout を JSON 行で中継（pty 不要。wrapper を残すかは 未決 #4） | b |
| `remote-control.ts` | URL の読み取り・確認への自動応答 | 消す（決定 3） | — |
| `core.ts` Queue / subscribe | byte の chunk の溜め | 会話の event の溜め（event id 付き）と再生 | d |
| `core.ts` userInput / input | 打鍵の byte | 発言・返事・割り込みの mutation | b |
| `core.ts` resize | pty の大きさ | 消す（各 client が自分の幅で描く） | 決定 2 |
| `first-input.ts` | 画面を見て最初の指示を貼る | 起動直後に `user` の 1 行を送る | b |
| `screen.ts`・`setup-screens.ts` | 画面の文字を読んで状態を推す | `system/status`・`result`・control_response で状態を得る | a・b |
| `login.ts` | TUI の login 画面 | login の時だけ別の道（1.f の L1 / L2） | f |
| `transcript.ts`・`context-usage.ts` | jsonl / 画面から使用量 | usage の event から | a（usage は【未確認】） |
| `attachments.ts` | 端末に path を貼る | content の image / path の文 | e【未確認】 |
| `input-lock.ts` | 打鍵の排他 | mutation の受付の排他（同じ決まりを流用） | — |
| `resession.ts`・sleep | TUI を止めて `--continue` | process を止めて `--resume <session_id>` | d【未確認】 |
| `status-line.ts` | statusLine の出力を読む | usage・status の event | e |
| ui `TerminalView.vue`・`useTerminalStore.ts`・`api/terminal.ts`・web `PhoneSessionPage.vue` | xterm で描く | 会話の部品（3.5）に替える | 決定 3 |
| codex の session | pty + rollout | 【不明】（1.h） | h |

## 3. 新しい作りの案

### 3.1 session の動かし方

- 1 session = 1 つの claude の process（stream-json）。center が stdin / stdout を持つ。client の数とは無関係（決定 1: 出力制御＝描画は client ごと、session は 1 つ）。
- 起動時に `initialize` を送り、commands / models / account を得る。`account.tokenSource` が `none` なら login 待ちの状態にする。
- process の終わり（crash・sleep・center の再起動）の後は `--resume <session_id>` で起こし直す。

### 3.2 会話の event の型（protocol に足す物の案）

```ts
type ConversationEvent =
  | { kind: "user_message"; id; text; attachments?; from: ClientId }
  | { kind: "assistant_text"; id; messageId; text; partial: boolean }
  | { kind: "tool_call"; id; toolUseId; name; input; parentToolUseId?: string }
  | { kind: "tool_result"; id; toolUseId; content; isError }
  | { kind: "permission_request"; id; requestId; toolName; input; options }
  | { kind: "permission_resolved"; id; requestId; decision; by: ClientId }
  | { kind: "question"; id; requestId; questions }          // AskUserQuestion【未確認】
  | { kind: "status"; id; state: "idle" | "requesting" | "running" | "waiting_permission"; permissionMode }
  | { kind: "turn_end"; id; isError; reason; usage }
  | { kind: "notice"; id; level; text };                     // login 切れ等
```

id は session ごとの連番（今の chunk id と同じく、つなぎ直しの `after` に使う）。stream の部分の文（`partial:true`）は溜めの中で確定した文に畳む（再生の量を抑える）。

### 3.3 溜めと再生

- center は session ごとに確定した event を溜める（上限は今の 8 MiB を流用し、超えたら古い方から落とす）。後から来た client は `subscribe(after)` で再生を受ける。
- center の再起動をまたぐ履歴は 未決 #3。

### 3.4 入力・返事・割り込みの口と、同時の操作の決まり

- GraphQL: `sendMessage(session, text, attachments)`, `answerPermission(session, requestId, decision, updatedInput?)`, `answerQuestion(…)`, `interrupt(session)`, `setPermissionMode(session, mode)`、subscription `conversation(session, after)`。
- 発言: 受けた順に 1 本の stdin に書く。turn 中の発言は claude の待ち行列に入る（`still_queued`）【推測】ので、center は並べるだけ。
- 許可の問い・質問への返事: **最初に届いた 1 つで確定**（`approval-via-center.md` の「最初に押した 1 つで確定」と同じ）。後から来た返事は「確定済み（誰が・何を）」を返し、全 client に `permission_resolved` を配る。
- 割り込み: どの client からも可。2 回目以降は何もしない。
- 入力の排他（input-lock）: 今と同じ決まりを mutation の受付で効かせる。

### 3.5 ui の会話の部品

- packages/ui に 1 つの会話の部品を置き、desktop・web の PC の幅・スマホで共用。幅は client ごとの CSS で決め、center へは送らない（resize を消す）。
- 中身: 発言と応答の文（markdown）、道具の呼び出しの折り畳み、許可の問いの button、状態の表示、入力欄（slash command の補完は `initialize` の commands から）、割り込みの button。

### 3.6 今の機能の対応

| 機能 | 新しい作りでの扱い | 確度 |
|---|---|---|
| login | login 切れを event で知らせ、login だけ別の道（1.f） | 未確認（L1 / L2 は 未決 #1） |
| 添付 | 画像は content の image、file は path を文で | 未確認 |
| /command・skill | 発言の文として送る。端末専用の command は使えない | 未確認 |
| 割り込み | control の `interrupt` | 実測 |
| リセッション・スリープ | process を止めて `--resume` | 未確認 |
| context の使用量 | usage の event | 未確認 |
| 作業状態 | `system/status`・`result`・許可待ち | 実測（一部） |
| 外部記憶 | `--mcp-config` で今どおり | 未確認（init の `mcp_servers` で確かめられる） |
| remote の cap | 今の MCP の窓口のまま | 未確認 |
| master-cap への最初の指示 | 起動直後の `user` の 1 行 | 実測（形のみ） |
| 入力の排他 | mutation の受付で | 設計 |
| permission mode の切り替え | control の `set_permission_mode` | 実測 |

## 4. 失う物

- claude.ai とアプリからの操作（`--remote-control`）。init に `remote_control_available:true` が出るが、stream-json の process で remote-control が効くかは以前の実測（`master-cap-session.md`）で否。今回は試していない。扱い: 利用者は承知（決定 3）。bantou の web（スマホ）がその代わりになる。
- TUI だけの画面（`/login`・`/model` の選択画面、`/config`、statusLine の描画、TUI の差分表示）。扱い: 要る物だけ会話の部品で作り直す（model の選択は `initialize` の models から）。

## 5. 危ない所と未確認の点

1. login が要る所を全く実測していない（応答・道具・許可の問い・resume の続き・usage）。**次は login 済みの環境で 1.a〜1.e を測り直すのが最優先**。
2. subscription の login で `-p` が長時間の session として使えるか（利用の扱い・制限）【未確認】。
3. `--permission-prompt-tool stdio` の問いの形と、hooks・`--settings` の permissions との順（どちらが先に効くか）【未確認】。
4. 過去の履歴を公式の道で取り直せない可能性（1.d）。center の event の記録を正本にする必要が出る。
5. claude の版の上げで stream-json の形が変わる危うさ。型は緩く受け、知らない event は `notice` として素通しにする。
6. codex に同じ道が在るか不明。codex だけ当面 pty を残すかは 未決 #5。

## 6. 段階の案（開発の中の段階。利用者に見える切り替えは 1 回）

| 段 | 内容 | 完了の条件（観測できる状態） |
|---|---|---|
| 0 | login 済みの環境で 1.a〜1.e を実測し直し、この文書を更新 | 未確認の行が「実測」に替わる |
| 1 | center に stream-json の動かし方を足す。設定で切り替え、既定は pty のまま | 設定を入れた session で、GraphQL の subscription に event が流れ、mutation で発言・許可・割り込みが通る（test と実測） |
| 2 | ui に会話の部品を足す（設定が入った session だけ表示） | desktop とスマホで同じ session を同時に開き、それぞれの幅で崩れずに表示し、両方から発言・許可が出来る |
| 3 | login・添付・リセッション・作業状態・使用量を新しい道に移す | 3.6 の表が全て新しい道で動く |
| 4 | 既定を替える（利用者に見える 1 回の切り替え） | 新しい session が全て会話の表示で開く |
| 5 | pty の道（pty-wrapper・remote-control.ts・TerminalView 等）を消す | build に pty-wrapper が無い |

## 7. 利用者に決めてもらう点（案と、利用者から見える結果）

1. **login の道**: L1 = login が要る時だけ bantou が裏で端末を起こし、今の login 画面を出す（見た目は今と同じ）。L2 = 「端末で `claude` を開いて login して」と案内だけ出す（作りは小さいが利用者の手間が増える）。推奨 L1。
2. **codex の session**: (a) codex も同時に会話の表示へ（道が在るか不明なので遅れる可能性）、(b) codex は当面 端末の画面のまま残す（codex だけ幅の取り合いが残る）。推奨: 段 0 で道を調べてから決める。
3. **center の再起動をまたぐ履歴**: (a) center が会話の記録を file に持ち、再起動後も過去の会話を表示、(b) 再起動後は新しい発言から表示（過去は見えない）。推奨 (a)。
4. **pty-wrapper を中継に残すか**: 利用者には見えない。開発の判断に任せてよいか。
5. **使えなくなる TUI の command**（`/config` 等）を会話の表示で作り直す範囲。推奨: model の切り替えと permission mode の切り替えだけ作り直す。
