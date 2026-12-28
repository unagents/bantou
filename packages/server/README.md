# bantou-server

claude を headless（`claude -p`）で起動する常駐プロセス。messenger 経由で指示を受ける。

## 役割

- linux / mac で動く npm package（`bantou`）。`npx` で起動する。
- headless 実行層。端末多重化ツールは使わない。
- messenger broker を内蔵し、peer `bantou-server` として指示を待つ。起動時に agent-messenger の protocol `bantou` の待受としても登録する（下記「protocol 登録」）。
- bantou-desktop（`../desktop/`）など任意の messenger peer からの指示を受ける。
- 実行モデルの全体は [`../../docs/architecture.md`](../../docs/architecture.md)。要約は次の通り。
  - 同一 worker への指示は直列。別の worker は並行して走る。
  - worker の記録は cap ごとの `state.json`（`<workspace>/<cap の名前>/state.json`）に残す。
  - 起動時に、前回の実行が残した claude プロセスの回収はしない。
  - 実行方式は差し替え口（`AgentRunner`）で抽象化。claudep 方式（Agent SDK）は interface のみで未実装。

## 起動方法

```
npx bantou --config <path>
```

- `--config` 省略時は `$BANTOU_HOME`（無ければ `$HOME`）の `config.json`。そこに無く、旧既定の `~/.config/bantou/config.json` があればそれを使う（後方互換）。
- `npx bantou --version` は package.json の版を 1 行出して exit 0。
- `npx bantou --handoff-protocol` は引き継ぎ対応版であることを示す `1` を出して exit 0（旧 supervisor が引き継ぐ前に確かめる）。内部用に `--supervise` / `--serve` もある。
- それ以外の引数は exit 2。実行時エラーは exit 1。
- SIGTERM / SIGINT で実行中の claude を止め、peer 解除・broker 停止して exit 0（5 秒で打ち切り）。
- `<workspace>/server.retired` がある workspace では起動せず exit 75（退役済みの印）。

### launcher・supervisor と自己更新

- `npx bantou` で起動した bin は **launcher**（`bin/launcher.mjs`、凍結。node 組み込みのみ）。起動時に 1 回だけ同 package の `--supervise`（supervisor）を env `BANTOU_LAUNCHER_PID` 付きで起動し、以後は見張るだけ。SIGTERM / SIGINT は supervisor と、`server.lock` の `pid`（`launcher` が自分の時）へ 1 回ずつ中継する。supervisor の系列（更新で入れ替わる）が消えたら `<workspace>/server.exit`（`{launcher, code}`）の code で終わる（無ければ直下の supervisor の code、それも無ければ 1）。
- supervisor（`--supervise`、Nitro は読まない）は常駐本体（`--serve`）を子に 1 本だけ持つ。SIGTERM / SIGINT は子の process group へ中継する。supervisor の PID は更新で**変わる**（新版の supervisor に引き継ぐ。下記）。launcher の PID は変わらない。子だけ入れ替える従来の更新（引き継ぎ非対応の版へ）では supervisor の PID は変わらない。
- 二重起動の防止: `<workspace>/server.lock`（`{pid, version, started_at, launcher?, child?, next?}`）を supervisor が排他作成する。`pid` は supervisor 自身。生きている pid（または引き継ぎ中の `next.pid`）があれば `既に起動中 pid=...` / `引き継ぎ中 pid=...` で exit 1（launcher も exit 1）、死んだ pid なら取り直す。`--serve` は env `BANTOU_SUPERVISOR_PID` が lock の `pid`（引き継ぎの試行中は `next.pid`）と合わなければ exit 1（手起動を防ぐ）。最後の砦は broker / mcp の port bind 衝突。
- 版をまたぐ取り決めは変えない（変えるなら後方互換を保つ）: launcher と supervisor の間（config の workspace、lock の `pid` / `launcher`、`server.exit` の `{launcher, code}`、信号の中継、`BANTOU_LAUNCHER_PID`）、supervisor と子の間（`--serve`、`BANTOU_SUPERVISOR_PID`、`server.lock` / `server.ready` / `update.json`、更新時の exit 0）、supervisor 同士（`--handoff-protocol`、`--supervise`、`next` の形、`BANTOU_HANDOFF_TOKEN`）。
- 0.3.0 以前の server（launcher を持たず supervisor が最初の版のまま残る）から、この仕組みへは一度だけ手で起動し直す。0.3.0 の supervisor の下でも新版の子は動く（子だけ入れ替わる）が、supervisor は 0.3.0 のまま。

## config.json

