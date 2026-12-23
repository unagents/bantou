# bantou-agent-plugin-claude

Claude CLI を Kuroco rc.2（`@kuroco/contract` 0.1.0-rc.2、`vendor/kuroco-contract/` に同梱）の Framework 規約へ接合する agent plugin。検証候補であり、正式公開はしていない。

CLI の実行は `packages/agent-bridge/src/plugins/claude/interactive.ts` の `startInteractive` を再利用する。この package は agent-bridge を変更しない。

## 構成

- `manifest.json`: agent `claude`、entry `./claude.mjs`、model key `Sonnet`・`sonnet`（value はどちらも `sonnet`）。
- `src/claude.ts`: `modelFor(modelValue)` を出す。manifest の key ごとの named export は `scripts/build.mjs` が生成する入口で付ける。
- `scripts/build.mjs` / `scripts/pack.mjs` / `scripts/verify-pack.mjs`: build、再現できる tar.gz の作成、展開先だけを見た入口の確認（Node・Bun）。
- `test/run.mjs`: 合成試験。偽 CLI（`test/fixtures/fake-claude.mjs`）だけを使う。
- `scripts/real-run.mjs` / `scripts/real-scenarios.mjs`: 実物の claude CLI での確認。実 API を使うので `npm test` からは呼ばない。

pack に入るのは `claude.mjs` と `manifest.json` だけで、この README と `scripts/`・`test/` は入らない。

## 手順

```sh
npm run -s typecheck
node scripts/build.mjs && node scripts/pack.mjs && node scripts/verify-pack.mjs
node test/run.mjs && bun test/run.mjs
# 実 CLI（実 API を使う）。BANTOU_REAL_SCENARIOS=question,switch のように場面を絞れる
node scripts/real-scenarios.mjs
```

`real-scenarios.mjs` は集計だけを出し、sessionId の値は出さない。場面は continueAndAbort（継続入力と abort→再開）、resume、approval（deny / allow）、question（AskUserQuestion）、switch（`/clear` の後の sessionId）。

## 既知の制約

### ターンの待ちに時間の上限は無い

入力 1 件を送った後、plugin はその入力の終わりを待つ。待ちが解けるのは次の場合だけで、時間の上限は無い。

- 実行部が `turn_end` を出した時。
- 実行部が `run_end` を出した時。CLI の子 process が終わり stdout を読み終えると、`stream-driver.ts` の `close` → `onExit` → `interactive.ts` の `finish` を通って `run_end` が出る（code を読んで確認。起こし直しの条件を満たす時は、途切れたターンに `turn_end`（interrupted）が足される）。
- event の読み取りが終わった・失敗した時。
- 実行部が入力の開始に失敗したと返した時（result は type: error）。入力を受け付けなかった時は、待たずに result（type: error）で終える。

止める手段は `abort` である。ターンは正当に長くかかり得て、規約の Options に時間の指定が無いので、plugin 側に固定の期限は置いていない。

`abort` は返事待ちの `canUseTool` を deny として打ち切り、CLI へ interrupt を送るだけで、待ち自体は解かない。interrupt の後に CLI が `turn_end` も返さず process も終わらない場合、その入力の待ちは残り、result は出ない。この状態は合成試験でも実 CLI でも再現していない（未検証）。期限が要る利用側は、自分で期限を切って query を閉じること。

### その他

- 入力を閉じた後、stream が終わる前に `status`（state: idle）が 1 件出る（実 CLI で観測）。result ではない。
- `/clear` で session id が替わる。替わった後の入力の message は新しい id だけで出る。`/clear` を送った入力そのものの message には、旧い id と新しい id の両方が現れる（実 CLI で観測）。
- 最初の sessionId が報告されるまで message は保留する。作り物の id は付けない。id が得られないまま CLI が終わった時は、result を出さず query が失敗する。
- 参照だけの添付（attachments）つきの入力は、result（type: error、code: `attachments_unsupported`）で終える。同じ query は続けられる。
- `sandbox: false` は CLI へ渡さず、notice（`sandbox_not_forwarded`）を出す。
- `canUseTool` が無い時は tool の使用を拒否し、notice（`can_use_tool_missing`）を出す。
- `mcpServers` の `args`・`env`・`headers` に文字列でない値が在ると失敗させる。`args` が配列でない時は失敗させず、引数なしで進む。

## 実 CLI で未検証の範囲

- resume で CLI が別の session id を報告する場合。
- CLI の起こし直しによる session id の切替（確認したのは `/clear` だけ）。
- macOS（arm64）以外。
