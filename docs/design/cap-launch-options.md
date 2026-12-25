# master-cap の起動 option の単一入口（Issue #126）: 対照表と経路図

- 対象: Center の master-cap の会話の起動（claude / codex / jai）と、同じ入口を使う一時チャット。
- 旧 = develop `0224821b`（この branch の merge-base）。新 = branch `refactor/cap-launch-options-126-opt`。
- 行番号は 2026-12-24 時点の物。旧側は `git show 0224821b:<path>` で読める。
- 挙動は変えていない（既存挙動維持のリファクタ）。Kuroco の実ランタイム接続は #135 の範囲で、ここには無い。

## 1. 単一入口

- 入口は `packages/center/src/remote-control.ts` の `conversationLaunch(name, tempKey?)`（710 行目〜）。ここで名前つき agent・実行 file・model・configEnv・MCP・memory・system 指示・token を解決し、`adapter.buildLaunch(...)`（766 行目）を 1 回呼ぶ。
- `buildLaunch` は `LaunchPlan` を返し、型付きの確定値を `LaunchPlan.options`（`agents/launch-options.ts` の `AgentLaunchOptions` = claude / codex / jai の判別つき union）に載せる。
- `options` を載せない plan は断り、発行した token を破棄する（802 行目付近。既定値で黙って起こさない）。
- 会話の側（`agents/*/conversation.ts`、`temp/temp-chats.ts`）は `options` を機械的に変換するだけで、argv を読み直さない。
- Issue の仮名 `resolveCapLaunchOptions(...)` という名前の関数は作っていない。入口は `conversationLaunch` → `buildLaunch` の 1 本で、新しい管理 class や重複した設定型は足していない。名前つきの関数 1 つに切り出す事は未実施（必要なら #135 側で判断）。

## 2. 経路図

### 旧（0224821b）

```mermaid
flowchart LR
  S[sessions.ts startConversationNow] --> CL[remote-control.ts conversationLaunch]
  CL --> BL[adapter.buildLaunch]
  BL --> ARGV[TUI の argv]
  ARGV -->|claudeStreamOptsFromArgs で読み直し| CC[claude/conversation.ts:43]
  ARGV -->|codexAppServerFromArgs で読み直し| CX[codex/conversation.ts:34]
  ARGV -->|"bantou-start の JSON を jaiStartFromArgs で読み直し"| CJ[jai/conversation.ts:38]
  ARGV -->|claudeStreamOptsFromArgs で読み直し| TC[temp/temp-chats.ts:251]
```

### 新

```mermaid
flowchart LR
  S[sessions.ts startConversationNow:627] --> CL[remote-control.ts conversationLaunch:710]
  CL --> BL[adapter.buildLaunch:766]
  BL --> ARGV[TUI の argv（実 CLI の起動だけに使う）]
  BL --> OPT[LaunchPlan.options（型付き）]
  OPT -->|claudeStreamOptsOf| CC[claude/conversation.ts:43]
  OPT -->|codexAppServerOf| CX[codex/conversation.ts:35]
  OPT -->|options.start をそのまま| CJ[jai/conversation.ts]
  OPT -->|buildTempLaunchOf| TC[temp/temp-chats.ts:172]
```

- `sessions.ts:740` は `launch: { command, options }` を運ぶ（argv は運ばない）。

## 3. 起動経路ごとの解決の回数

| 経路 | 入口を呼ぶ所 | 回数 | 確かめ方 |
|---|---|---|---|
| 新規・resume | `sessions.ts:627`（`preSpec` が無い時） | 1 回 | `launch-options-single-entry.test.ts` 1 本目（buildLaunch が 1 回） |
| restore（移行しながら resume） | `sessions.ts:881` または `:924` で取り、`specCache` を `:981` で使い回す | 1 回 | `conversation-migrate-e1d.test.ts` の E1g（既存） |
| restartFresh・sleep → wake | 同上 | それぞれ 1 回 | `conversation-migrate-e1d.test.ts` の「#126: restartFresh と sleep → wake は…」（今回追加） |
| agent の変更（setAgent）後の再起動 | 同上 | 試験は option の中身の比較 | `remote-control-conversation-launch.test.ts` 4 本目（既存） |
| resume 失敗後の新しい会話での起こし直し | `sessions.ts:990`（`preSpec` 無し） | 2 回目の起動として 1 回 | 旧（0224821b）も同じ行に同じ呼び出しが在る。差分で増えた物ではない |
| 一時チャット | `temp/temp-chats.ts` の `d.launch(session, key)` | 1 回 | `temp-launch-options-parity.test.ts`（既存） |

- setModel の再起動・setAgentOption の再起動について、回数を直接数える試験は無い（未検証）。

## 4. 項目ごとの対照表