```json
{
  "workspace": "/path/to/workspace",
  "broker": { "port": 7901, "bind": "127.0.0.1", "discovery": "on", "token": "" },
  "mcp": { "port": 7902, "bind": "127.0.0.1" },
  "session": {
    "claude": "claude",
    "permissionMode": "auto",
    "timeoutMs": 1800000,
    "maxParallel": 6,
    "allowedTools": [],
    "disallowedTools": [],
    "extraArgs": [],
    "capBashSandbox": false,
    "env": {}
  }
}
```

| キー | 必須 | 既定値 | 内容 |
|---|---|---|---|
| `workspace` | 任意 | config.json のある dir | workspace フォルダの絶対パス。省略すると config.json のある dir が root になり、その場合 `session.env.CLAUDE_CONFIG_DIR` の既定は `<root>/.claude`（専用ユーザーの HOME を root にする構成。`../../docs/ops/server-install.md`） |
| `broker.port` | 任意 | `7901` | broker の HTTP port。0..65535 の整数。0 はランダム |
| `broker.bind` | 任意 | `127.0.0.1` | broker の bind アドレス |
| `broker.discovery` | 任意 | `"on"` | UDP discovery の応答。`"on"` か `"off"` |
| `broker.token` | 任意 | `""` | Bearer token。空は認証なし |
| `mcp.port` | 任意 | `7902` | `/mcp` の HTTP port。0..65535 の整数。0 はランダム（e2e 専用。worker は起動時に URL を受け取り cap より長く生きるため、通常は固定 port） |
| `mcp.bind` | 任意 | `127.0.0.1` | `/mcp` の bind アドレス |
| `session.claude` | 任意 | `claude` | claude 実行ファイル |
| `session.permissionMode` | 任意 | `auto` | `--permission-mode`。`acceptEdits` / `auto` / `bypassPermissions` / `manual` / `dontAsk` / `plan` |
| `session.timeoutMs` | 任意 | `1800000`（30 分） | 1 回の実行の打ち切り時間。正の整数。超えたら SIGKILL |
| `session.maxParallel` | 任意 | `6`（CPU 数に依らない） | 同時に動かす worker の数（reply の起こし直しも数える）。1〜32 の整数（外れていれば起動の読込で error）。center から protocol の `max-parallel`（2.4.0）で変えられる: server は config.json のこの key を書き換え（`null` は key を外して既定に戻す。他の key・字下げ・権限はそのまま。同じ dir の一時の file に書いて rename）、再起動なしで次に worker を起こす判断から効かせる。下げても動いている worker は止めず、上げたら待ちをすぐ起こす。今の値は server-info の答えの `maxParallel`（`setting`・`default`・`effective`） |
| （負荷の制限） | — | CPU 数 × 2 | 設定の項目ではない。1 分の負荷平均がこれを超えている間は、空きが在っても新しい worker を起こさない（待ちは timer で見直す） |
| `session.allowedTools` | 任意 | `[]` | 空でなければ `--allowedTools` に渡す。文字列の配列 |
| `session.disallowedTools` | 任意 | `[]` | 空でなければ `--disallowedTools` に渡す。文字列の配列 |
| `session.extraArgs` | 任意 | `[]` | `--` の前にそのまま付ける追加引数。文字列の配列。`--settings` の後ろに並ぶため、同じ指定が重なれば extraArgs が後勝ち。server は worker の起動に `--settings` を 1 つ付ける（remember の plugin を無効・sandbox の設定。`session.capBashSandbox` の行）。extraArgs に別の `--settings` を入れると、後に在る方が効き、server が付けた設定は効かなくなる（server は extraArgs の中身を見ない。弾きも混ぜもしない）。この「後に在る `--settings` が効き、前の物は効かない」は確かめていない |
| （launch の `workerArgs`） | — | — | 設定 file の項目ではない。center の画面（center 共通の設定「worker の claude に足す引数」）で書いた引数が、launch の `workerArgs`（protocol 2.3.0、文字の配列）で届く。extraArgs の直後、`--model`・`--session-id` / `--resume`・`--` の前に付く（同じ指定が重なれば workerArgs が extraArgs に後勝ちし、launch の model が workerArgs の `--model` に後勝ちする）。reply の起こし直しでも、その worker を launch した時の workerArgs を付ける（cap の `state.json` の `worker_args`）。server は中身を見ない（弾きも混ぜもしない）。2.2.0 までの center の launch には無く、その時は付けない |
| `session.capBashSandbox` | 任意 | `false` | server が起こす worker の `claude -p` の Bash sandbox。`false` は `--settings` に `{"sandbox":{"enabled":false}}` を入れて切る（新規・resume とも）。`true` は入れず、sandbox は project・local の設定のまま（user の settings.json の sandbox は読まれず効かない。sandbox が有効だと、sandbox 下の Bash が起動した子は、その Bash を持つ claude の終了で消える。この実測は server が cap を起こしていた時の物で、worker で同じ事が起きるかは実測していない）。真偽値。どちらの時も `--settings` には `{"enabledPlugins":{"remember@claude-plugins-official":false}}` が入り、worker に remember の plugin（cwd に `.remember/` を書く）を効かせない（D54。worker の起動に `--setting-sources project,local` を付けるので、user の設定（`CLAUDE_CONFIG_DIR` の settings.json）の plugin・hook・設定は worker に効かない。project と local の設定の値は file のまま効く） |
| `session.env` | 任意 | `{}` | spawn する claude に追加で渡す環境変数。文字列値のオブジェクト。bantou-server 自身の環境変数に上書きで合成する |
| `extraMcp` | 任意 | `{}` | cap / worker に追加で載せる手元の stdio MCP の道具。`{ "<name>": { "command", "args", "env", "targets" } }`（下記「追加の MCP（extraMcp）」） |
| `openspecUrl` | 任意 | なし | openspec-mcp の URL（query は付けない）。launch の schema が在る時、worker の mcp-config には `?schemaSource=<schema の url>` を足して渡す（openspec-mcp 10.0.0 の接続 URL 方式。`x-schema-discovery` の header は付けない）。無ければ openspec を足さない |

