# 0.1.118 の release 指示（mac200 の session 向け）

書いた日: 2026-12-20。書いた場所: `MacBook-Pro2023` の worktree `/Users/koube/work/orchestration/bantou`、branch `feat/center-system-daemon`。

この file は、mac200 の session が質問せずに release を最後まで流す為の指示。手順の正本は `docs/ops/release.md`。ここには、今回の版に固有の決定だけを書く。正本とこの file が食い違う時は、この file の「決定」を優先し、他は正本に従う。

## 決定（利用者に聞き直さない）

- 出す版: `0.1.118`。着手時に develop の版が既に 0.1.118 以上なら、その次の patch 版に読み替える。
- 出す中身: `origin/feat/center-system-daemon` の先頭。develop（`8476a181` = `bantou 0.1.117 cask`）を merge 済みで、develop との差は次の 3 file だけ（app の実行 code の差は無い）。
  - `docs/ops/center-system-daemon-handoff.md`
  - `docs/ops/release-0.1.118-mac200.md`（この file）
  - `packages/center/test/daemon-smoke-service.test.ts`
- e2e: 流さない（`--skip-e2e`）。0.1.117 との差が文書と test だけの為。
- 入れ替え: `release.sh` には `--no-swap` を付ける（app の中の session が自分を止めない為）。入れ替えは公開の後、`docs/ops/release.md` の 7 節の brew の形で行う。
- 署名: 証明書つき。ad-hoc（`APPLE_SIGNING_IDENTITY=-`）では公開しない。
- 触らない物: Gitea、force push、稼働中の launchd の登録、`.codex/`・`.worktrees/`・`packages/pty-wrapper/` の未追跡物。

## この版に入らない物（完了と報告しない）

- system LaunchDaemon 用の installer（pkg）、特権 control helper、system mode の通常更新、管理 CLI（`service status/stop/restart/uninstall`）は未実装。`/Library/Application Support/Bantou/service.json` を置く物が無いので、0.1.118 を入れても center は従来の形（desktop の sidecar / LaunchAgent）で動く。
- Core の service 起動境界・state 排他・監督処理と、center-app の管理専用分岐は develop に既に入っている（`origin/develop` `8476a181` の tree に `service-mode.ts`・`service-supervisor.ts`・`state-lock.ts`・`center-app/src-tauri/src/service.rs` が在る事を 2026-12-20 に確認）。
- 詳細と残作業は `docs/ops/center-system-daemon-handoff.md`。

## 手順

### 1. develop へ取り込む

repo の clone の root で流す。

```bash
git fetch origin
git push origin origin/feat/center-system-daemon:refs/heads/develop
```

- 早送りなので force は要らない。通ったら 2 へ。
- `rejected`（develop が先へ進んでいた）の時だけ、次で取り込む。衝突したら、衝突した file 名を報告して終える。

```bash
git checkout develop && git pull --ff-only origin develop
git merge --no-edit origin/feat/center-system-daemon
git push origin develop
```

### 2. 公開の前の test（develop の同じ commit で）

`docs/ops/release.md` の 3 節のとおり。

```bash
git checkout develop && git pull --ff-only origin develop
bun install && (cd packages/protocol && npm run build) && bun install
(cd packages/center && npm run typecheck && npm test; bun run test:bun)
(cd packages/desktop && bun run typecheck)
```

判定:

- typecheck は 2 つとも exit 0 が条件。落ちたら出力を報告して終える。
- center の test は、落ちた物が下の「既知の失敗」だけなら先へ進む。それ以外が 1 件でも落ちたら、file 名と test 名を報告して終える。

既知の失敗（`MacBook-Pro2023`・bun 1.3.13・node 24 で観測。変更前の `6d28b103` でも同じ 5 件が落ちたので、service の変更による回帰ではない。原因は未特定。mac200 で落ちるかは未確認）:

| file | test |
|---|---|
| `review-agent-codex-flow.test.ts` | B4（期待「使えないエージェント」に対し「起動失敗: spawn」） |
| `sessions.test.ts` | 2 件（期待 `/var/...` に対し `/private/var/...`） |
| `stand-in-orphan.test.ts` | 「前の子が生きている」 |
| `temp-sandbox.test.ts` | 「macOS: git の状況確認」 |
| `graphql-conversation-c4.test.ts` | 7（並べて流した時だけ `.test-tmp/home-switch-*` の EACCES。単独では 7/7 通る） |

- bun の組（`test:bun`）は bun 1.3.13 では `node:sqlite` が無く落ちる（`release.md` 3 節）。mac200 の bun 1.4.x で流す。

### 3. preflight

```bash
packages/desktop/scripts/release-preflight.sh 0.1.118
```

- 末尾が `preflight ok` なら 4 へ。`preflight NG` なら NG の行を報告して終える（`release.md` 1 節・1.4 節。その場で証明書や token を作り直さない）。

### 4. 公開

```bash
packages/desktop/scripts/release.sh --skip-e2e --no-swap 0.1.118 2>&1 | tee /tmp/bantou-release-0.1.118.log
```

- background で流し、log を見る。dry-run は挟まない（挟んでもよいが、条件ではない）。
- 途中で止まった時は `release.md` の 8 節（push の前なら同じ版で流し直す。push の後なら流し直さず、残りの段を手で行う）。

### 5. 公開の後の確かめ

`release.md` の 6 節の 4 つの command を、版を `0.1.118` にして流す。資産が 4 つ、`latest.json` と tap の版が 0.1.118、main と tag が版上げの commit、develop がその 1 つ先、である事。

### 6. 入れ替えと JAI の確かめ

- `release.md` の 7 節の brew の形で mac200 の app を入れ替える。
- その後、`release.md` の 0 節のとおり、repo の root で `export CENTER_USER=koube` をしてから `docs/ops/jai-setup.md` の 6.1 節の block を流す。`RESULT: OK`・`exit=0` で済み。通らない時は出力を報告して終える（release は取り消さない）。

### 7. 記録

`docs/ops/center-system-daemon-handoff.md` の末尾に、流した版、各段の結果（test の落ちた件、preflight、公開の後の確かめ、入れ替え、JAI の確かめ）、流していない物を足し、develop へ commit・push する。

## 報告して終える条件（これ以外では止まらない）

- 1 の merge が衝突した。
- 2 で typecheck が落ちた、または既知の失敗以外の test が落ちた。
- 3 が `preflight NG`。
- 4 が push の後に止まり、8 節の手での続きも通らない。
