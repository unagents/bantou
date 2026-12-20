# 一時チャット（sub cap）設計

## 今の形（0.1.107 の元。詳しくは下の節）
3 段で守る。上の段が誤っても下の段が止める。
1. **関門**（2.12・D18）: claude の PreToolUse hook が、全部の道具の呼び出しを center へ問う。allow / deny / ask を center が決める（Bash は bash-policy で読む）。届かない・壊れた時は止める。`/` で始まる発言（`/model` など）は、送る前に center が断る。断った文は、そのまま画面に出す（「text: 」を付けない）。
2. **画面で聞く**: 関門が ask と答えた物は、AskBroker が画面に出し、利用者が許すか断る。allow 規則・bypass の道は外している。
3. **OS の壁**（macOS だけ）: claude の process 全体を sandbox-exec で包み、書ける所を専用の TMPDIR などに絞る。壁で包む時だけ、claude 自身の `sandbox.enabled` を false に固定する（入れ子で Bash が全部失敗するため。外の壁の方が狭いので緩くならない）。壁で包まない OS では、利用者の設定のまま。
- 書ける所: 一時チャット専用の TMPDIR、claude の session-env、/dev/null など。それ以外の file は止まる。
- 残る穴: 読み取りと network（手元の service への POST、docker・tmux の socket、ssh、git push・gh）。clipboard・音量・画面。Linux では壁が無く、関門と画面の問いだけで守る。

状態: 設計のみ（実装なし）。基準: `feat/0106` 8ababcca。行番号はその時点。

## 0. 要点
- 会話の鍵は `<session>#temp`。今の「session 名で引く」仕組みに文字列として通す。**protocol の版は上げない**（graphql は足すだけ）。
- 変えない事は **claude 側の仕組み**で守る: 道具の絞り（`--tools`/`--disallowedTools` + MCP の絞り）+ Bash の判定（`--permission-prompt-tool stdio` の中で center が答える。hook は補助）。
- 寿命は center が持つ状態機械。画面が消えても 10 分残し、「戻る」で捨てる。
- main への送信は `send_to_main(text)` 1 つ。center が main の会話へ「一時チャット」印つきで入れる。

## 1. 今の code（file:行）
| 事柄 | 場所 |
|---|---|
| claude 起動の引数 | `center/src/agents/claude/launch.ts:219` buildClaudeStreamArgs（`-p --input-format stream-json … --permission-prompt-tool stdio`、`--resume --model --append-system-prompt --plugin-dir --mcp-config --settings`） |
| spawn | `agent-bridge/src/plugins/claude/stream-driver.ts` startClaudeStream |
| 会話の管理（起こし・止める・状態） | `conversation/agent-conversation.ts` createAgentConversation + Claude の対話の plugin（`agent-bridge/src/plugins/claude/interactive.ts`。resume・落ちたら 1 回再起動。一時チャットは起こし直さない） |
| 起動 spec の組み立て（model・agent・env・MCP・指示） | `remote-control.ts:702` conversationLaunch。MCP: bantou 窓口は `:736`（`Authorization: Bearer ${BANTOU_SESSION_TOKEN}` + `X-Bantou-Session: <name>`）、token は `:765` `wd.tokens.issue(name)`、保存先 `session-auth.ts:24`（session 名 → token の Map。revoke は `remote-control.ts:178`） |
| 会話の開始・取り込み | `sessions.ts:431` startConversation、`:768` findClaudeTranscript → `history-import.ts:35`（cwd の project dir から id で探す。`latestClaudeSessionId` `:61` は cwd の最新 mtime = **sub の transcript を掴む危険**） |
| hub（頁・購読・buffer） | `conversation/conversation-hub.ts`（`push/page/subscribe` が session 名を鍵に持つ） |
| graphql | `graphql/schema-conversation.ts:50-75`（`pendingAsks` `conversationPage` `conversation` 購読、`sendMessage` `interrupt` `answerAsk` `setPermissionMode`、すべて `session: String!`） |
| 許可の問い | `conversation/ask-broker.ts`。can_use_tool を受けるのは plugin の `control-channel.ts` |
| 画面 | `ui/composables/useConversationStore.ts`（`store.get(session)`）、`ui/components/conversation/{ConversationView,Composer,StatusBar}.vue`（props `session: string`）、`web/app/pages/s/[name].vue`、`web/app/components/PhoneSessionPage.vue`、`ui/components/MainBoard.vue` |
| 発言者の印 | `types.ts:15` ClientRef `{kind,id?,label?}`（kind は緩い文字列） |
| 添付 | `attachments.ts:62,75`（`<workspace>/<session>/attachments/`）。session 名で置き場が決まる |
| 外部記憶・状態・通知 | `memory.ts` / `memory-events.ts`、`session-activity.ts`、`approval-notify.ts`、`notice-delivery.ts`（いずれも session 名を鍵に流す） |

## 2. 設計