center から `session.maxParallel` を変える時は、config.json の dir に server を動かす user が書ける必要がある（一時の file をそこに作って rename する。config.json が symlink なら本体の dir）。書き換えで保つ書式は字下げ（と末尾の改行）だけで、それ以外の空白や改行の位置は整え直される。

- `broker` / `mcp` / `session` / `update` は省略可。書く場合はオブジェクト。
- LAN に公開するには `broker.bind`（例 `0.0.0.0`）を明示する。その場合は `broker.token` の設定を推奨する。
- 例: claude の設定 dir を別の場所にする時は `"env": { "CLAUDE_CONFIG_DIR": "/home/<user>/.claude-agent" }` を指定する（`~` は展開されないので絶対 path で書く）。
- 旧 `session.command` は廃止。残っていると起動時にエラーになる。`session.claude` を使う。
- worker の claude（とその子の extraMcp の道具・worker が叩く npx）には、server を起動した npx が自分の起動のために入れた変数を渡さない（`server/worker/child-env.ts`）。外すのは何を実行するか・どの npm が実行したかを表す物（`npm_config_package` / `call` / `yes` / `workspace` / `workspaces` / `include_workspace_root` / `user_agent` / `npm_version` / `node_gyp` / `global_prefix` / `local_prefix`、`npm_command` / `npm_execpath` / `npm_node_execpath` / `npm_lifecycle_*` / `npm_package_*`）。残すと子の `npx -y <pkg>@<版> ...` が `npm_config_package` を `--package` として読み、`<pkg>@<版>` をコマンドとして探して失敗する。registry（scope 別を含む）・認証・proxy・userconfig・cache・prefix など取得元と取得の仕方の設定、npm_ で始まらない変数は残す。`session.env` に書いた物はそのまま渡す。server 自身の env は変えない（自動更新の npx は従来どおり）。

### 追加の MCP（extraMcp）

```json
{ "extraMcp": { "fetch": { "command": "npx", "args": ["-y", "some-mcp-package"], "env": {}, "targets": ["worker"] } } }
```

- 手元で動く stdio の道具だけ。`command`（必須・空でない文字列）、`args`（文字列の配列、既定 `[]`）、`env`（文字列値のオブジェクト、既定 `{}`）、`targets`（`"cap"` / `"worker"` の重複なし非空配列、既定は両方）。`url` / `headers` など他のキーは拒否する。鍵を要する接続はここでは扱わない（center が持つ）。
- `<name>` は英数字・`_`・`-` のみで `__` を含まない。`bantou`（server 自身の MCP）と同名は config の読込時に拒否する（既存を優先）。
- `targets` に含めた側の MCP の定義（`--mcp-config` に渡す JSON の文字列）にだけ載り、その側の `--allowedTools` に `mcp__<name>` を足す。含めない側には載らない。定義は file にせず起動の引数で渡すので、`env` に書いた値も引数に出て、同じ host の `ps` で読める（決定 D9 のとおり。手当ては無い）。
- openspec-mcp には schema の url だけを接続 URL の `schemaSource` で渡す。launch の schema に `headers` が在っても openspec には渡さない（`x-schema-discovery` の header は付けない）。
- 設定を変えたら server の再起動で反映（次の cap / worker の起動から）。

