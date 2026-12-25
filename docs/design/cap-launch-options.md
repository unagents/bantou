# master-cap の起動 option の単一入口（Issue #126）: 対照表と経路図

- 対象: Center の master-cap の会話の起動（claude / codex / jai）と、同じ入口を使う一時チャット。
- 旧 = develop `7ea036c2`（この branch の merge-base）。新 = branch `refactor/cap-launch-options-126-single-entry`（PR #197）。
- 行番号は 2026-12-26 時点の物。旧側は `git show 7ea036c2:<path>` で読める。
- 挙動は変えていない（既存挙動維持のリファクタ）。Kuroco の実ランタイム接続は #135 の範囲で、ここには無い。
- 「未確認」と書いた物は、確かめていない物。通った事にしない。

## 1. 単一入口

- 入口は `packages/center/src/remote-control.ts` の `resolveCapLaunchOptions(name, tempKey?)`（711 行目〜）。会話の道と一時チャットは `conversationLaunch` の名前でこれを呼ぶ（884 行目で割り当て）。
- ここで名前つき agent・実行 file・model（745 行目）・configEnv（744 行目）・許可の方式と参照フォルダ（747-748 行目）・MCP・memory・system 指示・token を解決し、`adapter.buildLaunch(...)`（770 行目）を 1 回呼ぶ。
- `buildLaunch` は `LaunchPlan` を返し、型付きの確定値を `LaunchPlan.options`（`agents/launch-options.ts` 33 行目の `AgentLaunchOptions` = claude / codex / jai の判別つき union）に載せる。
- `options` を載せない plan は断り、発行した token を破棄する（806 行目。既定値で黙って起こさない）。
- `options.kind` が起こす部品の種類と違う plan も断り、token を破棄する（812-816 行目）。部品の表に無い id は今までどおり通す。
- 会話の側（`agents/*/conversation.ts`、`temp/temp-chats.ts`）は `options` を変換するだけで、argv を読み直さない。
- 新しい管理 class や重複した設定型は足していない。

### 型

| 型 | 定義 | 中身 |
|---|---|---|
| `ClaudeLaunchOptions` | `center/src/agents/launch-options.ts:13` | `permissionMode`・`model`・`appendSystemPrompt`・`pluginDirs`・`mcpConfig`・`settings` |
| `CodexLaunchOptions` | `agent-bridge/src/plugins/codex/launch.ts:35` | `model`・`config`・`permissionMode`（42）・`addDirs`（44）・`workspaceWriteNetworkAccess`（46） |
| `JaiLaunchOptions` | `center/src/agents/launch-options.ts:28` | `start`（`JaiStartParams`） |

## 2. 経路図

### 旧（7ea036c2）

```mermaid
flowchart LR
  S[sessions.ts startConversationNow:627] --> CL[remote-control.ts conversationLaunch:710]
  CL --> BL[adapter.buildLaunch:766]
  BL --> ARGV[TUI の argv]
  ARGV -->|claudeStreamOptsFromArgs で読み直し| CC[claude/conversation.ts:43]
  ARGV -->|codexAppServerFromArgs で読み直し| CX[codex/conversation.ts:34]
  ARGV -->|"bantou-start の JSON を jaiStartFromArgs で読み直し"| CJ[jai/conversation.ts:38]
  ARGV -->|claudeStreamOptsFromArgs で読み直し| TC[temp/temp-chats.ts:251]
  CFG[CODEX_HOME の config.toml] -->|networkAccess を会話の側で再読| CX2[codex/conversation.ts:76]
```

- 旧の `sessions.ts:740` は `launch: { command, args }` を運ぶ。`plan.options` の検査は無い。

### 新

```mermaid
flowchart LR
  S[sessions.ts startConversationNow:627] --> CL[remote-control.ts resolveCapLaunchOptions:711]
  CL --> BL[adapter.buildLaunch:770]
  BL --> ARGV[TUI の argv（実 CLI の起動だけに使う）]
  BL --> OPT[LaunchPlan.options（型付き）]
  OPT -->|claudeStreamOptsOf| CC[claude/conversation.ts:43]
  OPT -->|codexAppServerOf・codexPermissionOf| CX[codex/conversation.ts:34-40・82]
  OPT -->|options.start をそのまま| CJ[jai/conversation.ts:38]
  OPT -->|buildTempLaunchOf| TC[temp/temp-chats.ts:172]
```

