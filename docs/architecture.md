# bantou アーキテクチャ（2026-10-28 時点の確定事項）

ユーザーと main cap の対話で確定した構成。実装の正本はコードと各 README、仕様の正本は `docs/protocol.md` と `packages/protocol`。

## 構成要素

| 要素 | 置き場 | 役割 |
|---|---|---|
| desktop | `packages/desktop/` | mac / windows のネイティブアプリ。薄いユーザー向け UI。各 master-cap からの承認依頼・対話を一括管理する。アプリ設定（Cork 式 on/off）で裏に center を起動し、接続先の center を設定できる |
| center | `packages/center/`（TypeScript。GraphQL と MCP を持つ server） | 画面には GraphQL、素のエージェントには MCP tool を出す。project ごとの `claude remote-control`（server mode、1 project 1 本）の起動・監視・切断復帰を担当する。desktop が裏で起こす形と、`bantou-center.app`（`packages/center-app/`）が launchd に常駐する形がある |
| server | `packages/server/`（npm package `bantou`、`npx bantou`） | リモートホストの headless 実行層。stroke 方式（`claude -p` を spawn、`--session-id` / `--resume`、path 分離、state 管理）を発展させる。server mode には触らない |
| protocol | `packages/protocol/` | desktop・center・server・plugin 共通のメッセージ仕様と TS 型 |
| plugin | `packages/plugin/bantou/` | work session に配る Claude Code plugin（bantou-protocol skill） |

## 人（モバイル）からの経路

- `claude remote-control`（server mode）の session が master-cap。Claude モバイルアプリ / claude.ai/code から指示を出す
- 公式仕様: 対象は対話 session と server mode のみ。`-p` は対象外。claude.ai の Pro / Max ログイン必須、API key 不可。`--capacity N`、`--spawn same-dir|worktree|session`、`--permission-mode`、切断後は `--continue` で復帰
- 204（Ubuntu、claude 2.1.312）で tmux 無しのバックグラウンド起動が動作することを確認済み（2026-10-28）

## server の実行モデル（stroke 方式の発展）

1. 人の操作は不要（tmux に attach する運用は想定しない）。全エージェントは headless（`claude -p`）
2. center ↔ server は agent-messenger の protocol 方式でつなぐ（server は messenger 0.13.1 の nuxt module・broker、center は client 0.10.0）。server は起動時に `setProtocol` で bantou protocol（定義は `packages/protocol/messenger/protocol.json` と `PROTOCOL.md`、npm package に同梱）の待受として登録し、終了時に `unsetProtocol` する。center は `listPeers("all", {protocol: "bantou"})` で server を発見し（center も server も普通の agent-messenger client として通常の解決で broker につなぐ。server（client 0.13.1）の順は `set_broker` の pin → env `AGENT_MESSENGER_HOST` → saved `~/.agent-messenger/client.json` → `~/.agent-messenger/config.json` の `brokers` → UDP 発見 → `127.0.0.1:7901`。自分の broker を優先する段は無い。server は message を受け取れる broker（0.13 以上）に繋がるまで ready にしない。broker の URL は指名しない。config の `servers` は name のみ、peer 名は自動発見。`servers[].peer` で名前指定も可）、`meta: {protocol: "bantou", version}` 付きで送る。server の返信にも meta が付く。meta 無しの旧形式も当面受ける。登録に失敗しても名前待受で継続する。仕様の正本は `unagents/agent-messenger` の `docs/design/protocol.md`。center から worker を起こす依頼（launch。`parent-id` は依頼した cap の名前）が protocol メッセージで届く。server は worker ごとの記録（cap ごとの state.json の 1 項目。起こした cap の名前 `parent_id` と、依頼した center の名前 `center_name` を持つ）で、どの worker が、どの cap と center（送信元 peer）の依頼で動いているかを管理する
3. server が起こすのは worker。worker の起動と resume は stroke 方式。worker の dir（`<workspace>/<cap の名前>/<worker の id>/`）を作り、そこで `claude -p --session-id|--resume <id> -- <prompt>` を実行し、stream-json の stdout で結果を受ける
4. server が起こす worker の `claude -p` は Bash の sandbox を既定で切って起動する（新規・resume とも `--settings` に `{"sandbox":{"enabled":false}}`。config `session.capBashSandbox`、既定 false、true で claude の設定のまま）。同じ `--settings` の JSON に、sandbox の設定によらず `{"enabledPlugins":{"remember@claude-plugins-official":false}}` を入れ、worker に remember の plugin（cwd に `.remember/` を書く）を効かせない（D54。他の plugin・hook・設定は file の値のまま）。理由: 204 の既定は `sandbox.enabled: true` で、sandbox 下の Bash が起動した子は setsid しても、その Bash を持つ claude の終了で消える（この実測は server が cap を起こしていた時の、cap の Bash の物。worker で同じ事が起きるかは実測していない）
5. 状態は cap ごとの state.json（`<workspace>/<cap の名前>/state.json`、cap ごと 1 file）に保存する。worker の dir は `<workspace>/<cap の名前>/<worker の id>/`、claude の出力は `<workspace>/<cap の名前>/jsonl/<worker の id>.jsonl`。worker ごとの `tmp/` と `TMPDIR` は無い。起動時の孤児プロセスの回収はしない。worker の MCP の定義と system prompt は file にせず、起動の引数（`--mcp-config <JSON の文字列>`・`--append-system-prompt <文>`）で直接渡す。server は worker の dir に何も置かない。配置と state.json の形は `packages/server/README.md`（「workspace レイアウト」「state.json」）