## workspace レイアウト

`<workspace>` は config の `workspace`（省略時は config.json のある dir = root）。root 構成では config.json・`.claude` などもこの dir に同居する。

```
<workspace>/
  config.json                        root 構成の config（`workspace` 省略時。明示指定の構成では別の場所）
  server.log / server.lock / server.ready / server.exit / update.json  常駐の記録と更新の状態
  broker.json                        broker の状態ファイル
  centers.json                       center の居場所の覚え（center の名前ごとの最新の候補。0600）
  pending-jobs.json                  停止・再起動・想定外の終わりをまたぐ queue の待ち（待ちが変わるたびに書く。在る時だけ。0600）
  <cap の名前>/                      cap の path（cap の名前 = launch の parent-id）
    state.json                       その cap の worker の記録（worker ごとに 1 項目。server が書く・読む。0600）
    jsonl/<worker-id>.jsonl          worker の claude の生出力（起こし直しでも同じ file に追記）
    origin/                          cap の repo（cap に 1 個。最初の prepare_workspace が clone か git init で作る。HEAD は branch から外す）
    <worker-id>/                     worker の dir（claude の cwd。起こし直しも同じ dir。launch では空。prepare_workspace がそのまま origin の worktree にする）
```

- 起動時に `<workspace>` が無ければ作る。cap の path・worker の dir・`jsonl/` は launch の時に作る。
- worker の MCP の定義と system prompt は file にせず、起動の引数で直接渡す（`--mcp-config <JSON の文字列>`・`--append-system-prompt <文>`。新規・resume とも同じ）。
- worker の claude には `--setting-sources project,local` を付ける（新規・resume とも。値は引数 1 つ。`--settings` の後、`session.extraArgs` の前）。worker は user の設定（`CLAUDE_CONFIG_DIR` の `settings.json`。既定は `~/.claude/settings.json`）を読まない。その為、user の設定に書いた plugin（`enabledPlugins`）・hook・`permissions`・`env`・`model` 等は worker に効かない。worker の cwd の project と local の設定、server が付ける `--settings` の値（sandbox・remember の plugin を切る設定）、`--permission-mode` 等の引数は今どおり効く。
- cap の名前（launch の `parent-id`）は `[A-Za-z0-9_-]+`。合わない launch は launch として扱わず無視する（log: `無視(parent-id が cap の名前の形でない)`）。cap の名前は重ならない前提で、重なりの手当ては無い。
- `worker_id` は `w-<hex 10 桁>`（`[A-Za-z0-9_-]+`）。
- worker の dir は空で起こす。worker は最初に `prepare_workspace`（MCP）で作業の環境を用意する（下の「prepare_workspace（MCP）」）。
- server は worker に `TMPDIR` を渡さず、`tmp/` も作らない（server の env の `TMPDIR` は、他の env と同じくそのまま通る）。
- 旧い配置（`<workspace>/workers/<worker-id>/`）の worker は新しい配置へ移さない。その worker への reply は「session-id の worker が無い」として無視し、`pending-jobs.json` の旧い path の待ちは捨てる。旧い `workers/` は消さない。

## 内蔵 broker と peer

- 起動時に broker を `broker.port` / `broker.bind` で立てる。discovery と token は config の通り。
- server 自身の messenger client は、自前 broker の URL を指名せず、agent-messenger の通常の解決（env `AGENT_MESSENGER_HOST` → `~/.agent-messenger/config.json` → UDP 発見 → ローカル fallback）でつないだ broker に peer `bantou-server` として登録する。LAN の常設 broker があればそれで動き、自前 broker には依存しない。どの broker にどの段階でつないだかは、ログの `messenger: ... broker=... (..., via ...)` に出る。
- 前回異常終了で残った自分の peer の解除は行わない（つないだ broker が heartbeat 切れの peer を自分で掃除する）。

## protocol 登録