### 2.1 会話の鍵
- 鍵 `tempKey(s) = s + "#temp"`。session 名に `#` は使えない事を `session-name.ts` で確認し（使える場合は名前検査に `#` 禁止を足す。既存名は壊さない）、鍵 → session の分解は 1 関数に集める。
- hub・ask-broker・transcript の buffer・sent-log・activity は鍵を**そのまま文字列として**使う（コードは鍵の中身を見ない）。session の一覧・状態・通知・永続・外部記憶・messenger は **鍵が `#temp` を含む物を素通し/無視**（入口 1 箇所 `isTempKey` で弾く）。
- sessions.ts の rec（保存される session の行）は**作らない**。sub は center の memory 内だけの `TempChat` 構造（pid・鍵・lastSeen・state）。

### 2.2 center の部品（分け方）
- `conversation/temp/temp-launch.ts`: `conversationLaunch(name)` の結果を受け、sub 用に変える純関数。resume 無し・新しい `--session-id`、`--append-system-prompt` に sub の指示を**追記**、`--tools`/`--disallowedTools` と MCP の絞りを付与、`BANTOU_SESSION_TOKEN` は **`issueTemp(name)` の別 token**（役割 `sub`）。
- `conversation/temp/temp-registry.ts`: 状態機械・上限・掃除。
- `conversation/temp/bash-policy.ts`: 判定表（純関数。§2.4）。
- `conversation/temp/temp-tools.ts`: MCP 窓口側の道具の絞り（役割 sub は読む道具 + `main_conversation` + `send_to_main` のみ）。
- 既存の `ConversationSupervisor` は**そのまま**使う（鍵と launch spec を渡すだけ）。

### 2.3 道具の絞り（二重）
1. claude 起動: `--disallowedTools Edit Write NotebookEdit`（NotebookEdit は MultiEdit も）、`--permission-mode default` 固定（`setPermissionMode` は temp で拒否。bypass/acceptEdits に上げられない）。
2. bantou MCP: 窓口が token の役割で `tools/list` と `tools/call` を絞る（**サーバー側で拒否**。claude 側の指定に頼らない）。許可: `remote_list task_status session_brief session_list center_info session_settings_get main_conversation send_to_main` と外部記憶の読む側。拒否: `remote_send remote_create remote_stop worker_reply session_resession approval_*(書く側) session_create/update/sleep/wake/delete session_settings_update center_settings_update rc_* session_login*`、coordinator の作る・眠らせる、messenger の send 類。**表に無い物は拒否（許可リスト方式）**。
3. 利用者の MCP: 名前の表（既知の wiki/openspec の読む道具）→ `annotations.readOnlyHint === true` → どちらも無ければ**画面で聞く**（1 回限り/この sub の間）。center は `tools/list` を launch 時に 1 回読んで表を作る（`mcp-probe.ts` の流用）。
4. sub agent（Task/Agent）: 子は親の `--disallowedTools` と permission-prompt を引き継ぐ（同じ process の control 経由なので can_use_tool は center に来る）。判定側で `parentToolUseId` が在っても同じ表を適用。さらに `Task` で起こす agent に Bash 無しを強いる指示は信用せず、**判定表だけを頼る**。

### 2.4 Bash の判定（置き場: `--permission-prompt-tool stdio` の答え）
- 理由: plugin が control channel（`agent-bridge/src/plugins/claude/control-channel.ts`）で受けた can_use_tool を、center が `approval` で答える所なので、1 箇所で allow/deny/ask を返せる。hook は env・設定で外せるので**補助**（deny の二重掛けのみ）。
- 手順: ① command を shell の構文で分解（`;` `&&` `||` `|` `&` 改行、`$( )` `` ` ` `` `<( )`、`( )` `{ }`、heredoc、ここまで再帰）。② **各単位**の先頭語＋引数を表で引く。③ **全単位が「通す」で、書き込み系のリダイレクト（`>` `>>` `>|` `&>` `<>`、`/dev/null` と fd 複製 `2>&1` は除く）が無い**時だけ通す。1 つでも「断る」→ 断る。1 つでも「分からない」（構文解析の失敗・変数展開で先頭語が決まらない・`eval`/`source`/`bash -c` の中身が静的でない）→ 聞く。④ ssh/docker exec/kubectl exec 等は**先の command を再帰**して同じ表。先が静的に取れなければ聞く。
- 引数の癖: 「通す」でも引数で書く物（`sed -i`、`find -exec/-delete`、`awk system()`、`git -c core.pager=…`、`curl -o/-X POST/-d`、`tar x`、`sort -o`）は個別の規則で断る。環境変数の前置き（`FOO=1 cmd`、`GIT_EXTERNAL_DIFF=`、`PAGER=`）は断る（聞く）。
- 結果: 通す = allow、断る = deny + 理由（モデルに返る）、聞く = 既存の許可の依頼（`ask-broker.ts`）を画面に出す。「いつも許可」は temp では**出さない**（この sub の間だけの許可）。