## 参考実装

- stroke（Gitea `grrowapp/stroke`）: `server/utils/stroke/claude.ts`（`runClaude`、単独 import 可）、`invoke.ts` / `ai.ts`（retry と状態遷移）、`running.ts`（多重起動防止）、`reap*.ts` / `live-processes.ts`（孤児回収。bantou-server は回収しない）
- claudep（`stroke-plugin/.origin/tools/claudep`）: Agent SDK `query()` のループ、JSONL ログ、exit 判定

## desktop ↔ center（2026-12-02 時点。設計は `docs/design/center-graphql-server.md`）

- center は GraphQL の endpoint（`/graphql`）を持つ backend の server。画面（desktop・web）のデータの取得・操作・通知は GraphQL（query / mutation と、SSE の subscription）だけで行う。desktop の webview は center に直接 fetch せず、Tauri command `center_graphql_fetch` / `center_graphql_cancel`（`packages/desktop/src-tauri/src/center_graphql.rs`）が center へ送る（平文 http の別 host の center に webview からは届かないため）。Rust 側の MCP client・`/events` の購読・session の cache・端末の中継は無い。
- center の起動の形は 2 つ。(a) desktop 専用: desktop の設定「center を起動する」で、desktop が子 process として起こす（`center.rs`。port は desktop が `center.json` に書く）。(b) server: `bantou-center.app`（`packages/center-app`）が launchd の agent として常駐させる（設定は `center-server.json`）。状態の置き場はどちらも `~/.local/share/bantou/`。手順と移行は `docs/ops/center-server.md`。
- 接続先（`center_mcp.rs::select_target`）: 「center を起動する」が ON なら自分の center（`127.0.0.1:<port>`）。OFF なら設定 `server`（(b) の center の IP。port は変えた時だけ）、それも無ければ以前の版の `remote`（貼り付けた URL と token）。
- desktop は center を起こす前に自分の port を確かめる。center が居れば起こさずそれにつなぐ（状態 `attached`。つないだ center が止まっても、desktop は自分の center を起こさない）。center でない物が居れば、間隔を空けて試し直し、続けば理由を出して止まる。同じ Mac で center を 2 つ動かさないため。(b) を使う Mac の標準の形は、「center を起動する」OFF + `server` に `127.0.0.1`。
- 認証: どの経路も `Authorization: Bearer <値>`。(a) は desktop が生成して `center.json` に書いた token。(b) は center が初回の接続（`POST /auth/key`。接続元が `keyRanges` の範囲の時だけ）で渡す鍵で、desktop が覚える（`center_key.rs`。settings の store の `centerKeys`、平文。鍵を返す command は無い）。center の config に `token` が在れば (b) でもそれが通る（(a) からの移行で今は引き継ぐ。引き継ぐかは設計の未決 #37）。
- 外向けの MCP（`/mcp`）と master-cap 向けの MCP（`/mcp/session`）は center に残る（エージェントが使う入口。画面は使わない）。設定画面の接続設定（`mcp.json` 形式と `claude mcp add`）は (a) の center の `/mcp` 用に残してある。
- 待ち受けは全アドレスで、center は Host / Origin を絞らない（TLS は無く平文）。

## web（スマホ版。`packages/web/`、5b 時点）

- 構成: Nuxt の SPA（`ssr:false`）と、同じ process の web backend（Nitro）。画面部品は `packages/ui`（Nuxt layer）を desktop と共有する。backend は center の token を持ち、ブラウザには出さない（Cloudflare Access の守りは全要求の前に立つ。設計は別 branch の design.md 5.2）
- transport の継ぎ目: 共有コードは `~/tauri` の `getTransport()` だけを見る。web の実装は `packages/web/app/tauri/transport.ts`（command 名・event 名・payload の型は desktop と同じ）
  - 通常の command: `POST /api/rpc/<cmd>`（body は args の JSON）。event: `GET /api/events`（SSE）
  - 端末: `session_output_start` / `session_output_stop` は session ごとの `EventSource`（`GET /api/sessions/<n>/output[?after=<id>]`）を開閉し、frame を `session-output` / `session-output-status` に写す（`output` → `{id: lastEventId, data}`、`reset`、`status`）。`useTerminalStore` は無変更。切れた接続の再接続と `Last-Event-ID` はブラウザが行い、`CLOSED` になれば `/api/me` で session を確かめた後に `rejected` を出す
  - `session_input` / `session_resize` は JSON を `POST /api/sessions/<n>/input|resize` へ（`dataB64` は `data` に名前を変える）。`session_attach_bytes` は `body` の bytes を、先頭 bytes から決めた画像の Content-Type（png / jpeg / gif / webp）で `POST /api/sessions/<n>/attachments` へ
- 画面: `/`（session 一覧と、タブ「server・cap」）→ `/s/<name>`（共有の `TerminalView`）。server・cap のタブは共有の `RemoteActivity`（cap の状態）と `CenterDialog`（server の版・rc 状態）を使う
- 5b に無いもの（後続）: 特殊キー列・入力欄・入力のまとめ送り（6a）、`visualViewport`・ファイル選択による添付・端末の幅の方式（6b）、設定画面（5c）。端末 page は desktop と同じく、開くと今の幅を `resize` で送る

## 未決

- 認証（center ↔ server）は後回し。desktop ↔ center は Bearer（token か鍵。上記）
- server を Nuxt（Nitro）に寄せる件は大枠合意済み。`npx bantou` の配布形（Nitro の `.output/`）は実機検証が要る