- `sessions.ts:743` は `launch: { command, options }` を運ぶ（argv は運ばない）。

## 3. 起動経路ごとの解決の回数

| 経路 | 入口を呼ぶ所 | 回数 | 確かめ方 |
|---|---|---|---|
| 新規・resume | `sessions.ts:627`（`preSpec` が無い時） | 1 回 | `launch-options-single-entry.test.ts`「1 回の conversationLaunch で buildLaunch は 1 回だけ呼ばれ…」 |
| restore（移行しながら resume） | `sessions.ts:884` または `:927` で取り、`specCache` を `:984` で使い回す | 1 回 | `conversation-migrate-e1d.test.ts`「E1g: 移りながら resume する時、conversationLaunch は 1 回だけ」 |
| restartFresh・sleep → wake | 同上 | それぞれ 1 回 | `conversation-migrate-e1d.test.ts`「#126: restartFresh と sleep → wake は、それぞれ conversationLaunch を 1 回だけ呼ぶ」 |
| setModel(restart) の起こし直し | `sessions.ts:2790` の `startGuarded(name, { resume: true })` | 1 回 | `conversation-model-restart-e2.test.ts`「#126 setModel(restart) の起こし直しは、起動の値を 1 回だけ解決する」 |
| setAgentOption | 入口を呼ばない（`sessions.ts:2860` は保存と `supervisor.setAgentConfig` だけ） | 0 回 | 読み取りで確認。試験では未確認（3 部品とも記述表の option は model だけで、model の鍵は setAgentOption が断る） |
| agent の変更（setAgent）後の起動 | 新規・resume と同じ | 試験は option の中身の比較 | `remote-control-conversation-launch.test.ts`「setAgent: 登録の種類と設定を替えると、次の conversationLaunch が新しい部品・モデルで組む」 |
| resume 失敗後の新しい会話での起こし直し | `sessions.ts:993`（`preSpec` 無し） | 2 回目の起動として 1 回 | 旧 `7ea036c2` の同じ呼び出しの行は取り直していない（未確認） |
| 一時チャット | `temp/temp-chats.ts` の `d.launch(session, key)` | 1 回 | `temp-launch-options-parity.test.ts` |

## 4. 項目ごとの対照表