- 接続後に `setProtocol(<protocol dir>)` で bantou protocol（name `bantou`、version は `packages/protocol/messenger/protocol.json` の通り）を登録する。ログ: `protocol 登録: bantou@2.3.0 hash=...`。終了時に `unsetProtocol`（`protocol 解除`）。
- protocol dir は npm package の `protocol/`（`scripts/copy-protocol.mjs` が `../protocol/messenger/` をコピー。build / dev / e2e / prepack の先頭で実行、`packages/server/protocol` は git 管理外）。`bin/bantou.mjs` が `NUXT_BANTOU_PROTOCOL_DIR`（runtimeConfig `bantou.protocolDir`）に設定する。
- 登録に失敗しても致命にしない。ログに出して従来の名前待受（peer `bantou-server`）で続ける。
- 受信 message の `meta.protocol` が `bantou` なら処理、meta 無しは旧形式として処理、他 protocol は無視（`無視(他 protocol)`）。返信は送信元の peer id へ `meta: {protocol: "bantou", version}` 付きで返す。
- center は `list_peers`（`protocol: "bantou"`）で server を発見できる。
- summary は `<host> <workspace>`。
- loopback 以外に bind して token が空だと、起動直後に `警告: token 無しで ...` をログに出す。

## worker 報告（MCP）

- Nitro の `/mcp`（Streamable HTTP、stateless、JSON 応答）。listener は `mcp.bind` / `mcp.port` で server が自前で立てる（preset `node-listener` は listen しないため）。起動ログ `mcp 起動: url=http://<host>:<port>/mcp` に実 URL が出る。
## bash（MCP）


| tool | 入力 | 返り値 |
|---|---|---|
| `bash` | `action`（今は `rm` のみ）、`paths`（1..100 件、各 1024 文字まで）、`recursive?` | `{"removed":["..."],"skipped":[{"path":"...","reason":"..."}]}` |

- `bash`（server が起こす worker に載る。worker の起動時に `--allowedTools mcp__bantou__bash` も付く。server は cap を起こさない）: Bash の `rm -rf` が permission 分類器に止まる問題を、範囲を server が保証する tool で避ける。任意のシェル文字列は受けず、`action` は handler 表（今は `rm`）で引く。未知の `action` と引数の形の不正（件数・長さ・型）だけ `isError`。全部拒否でも `isError` にせず `skipped` に理由を返す。
  - 範囲: 呼び出し元の worker の dir（`<workspace>/<cap の名前>/<worker_id>/`）配下だけ。worker の dir は、header の `worker_id` で cap の `state.json` の記録を引いて決める（記録の無い worker は全部拒否）。`paths` は worker の dir からの相対。cap の `state.json`・`jsonl/` は worker の dir の外なので消せない。
  - 拒否: 絶対パス・`~`・`..`・バックスラッシュ・NUL、path そのもの（`.` や空）、worker の dir の直下の `.git`（worktree の root の、origin の中の記録を指す file。`./`・末尾 `/`・大文字小文字違い・配下も。symlink を解決した後も判定。`paths.ts` の `KEEP_ENTRIES`）、realpath が範囲外のもの、他の worker の dir、worker から `worker:` 接頭辞。
  - symlink は辿らず link 自体を消す。親が範囲外を指す symlink は拒否。dir は `recursive: true` の時だけ消し、再帰削除でも symlink は辿らない。削除の直前に lstat と親の realpath を取り直す（検査の後で変わっていたら消さない）。
  - 前提（認証）: 呼び出し元は header `x-bantou-worker-id` だけで識別し、認証は無い（MCP の認証は全体で後回し）。127.0.0.1 の `/mcp` に curl できる worker が `worker_id` を偽ると、その worker の path を `bash` の `rm` で消せる。偽装でも worktree の root の `.git` と cap の `state.json` は消せない（範囲の判定で常に拒否）。将来 MCP に起動ごとの token を入れる時は `bash` も対象にする。

## prepare_workspace（MCP）

| tool | 入力 | 返り値 |
|---|---|---|
| `prepare_workspace` | `repo?`（clone する repo の URL。2048 文字まで） | `{"path":"<worker の dir>","branch":"bantou/<worker_id>","origin":"cloned"\|"initialized"\|"existing","head":"<commit>"}` |

