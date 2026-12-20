# Codex plugin の次の回の設計（#6 の 2 回目）

1 回目で移した物: app-server の driver・型、toml・mcp・rollout 系・resume・past-notice・wording・named・launch（`packages/agent-plugins/src/codex/`）。
次の回: 契約の `plugin.create(deps)` を実装し、worker の 1 run と対話の supervisor を載せる。実機の codex で未確認の所は「要確認」。

## 1. worker の 1 run（`start(request, signal)`、mode: "worker"）

1. probe（実行 file・版・認証）→ `startCodexAppServer`（`env` は request のまま。`CODEX_HOME` は呼ぶ側が env で渡す）→ `initialize`。
2. `resumeRef` があれば `thread/resume`、無ければ `thread/start`（cwd・model=`modelValue`・`codexPermissionOf(permissionPolicy.mode)`・`-c` に MCP と指示）。
3. `turn/start`（input と `outputSchema` = request.outputSchema。**型に未だ無い。`TurnStartParams` に足す。要確認**）。
4. `turn/completed` を待つ → `run_end` を **ちょうど 1 回**。`finalText` = 最後の assistant の文、`structuredOutput` = その文を JSON に解いた物（検証は包みの `guardHandle`）。
5. 終端の前に `onExit` を同期で呼ぶのは包みの仕事。plugin は driver の exit・`turn/completed`・abort・timeout のどれが先でも、1 本の `finish(result)` に畳み、2 回目は無視する。

## 2. 許可の問いへの返事（worker は自動許可しない）

worker の `onServerRequest` は固定: 問いを host に届けず断る（契約: 包みが deny）。
- `item/commandExecution/requestApproval`・`item/fileChange/requestApproval` → `{ decision: "decline" }`（`fallbackReply` と同じ。**`cancel` は turn ごと止めるので使わない**）。
- 古い形 `execCommandApproval`・`applyPatchApproval` → `{ decision: "denied" }`。
- `item/permissions/requestApproval`・`item/tool/requestUserInput`・`mcpServer/elicitation/request`・`item/tool/call` → 今の `fallbackReply` は JSON-RPC error。**worker では permissions は空の許可（何も許さない）、elicitation は `decline`、他は error が妥当。要確認（実機）**。
- 断った事は `permission_denied` にしない（codex が続行する）。断りが原因で turn が失敗した時だけ、下の対応で `permission_denied`。
- `approvalPolicy` は worker では `never` ＋ sandbox で縛る（問いが出ない側に倒す）。`bypassPermissions` 以外は問いが出る前提でも上の返事で安全。

## 3. 失敗の対応（契約 `RunErrorCode`）

| 状況 | 検出 | code |
|---|---|---|
| 認証が無い | probe の `login status`（exit 1）／ `turn/completed` の error で `codex_error_info` が認証系（`rollout.ts` の `errorClassOf` = "auth"） | `auth_missing` |
| 利用の上限 | `errorClassOf` = "usage-limit" | `provider_error`（message に上限） |
| 許可が足りない | 断った後の失敗、sandbox の拒否 | `permission_denied` |
| 実行 file が無い・版が古い | probe（`path.ts`。次の回で移す）／ spawn の ENOENT（driver の `onExit` が spawn 失敗を返す） | `executable_missing` |
| OS が違う | probe | `unsupported_platform` |
| thread が無い | `thread/resume` の error（rollout 無し。`codexCanResume` が先に判る） | `session_missing` |
| 中断 | signal の abort・`close` → `turn/interrupt` →停止 | `cancelled`（outcome。code 無し） |
| 時間切れ | `timeoutMs` | `timed_out`（outcome error） |
| crash | `turn/completed` 無しで process が exit（signal・非 0） | `crashed` |
| 出力が schema に合わない | 包みの検証 | `output_invalid` |
| 上のどれでもない error | `turn/completed` の failed | `provider_error` |

## 4. `model/list` をつなぐ所

manifest の `catalog` は固定（recommended を含む）。実行時に増えるモデルは、**対話の model 選択の時だけ** plugin の `probe(host)` が app-server の `model/list` を呼び、結果を catalog に合成して host に返す（runtime は `modelValue` を検めない契約）。worker の run では呼ばない（起動を遅らせない）。型・method 名は実機で要確認。