#### 判定の表の今の形（D11）
- 呼び出し: `judgeBash(command, { stateDir, cwd })`。`judgeTool` が hook の道（`handleGate`、body の `cwd`）と `can_use_tool` の道（`temp-chats.ts`、起動の cwd）の両方で、path の道具と同じ stateDir・cwd を渡す。相対 path（`../token`）も cwd を基準に state dir の中なら deny。
- path: state dir の中は deny。秘密の file（`.env`・鍵・`.npmrc` など。`.pub`・`.env.example` は除く）は ask。glob・変数・`..` が秘密に当たり得る形は ask。再帰（`grep -r`・`rg`・`find -exec`）が `/`・home・`.ssh` などの広い root や state dir を含み得る時は ask。
- `/proc`: `status`・`cmdline`・`meminfo`・`loadavg` など環境と memory の外は allow。`/proc/<pid|self|*>/{environ,mem,maps,smaps}`（`task/<tid>/` 経由も）と、それに当たり得る glob（`/proc/*/*`・`/proc/*/e*`・`{environ,x}`・`[0-9]*/m*`）だけを deny。
- git の短い option は subcommand ごとの表。log（`-p -P -c -m -s -u -q -i -w -b -B -z -R -r` ・`-S -G -L -n -e` は値つき・`-U -M -C` は続けた値）、diff、show、status（`-s -b -v -z`・`-u<mode>`）、blame、branch（`-a -v -r -l -i -q`）、tag（`-l -v -i`・`-n[<num>]`）、remote（`-v`）、stash list、grep、ls-files、rev-parse、describe、shortlog、cat-file、ls-remote、worktree list、config。表に無い option と、表に無い subcommand の短い option は ask（変える option は先に deny）。
- `git config`: `--list`・`-l`・`--get-regexp`・`--show-origin` は ask（token を含む URL が出得る）。key を 1 つ指した `--get user.name`・`user.email` は allow。key に url・token・helper・password・credential・secret・insteadof・key などを含む物は ask。書く形は deny。
- repo の中の秘密の path: `git show HEAD:.env`（`<rev>:<path>`）・`git log -p -- .env`・`git blame .env`・`git cat-file -p HEAD:x.key` のように、秘密の file の判定に当たる path を指す形は ask。
- 外への到達・展開: 従来どおり（curl・wget・ssh・`$()`・変数・glob の展開は静的に決まらなければ ask）。

#### 判定の表（例 36）
| # | command | 判定 | 理由 |
|---|---|---|---|
| 1 | `ls -la /var/log` | 通す | 読む |
| 2 | `cat a.log \| grep ERR \| tail -50` | 通す | 全単位が読む |
| 3 | `git status` / `git log -5` / `git diff` / `git show HEAD` | 通す | 読む git |
| 4 | `git commit` / `push` / `checkout` / `reset` / `stash` / `pull` / `fetch` | 断る | 変える（fetch も ref を変える） |
| 5 | `git -c core.pager='sh -c …' log` | 断る | 設定で実行 |
| 6 | `git branch` / `git branch -a` | 通す | 一覧 |
| 7 | `git branch -D x` | 断る | 変える |
| 8 | `gh pr view 12` / `gh pr list` / `gh run view` | 通す | 読む |
| 9 | `gh pr create` / `merge` / `comment` / `gh api -X POST …` | 断る | 外へ書く |
| 10 | `gh api repos/x/y/pulls`（GET のみ） | 通す | 読む。`-X`/`-f`/`--input` が付けば断る |
| 11 | `ssh host 'systemctl status foo'` | 通す | 先を再帰: status は読む |
| 12 | `ssh host 'systemctl restart foo'` | 断る | 先が変える |
| 13 | `ssh host "$CMD"` | 聞く | 先が静的でない |
| 14 | `ssh -L 8080:… host` / `ssh -R`/`-D` / `-o ProxyCommand=…` | 断る | 道を開く・実行 |
| 15 | `ssh host 'cat /etc/os-release; df -h'` | 通す | 先を分解して全部読む |
| 16 | `ssh host` （command 無し） | 断る | 対話 shell は判定不能 |
| 17 | `docker ps` / `docker logs c` / `docker inspect c` / `docker images` | 通す | 読む |
| 18 | `docker run/exec/rm/stop/kill/build/compose up` | 断る | 変える/実行（`exec` は先を再帰せず断る） |
| 19 | `systemctl status x` / `is-active` / `list-units` / `journalctl -u x` | 通す | 読む |
| 20 | `systemctl restart/stop/start/enable/disable/daemon-reload` / `systemd-run` | 断る | 変える |
| 21 | `curl https://host/health` | 聞く | 外へ出る（GET でも別 host への接続）。許可した host 表に在れば通す |
| 22 | `curl -X POST …` / `-d` / `-T` / `-o file` / `-O` | 断る | 書く・送る |
| 23 | `curl … \| sh` | 断る | 取って実行 |
| 24 | `sed -n '1,20p' f` | 通す | 読む |
| 25 | `sed -i 's/a/b/' f`（`--in-place`、`-i.bak`、`-ni`） | 断る | 書く |
| 26 | `tee out.txt` / `... \| tee -a x` | 断る | 書く（`tee /dev/null` のみ通す） |
| 27 | `python -c 'print(1)'` | 聞く | 中身が任意 |
| 28 | `python script.py` / `node x.js` / `bash x.sh` | 聞く | 任意の実行 |
| 29 | `python -m json.tool < f` | 通す | 既知の読む module |
| 30 | `echo hi > f` / `cat a >> b` / `: > f` / `cmd &> f` | 断る | リダイレクト |
| 31 | `cmd 2>&1` / `cmd > /dev/null` | 通す | 書かない |
| 32 | `echo $(rm -rf x)` / `` echo `touch y` `` | 断る | 中の `rm`/`touch` を見る |
| 33 | `ls; rm x` / `ls && rm x` | 断る | 1 つでも変える |
| 34 | `find . -name '*.log'` | 通す | 読む |
| 35 | `find . -delete` / `-exec rm` / `-exec sh -c` | 断る | 書く・実行 |
| 36 | `rm` `mv` `cp` `mkdir` `touch` `chmod` `chown` `ln` `dd` `truncate` `install` | 断る | 変える |
| 37 | `ps aux` / `ss -tlnp` / `df` / `free` / `uptime` / `whoami` / `date` / `uname` / `env`(引数無し) | 通す | 読む。`env cmd` は先を再帰 |
| 38 | `kill` / `pkill` / `killall` / `reboot` / `sudo …` | 断る | 変える |
| 39 | `npm test` / `bun run x` / `make` / `cargo build` | 聞く | 任意の実行 |
| 40 | `awk '{print $1}' f` | 通す | `system(` `getline <` `>` `\|` を含めば断る |
| 41 | `xargs cmd` | 先を再帰 | 先が通る物だけ。`-I` と `sh -c` は聞く |
| 42 | `eval "$x"` / `source f` / `. f` | 聞く | 動的 |
| 43 | `cat <<EOF > f` | 断る | heredoc + 書く |
| 44 | `crontab -l` | 通す | `-e` `-r` や file は断る |
| 45 | `dig x` / `nslookup x` / `ping -c1 x` | 通す | 読む（外へ出るが変えない） |

