# システム埋め込み指示（system instructions）の設計

> **0.1.102 の注**: 端末の道（pty・pty-wrapper・TerminalView・端末の画面の読み取り・statusLine の受け口を使う起動）は 0.1.102 で消えた。全 session が会話の道（claude は stream-json、codex は app-server）で動く。`packages/pty-wrapper` は外れ、`externalBin` は `bantou-center` だけ。以下の pty・wrapper・端末の画面・TerminalView の記述は、0.1.102 より前の設計の記録であり、今の作りではない。今の決定は `docs/design/conversation-view.md` の「0.1.102 の決定」。

2026-11-04。実装は `packages/center/src/system-instructions.ts`。

## 何か

center が master-cap（session の対話型 `claude --remote-control`）を起動するたびに、`--append-system-prompt` の値の**先頭**に付ける bantou 側の決まり文。利用者が設定で入れる追加指示（center 共通の `settings.instructions`、session ごとの `settings.instructions`）とは**別に管理**する。利用者の設定画面には出さず、編集もさせない。

最初の部品は `master-cap-role`: master-cap は自分では実装・修正・長い調査をせず、cap（server 上のオーケストレーター）に `remote_send` で指示を出し、結果を確かめ、利用者に報告する、という運用の案内。v3（2026-11-11）: 「計画と cap の起こし直し」の節を足した。master-cap は受けた指示の計画を立て（作業のまとまりに切り分け、順序と依存を決める）、作業のまとまりごとに cap を起こし直す（同じ cap を使い回し続けない）。まとまりが終わったら結果を確かめて cap を閉じる（server 側の会話も破棄される）。次のまとまりが前の結果を要する時は成果物と決定事項を goal に書いて渡す（閉じた会話は引き継がれない）。cap が failed の時は理由（`error` / `conversation.last_error_text` / `cap_last_error`）を見て、会話が大きすぎるなら閉じて起こし直す。起こし直す時期や条件の数値は書かない（判断は master-cap。`remote_list` の `conversation` が材料）。背景: 1 つの cap に 7 日間すべての task を流し続け、会話が上限を超えて cap が起動できなくなった。同じ節で cap を閉じる説明と「足りなければ同じ cap に続きの task」を「同じまとまりの中で」に直した。

v2（2026-11-10）: worker の progress report は push されない（push は ask / approve / done と完了通知）。進捗は `remote_list` で見る、の 1 行を道具の節に反映（center の config `remotes.pushProgress` で push する側に戻せるが、文面は既定に合わせる）。

2 つ目の部品は `master-cap-availability`: master-cap は常に利用者の指示をいつでも受けられる状態で働く。ビルド・テスト・release・長い待ちで自分の turn を塞がず、時間のかかる作業は cap に預ける。この Mac のローカルでしかできない作業（release の署名ビルド・publish など）は、ローカルのサブエージェント（Agent tool）か background 実行（`run_in_background`）に任せる（`master-cap-role` の「自分ではしない」の例外）。待つ時は turn を終えて通知で受け、並行の指示には普通に応える。

3 つ目の部品は `memory`（2026-11-11）: 外部記憶（`settings.memory`）がある session だけに付く。起動時と判断の前に `mcp__memory__` の context / recall を呼ぶ運用の案内。書き込みは bantou が自動で渡すので自分では呼ばない（設計は `docs/design/external-memory.md`）。memory の設定が無い session では部品も label も出ず、出力は従来と同じ。

`resession` 部品（2026-11-23 の改訂で v2。設計は `docs/design/resession.md` の 10.4）: 道具 `session_resession` が付く session（session 向けの窓口がある session）だけに付く（`when: ctx.resession === true`）。区切りがついた時に引継ぎの本文を `handoff` に渡して申告する決まりと、再起動後の最初の入力の扱いを書く。v2 では、最初の入力に center が渡した引継ぎの本文（取り出せなかった時はその事と置き場）が入っているので、common の [記録] の順に読んでから続ける、に一本化する（v1 にあった「外部記憶の `mcp__memory__handoff` で id から引く」分岐と、`memory` の有無による文の分岐は無くなる）。center が引継ぎを取り出せなかった時は、最初の入力に取り出せなかった事・理由・置き場が書いてあり本文は無い（その時は書いてある事と利用者の指示から続ける）。道具 `session_resession` の description も同じ v2 の挙動に直した（最初の入力で center が本文を渡す。`stored` の `memory` / `file` はどちらも center が保存先から取り出して渡す。`inputSchema` は変えない）。外部記憶の `mcp__memory__handoff` の道具は外さず残す（U15 A。リセッションの流れでは使わない）。今の版は v5（`system-instructions.ts` の `RESESSION_USAGE`）。v4 は利用者がリセッションを指示した時の読み方（`docs/design/resession.md` の 11 節）。v5（2026-12-28、#228）は、center が入れる「移行の依頼」の 1 行を center の指示として読み `session_resession` で引継ぎを渡す事と、再起動した最初の入力の引継ぎの後ろに「移行の指示」が付いていたら続きの作業の前に 1 回行う事の 2 行を足した（同 12 節。`docs/design/project-repository.md` の 5.1）。