## 5. 孤児を残さない止め方

今の driver の順を変えない: stdin を閉じる → 猶予 → SIGTERM（process group）→ 猶予 → SIGKILL（group）。`onSpawn({pid,pgid})` を spawn 直後に呼び、host が running を記録する。`close`・abort・timeout・終端のどれでも `driver.stop()` を 1 回（await）。run の終端の後に group が残っていない事を contract test で見る（偽の app-server が孫 process を起こす mode を足す）。host の再起動後の掃除は host 側（`reap`）のまま。

## 6. 対話の supervisor の分け方

- plugin へ移す: `codex-normalize`（notification → 正規化 event。#5 の `normalize.ts` が出来てから）、thread・turn の送受信（start/resume/turn/steer/interrupt）、許可の問い→`approval(req)` deps への変換、permission mode の切替、1 回の再起動（thread/resume）。
- center に残す: hub への push・`askBroker`・UI 用の notice・attachment の本文化・`process-guard` の claim・session の保持と復元。plugin は `events` と `approval` deps だけで center と話す。
- 移す順: (a) `codex-normalize` と `path.ts` → (b) worker の run（本書 1〜5）→ (c) supervisor の分割。center の中の import 切替は #8。

## 7. review の直し（AP6-5）

### 7.1 `permissionPolicy` と Codex の worker（適用できない項目の表）

| 項目 | Codex の worker での扱い |
|---|---|
| `mode` | `codexPermissionOf` の表 → thread/start の `approvalPolicy`・`sandbox`（default = untrusted / workspace-write、acceptEdits = on-request / workspace-write、plan = on-request / read-only、bypassPermissions = never / danger-full-access、未知 = on-request / workspace-write） |
| `allowedTools` の `mcp__<server>` | その server に `default_tools_approval_mode="approve"` を付ける**唯一の条件**（server の名前だけでは付けない）。`disallowedTools` に同じ server（`mcp__<server>` か `mcp__<server>__*`）が在れば付けない |
| `allowedTools` の `mcp__<server>__<tool>` | 道具ごとの承認は app-server の設定で表さない → 付けず（断る側）、適用できない項目として報告 |
| `allowedTools` のその他（Claude の道具名 `Bash` `Read` …） | 対応する物が無い → 適用しない。名前を報告 |
| `disallowedTools` | 道具の制限としては適用しない（上の承認を外す方向にだけ働く）。項目名を報告 |
| `sandbox` | 適用しない（`mode` の表の sandbox が常に勝つ。緩めない）。項目名を報告 |

適用できない項目は、run の開始時に logger.warn へ 1 回（項目名だけ。値・道具の中身は出さない）と、`notice`（code `policy_ignored`）で知らせる。どの項目も、権限が緩む方向には働かない。

### 7.2 MCP

- `${VAR}` の展開は `request.env` だけを見る（Server の `process.env` は混ぜない）。展開できない（参照先が無い・名前が不正・sse 等）server は付けず、名前と固定の理由だけを logger.warn と `notice`（code `mcp_skipped`）に出す。
- 対話（`toCodexMcp` の `approve` 省略）は従来どおり名前の一覧（`APPROVED_SERVER_NAMES`）。

### 7.3 実行 file の解決

`start` が `probe` より前でも、`deps.resolveExecutable("codex")` → 既定の探し方（`resolveCodex`、env は `request.env`）の順で解く。解く間は子を起こさず、その間の abort では起こさない。見つからなければ `executable_missing`。

### 7.4 log に出る物（worker）

- logger・`notice`・error の文・`run_end` に、秘密の値（MCP の鍵・env の値）・stderr の本文・入力（prompt）の本文を出さない。stderr は長さ（`N bytes`）だけ。
- `hooks.onRawLine` は app-server の **stdout の 1 行（parse 前）** ごとに呼ぶ。Server はこれを run の log の file に書く。**この行には会話の本文（assistant の返答・道具の入出力）が含まれる**。秘密は argv・子の env にだけ在り、stdout の行には出ない。log の file の扱い（権限・保持）は Server の側で決める。stderr は流さない。