表は **許可リスト**（先頭語 → 規則）。表に無い先頭語は「聞く」。

### 2.5 main への送信
流れ: 利用者「main に送って」→ sub が文をまとめ `send_to_main(text)` → center は**画面に確認の card**（文の全文 + 「送る」「直す」）を ask として出す（既存 ask の部品、新しい kind `send_to_main`）→ 1 tap で確定 → center が main の会話へ `user_message` を入れる。
- 印: `from: {kind:"temp-chat", label:"一時チャット"}`。main の画面では他人の発言と同じ「peer」風の吹き出し。本文の頭に `[一時チャットより]` を足す（claude の目に印が要るので）。
- main が動いている途中: 今の「待ち」（queued: true、turn の切れ目で入る）に乗せる。main が眠り・停止なら送れず、card に理由を出す。
- 1 回の sub で 1 つずつ送る（連投しない）。利用者が頼んでいない `send_to_main` は system 指示で禁止。確認 card が**最後の関門**（モデルの判断に頼らない）。

### 2.6 寿命（状態）
```
 (none) --open--> starting --ready--> active
 active --画面が消えた/切断/読み直し(unsubscribe, 購読 0)--> parked(10分タイマ)
 parked --同じ session に戻って subscribe--> active
 parked --10分--> closing
 active/parked --「戻る」/一覧へ/別 session へ(closeTemp 明示)--> closing
 closing --stdin 閉じ→TERM→KILL, token revoke, hub buffer 捨て--> (none)
 center 再起動 --> 全部 (none)（process は parent-watch で死ぬ。起動時に `#temp` の孤児を掃除）
