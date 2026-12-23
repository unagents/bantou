# 独立検証環境の設計と手順（Issue #123）

状態: 設計と手順の案。**実機では何も起動していない。** 根拠は source と資料の読み取りだけで、2 つ並べて動かした確認は無い。
基点: branch `feat/kuroco-rc2-integration-91` の `f2877cde`（1.1 の照合は `feat/center-linux-lock` の `a11eee1a` で行った。差は未照合の箇所が在り得る）。
address・port・token・host 名はこの文書に書かない。`<addr>`・`<port>`・`<token>` は Sam と非公開でやり取りする値。

## 1. 方針（Sam の指示。2026-12-23 22:33 UTC の承認を反映）

- 検証専用の独立 broker と検証用 Center を、指定実機の一般 user（非 root）で置く。
- 既存の broker・Center・Server・web・設定・データには登録しない、変えない、止めない。
- 既存の Server の host lock を外さない、迂回しない。lock・state・workdir は検証専用にする。
- 検証用 broker は既存と別の port、bind は loopback。
- Center の UI 接続はテスト専用の必要な範囲に限り、認証（token と `keyRanges`）を保つ。秘密値を既存から複写しない。外部への公開を新しく作らない。
- 親候補の確定前は、非 root の事前準備と構成の確認まで。実機での起動は確定後。

## 2. 構成（Server を 2 つ並べない）

```
browser →（必要な時だけ）検証用 web → 検証用 Center → 検証専用 broker（単体）
                                        └ テスト cap（Center 上の session）
```

- **検証用 Server は置かない。** host lock の既定の場所は host で共通で、2 つ目の Server は起動しない。場所を変える env `BANTOU_SERVER_HOST_LOCK` と lock を取らない `BANTOU_SERVER_ALLOW_MULTI` は test・開発用で（`packages/server/bin/host-lock.mjs` の先頭の comment、`docs/ops/server-install.md` の「多重起動 guard」の節）、使うと lock の迂回になる。前の版のこの文書は検証用 Server の内蔵 broker を使う案だったが、取り下げた。
- **独立 broker は単体で起こす。** `@unagents/messenger-broker` 0.10.0 は `./main`（`dist/main.mjs`）を export し、引数無しの `startBroker` を呼ぶ。port・bind・token・state file・discovery・config file は env `AGENT_MESSENGER_PORT`・`_BIND`・`_TOKEN`・`_STATE`・`_DISCOVERY`・`_CONFIG` から読む（同 package の `dist/shared/messenger-broker.B8W77sqB.mjs:25-39`）。package に `bin` の項目は見つからなかったので、`node <dir>/node_modules/@unagents/messenger-broker/dist/main.mjs` で起こす形になる。これが運用として正規かは Sam に確認する（5 節）。
- **検証用 Center は config の `brokerUrl` でこの broker だけを指す。** `brokerUrl` が在ると discovery を切り、別の broker へ付け替えない（`packages/center/src/server-link.ts:280-285`）。届かない間は起動を止めず繋ぎ直す（`packages/center/src/daemon.ts:221` の comment）。
- Center の peer 名 `bantou-center-<key>` は machine-id だけから決まり、同じ host の 2 つ目は同名になる（`daemon.ts:216-217`）。broker を分けるので既存とは衝突しない。同じ broker に繋ぐ構成は採らない。
- **テスト cap は Center 上の session。** `session_create` で作り、作業 dir は検証用 `workspace` の下に置いた公開 repo `unagents/agent-messenger` の clone。追加の MCP（CodeGraph、http、loopback の `http://<addr>:<port>/mcp`）は、その session の設定（状態 dir の `sessions.json` の `settings.mcpServers`）にだけ書く。center 共通の `center-settings.json` には書かない（`packages/center/README.md` の「追加の MCP の server」の節）。
- この構成では、Server を経由する remote session（`remote_*`）は検証できない。それが要る時は別 host に検証用 Server を置く案になり、Sam の判断が要る。

## 3. 既存と分ける物