- worker の作業の環境（cap の origin と、worker の dir の worktree）を用意する。server が起こす worker に載り、起動時に `--allowedTools mcp__bantou__prepare_workspace` が必ず付く。worker が自分で clone しないよう、`--disallowedTools Bash(git clone:*)` も必ず付く（config の `session.disallowedTools` の後ろに足す。Bash の command の形での照合なので、`cd x && git clone` のように分けられない形や `git -C . clone` までは止めない）。worker の指示文にも「最初に prepare_workspace で用意する。自分で clone しない」を入れる。
- 呼び出し元は `bash` と同じく header `x-bantou-worker-id` で決め、cap の名前と worker の dir は cap の `state.json` の記録から引く（worker は path を指定しない）。
- 動き（同じ cap の呼び出しは 1 本ずつ順に行う。別の cap は並行）:
  1. worker の dir が既にこの cap の origin の worktree なら（2 回目の呼び出し）、何も変えずに 1 回目と同じ形の結果を返す（`origin` は `existing`、`head` はその時の worktree の先頭）。
  2. worker の dir が空でなければ `not_empty`（何も変えない）。
  3. origin が無く `repo` が在る: `git clone -- <repo> <cap の path>/origin`。origin が無く `repo` が無い: `git init` の後、空の commit を 1 個作る（commit の無い repo からは worktree を作れない）。どちらも後で `git -C origin checkout --detach`。途中で失敗したら、この呼び出しで作りかけた origin は消す（残ると次の呼び出しで直らない）。
  4. origin が既に在る: 用意し直さず、fetch もしない。`repo` が origin の元（`remote.origin.url`。insteadOf で書き換える前の、clone の時に渡した値と文字列で比べる）と違えば `repo_mismatch`（git init した origin に `repo` を渡した時も）。
  5. `git -C origin worktree add -b bantou/<worker_id> <worker の dir> <起点>`。起点は、clone した origin では `origin/HEAD`、git init した origin では `HEAD`。
- `repo` の検査（合わなければ `invalid_repo`）: `https://`・`http://`・`ssh://` で始まる URL か `<user>@<host>:<path>` の形だけ。`-` で始まらない。NUL・改行・空白を含まない。local の path・`file://`・`ext::`・`git://` は受けない。
- git は shell を通さず引数の列で起こし、`GIT_TERMINAL_PROMPT=0`・stdin を閉じて端末への問いを切る。1 回の上限は 10 分（越えたら失敗として返し、cap の順番を止めない）。clone・空の commit は server の OS user の git の設定と認証で行う（repo 無しの空の commit だけは `-c user.name=bantou -c user.email=bantou@localhost` を付けて作るので、git の身元の無い host でも作られ、作者は `bantou <bantou@localhost>`。ただし server の env に `GIT_AUTHOR_NAME`・`GIT_AUTHOR_EMAIL`・`GIT_COMMITTER_NAME`・`GIT_COMMITTER_EMAIL` が在れば、それが `-c user.name`・`-c user.email` より勝ち、作者・commit した人はその値になる（git 2.43.0 と 2.53.0 で実測）。env の `EMAIL`（`GIT_` の付かない物）は `-c user.email` に負け、作者は `bantou <bantou@localhost>` のまま。origin の config には書かず、worker の commit には効かない）。
- 失敗は `isError` で `{"error":"<種類>","message":"<1 行の文>"}`。種類は `not_empty`・`invalid_repo`・`repo_mismatch`・`clone_failed`（git の error の最後の行を添える）・`git_failed`（失敗した段と git の error の最後の行を添える。記録の無い worker、server の起動中を含む）。URL の認証の値（`scheme://user:pass@` の userinfo、query・fragment）は `***` に伏せる。伏せるのは、`clone_failed` の文（workspace の clone の失敗）と、`git_failed` のうち git の段の失敗の文（`step()` の所）だけ。`PrepareError` でない例外を `git_failed` で返す経路（mcp の `prepare_workspace` の catch）は、伏せる処理を通らない。
- 範囲の外: origin の削除、worker の dir を消す事、git の使い方（fetch・merge・push）。道具の役目は origin と worktree を用意する所まで。
- 前提: git 2.36.1（仕様の実測）・2.43.0（実装の test）で上の手順（clone、init + 空の commit、checkout --detach、既に在る空の dir への `worktree add -b`、同じ branch を 2 つの worktree で出せない事）を確かめた。

## center の居場所（worker の tracker の宛先）

worker の tracker は、状況の 1 行を center の `/ws/worker` へ直接書く。宛先は center が申告する（bantou protocol 2.1.0 の `center` = `hosts`・`port`・`token`。設計は `docs/design/protocol-center-endpoint.md`）。

