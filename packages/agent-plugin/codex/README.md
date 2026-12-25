# bantou-agent-plugin-codex

Codex CLI を Kuroco rc.2（`@kuroco/contract` 0.1.0-rc.2、`vendor/kuroco-contract/` に同梱）の Framework 規約へ接合する agent plugin。検証候補であり、正式公開はしていない。

CLI の実行は `packages/agent-bridge/src/plugins/codex/interactive.ts` の `startInteractive`（`codex app-server`）を再利用する。この package は agent-bridge を変更しない。

## 構成

- `manifest.json`: agent `codex`、entry `./codex.mjs`、version `0.1.0-rc.2`。models と既定は `models.snapshot.json` から `scripts/snapshot-models.mjs apply` が生成する（手で書かない）。今の snapshot は 9 件で、model ごとに表示名の key と slug の key を持つ。既定は `gpt-6.3-astra`。value は推論の実 query では確かめていない。
- `src/codex.ts`: `modelFor(modelValue)` を出す。manifest の key ごとの named export は `scripts/build.mjs` が生成する入口で付ける。manifest に無い key の export は無い。
- `scripts/build.mjs` / `scripts/pack.mjs` / `scripts/verify-pack.mjs`: build、再現できる tar.gz の作成、展開先だけを見た入口の確認（Node・Bun）。
- `test/run.mjs`: 合成試験。偽 codex（`test/fixtures/fake-codex.mjs`）だけを使う。偽 codex は `--version` に答え、それ以外は agent-bridge の偽 app-server（`packages/agent-bridge/test/plugins/codex/fixtures/fake-interactive-app-server.mjs`）として動く。
- `HANDOFF.md`: 引継ぎ（既存資産と差分の表、検証の結果、未検証の範囲）。

pack に入るのは `codex.mjs` と `manifest.json` だけで、この README と `scripts/`・`test/` は入らない。

実物の codex CLI で動かす script は無い（Claude plugin の `real-run.mjs`・`real-scenarios.mjs` に当たる物は作っていない）。

## 手順

```sh
node scripts/build.mjs && node scripts/pack.mjs && node scripts/verify-pack.mjs
node test/run.mjs && bun test/run.mjs
```

`npm run typecheck` は `../../agent-bridge/node_modules/.bin/tsc` を使う。それが無い環境では、別に入れた typescript の `tsc --noEmit -p tsconfig.json` を使う（`@types/node` の場所は `--typeRoots` で渡す）。

## Options の扱い

- codex の path: `options.env`（無ければ `process.env`）の `BANTOU_CODEX_PATH` を先に使い、無ければ agent-bridge の `resolveCodex`（`plugins/codex/path.ts`）の探索に任せる。版は `CODEX_MIN_VERSION`（0.174.0）以上を求め、満たさなければ query は失敗する。
- `permissionMode`・`allowedTools`・`disallowedTools`: 実行部へ `permissionPolicy` として渡す。mode と codex の approval policy・sandbox の対応は agent-bridge の `PERMISSION_MODE_TO_CODEX`（`plugins/codex/launch.ts`）に在る。codex で適用しない項目（`ignoredPolicyItems` が返す物）は notice（`permission_policy_ignored`）で知らせる。
- `resume`: thread id として実行部へ渡す。message は最初からその id で出る。
- `systemPrompt` の preset: `append` だけを実行部の `instructions` へ渡し、notice（`system_prompt_preset`）を出す。
- `mcpServers`: stdio（`command`）と http・sse（`url`）を渡す。`args`・`env`・`headers` に文字列でない値が在ると失敗させる。`args` が配列でない時は失敗させず、`args` を実行部へ渡さない。それ以外の形は失敗させる。
- `sandbox: false`: codex へ渡さず、notice（`sandbox_not_forwarded`）を出す。
- 起動前に失敗させる物: `systemPrompt` の文字列、`outputFormat`、`sandbox`（`false` 以外の値）、`sessionId`。

## 承認と質問