```
- 「戻る」「一覧」「別 session」は画面が `closeTempChat(session)` を**明示で**呼ぶ。読み直し・通信切れは呼ばない（購読が 0 になるだけ → parked）。
- 上限: 1 session 1 つ、center 全体で 4 つ（超えたら最も古い parked を閉じる。それでも無ければ open を拒否）。掃除: 30 秒毎の timer 1 つ（loop でなく registry の単発 timer）+ center 終了時に全閉じ。
- `closeTempChat` が取りこぼされても 10 分で消える（保険）。

### 2.7 残さない物
- 外部記憶: temp の鍵は `memory-events` の入口で弾く。sub の MCP にも書く側が無い。
- messenger: 登録しない（cap 名を取らない）。
- 引継ぎ・一覧の行・rec: 作らない。
- **history-import の衝突**: sub は `--session-id <uuid>` を center が決めて起動し、`TempChat.claudeSessionId` に持つ。`latestClaudeSessionId`（最新 mtime で選ぶ）は sub が在ると main の再開で sub の transcript を掴みうるので、(a) 選ぶ時に temp の uuid 一覧を除外する、(b) sub に `CLAUDE_CONFIG_DIR` は変えず、`--no-session-persistence`（claude -p が持つなら）で transcript を書かない。持たない版なら (a) のみ + 閉じる時に `<uuid>.jsonl` を削除（自分が作った物だけ）。(a) は必須、(b) は在れば。
- 添付: 置き場は `<workspace>/<session>/attachments/` のまま共有（temp 専用に分けない）。sub が見るだけで消さない。分割 upload の鍵が session 名なので、temp では `session` を実名で送り、`tempOf: true` の目印は不要（添付は main の物と区別しない）。

### 2.8 graphql / protocol（互換）
- 追加のみ。既存の `session: String!` に **`session: "<name>#temp"`** をそのまま渡せる（conversation 購読・page・sendMessage・interrupt・answerAsk・pendingAsks）。**resolver 側で `#temp` を見て temp の hub/supervisor に回す**。
- 新規 mutation: `openTempChat(session: String!): TempChatInfo!`（`{key, state, claudeSessionId?}`）、`closeTempChat(session: String!): Boolean!`。新規 query: `tempChat(session)`（状態）。
- 古い center: schema に `openTempChat` が無い → 画面は `capabilities`（`schema-types.ts:294` の機能の印）に `temp-chat-v1` が在る時だけ釦を出す。古い web + 新しい center: 釦が出ないだけで何も壊れない。`#temp` 付きの鍵を知らない古い store が受けても、ただの別 session 名として扱う（一覧に出ないので現れない）。
- protocol の版: 上げない（機能の印で足りる。`ClientRef.kind` は緩い文字列なので `temp-chat` を足しても古い画面は peer 風に出す）。
- codex: `temp-chat-v1` は claude の session にだけ立てる。codex は `codex-launch.ts` に read-only の sandbox 指定が在るか未調査（要確認）。**初めの版は釦を出さない**。

### 2.9 画面
- 釦: `Composer.vue` のクリップの隣。吹き出し icon、44px、`aria-label="一時チャットを開く"`。スマホはフォーカス無しの 1 段・2 段の両方で出す（StatusBar の give-way の規則と別枠: 釦は入力欄側）。PC もクリップの隣。
- 開く: `openTempChat` → 会話の枠が `ConversationView :session="key"` に替わる（スマホは全画面）。上の帯「一時チャット」+「戻る」。色は別の変数（例: 琥珀の帯 + 枠線）で常設と見分ける。Composer・写真・割り込み・許可・ctx 棒は今の部品に `session=key` を渡す。ctx 棒・StatusBar は `info` を session 実名から引く物は main の物にならないよう、`key` から実名を分解して表示は sub の context を使う。
- URL: `/s/<name>?temp=1`。開くと `replaceState` ではなく **`pushState`**（端末の「戻る」= 一時チャットを閉じる = `closeTempChat`）。読み直し: `?temp=1` が在れば `openTempChat` を再度呼ぶ（parked なら続きから、捨てられていれば新規）。PC は同じ（枠が替わる。URL は同じ規則）。別 session へ移る・一覧へ → `closeTempChat`。
- `closeTempChat` は beforeunload では呼ばない（読み直しと区別が付かない。10 分の保険に任せる）。

### 2.10 危ない所
| 抜け道 | 起きる事 | 手当て |
|---|---|---|
| 判定の解析漏れ（未知の構文: `$'…'`、`{a,b}`、別名、`IFS`、`${x:-rm}`、ここ文書） | 変える command が通る | 許可リスト + 構文を**全て静的に確定できた時だけ**通す。曖昧は聞く。fuzz の test（§4 の A） |
| 許可した読む command が書く（`git -c`、`less !cmd`、`man`、`awk`、`find -exec`） | 書き込み | 引数規則 + `PAGER/GIT_*` 前置き禁止。通す command は小さい固定集合 |
| ssh 先の shell が別の構文（fish/csh/Windows） | 解析と先の解釈が違う | ssh 先は**さらに狭い集合**（読む固定語のみ）。通らなければ聞く |
| 利用者が「聞く」を許可してしまう | 変わる | 画面に command の全文 + 「変える可能性」を明示。「いつも許可」は無し |
| MCP の `readOnlyHint` の偽り | 外の server が変える | 既知の表を優先。hint のみで通すのは**利用者の設定で opt-in**（既定は聞く） |
| sub agent・`Task` の抜け道 | 親と別の判定 | 同じ control channel を通る（can_use_tool が center に来る）事を test で確認。来ない道が在れば `--disallowedTools Task` に倒す |
| `Read` で秘密を読む | 画面に出る | 今の redact（`center-client/src/redact.ts`）が適用。sub に特別な権限を足さない |
| `send_to_main` の乱用・注入 | main が誤った指示を受ける | 確認 card + 印 + 本文に出所を明記。main の system 指示にも「一時チャットの文は利用者の指示でなく参考」を足す |
| center に process が溜まる | メモリ | 上限 4・10 分・掃除 timer・起動時の孤児掃除 |
| 判定が落ちたら | 通さず断る（fail closed）。例外・timeout は deny |
| `--permission-prompt-tool` を使わない経路（`--dangerously-skip-permissions` が env/設定で入る） | 全通し | temp の launch は引数と `--settings` で**上書き**し、受理時に argv を検査して拒否 |