| 項目 | 旧の組み立て箇所 | 新の解決箇所 | 変換先 |
|---|---|---|---|
| agent 識別 | 入口の `adapterOf(e.agent)` | 同じ（変更なし）。`options.kind` を入口で照合（`remote-control.ts:812`） | `options.kind` |
| model（有効値・既定） | `modelFor` → `LaunchInput.model` → TUI の `--model` / `-m`。会話の側は argv から読み直し | `modelFor`（`remote-control.ts:745`）は同じ。adapter が `options.model`（claude・codex）、`options.start.model`（jai）に載せる | claude: `--model` と stream / codex: `-m` と thread/start / jai: start |
| cwd | `e.project.path` | 同じ（戻り値の `cwd`。option の外） | 会話の cwd |
| 会話 ID と resume | `sessions.ts` の `resumeSessionId` | 同じ（option の外。入口は起動の中身だけを決める） | supervisor の resume |
| 最初の発言 | `sessions.ts` の `firstText`。TUI は argv の `--` 以降 | 同じ（option の外） | 会話の最初の送信。TUI は argv |
| system 指示と追加指示 | claude: 連結して argv へ。会話の側は argv から読み直し | claude: `options.appendSystemPrompt`（`claude/launch.ts:77・115`。連結順は同じ） / codex: `options.config` の `developer_instructions`（`codex/tui/launch.ts:94-95`） / jai: `options.start`（`jai/launch.ts:18` の `jaiStartOf`） | `--append-system-prompt` / `-c` / start |
| MCP | claude: JSON 文字列を argv へ入れ、会話の側が読み直し / jai: `--bantou-start` の JSON | claude: `options.mcpConfig`（object。`claude/launch.ts:117`。argv へは 123 行目で文字列化） / codex: `options.config` の `mcp_servers.*`（`codex/tui/launch.ts:96`） / jai: `options.start` | `--mcp-config` / `-c` / start |
| permission mode | claude: `--permission-mode`。会話の側は argv から読み直し / codex: 会話の側が呼び手の値を `codexPermissionOf` に渡す | 入口が 1 回読む（`remote-control.ts:747`）。claude: `options.permissionMode` / codex: `options.permissionMode`（`codex/tui/launch.ts:106`） | claude: `--permission-mode` と stream / codex: 会話の道が `codexPermissionOf` で thread/start の approvalPolicy・sandbox に写す（`codex/conversation.ts:34-40`）。TUI の argv は固定の `-s`・`-a` のまま |
| 参照ディレクトリ | claude: settings の `permissions.additionalDirectories` と `--plugin-dir` / codex: TUI は `--add-dir`、会話の側は `i.addDirs()`（旧 `codex/conversation.ts:33`） | 入口が 1 回読む（`remote-control.ts:748`）。claude: `options.settings` と `options.pluginDirs` / codex: `options.addDirs`（`codex/tui/launch.ts:106`） | `--settings`・`--plugin-dir` / codex: TUI は `--add-dir`、会話の道は書ける root |
| codex の networkAccess | 会話の側が `config.toml` を読み直す（旧 `codex/conversation.ts:76`） | 起動の組み立てが起動する env の `CODEX_HOME` から読み、true の時だけ `options.workspaceWriteNetworkAccess` に載せる | 会話の道は option の値を使う（`codex/conversation.ts:82`）。信頼の確認（`readCodexTrustedProjects`）は別の責務のまま |
| 出力 style | `syncOutputStyleSync` が file を書き、settings の `outputStyle` に入れる | `options.settings.outputStyle`（file の書き込みは解決の時の 1 回） | `--settings` |
| agent 固有設定 | `agentConfig`（model 以外） | `LaunchInput.agentConfig` のまま（option には載せない） | adapter の中 |
| env の優先順位 | `configEnv = { ...rc.env, ...project.env, ...named.env }`。adapter で `baseEnv` < `configEnv` < `secretEnv` | 変更なし（`remote-control.ts:744`、`jai/launch.ts:33`） | spawn の env |
| home・認証 profile | `adapter.defaultHome`（名前つき agent の env を重ねた env から） | 変更なし | `LaunchInput.home` |
| hook・statusLine | `--settings` へ。会話の側は argv から読み直して statusLine を除く | `options.settings`（statusLine を含む）。`claudeStreamOptsOf`（`claude/launch.ts:230`）が statusLine を除く | `--settings` / stream の settings |
| codex の TUI だけの設定 | argv から読み直す時に `tui.*` 等を除く | 組み立ての時に `isTuiOnlyCodexConfig` で除いて `options.config` に入れる（`codex/tui/launch.ts:87`） | app-server の `-c` |

- 型付きの option に許可の方式・参照フォルダが無い時、codex の会話の道は呼び手の値を使う（`conversation-codex-supervisor.test.ts`「#126 型付きの option に許可の方式と参照フォルダが無ければ…」）。入口を通る起動は option が必ず載る（806 行目）。
- `daemon.ts` の MCP 接続の合成と `project-settings.ts` の共通 / 個別の合成は、この版では行を取り直していない（未確認）。

## 5. 廃止した読み直し（旧 → 新）

| 旧（7ea036c2） | 新 |
|---|---|
| `agent-bridge/src/plugins/claude/stream-args.ts:47` `claudeStreamOptsFromArgs`（使用 `claude/conversation.ts:43`） | `center/src/agents/claude/launch.ts:230` `claudeStreamOptsOf` |
| `agent-bridge/src/plugins/codex/launch.ts:29` `codexAppServerFromArgs`（使用 `codex/conversation.ts:34`） | 同 file `:50` `codexAppServerOf` |
| `center/src/agents/jai/launch.ts:11・24` `--bantou-start` と `jaiStartFromArgs`（使用 `jai/conversation.ts:38`） | `options: { kind: "jai", start }`（`jai/launch.ts:36`）。argv は空 |
| `center/src/temp/temp-chats.ts:251` `claudeStreamOptsFromArgs(launch.args)` | `temp/temp-launch.ts:206` `buildTempLaunchOf`（main の `options` を sub 向けに直す） |
| `center/src/agents/codex/conversation.ts:76` networkAccess の再読 | `options.workspaceWriteNetworkAccess`（`codex/conversation.ts:82`） |