- 覚え方: center の名前（message の送り主）ごとに最新の `center` を 1 個（`<workspace>/centers.json`。再起動をまたぐ）。launch の `center` と `center-info` のどちらで来ても置き換える。`center` の無い launch（旧い center）を受けたら、その center の覚えを消す。形が崩れた `center` の launch は捨てず、log を 1 行出して、`center` の無い launch と同じに扱う（`ws` で動かす）。名前が空の送り主の物は覚えない。
- 繋ぎ方: tracker は繋ぐたびに「覚えている最新の候補 → cap の `state.json` のその worker の記録の候補 → 無ければ launch の `ws` 1 個」を使う。候補の全部へ同時に ws を開き、最初に開いた 1 本を使って残りを閉じる。開けなかった候補は 5 秒ごとに試し直す（上限は無い）。覚えが置き換わると、動いている worker の tracker は、使っている宛先が新しい候補に無ければその接続を閉じて、すぐ新しい候補で繋ぎ直す（log: `tracker: 候補が置き換わったので繋ぎ直す`）。「全部に繋げない」は、1 巡で開いた試行が全部終わった時点で見る（返らない候補の OS の待ちは待たない）。answer / approve / reject の起こし直しも同じ（center の名前の無い旧い記録は、reply の送り主を center の名前として使う）。
- 聞き直し: server は center へ `center-info`（`center` 無し）を送って最新の居場所を聞く。契機は「server の起動時（覚えている center の全部へ）」と「覚えている候補の全部に繋げなかった時」だけ。1 回聞いた center には、その center に繋がるか、覚えている候補が変わるまで聞き直さない。`ws` 1 個だけの旧い center には聞かない。
- log: `center の居場所を覚えた: center=<名前> hosts=[…] port=…`、`tracker: ws が開いた: ws://<host>:<port>/ws/worker?***`、`tracker: center の候補の全部に繋げない: …`、`center-info を聞いた（起動時 / 候補の全部に繋げない）: to=<名前>`。token は出さない。

## state.json

`<workspace>/<cap の名前>/state.json`。cap ごとに 1 file で、その cap の worker の記録を並べる。

```json
{
  "workers": [
    {
      "worker_id": "w-0123456789",
      "session_id": "0b6f...-uuid",
      "parent_id": "cap-1",
      "ws": "ws://…",
      "center_name": "bantou-center-…",
      "center": { "hosts": ["…"], "port": 7910, "token": "…" },
      "model": "sonnet",
      "last_started_at": "2026-10-28T05:00:00.000Z",
      "last_finished_at": "2026-10-28T05:01:10.000Z"
    }
  ]
}
```

- 書くのも読むのも server（1 process）。worker ごとの処理は並行に走るので、cap ごとにメモリに持ち、順に書く（`centers.json` と同じ形。file の lock は使わない）。cap の file は初めて使う時に 1 回だけ読む。
- 書き込みは tmp ファイルへ書いて rename する。mode は 0600（ws の token が生で入る。2.1.0 の center から来た launch では、schema の `Authorization` の値も生で入る）。
- 壊れた項目（形の不正・別の cap の記録）は読み飛ばし、他の worker の記録は使う。file 全体が読めない形なら、その cap は記録無しとして扱う（log を出す）。
- reply（session-id だけを持つ）は、全部の cap の `state.json` から worker を探す。

## 失敗と session 消失

- server は claude の実行を再試行しない。タイムアウト・claude の起動失敗・非ゼロ終了・成功として読めない応答は、どれも 1 回で `failed`。
- 継続（`--resume`）で `No conversation found with session ID` が出た時も、新規実行には切り替えず `failed`。

## 起動時の回収はしない

- 起動時に、前回の server が残した claude プロセスを探して止める事はしない。

## ログ

標準出力に 1 行 1 件。

起動 / broker 起動 / mcp 起動 / peer 登録 / 指示受信 / claude 起動 / claude 終了 / 返信 / エラー / 終了処理 が出る。

- `指示受信` は prompt の先頭 80 文字だけを出す。launch の `ws` と `schema` の URL は query・fragment・userinfo を伏せて出す。
- claude の生出力は `<workspace>/<cap の名前>/jsonl/<worker_id>.jsonl` に追記する。1 回の実行ごとに `# <ISO> mode=<mode> session=<id>` の見出し行が付く。

## 開発

依存は `@unagents/messenger-broker` / `@unagents/messenger-client`（0.10.0、npmjs）と、monorepo の workspace `packages/protocol` の `@agent-hand/bantou-protocol`（devDependencies `^0.2.0`、bun の workspace がリンクする）。
repo root で `bun install` し、`packages/protocol` を先にビルドする（`npm install` は使わない。root の `node_modules` は bun のもの）。npm publish はプロトコル package の公開まで保留している。

```
bun install                                  # repo root
(cd packages/protocol && npm run build)
cd packages/server
npm run typecheck
npm run build
npm test
npm run dev -- --config <path>
```