| 物 | 検証用の決め方 | 根拠 |
|---|---|---|
| HOME | 検証専用の dir。claude・codex・JAI の認証と `~/.agent-messenger/config.json` を既存と共用しない | `packages/center/linux/bantou-center.service.in:18` |
| broker の unit | 別名の user unit。env に `HOME`・`AGENT_MESSENGER_PORT`・`AGENT_MESSENGER_BIND`（loopback）・`AGENT_MESSENGER_DISCOVERY=off`・`AGENT_MESSENGER_STATE`・`AGENT_MESSENGER_CONFIG`（検証専用 dir の file） | `messenger-broker.B8W77sqB.mjs:25-39` |
| broker の package | 検証専用 dir に入れた `@unagents/messenger-broker`（Server の `package.json` の指定と同じ版） | `packages/server/package.json:40` |
| Center の unit | 別名の user unit file。render は `--unit <別名>` | `packages/center/linux/center-linux.sh:31` |
| Center の binary | `--prefix` を検証専用の dir に。同じ prefix だと `current` を共有する | `center-linux.sh:20` |
| Center の config・state | `--config` を検証専用 dir の file に。state と排他（`flock`）はその親 dir | `packages/center/src/daemon.ts:125-126` |
| Center の port | config の `port`（雛形の ExecStart に `--port` は無い） | `packages/center/README.md` の `port` の行 |
| Center の `logDir`・`workspace`・`token`・`keyRanges` | 検証用 config に個別に書く。token は新しく作り、既存の値を使わない | 同 README の表 |
| テスト cap の設定 | 検証用 state dir の `sessions.json` のその session だけ | 同 README の「追加の MCP の server」の節 |
| web（置く時だけ） | config file・`listen.port`・unit 名・install dir を別に。`center.url` は検証用 Center | `docs/ops/web-install.md`、`docs/ops/web-setup/README.md:88-108` |

## 4. 手順

### 4.1 親候補の確定前（非 root の事前準備と構成の確認。起動しない）

1. 実機を読み取りで調べる: 待ち受け中の port の一覧、既存の user unit の名前と起動時刻、既存の `keyRanges` の形（値は公開の場に書かない）、node の版、空き容量。
2. 調べた結果から、検証用 broker・Center（・web）の port と、Center の bind・`keyRanges` を Sam に提案する。
3. 検証専用 dir を作る（HOME、prefix、state、workspace、broker 用）。既存の dir の下に置かない。
4. unit file と config の下書きを検証専用 dir に置く（`~/.config/systemd/user` へはまだ置かない、`daemon-reload` もしない）。

実施状況（2026-12-23 22:53 UTC）: 1〜4 は実施済み。unit の配置・`daemon-reload`・起動は未実施。

- 1: 実機を一般 user の ssh（既存の鍵、`known_hosts` に既に在る host だけ）で読み取った。既存の Center（user unit）と Server（system unit）は active で再起動 0 回。既存の Center の bind は全 interface、`keyRanges` は LAN の /24 が 1 項目。node 22、bun 1.3、linger 有効、HOME の空きは 228G。`claude`・`codex` は `~/.local/bin` に在り、非 login shell の PATH には入っていない（unit の `--path` に `~/.local/bin` を入れる必要が在る）。
- 2: 検証用 broker（loopback）・Center・web の port と、Center の bind（LAN の address 1 つ）・`keyRanges`（LAN の /24 を 1 項目）を Sam へ非公開で提案し、承認を受けた（22:50 UTC。bind は実機の LAN の address だけ、`keyRanges` は作業端末の LAN 送信元が確定できればその範囲で、LAN の /24 は必要時の上限。鍵は正規の発行機構で新しく発行し、既存の鍵と設定を使わない。unit の配置と起動は候補の固定後だけ）。候補の 3 port が空いている事は実機で読んだ。具体値はこの文書に書かない。
- 3: 実機の HOME 直下に `bantou-verify`（mode 700）を作り、中に `home`・`opt`・`state`・`workspace`・`broker`・`stage`・`drafts`（各 700、file は 0 個）を置いた。作成の前後で既存の Center・Server の PID と再起動回数、`~/.config/systemd/user` の一覧は変わっていない。取り消しはこの dir を消すだけ。
- 4: `bantou-verify/drafts` に下書き 4 file（各 mode 600）を置いた: `bantou-verify-center.service`、`bantou-verify-broker.service`、`center.json`、`README.md`。Center の unit は worktree の `center-linux.sh render` の出力から `User=`・`Group=` を外し、`WantedBy=default.target` に直した物で、`After` に broker の unit、env に `AGENT_MESSENGER_HOST`（loopback）・`AGENT_MESSENGER_PORT`・`AGENT_MESSENGER_DISCOVERY=off` を足した（5 節の、session の client が既存の broker へ落ちる危険を減らす狙い。効くかは未確認）。`center.json` の key は `brokerUrl`・`port`・`logDir`・`workspace`・`keyRanges` で、`token` は書いていない（無い時は Center が state dir に `internal-token` を作る、という README の記述に拠る。実機では未確認）。`keyRanges` は作業端末の今の LAN 送信元 1 台分。割り当てが DHCP なので、変わった時は承認済みの範囲を上限に直す。`systemd-analyze --user verify` の指摘は Center の binary が未配置である事の 1 件だけで、broker の unit は指摘無し（package は未取得）。配置の前後で既存の Center・Server の PID と再起動回数、`~/.config/systemd/user` の一覧は変わらず、systemd が知っている `bantou-verify` の unit は 0 個、候補の 3 port は空き。取り消しは `drafts` の中の 4 file を消すだけ。