- head の `packages`（test・scripts を除く）に残る `FromArgs` / `bantou-start` の一致は、`jai/launch.ts:4` のコメント 1 件だけ。
- src に残る `argv.indexOf(...)` は `stand-in.ts:530・537・539`、`status-line.ts:58`、`coordinator-mcp.ts:266`。`coordinator-mcp.ts:266` はサブコマンドの自分の argv を読む物。`stand-in.ts`・`status-line.ts` は旧版の本書で「外から受けた自分の argv を読む物」と記録した物で、この版では読み直していない。
- `temp-launch.ts:213・215` の `JSON.parse` は main の option の写しを作る物で、argv の読み直しではない。

## 6. 秘密の扱い

- 鍵の実値は env だけに置く（MCP の定義は env の名前の参照のまま）。display には指示・MCP の中身を出さない。
- `options` は process の中だけで運び、file・log には書かない。今回足した `workspaceWriteNetworkAccess` は真偽値だけ。
- 試験: `launch-options-parity.test.ts` の「secret separation: options args display versus env」、`conversation-codex-launch-args.test.ts`「…鍵は引数・log に出ない…」、`launch-options-env-precedence.test.ts`「…BANTOU_CODEX_SECRET_<n> は、同じ名前の secretEnv より後に載る（現状）」。
- codex の `-c` に入る値の全経路は読み切っていない（未確認）。

## 7. 判定表（Issue #126）

- 試験の結果は 2026-12-26 04:51 JST、203 sam-3、この版の src の作業ツリーで file ごとに流した物（13 file、fail 0）。center と agent-bridge の typecheck は error 0。
- center 12 file: `launch-options-single-entry` 5、`launch-options-parity` 44、`launch-options-env-precedence` 5、`temp-launch-options-parity` 400、`remote-control-conversation-launch` 4、`conversation-migrate-e1d` 10、`conversation-codex-supervisor` 14、`conversation-model-restart-e2` 9、`conversation-codex-launch-args` 3、`conversation-codex-sessions-x4` 10、`jai-adapter` 5、`session-agent-option` 3。agent-bridge 1 file: `codex/tui/launch` 7。
- center・agent-bridge の全件は、この版の変更の後には流していない（`efbddd04` の結果は PR #197 の本文）。

### 終了条件（詳細 6 項目）