- server は Nuxt 4（Nitro のみ、UI なし、preset `node-listener`）。`npm run build`（`nuxt build`）が `.output/server/index.mjs` を作り、`bin/bantou.mjs` がそれを import して起動する（Nitro は listen しない）。
- 実装は `server/` の下の `daemon/`・`worker/`・`workspace/`・`stores/`・`catalog/`・`config/`・`utils/`（Nitro 非依存の純 TS）と `server/plugins/01.bantou.ts`（起動・signal・exit）。
- `--config` は `bin/bantou.mjs` が解釈し、パスだけを `NUXT_BANTOU_CONFIG_PATH`（runtimeConfig `bantou.configPath`）へ渡す。config の中身は env に載せない。
- `npm pack` は `prepack` で build し、`bin` と `.output` を同梱する。runtime 依存は `.output/server/node_modules` に含まれる。
- JAI の実行子の entry `bin/jai-session.mjs`（git 管理外）も同梱する。`scripts/build-jai-session.mjs` が agent-bridge の `build:jai-session` と同じ入口で作り（build / dev / prepack の先頭。**bun が要る**）、`bin/bantou.mjs` が `bin/jai-entry.mjs` で自分の `binDir` からの絶対 path を内部用の env `BANTOU_JAI_SESSION_ENTRY` に入れて常駐本体へ渡す（外から渡された値は使わない）。SDK・鍵は入れない。配布と host 側の手順は `docs/ops/server-install.md` の「JAI の実行子を server 単独の npm 配布で届ける」。
- test は `node --import tsx --test`。Node >=22 のみで動き、bun を要しない。unit test は claude もネットワークも使わない。

## e2e

```
npm run e2e
```

- 要: host に claude。claude を実際に複数回起動するため数分かかる。claude のログイン（claudeAgent）を使う。
- `E2E_ROOT` で一時ディレクトリの親を変えられる（既定は OS の tmp）。`E2E_CLAUDE_CONFIG_DIR` で `CLAUDE_CONFIG_DIR` を渡す。`E2E_MODEL` で `--model` を指定する（worker の model は未指定なら `sonnet`）。worker の Bash sandbox は server の既定（`session.capBashSandbox: false`）で切れる。probe-survival は `E2E_CAP_BASH_SANDBOX=1` で sandbox 有効のまま計測する。
- 内蔵 broker は 127.0.0.1 / discovery off の空き port（スクリプトが先に決める）、`/mcp` は port 0。server の messenger client はその broker へ向けるため、テスト専用に env（`AGENT_MESSENGER_HOST` / `PORT` / `DISCOVERY=off`）で上書きする。server・cap・worker に本番 broker を使わせない（`AGENT_MESSENGER_*` / `CLAUDE_CODE_MESSAGING_*` を除去、cap と worker は `--strict-mcp-config`）。
- 失敗時は一時ディレクトリを残し、パスを `E2E_DIR=` に出す。
- 後始末: messenger client、server プロセス（SIGTERM、exit 0 と port 解放も確認）、一時ディレクトリ。
- 成功時は `E2E OK` と主要ログを出す。失敗時は理由を出して exit 1。

## 外部記憶

server は外部記憶（memory）へ書かない。理由: 今の目的は master-cap の記憶で、cap の記憶は抽出 LLM の呼び出しを増やすだけ。将来 cap の記憶が要る時に足す。master-cap の記憶は center が書く（`docs/design/external-memory.md`）。

## 関連資料

- [`../../docs/architecture.md`](../../docs/architecture.md)
- [`../../docs/protocol.md`](../../docs/protocol.md)
- [`../desktop/README.md`](../desktop/README.md)

## 送信箱（outbox）

server → cap の中身のある message（worker の結果・質問・承認の依頼・失敗の知らせ）は、`<workspace>/outbox/<id>.json`（1 件 1 file、0600）に書いてから送る。
送れなければ 5 秒から 60 秒まで間隔を延ばして送り直し、server を起こし直しても続ける。broker が 0.14.2 以後なら送れた時点で消し、古い・版が不明なら 120 秒後に宛先の登録が在るか確かめて、無ければ同じ id で送り直す。
保証は「少なくとも 1 回、同じ id」。本文の `report-id` が同じ 2 通目は受け手が無視する。期限は 7 日、上限は 1 cap 200 件・全体 1000 件（越えたら古い物から log に残して捨てる）。
同じ名前の新しい session には、前の session が読んだ report がもう一度届く事がある（`report-id` で見分けて無視する）。1 件の送信・宛先の確かめ・broker の版の取得は 30 秒で打ち切って同じ id で送り直す。受け付けられない error（cap・broker の都合ではない物）が続けて 5 回なら、その項目を `outbox/rejected/` に脇に置き、cap に短い失敗の知らせを送る。質問は、答え・stop・24 時間で送信箱から消す（結果は stop 後も届ける）。