### 4.2 親候補の確定後

1. broker: 検証専用 dir に package を入れ、user unit で起こす。health と peer 一覧が空である事を読む。
2. Center: `center-linux.sh` で `stage` → `switch`（`--prefix` は検証用）。`render` は `--unit`・`--prefix`・`--config`・`--home`・`--bind` を検証用にし、出力から `User=`・`Group=` を外して `WantedBy=default.target` に直す（既存の実配備と同じ直し方）。config に `brokerUrl`（検証用 broker）・`port`・`logDir`・`workspace`・`token`・`keyRanges` を書く。
3. テスト cap: 検証用 `workspace` の下に `unagents/agent-messenger` を clone し、`session_create` で session を作る。その session の `settings.mcpServers` にだけ CodeGraph の 1 項目を書く。cap の名前・remote URL・HEAD を jai-CG-A へ知らせる。
4. 起動後に読み取りで確かめる: 既存の unit の状態と起動時刻が変わっていない事、既存 broker の peer 一覧に検証用の名前が増えていない事、検証用 broker の一覧に検証用 Center だけが居る事、`center-settings.json` に CodeGraph の項目が無い事。
5. 停止と撤去: 検証用の unit を stop・disable し、unit file と検証専用 dir を消す。既存の unit には触れない。版の差し替えと戻しは検証用 prefix で `stage`・`switch`・`rollback`。

## 5. 未確認（実機に進む前に確かめる）