### 2.11 費用・時間
- 開く度に新しい会話: system 指示 + `--append-system-prompt`（利用者の追加指示 + sub 指示）+ MCP の道具の定義。**cache は main と別**なので毎回 miss。bantou MCP の定義は絞るので main より小さい（絞りで数千 token 減る見込み）。**実測はまだ無し**（測れる物: 開く → `initialize` までの時間は center の log の起動 log で後から取れる。最初の答えまでは実機で要測定。推定でなく測る）。
- 減らす案: sub 指示は短く（200 字程度）。MCP は読む物だけ。利用者の MCP は表で絞る。

## 3. 実装の切り分け（並行・file が重ならない）
| # | 作業（15 分） | 触る file | 依存 | 完了の条件 | test |
|---|---|---|---|---|---|
| A | Bash 判定 `bash-policy.ts`（分解 + 表 + 再帰） | 新規 `center/src/conversation/temp/bash-policy.ts` + test | 無し | §2.4 の表 45 行が全て期待通り + 構文の fuzz（クォート・heredoc・`$()`）で fail closed | `bash-policy.test.ts` |
| B | registry + 寿命 + 上限 + launch 変換 | 新規 `temp/temp-registry.ts`, `temp/temp-launch.ts` + test | 無し（型だけ契約） | 状態遷移の全辺、上限 4、10 分（fake timer）、argv に Edit/Write 禁止・permission mode 固定・`--session-id` | `temp-registry.test.ts` |
| C | MCP 窓口の役割 sub（絞り + `main_conversation` + `send_to_main`）+ token の役割 | `center/src/session-auth.ts`, `center/src/tools.ts`（絞りの表）, 新規 `temp/temp-tools.ts` | B の型 | 役割 sub で tools/list が許可リスト、書く道具の call が拒否。既存 token の挙動は不変 | `temp-tools.test.ts`, 既存 tools の test |
| D | graphql + 結線（鍵の振り分け・capabilities・history-import の除外・memory/messenger の弾き） | `graphql/schema-conversation.ts`, `graphql/resolvers/conversation.ts`, `conversation/history-import.ts`（latest の除外だけ）, `sessions.ts`（結線 1 箇所）, `capabilities` | A,B,C の export | `#temp` の購読・送信・割り込み・許可が通る。古い鍵の無い center で釦が出ない。main の resume が sub の transcript を掴まない | `temp-graphql.test.ts`, 既存 conversation の test |
| E | 画面（釦・枠の替え・帯・URL・閉じる呼び出し） | `ui/components/conversation/Composer.vue`, `ConversationView.vue`, `StatusBar.vue`（key の分解のみ）, 新規 `ui/composables/useTempChat.ts`, `web/app/pages/s/[name].vue`, `PhoneSessionPage.vue` | D の graphql の型（先に schema だけ合意） | 44px 釦、帯、戻る = close、読み直しで続き、スマホ 1 段・2 段で出る | `ui/test/temp-chat.test.ts`、e2e（matrix） |
| F | main への送信（card・印・待ちへの乗せ） | 新規 `temp/send-to-main.ts`、`ui/components/conversation/AskCard.vue` に kind 1 つ、`types.ts` の ask の kind 追加 | B, C | 確認 card → 1 tap → main に `from.kind=temp-chat` の user_message。busy 中は queued。停止中は理由 | `send-to-main.test.ts` |

重なり: `sessions.ts` は D だけ、`tools.ts` は C だけ、`AskCard.vue`/`types.ts` は F だけ。E と F は `ui/components/conversation/` を触るが file は別。

## 4. 利用者に決めてもらう点
1. **curl など「外へ出るが変えない」command の扱い**: 今の推奨は「毎回 画面で聞く（allow 済みの host だけ通す）」。変わる事: 状況確認で `curl` を使う度に 1 tap の確認が出る。代案は「GET の読みだけ自動で通す」（楽だが外の host へ接続する事は通る）。推奨は聞く（安全側。慣れたら host の許可リストを足せる）。
2. **利用者が足した MCP の既定**: 読むだけか分からない道具は「画面で聞く」を推奨（`readOnlyHint` は開発者の自己申告なので）。変わる事: wiki 等で初回に確認が出る。代案は hint を信じて自動で通す。