| # | 終了条件 | 実コード位置 | 試験名・結果 | 未確認 |
|---|---|---|---|---|
| 1 | 全起動入口・組み立て箇所・優先順位の列挙と対照表 | 本書 3・4・5 節。入口 `remote-control.ts:711`、呼ぶ所 `sessions.ts:627・884・927` | 試験の対象ではない | resume 失敗後の起こし直しの旧側の行（`daemon.ts`・`project-settings.ts` の合成は下の「既存の合成と優先順位」） |
| 2 | 共通の型付き経路。変換以外の再組み立て・argv 再解析が残らない | `claude/conversation.ts:43`、`codex/conversation.ts:34-40・82`、`jai/conversation.ts:38`、`temp-chats.ts:168-172`。残る一致は 5 節 | `conversation-codex-sessions-x4`「X4 codex の起動の中身: 型付きの option から…（argv は読み直さない）」、`jai-adapter`「jai launch: start の中身は型付きの option に載る（argv には入れない）」、`conversation-codex-supervisor`「#126 networkAccess は型付きの option の値を使い…」: pass | 独立レビューは `efbddd04` で Request changes。この版の再レビューは未実施 |
| 3 | 変更前後の実入力の比較試験。TUI の argv golden、SDK は型付き object | `test/launch-options-parity.test.ts`、`test/temp-launch-options-parity.test.ts` | `launch-options-parity` 44 pass（Claude / Codex / JAI の baseline・fixture・secret separation・oracle）、`temp-launch-options-parity` 400 pass、`launch-options-env-precedence` 5 pass、`conversation-codex-launch-args`「#126 会話の道の codex: 新規・設定変更後の再開で…」pass、`codex/tui/launch` 7 pass | 条件の各項目（home・空 / 未設定 ほか）と fixture の 1 対 1 の突き合わせ。cwd は新旧比較ではなく値の assert だけ（`launch-options-single-entry.test.ts:53-54`、`remote-control-conversation-launch.test.ts:35`） |
| 4 | 全起動経路で取り違えない。token・失敗・拒否・一時チャット・sleep/wake 等の回帰 | 拒否と token の破棄 `remote-control.ts:806-817`、一時チャットの検査 `temp-chats.ts:168-171` | `launch-options-single-entry`「型付きの option を載せない plan は断り、発行した token を破棄する」「部品の種類と違う kind の option を載せた plan は断り…」、`conversation-migrate-e1d`「#126: restartFresh と sleep → wake…」、`conversation-model-restart-e2`「#126 setModel(restart)…」: pass | 複数 session の独立性・coordinator・OpenSpec を名指しする試験は #126 関連の 4 file（parity・single-entry・temp-parity・remote-control-conversation-launch）に無く、既存の試験に紐付けた（下の「既存の試験への紐付け」）。setAgentOption の成功の道を見る試験は無い（届く設定項目が記述表に無い） |
| 5 | typecheck・関連試験、Node / Bun。基点 fail と今回の fail の区別、新規 fail ゼロ | — | typecheck 2 package: error 0。上の 13 file: fail 0。全件（`efbddd04`、PR #197 の本文）: agent-bridge は head / 基点とも fail 0。center は top-level の not ok が共通 25 件・head だけ 4 件（3 file の 60 秒時間切れと内 1 件。単独では head / 基点とも 34 pass）。bun の組は head / 基点とも 2 pass・12 fail（内訳は下の「全件の結果の読み方」） | head だけの 4 件の原因（全件は流し直していない。断定しない）。この版の変更の後の全件。実物環境（本物の claude / codex） |
| 6 | 専用 branch の PR、独立レビューと指摘修正、最新 SHA の再検査、証跡と経路図 | PR #197（draft、base develop）。本書 | レビュー: `efbddd04` で Request changes（①networkAccess の再読、②option 欠落 / kind 違いの fallback、③本書、④判定表） | この版の SHA での再レビューと Approve。main / develop への merge はしていない |

### 終了条件（大項番 3 項目）

| # | 終了条件 | 根拠 | 未確認 |
|---|---|---|---|
| 1 | 候補の存在と差分・継承の可否 | `52ed023b`・`c7f8fa5b`・`82331b99` は head の祖先（`git merge-base --is-ancestor`）。PR #152 の head `f3922686` を祖先に含み、後の 5 commit は `-resolver` の commit と patch が同じ（PR #197 の本文）。既存成果を引き継いでいる | 不要になる PR / branch の扱いは未決。`docs/handoff.md` の差の中身（6 file の対照は下の「統合枝 `c0ba6fd9` との対照」） |
| 2 | 単一入口で設計の全条件、二重組立や内部 argv 往復なし | 詳細 1〜4 の行 | 詳細 1〜4 の未確認と同じ |
| 3 | PR / head とテスト・残課題記録、成果 push 済み | PR #197。試験と残りは本節と PR の本文 | この版の head は PR #197 に記録する。再レビュー |

### 既存の合成と優先順位（読み取り）

- `daemon.ts`・`project-settings.ts`・`mcp-session.ts`・`coordinator-mcp.ts` は基点 `7ea036c2` との差が 0 行。#126 はこの合成を変えていない。

| 項目 | 合成の所 | 優先順位 |
|---|---|---|
| MCP | `daemon.ts:184-194` の `mcpOf`（`buildSessionMcp` → `applyOpenspec`）。その後 `remote-control.ts:753-765` で bantou・外部記憶を足す | 入口が足す bantou・外部記憶が上書きする。center の名前と重なる利用者の項目は `mcp-session.ts` で skip |
| 参照フォルダ | `project-settings.ts:446-448` の `composeAddDirs` | 共通が先、session が後。重複は除く |
| 追加指示 | `project-settings.ts` の `composeInstructions` | 共通 → session → エージェントごとの文 |
| 出力スタイル | `project-settings.ts` の `composeOutputStyle` | session の値。無ければ共通 |
| 使ってよい server | `project-settings.ts` の `composeServers` | session の値だけ（共通は見ない） |
| env | `remote-control.ts:744` | `rc.env` → `project.env` → 名前付き起動の `env`（後が勝つ） |
| 許可の方式・参照フォルダ | `remote-control.ts:747-748` で 1 回読む | 同じ値を 778・780 行で `buildLaunch` へ、821 行で結果へ載せる |