## 並び

```
<部品 1>

<部品 2>
…

<center 共通の追加指示>

<session の追加指示>
```

部品どうし、部品と利用者の指示の間は空行 1 つ。どれも無ければ `--append-system-prompt` 自体を付けない。session の status の `instructions`（追加指示つきで起動したか）は**利用者の指示だけ**を数え、システム部品は数えない（画面の巻物アイコンの意味を変えない）。

## 部品（part）

```ts
interface SystemInstructionPart {
  id: string;        // 英数字と -。固定
  version: number;   // 文面を変えたら上げる
  title: string;     // 1 行の説明（ログ・center_info 用）
  when?: (ctx) => boolean;  // 省略 = 常に付ける。false の文脈では文面も label も出ない
  text: (ctx: { session: string; memory?: boolean }) => string;
}
export const SYSTEM_INSTRUCTION_PARTS = [MASTER_CAP_ROLE, MASTER_CAP_AVAILABILITY, MEMORY_USAGE];
```

- 文面は center の package の中に TypeScript の文字列として持つ。ファイル・config・環境変数からは読まない。理由: (1) center の版と一緒に配り、版で内容が決まる。(2) bun で 1 本に compile するので外部ファイルの同梱より単純。(3) テストで文面の要点（道具名、役割）を検証できる。
- 部品が見てよい文脈は `ctx` だけ（今は session 名と、memory の設定があるか `memory?: boolean`）。将来 center id や permissionMode を足す時も `ctx` に足す。
- 変更の手順: 文面を直す → `version` を上げる → `test/system-instructions.test.ts` の要点を更新する → 必要なら `docs/design` を直す。部品の追加は配列に足すだけ。
- 見える化: 起動した session の status に `systemInstructions: ["master-cap-role@3", …]`、`center_info` に `systemInstructions: [{ id, version, title }]`（条件付きの部品も全部出る。`memory@1` の title に「設定がある session だけ」と書く）。本文は status にも log にも出さない（`--append-system-prompt` の値は長さだけに伏せる）。

## 配線

- `daemon.ts` が supervisor に `systemInstructions: { build(ctx), labels(ctx) }` を渡す（`labels` は `applicableParts(ctx)` の label。配列でも渡せる）。supervisor は起動のたびに `build({ session, memory })` で文面を作り、利用者の指示と結合して `buildWrapperArgs` に渡す（`remote-control.ts`）。
- `server.ts`（MCP）は `center_info` に `describeSystemInstructions()` を出す。テストでは差し替えられる。

## 将来の拡張（設計だけ。未実装）

1. **部品の有効・無効**: center 共通・session の `settings.systemInstructions.disabled: ["<id>"]` で外せるようにする。合成は `sessions.ts` の `composeInstructions` と同じ場所で、`build(ctx, { disabled })` に渡す。既定は全部有効。
2. **適用条件**: 部品に `when?: (ctx) => boolean` を持たせる仕組みは 2026-11-11 に実装した（`memory@1` が使う。`applicableParts(ctx)`）。permissionMode や wrapper の有無、server の有無で出し分けるのは未実装（`ctx` に足す）。
3. **文面の差し替え（上級者向け）**: config の `remoteControl.systemInstructionsOverride: { "<id>": "<文面>" }` で部品単位に差し替える。版の追跡が効かなくなるので、ログに `override` と出す。
4. **cap / worker 側との共有**: server の `CAP_GUIDE` / `WORKER_GUIDE` は server package にある。共通化するなら protocol package に「文面の部品」を置き、center と server が同じ版を参照する。今は役割が違う（master-cap は指示を出す側、cap は worker を回す側）ので分けたままにする。

## 外した引数: `--no-chrome`

2026-11-04 に `buildWrapperArgs` から `--no-chrome` を外した（master-cap で Claude in Chrome の道具を使えるようにするため）。元は 2026-11-02 に「Chrome 拡張があると対話型 claude が『Claude in Chrome extension detected』の確認で止まる」ため付けたもの（`docs/history/20261102-0830-terminal-resize-loop/report.md`）。center のホストに Chrome 拡張が入っていると、起動直後にその確認が出て master-cap が止まることがある。その時は desktop のターミナルから答えるか、claude 側の設定で拡張の確認を抑える。