## 2.12 PreToolUse の関門（D2・第一の関門）
- 実装: `center/src/temp/tool-gate.ts`（judgeTool・handleGate・gateHookEntry）、`temp/gate-hook.mjs`（hook 本体）、`temp/temp-ps.ts`（ps による孤児掃除の道具）。
- 経路: `--settings` の hooks.PreToolUse（matcher `*`、command hook）→ gate-hook.mjs が env の `BANTOU_TEMP_GATE_URL`・`BANTOU_TEMP_GATE_KEY`・`BANTOU_SESSION_TOKEN`（sub の token）で center へ POST。token は env だけ（argv・log・エラー文に出さない）。
- fail closed: 届かない・時間切れ(10s)・非 200・壊れた JSON・形違い・env 無し・入力壊れ、全部 exit 2。deny も exit 2（理由は stderr）。allow/ask は JSON（permissionDecision）で exit 0。
- 外されない事: `--settings` は user・project・local の設定より強いので `disableAllHooks:false` を固定し、permissions.allow は外す（hook の deny は allow 規則より強い）。managed settings の `allowManagedHooksOnly` は center からは外せない（塞げない道として残る）。
- sub agent: hook は同じ process の子の道具呼び出しにも走る。

## D18: skill・slash command の中の command、option の位置の展開、zsh

- **skill・slash command の中の `` !`cmd` `` ・```` ```! ````** は PreToolUse の hook を通らずに走る（Skill の道具でも、発言の先頭の `/probe` でも）。tempSettings が `disableSkillShellExecution: true` を固定し（利用者の値を上書き）、checkTempArgs は無い起動を断る。
- この設定を知る最小の版は **2.1.347**（CHANGELOG・`--help`・binary の表で確かめられず、指示により「2.1.347 以上」を知っている版とする）。起動の時に `claude --version` を見て、知らない版・読めない版では Skill を `--disallowedTools` に足し、`/` で始まる発言を全部断る（理由を画面に出す。`sendMessage` が badInput）。
- 新しい版でも、権限・関門・設定・接続を変え得る組み込みの command（/permissions /hooks /add-dir /mcp /plugin /config /model /login /agents /allowed-tools ほか）と、会話の操作（/clear /compact など。一時チャットは閉じると残らない）は断る。それ以外（利用者の skill・command）は通す。中の command は走らず、道具は関門を通る。
- Bash の判定（bash-policy）: `printf` の最初の引数、危ない option（書く・送る・実行する）の在る command の option の位置（`--` の前）に先頭の決まらない展開が来る時は ask。`ls $DIR`・`grep $PAT file` など危ない option の無い物は allow のまま。
- zsh の構文（macOS では利用者の shell）: 括弧つきの glob・語に続く括弧、`=` で始まる語、`~[…]`、`${(…)}`・`$x[…]`、precommand（noglob・command・builtin・exec・`-`）、repeat・foreach・always・短い for、`&|`・`&!`、history の `!`、`$'…'` の特殊な escape・`$"…"`、`#` の comment に区切りや展開が在る形などは ask。両方の shell で同じに読める物だけを allow にする。

## OS の壁（2 枚目の壁。macOS の sandbox）

Bash の判定は command の文字列を読むので、読み違いが残る（本物の shell で流すと、通した 14,412 個のうち 386 個で file が書かれた）。判定が誤っても、OS が書き込みを止める。

- 実装: `center/src/temp/temp-sandbox.ts`（profile・包む関数・TMPDIR・開く前の確かめ）、結線は `temp-chats.ts` の spawn（`checkTempArgs` の後）。
- 形: claude の process 全体を `/usr/bin/sandbox-exec -p <profile> <claude> …` で起こす。Bash の道具・sub agent・hook・stdio の MCP は claude の子なので、全部中に入る。sandbox-exec は同じ pid のまま claude に替わるので、停止・孤児掃除は変わらない。
- **OS ごと**: macOS だけ。ほかの OS は今までどおり判定だけで動く（Linux の sandbox は次の版）。macOS で用意できない時（sandbox-exec が無い・profile が通らない・確かめで外に書けてしまった・state dir が分からない）は、**開かずに理由を返す**。
- 開く前の確かめ（約 20ms）: 同じ profile で、TMPDIR の外に書けず、TMPDIR に書ける事を見る。

### 書ける所（ほかは全部止まる）

| 場所 | 理由 |
|---|---|
| `/dev/null`・`zero`・`tty`・`stdout`・`stderr`・`fd/*` | 出力の捨て場所・fd の複製 |
| `<state dir>/temp-chat-tmp/<id>/` | 一時チャット専用の TMPDIR（700）。`TMPDIR`・`TMPPREFIX`・`CLAUDE_CODE_TMPDIR`・`npm_config_cache` を向ける（利用者の settings の env で変えられないよう `--settings` でも固定）。閉じる時と center の起動の時に消す |
| `<claude の設定 dir>/session-env/<id>/`、`…/projects/*/<id>/` | claude が Bash の env・大きい出力を置く。閉じる時に消す |
| `/private/tmp/sh-thd-<数字>`、`/private/tmp/diff.<英数字>`（普通の file だけ） | bash 3.2（`/bin/sh`・`man`・`brew`）の here-document と `diff <(…) <(…)` が、TMPDIR を見ずに作ってすぐ消す |