### 未設定時の fallback（許可の方式・参照フォルダ）

- `ProjectConfig.permissionMode` は `config.ts:54` の zod enum で default 付き。入口が読む時点で値が在る。
- claude の option は `permissionMode` が必須の型（`launch-options.ts:15`）。codex の option は `addDirs` を必ず載せ、`permissionMode` は値が在る時だけ載せる（agent-bridge `codex/tui/launch.ts:106`）。
- `sessions.ts:646-647` の `??` は起動の組み立てを通らない道（spec が無い時）だけで使う。入口を通った起動は spec の値を採る。
- option の欠落・kind 違いの plan は `remote-control.ts:806-817` で断る（fallback へ落とさない）。
- 既存の試験: `launch-options-single-entry.test.ts:88`、`remote-control-conversation-launch.test.ts:42・93`（pass）。

### 既存の試験への紐付け

- 2026-12-26 05:05 JST、203 sam-3、head `84f611ff` の作業ツリーで file ごとに流した。全て fail 0。

| 観点 | 既存の試験 | 結果 |
|---|---|---|
| 複数 session の独立性（入口経由） | `conversation-parity-w137.test.ts:120`（2 session を `conversationLaunch` で起こし、session ごとの MCP と鍵の env が他方に載らない） | 3 pass |
| model の独立性 | `session-model.test.ts:79` | 3 pass |
| coordinator | `mcp-assign.test.ts:49` | 7 pass |
| OpenSpec | `schema-server.test.ts:331・342`（`applyOpenspec`） | 15 pass |
| MCP・設定の合成 | `project-settings`、`settings-mcp-servers` | 22 pass、8 pass |
| setAgentOption | `session-agent-option`（断る道で保存も supervisor の呼び出しも無い） | 3 pass |
| session の管理 | `sessions` | 101 件中 83 pass・skipped 18（skip の理由は未確認） |
| UI | ui 3 file、center-client `commands` | 55 pass、5 pass |

- setAgentOption（`sessions.ts:2825-2866`）は 検査 → 保存 → `supervisor.setAgentConfig` → 知らせ の順で、入口（`conversationLaunch`）を呼ぶ行は無い（読み取り）。
- 記述表の設定項目は 3 部品とも `[MODEL_OPTION]`（`registry.ts:91-93`）。setAgentOption は `model` を先に断るので、成功の道に届く項目が今は無い。このため短い試験は足していない。
- ui・center-client・web・desktop・center-app は基点からの変更が 0 file。

### 統合枝 `c0ba6fd9` との対照（読み取り）

- `c0ba6fd9` と head は互いに祖先ではない。全体の差は 245 file（+1420 / -17642）。
- 対象の 6 file の差は 59 行追加 / 1414 行削除: `docs/handoff.md` 1375、`claude/conversation.ts` 5、`codex/conversation.ts` 8、`descriptor.ts` 3、`jai/conversation.ts` 43、`sessions.ts` 39。
- src の 5 file の差は、Kuroco（#135）の行が head に無い事と、networkAccess の 2 行（`codex/conversation.ts`、#126）。
- `docs/handoff.md` の差の中身は対照していない。

### 全件の結果の読み方（`efbddd04` と基点 `7ea036c2`）

- head だけの 4 件（3 file の 60 秒時間切れと内 1 件）は、単独の短い試験では head・基点とも 34 pass。全件は流し直しておらず、原因は断定しない。
- bun の組は head・基点とも同じ 4 file（`graphql-subscription`、`graphql-subscription-leak`、`codex-copy-sqlite`、`conn-guard`）で、2 pass・12 fail。
- 12 fail の内訳は head・基点で同じ: `(fail)` の 9 件は同じ試験名、`Unhandled error between tests` の 3 件は同じ 3 file（`codex-copy-sqlite` は `node:sqlite` を解決できない）。head だけ・基点だけの fail は 0 件。