| 項目 | 旧の組み立て箇所 | 新の解決箇所 | 変換先 |
|---|---|---|---|
| agent 識別 | `conversationLaunch` の `adapterOf(e.agent)` | 同じ（変更なし） | `options.kind` |
| model（有効値・既定） | `modelFor` → `LaunchInput.model` → TUI の `--model` / `-m`。会話の側は argv から読み直し | `modelFor` は同じ。adapter が `options.model`（claude・codex）、`options.start.model`（jai）に載せる | claude: `--model` と stream / codex: `-m` と thread/start / jai: start |
| cwd | `e.project.path` | 同じ（戻り値の `cwd`。option の外） | 会話の cwd |
| 会話 ID と resume | `sessions.ts` の `resumeSessionId` | 同じ（option の外。入口は起動の中身だけを決める） | supervisor の resume |
| 最初の発言 | `sessions.ts` の `firstText`。TUI は argv の `--` 以降 | 同じ（option の外） | 会話の最初の送信。TUI は argv |
| system 指示と追加指示 | claude: `[system, instructions]` を空を除いて連結し argv へ。会話の側は argv から読み直し | claude: `options.appendSystemPrompt`（`claude/launch.ts:77・115`。連結順は同じ） / codex: `options.config` の `developer_instructions` / jai: `options.start.instructions`（`jai/launch.ts:19`） | `--append-system-prompt` / `-c` / start |
| MCP | claude: JSON 文字列を argv へ入れ、会話の側が読み直し / jai: `--bantou-start` の JSON | claude: `options.mcpConfig`（object。`claude/launch.ts:117`。argv へは 123 行目で文字列化） / codex: `options.config` の `mcp_servers.*` / jai: `options.start.mcp`（messenger を除く） | `--mcp-config` / `-c` / start |
| permission mode | claude: `--permission-mode`。会話の側は argv から読み直し / codex: `codexPermissionOf`（別の道） | claude: `options.permissionMode` / codex: option の外（従来どおり `codexPermissionOf`） | `--permission-mode` と stream / thread の approvalPolicy・sandbox |
| 参照ディレクトリ | claude: settings の `permissions.additionalDirectories` と `--plugin-dir` / codex: `--add-dir` | claude: `options.settings` と `options.pluginDirs` / codex: option の外（会話の側の `i.addDirs()`） | `--settings`・`--plugin-dir` / app-server の書ける root |
| 出力 style | `syncOutputStyleSync` が file を書き、settings の `outputStyle` に入れる | `options.settings.outputStyle`（file の書き込みは解決の時の 1 回） | `--settings` |
| agent 固有設定 | `agentConfig`（model 以外） | `LaunchInput.agentConfig` のまま（option には載せない） | adapter の中 |
| env の優先順位 | `configEnv = { ...rc.env, ...project.env, ...named.env }`。adapter で `baseEnv` < `configEnv` < `secretEnv` | 変更なし（`remote-control.ts` の `configEnv`、`jai/launch.ts:32`） | spawn の env |
| home・認証 profile | `adapter.defaultHome`（名前つき agent の env を重ねた env から） | 変更なし | `LaunchInput.home` |
| hook・statusLine | `--settings` へ。会話の側は argv から読み直して statusLine を除く | `options.settings`（statusLine を含む）。`claudeStreamOptsOf`（`claude/launch.ts:230`）が statusLine を除く | `--settings` / stream の settings（hooks は残る） |
| codex の TUI だけの設定 | argv から読み直す時に `tui.*` 等を除く | 組み立ての時に `isTuiOnlyCodexConfig` で除いて `options.config` に入れる（`agent-bridge/src/plugins/codex/tui/launch.ts:84`） | app-server の `-c` |

## 5. 廃止した読み直し（旧 → 新）

| 旧（0224821b） | 新 |
|---|---|
| `agent-bridge/src/plugins/claude/stream-args.ts:47` `claudeStreamOptsFromArgs` | `center/src/agents/claude/launch.ts:230` `claudeStreamOptsOf` |
| `agent-bridge/src/plugins/codex/launch.ts:29` `codexAppServerFromArgs` | 同 file `:44` `codexAppServerOf` |
| `center/src/agents/jai/launch.ts:11・24` `--bantou-start` と `jaiStartFromArgs` | `options: { kind: "jai", start }`（`jai/launch.ts:36`）。argv は空 |
| `center/src/temp/temp-chats.ts:251` `claudeStreamOptsFromArgs(launch.args)` | `temp/temp-launch.ts` の `buildTempLaunchOf`（main の `options` を sub 向けに直す） |

- src に残る `argv.indexOf(...)` は `stand-in.ts:530-539` と `status-line.ts:58` で、外から受けた自分の argv を読む物（内部の搬送ではない）。
- `temp-launch.ts` の `JSON.parse(JSON.stringify(...))` は main の option の写しを作る物で、argv の読み直しではない。

## 6. 秘密の扱い

- 鍵の実値は env だけに置く（`jai/launch.ts` の env、MCP の定義は env の名前の参照のまま）。display には指示・MCP の中身を出さない。
- `options` は process の中だけで運び、file・log には書かない。
- 既存の試験（`launch-options-parity.test.ts` の secret separation、`jai-adapter.test.ts` の display）が通る事は確かめた。codex の `-c` に入る値の全経路は読み切っていない（未検証）。

## 7. 未検証・残り

- `secretEnv` を含む env の順の新旧比較、cwd の新旧比較、codex の TUI だけの key が `options.config` に入らない事の直接の assert は足していない。
- setModel・setAgentOption の再起動での解決の回数は数えていない。
- 実 CLI・実 API・稼働中の Center での起動は行っていない。