- `canUseTool` の `behavior: "allow"` だけを許可にする。`deny`、それ以外の戻り値、例外は拒否にする。
- `canUseTool` が無い時は tool の使用を拒否し、notice（`can_use_tool_missing`）を出す。
- 質問は `updatedInput.answers` を答えにする。`answers` が無ければ拒否にする。
- `updatedPermissions` が空でない時は実行部へ `remember` を渡す。中身が実行部の示した suggestions と違う時は notice（`updated_permissions_replaced`）を出す。この経路は合成試験に無い（未検証）。
- `abort` は返事待ちの `canUseTool` を拒否として打ち切り、実行部へ interrupt を送る。

## 既知の制約

### ターンの待ちに時間の上限は無い

入力 1 件を送った後、plugin はその入力の終わりを待つ。待ちが解けるのは次の場合だけで、時間の上限は無い。

- 実行部が `turn_end` を出した時（result は success、`interrupted` なら aborted、`error` なら error）。
- 実行部が `run_end` を出した時。ターンが開いていて result がまだなら、result（error、取り消しなら aborted）を 1 件出す。
- event の読み取りが終わった・失敗した時。失敗なら query は失敗する。
- 実行部が入力を受け付けなかった・入力の開始に失敗したと返した時（result は type: error）。

止める手段は `abort` である。interrupt の後に codex が `turn_end` も返さず process も終わらない場合、その入力の待ちは残り、result は出ない。この状態は再現していない（未検証）。期限が要る利用側は、自分で期限を切って query を閉じること。

### その他

- 最初の thread id が報告されるまで message は保留する。作り物の id は付けない。
- 入力が尽きた時に thread id がまだ無ければ、決まるまで最長 15 秒待ってから閉じる（event の終わり・失敗でも打ち切る）。id が最後まで得られず、保留した message が在れば、外へ出さずに query は失敗する。
- thread id が得られる前に実行部が ok 以外で終わった時、query は失敗する。
- 参照だけの添付（attachments）つきの入力は、result（type: error、code: `attachments_unsupported`）で終える。同じ query は続けられる。
- 画像は `blocks` の image で渡す。1 件の上限は 5 MiB で、超えると query は失敗する。一時 dir（`bantou-codex-*`）へ書き出し、query の終わりに消す。
- 入力の処理が例外になった時、result がまだ出ていないターンには result（type: error、code: `plugin_error`）を出そうとしてから query を失敗させる。
- 閉じる時は実行部の `close` を最長 10 秒待つ。

## 未検証の範囲

- 実物の codex CLI・実 API での動作（すべて）。確認は偽 codex に対する合成試験だけである。
- snapshot の model の value（既定の `gpt-6.3-astra` を含む 9 件）が実 CLI・実 API の推論で通るか（推論の実 query は流していない）。
- resume で codex が別の thread id を報告する場合。偽 app-server は知らせを `th-1` 固定で出すので、合成試験の resume は `th-1` だけである。
- macOS（arm64）以外。

## model の一覧の更新（build-time snapshot）

model の一覧は実行時には取らない（rc.2 の契約どおり manifest 固定）。一覧は Codex CLI の model catalog の cache（`$CODEX_HOME/models_cache.json`）から作る。

```sh
node scripts/snapshot-models.mjs take --default <slug> --account '<どの account の cache か>' --write
node scripts/snapshot-models.mjs apply   # manifest.json と agent-bridge の plugins/codex/models.json を生成
node scripts/snapshot-models.mjs check   # snapshot と生成物の一致を確かめる
node scripts/build.mjs && node scripts/pack.mjs && node scripts/verify-pack.mjs
```

- `take` は cache の `visibility == "list"` の行だけを採る。`--write` が無ければ file は書かない。
- cache に model の既定の印は無いので、既定は `--default` で必ず渡す。その slug が一覧に無い時、`--default`・`--account` が無い時、cache が無い時は error で止まり、一覧は作らない。
- cache の identity の値は snapshot に書き出さない。
- pack の名前は `package.json` の version から作る。一覧を替えたら version を上げて pack し直す。
