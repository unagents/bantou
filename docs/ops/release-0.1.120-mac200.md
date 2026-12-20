# 0.1.120 の release 指示（mac200 の session 向け）

書いた日: 2026-12-20。書いた場所: `MacBook-Pro2023` の worktree `.worktrees/jai-driver`、branch `fix/jai-think-hidden`。

この file は、mac200 の session が質問せずに release を最後まで流す為の指示。手順の正本は `docs/ops/release.md`。ここには、今回の版に固有の決定だけを書く。正本とこの file が食い違う時は、この file の「決定」を優先し、他は正本に従う。

## 決定（利用者に聞き直さない）

- 出す版: `0.1.120`。着手時に develop の版が既に 0.1.120 以上なら、その次の patch 版に読み替える。
- 出す中身: issue #1（JAI の思考の全文がチャット本文に出る不具合）の修正。branch `fix/jai-think-hidden` の PR を develop へ merge した先頭。base は develop の `bcb50b54`（`bantou 0.1.119 cask`）。
  - center: `packages/center/src/agents/jai/think-split.ts`（新規）・`normalizer.ts`・`conversation/types.ts`・`graphql/schema-conversation.ts`
  - ui: `packages/ui/` の会話の 6 file（partial の `thinking` の印で「考え中」を出す）
  - test と確認 script: `packages/center/test/jai-think-*.test.ts`・`packages/ui/test/conversation-thinking.test.ts`・`packages/desktop/e2e/`（mock と spec 1 件）・`packages/center/scripts/jai-think-check.ts`
- `packages/protocol/messenger/` と `packages/server/` は変えていない。protocol の版上げと server の公開は無い。
- JAI の SDK の版: 上げない（0.1.13 のまま）。`release.md` の 1.4 節・1.5 節は流さない。
- e2e: `release.sh` では流さない（`--skip-e2e`）。関係する spec（`e2e/conversation-session.spec.ts`）は 2026-12-20 に `MacBook-Pro2023` で 9 件通した。ほかの spec は流していない。
- 入れ替え: `release.sh` には `--no-swap` を付ける。入れ替えは公開の後、`release.md` の 7 節の brew の形で行う。
- 署名: 証明書つき。ad-hoc（`APPLE_SIGNING_IDENTITY=-`）では公開しない。
- 触らない物: Gitea、force push、稼働中の launchd の登録、未追跡物。

## 書いた時点で済んでいない事

- 本物の JAI に 1 問送る確かめ（issue #1 の完了条件の 1 つ）。`MacBook-Pro2023` で 2 回流し、2 回とも JAI が `HTTP 403: Your daily credit limit has been reached` を返して返事が得られなかった。下の 3 で mac200 の session が流す。
- 「考え中」の画面は e2e の 1 件で確かめた（表示・文言・点滅の class・確定で消える）。実機の app の画面では見ていない。

## 手順

repo の clone の root で流す。

### 1. PR を develop へ merge する

```bash
git fetch origin
gh pr merge fix/jai-think-hidden -R unagents/bantou --merge
git checkout develop && git pull --ff-only origin develop
git log --oneline -3
```

- `already merged` と出た時はそのまま進む。
- merge が衝突で出来ない時は、gh の出力を報告して終える。

### 2. 公開の前の test（develop の同じ commit で）

```bash
bun install && (cd packages/protocol && npm run build) && bun install
(cd packages/center && npm run typecheck && npm test; bun run test:bun)
(cd packages/ui && bun test test)
(cd packages/desktop && bun run typecheck)
```

判定:

- typecheck は 2 つとも exit 0 が条件。落ちたら出力を報告して終える。
- ui の test は全件通る事が条件。
- center の test は、名前に `jai` を含む file が 1 件でも落ちたら、file 名と test 名を報告して終える。それ以外で落ちた物が下の「既知の失敗」だけなら先へ進む。既知でも jai でもない物が落ちたら、file 名と test 名を報告して終える。

既知の失敗（どれも今回の変更と関係しない）:

- `docs/ops/release-0.1.118-mac200.md` の表の 5 件（`MacBook-Pro2023` で観測。mac200 で落ちるかは未確認）。
- `conn-guard.test.ts` の「[plain] 読まれない SSE は stallMs で破棄される」（bun の組。`MacBook-Pro2023`・bun 1.3.13 で、今回の変更を外した状態でも落ちた。mac200 の bun 1.4.x で落ちるかは未確認）。
- bun 1.3.13 での bun の組の `node:sqlite`・`test() inside another test()`（`release.md` 3 節。mac200 の bun 1.4.x で流す）。

`MacBook-Pro2023` での結果（2026-12-20）: center の node の 2 組は fail 0、center の typecheck と desktop の typecheck は exit 0、ui の test は全件通過。

### 3. 本物の JAI に 1 問送る（公開の前。画面なし）

jai-tui の認証を持つ利用者（mac200 は `koube`）で流す。動いている center には繋がず、この clone の code を直に起こす。

```bash
(cd packages/center && node --import tsx scripts/jai-think-check.ts 2>&1 | grep 'jai-think-check'; echo "exit=${PIPESTATUS[0]}")
```

- `exit=0`: タグ無し。4 へ進む。7 で issue #1 の該当の行に印を付ける。
- `exit=1`: think タグが本文か進行中の文に出た。**公開しない。** 出力の全文を報告して終える。
- `exit=2`: 起動か返事の失敗（credit の上限の `HTTP 403` を含む）。1 回だけ流し直す。同じなら出力を記録して 4 へ進む（公開は止めない。issue #1 の該当の行は印を付けないまま残し、報告に書く）。

### 4. preflight

```bash
packages/desktop/scripts/release-preflight.sh 0.1.120
```

- 末尾が `preflight ok` なら 5 へ。`preflight NG` なら NG の行を報告して終える（その場で証明書や token を作り直さない）。

### 5. 公開

```bash
packages/desktop/scripts/release.sh --skip-e2e --no-swap 0.1.120 2>&1 | tee /tmp/bantou-release-0.1.120.log
```

- background で流し、log を見る。dry-run は挟まない（挟んでもよいが、条件ではない）。
- 途中で止まった時は `release.md` の 8 節。

### 6. 公開の後の確かめ・入れ替え・JAI の起動の確かめ

- `release.md` の 6 節の 4 つの command を、版を `0.1.120` にして流す。資産が 4 つ、`latest.json` と tap の版が 0.1.120、main と tag が版上げの commit、develop がその 1 つ先、である事。
- `release.md` の 7 節の brew の形で mac200 の app を入れ替える。
- repo の root で `export CENTER_USER=koube` をしてから `docs/ops/jai-setup.md` の 6.1 節の block を流す。`RESULT: OK`・`exit=0` で済み。通らない時は 6.1 節の表、それでも通らなければ出力を報告して終える（release は取り消さない）。
- 3 が `exit=2` だった時は、ここで 3 の block をもう 1 回流し、結果を記録する。

### 7. 記録

- 3（か 6）が `exit=0` だった時だけ、issue #1 の該当の行に印を付ける:

```bash
gh issue view 1 -R unagents/bantou --json body -q .body | sed 's/^- \[ \] 本物の JAI に 1 問送り/- [x] 本物の JAI に 1 問送り/' > /tmp/issue1-body.md
gh issue edit 1 -R unagents/bantou --body-file /tmp/issue1-body.md
```

- issue #1 に comment を 1 つ足す（`gh issue comment 1 -R unagents/bantou --body-file <file>`）: 出した版、2 の落ちた件、3 の出力、preflight、公開の後の確かめ、入れ替え、JAI の起動の確かめ、流していない物。
- 完了条件の行がすべて印つきなら issue を閉じる（`gh issue close 1 -R unagents/bantou`）。1 つでも残れば閉じない。

## 報告して終える条件（これ以外では止まらない）

- 1 の merge が出来ない。
- 2 で typecheck か ui の test が落ちた、または jai の test か既知でない test が落ちた。
- 3 が `exit=1`。
- 4 が `preflight NG`。
- 5 が push の後に止まり、8 節の手での続きも通らない。