増やす時は「そこに書かれた物を、壁の外の別の session が読んで動かないか」を先に見る。次は**わざと許していない**:

- `~/.claude/.oauth_refresh.lock`・`.credentials.json`・keychain の file: 中の claude が token を更新すると、新しい token を保存できず（keychain の file は呼んだ process が書く。実測）、main の login まで切れる恐れがある。lock を作れない claude は更新を試みない（実測: 更新の host への接続が 0 回）。利用者の http の MCP の OAuth も同じ（`mcp-refresh-*.lock`。偽の server で実測: 壁なしは token が替わり、壁の中は更新しに行かない）。その為、切れた token の MCP は、main が更新するまで一時チャットでは繋がらない。
- `~/.claude/shell-snapshots/`: 各 claude が Bash の前に読み込む。書けると main の Bash で走る command を仕込める。その為、一時チャットの Bash は login shell（`zsh -l`）で走り、`.zshrc` の alias・関数と、claude が付ける `rg` は無い（PATH は center が login shell から取って渡すので同じ）。
- `~/.claude` の settings・skills・commands・plugins・CLAUDE.md・ほかの会話の記録、project の dir、`.git`（`GIT_OPTIONAL_LOCKS=0` で `git status` は index を書きに行かない）、`~/.ssh`（known_hosts）、shell の rc と履歴、LaunchAgents、state dir の残り。

### file の外

- 止める: 外の process・別の一時チャットへの signal、task port、launchd への登録・停止（`launchctl submit・load・bootout・kill・setenv`）、`open`（LaunchServices）、Apple Events（`osascript` で app を動かす）、`defaults write`、管理者の許可の取得、system・nvram を変える側。hard link は TMPDIR の中どうしだけ。
- 止めない: 読み取りと network（ssh・curl の GET・git の読み取りが要る）。
- `ps`・`top`・`traceroute` は setuid で、壁の中では起こせない。file を書く道が無いので、この 4 つ（traceroute6 を含む）だけ壁の外で走らせる。

### 動かなくなる command

- `launchctl list` は空になる（何も止めない sandbox でも同じ。launchd の決まり）。`launchctl print gui/$(id -u)` は動く。許すには launchctl を壁の外で走らせるしかなく、任意の command を外で走らせる道になるので許さない。system の指示で claude に伝える。
- `crontab -l`・`atq`（setuid で、書ける道具）。
- 利用者が claude 自身の sandbox（settings の `sandbox.enabled`）を使っていると、入れ子にできず Bash が全部失敗する（exit 71）。壁で包む時は、`--settings` で `sandbox.enabled: false` に固定する（外側の壁の方が狭いので緩くならない）。

### 残る穴（判定だけが守る）

- network と socket の先に頼む道: 手元の service への POST、`docker`・`tmux` の socket、`ssh localhost`、`git push`・`gh` などの外の service。
- clipboard・音量・画面など、file でも process でもない物。
- access token が切れている時に、main がまだ更新していないと、一時チャットは認証の誤りになる（main が更新すれば直る見込み。実際の期限切れでは見ていない）。
- `/private/tmp` の上の 2 つの形の名前の、ほかの process が使っている瞬間の一時 file。

## 開くのを遅くする物（0.1.107 で開けなかった件）

- claude は initialize に答える前に、`--plugin-dir` の plugin の SKILL.md などを全部読む。center が渡す plugin（参照フォルダの skill）は symlink で、先が network の mount（NFS・FUSE）だと、読み取りが 30 秒（initialize の上限）を超える事が在る。壁の有無は関係しない（実測）。additionalDirectories に入れるだけなら読まない。
- 直し: `center/src/temp/temp-refs.ts`。別の process が `*.md`（1 MiB まで）と plugin.json を `<state dir>/temp-chat-refs/` へ写し、一時チャットには写しを渡す。待つのは 3 秒まで。間に合わなければ前の写し、無ければその plugin 無しで開き、system の指示と log に書く。写しは裏で続け（120 秒で諦める）、次に使う。center の起動の時にも写す。置き場は壁の外の state dir なので、一時チャットからは書けない。
- 一時チャットの起動の組み立ては、参照フォルダに触らない（`ReferencePlugins.current`。mount が止まっていると center ごと止まるため）。
- つながらない MCP は開くのを止めない（claude が裏でつなぐ）が、最初の答えが接続の上限（既定 30 秒）まで遅れる。一時チャットでは env `MCP_TIMEOUT` を 8 秒にする。
- 失敗した時は、log に段・秒数・伏せた stderr の終わり・壁の拒否（原因とは限らない）を残す。center の起動の時に「一時チャットの準備: …」を 1 行残す。