- broker を `dist/main.mjs` で単体起動する形が運用として正規か。実行した確認は無い。実機で package を取得できるか（registry への到達、node の版）も未確認。
- 検証用 Center の session（子 process）が使う messenger client の接続先。Server の client は env `AGENT_MESSENGER_HOST` が在ればその先だけ、無ければ `brokers` → UDP 発見 → loopback の順で解決する（`@unagents/messenger-client` 0.10.0 の `dist/shared/messenger-client.CoDKzubj.mjs:601-629`）。Center の session の messenger は、`--mcp-config` に載る stdio の MCP で、entry の env は `AGENT_MESSENGER_NAME` と `AGENT_MESSENGER_CLIENT_SPEC` だけ（`packages/center/src/agents/claude/mcp.ts:34`）。broker は指名せず、client が上の順で自分で解決する（同 file の comment）。client の config は `homedir()` の下の `.agent-messenger/config.json`（同 client の `loadConfig`）なので、HOME を検証専用にしてその file の `brokers` に検証用 broker を書けば、届く間はそこへ繋ぐ見込み。**残る危険は 2 つ**: (a) 検証用 broker に届かない時、発見が既定で有効なので UDP 発見へ進み、既存の broker が答えるとそこへ登録される。(b) 発見を切っていても、最後は既定 port の loopback へ落ちる。既存の broker が同じ host の既定 port に居れば、そこへ登録される。Center は自分の env を元に子の env を作る（`packages/center/src/remote-control.ts:789`、消すのは MCP の鍵と起動元の鍵だけ `:802-803`）が、claude が stdio の MCP の子へ unit の env（`AGENT_MESSENGER_HOST`・`_PORT`・`_DISCOVERY=off`）を渡すかは未確認。実機では、broker を先に起こして health を確かめてから Center と session を起こし、起動の直後に既存 broker の peer 一覧に `<session>-cap` が増えていない事を読む。増えていたら session を止めて Sam に報告する。
- session の `mcpServers` の書き方（source で確認済み、実機は未確認）。`/mcp` の `session_create` と `session_settings_update` は `assertCenterOnly(…, { launcher })` を通り（`packages/center/src/tools.ts`）、起動元でない呼び出しの `mcpServers`・`memory` は断られる（`packages/center/src/project-settings.ts:226`・`:256`）。起動元と見なされるのは desktop の sidecar の鍵を持つ接続と stdio だけで（`packages/center/src/launcher.ts` の先頭の comment）、service の Center に http で繋ぐ呼び出しは当たらない。したがって手段は設定 file の直接の編集。Center は運用者が直接書いた `mcpServers` を保存・読みの前に記録へ写す（`packages/center/src/sessions.ts` の 1128 行目の comment）。書く file は config と同じ dir（state の dir）の `sessions.json`（session ごと。記録の `settings` の `mcpServers`）と `center-settings.json`（共通）で、claude 以外の session は `agent-sessions.json`（`packages/center/src/daemon.ts:402-411`、`packages/center/src/mcp-source.ts` の先頭の comment）。テスト用の session にだけ入れる時は `sessions.json` のその session の記録だけを書き、`center-settings.json` は変えない。Center は file の mtime・size・inode が変わった時に読み直し、割り当ての判定は呼び出しの度に今の値を見る（`mcp-source.ts` の `readCached`）。`--mcp-config` は session の起動のたびに作るので、動いている session には次の起動から効く（`packages/center/src/remote-control.ts:400` の comment）。file が壊れて読めない時は割り当て無しとして扱われる（同 `mcp-source.ts`）。entry の形は Claude Code の mcp.json の `mcpServers` と同じで、http は `type`・`url`・`headers`（`packages/center/README.md` の「追加の MCP の server」の節、`packages/center/src/mcp-session.ts` の先頭の comment）。名前は英数字と `_` `-` だけで、center が組み立てる名前（`bantou`・`bantou-messenger`・`memory`）は断られる（同 README）。直接の書き換えに Center の再起動は要らず、Center の保存は file の今の値に重ねて書くので書き換えを巻き戻さない。ただし取り込みから保存（一時 file → rename）までのごく短い間に書き換えると、その書き換えは失われる（同 README。写す処理は `sessions.ts` の `adoptMcpFromDisk`）。したがって書いた後に file を読み戻し、値が残っている事を確かめる。`sessions.json` が壊れて読めない間は全 session の割り当てが外れるので（同 README の障害時の挙動）、書く前に控えを取り、一時 file へ書いてから rename する。`bantou-center mcp set` は旧設定の `mcp-connections.json` を書く CLI で、この用途には使わない（`packages/center/src/mcp-cli.ts` の先頭の comment）。ここまでは資料と source の読み取りで、実機では未確認。
- Center 上の session が host と同じ network namespace で動くか。Sam からは「cap 内から loopback への到達を実測した」と聞いている。検証用 Center では未確認。
- 既存の Center の `control.sock` などが HOME から決まる点（1.1 の照合の Q1・Q2）。HOME を分ける前提だが、実機で 2 つ並べた確認は無い。
- web の版: `setup-root.sh` の既定は npm の固定版。worktree の `packages/web/package.json` の版はそれより新しく、`--web-version` で変えられるが入るのは npm の公開版だけなので、親候補の source を確かめるには source から build する。手順は `bun install` の後に `packages/web` で `bun run build`、`node bin/bantou-web.mjs --config <path>` で起動（`docs/ops/web-install.md` の 110 行目。開発用と書かれている）。bin は `.output/server/index.mjs` を起こし（`packages/web/bin/bantou-web.mjs` の 82 行目）、package の `files` は `bin` と `.output`、`prepack` は `nuxt build`（`packages/web/package.json`）。ここまでは source の読み取りで、build は実行していない。build 出力に SPA が入るか、実機で bun と node の版が足りるかは未確認。`web-install.md` の「画面を持たない」は source（`ssr: false`、`app/pages`）と合わない。
- `guard`（Cloudflare Access）を省いた検証用 web の動き。
- 実機での rollback、終了 78、OS 再起動後の自動起動、session を持った状態の停止。
- Claude・JAI の plugin 候補を検証用 Center に載せる手順（Issue #123 のタスク 2）。この文書は環境の分け方までを扱う。

## 6. Sam と非公開でやり取りする値

- 検証用 broker・Center・web の port（4.1 の調査の後に提案する）。
- 検証用 Center の bind と `keyRanges`（接続元の範囲）。
- 検証用 Center の token（新規に作る）。
- 検証用に使う claude・codex・JAI の認証の出所（既存の物を複写しない）。
- 検証に使う binary・package の版と sha256。
- web を置くかどうか、置く時の guard の要否。
