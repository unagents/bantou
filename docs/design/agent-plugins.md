# エージェントプラグインの契約（V1）

Issue: unagents/bantou #3（親 #2）。Center（対話）と Server（worker）が同じ組み込みプラグインを読む為の契約。契約だけで、Center・Server の動きは変えない（center が変えたのは event の型の再 export だけ）。

## package

- `packages/agent-bridge`（`@agent-hand/bantou-agent-bridge`、private、ESM。公開面は exports の `./runtime` と `./plugins` の 2 つの根）。`src/runtime` = 契約・registry・包み、`src/plugins` = `{claude,codex,jai}` の場所と固定の `builtinPlugins`（実装は #5〜#7）、`test/{runtime,plugins}` = 契約 test・境界の test、`scripts/jai/` = JAI の取得・catalog 生成・staging・build への組み込み（入口は `index.ts`）。
- exports を `./runtime` と `./plugins` の下の用途別の path に分けるのは、browser から読む物に node の module を入れない・test 用を本番から読まない・一覧だけを読む時に実装を読み込まない為。
- 新しい path を足す時は、用途（browser／node／test）を 1 つに決め、`test/*/boundary.test.ts` の browser の検査（browser 用なら）に足す。
- 入口: `.`（全部）、`./manifest`（manifest・catalog の型と検証。node の module を使わず browser から読める）、`./events`、`./testing`（契約 test。test 専用）。
- 形: 生の ts を export する（`packages/center-client` と同じ）。`bun build --compile` も Nitro の bundle も ts をそのまま取り込めるので、build 工程を足さない（protocol の tsc build 方式だと両方の前に build が要る）。
- center・server・ui・desktop を import しない（型だけも不可）。`test/runtime/boundary.test.ts` が守る（旧い 2 つの package 名が残っていたら落ちる検査も同じ file）。center が bridge の runtime に依る（event の型の正本は `./runtime/events`）。

## manifest V1

```ts
{ schemaVersion: 1; id; label; transport: "cli" | "sdk" | "native-sdk";
  capabilities: { interactive, worker, resume, interrupt, approval, usage: boolean };
  catalog: ModelCatalog }

// Issue #4 の形。型と検証（validateCatalog）は browser から読める `./manifest` にある。
ModelCatalog = { schemaVersion: 1; recommendedModelId: string; models: { id; label; value }[] }
```

検証: schemaVersion が 1、id・label・value が空でない、id の重複なし、recommendedModelId が models の id に在る。`defaultModel` は無い。

## 実行の入口

`plugin.create(deps)` → `{ probe(host), start(request, signal) }`。`start` は `{ events, send, interrupt, setModel, close }` を返す。
worker は同じ `start` の `mode: "worker"`。input は start で渡し、1 run で閉じる（worker の `send` は `unsupported_mode`）。

### モデルの扱い

- JAI の `models.json` は、build 時でなく **SDK を置く時**（`packages/agent-bridge/scripts/jai/sdk.mjs`）に、置き場の `<版>/` へ作る。build 時に作ると、SDK のモデルの値が公開の成果物に入る為（Issue #4 の「build 時に生成」をこの決定で替える）。

runtime は `modelValue` を catalog と突き合わせない。catalog での検証は「新しく選ぶ時」（#4 の関数。id で選び value へ変換）の仕事で、runtime は解決済みの value をそのまま provider に渡す。古い記録の catalog 外のモデルは保全し、実行できるかは provider が判定する（Codex は実行時に増えるモデルが在る）。`modelValue: string | null`（null = 古い記録でモデルの指定が無い。provider の既定に任せる）。

例外: JAI の plugin は、起動の前に自分の入口で `modelValue` を manifest の catalog と突き合わせる（#7 / #40 の起動入力の再検証。`packages/agent-bridge/src/plugins/jai/launch-input.ts`）。catalog の value か id に無い値、またはこの host に catalog が無い時の値の指定は、実行子を起こす前に同期の `invalid_request` で断る。null（指定なし）は通す。したがって JAI では、古い記録の catalog 外のモデルは記録には残るが、その値のままでは起動できない。共通の契約の suite（`packages/agent-bridge/src/runtime/testing/contract.ts`）は、この plugin を `validatesModel: true` で呼び、素通しの代わりに「catalog に無い値は起動前に `invalid_request`、null は通る」を見る。claude・codex は `validatesModel` を付けず（既定 false）、上の素通しのまま。

### request

| 項目 | 内容 |
|---|---|
| mode / cwd / profileRef / modelValue | 上の通り |
| env | 呼ぶ側が filter 済み。plugin は足し引きしない（center と server の filter は別） |
| instructions | 追加の指示（system prompt の後ろ）。Issue #3 の項目名に合わせた（以前の名前は appendInstructions で、意味は同じ） |
| mcpServers | 中立の定義（stdio / http / sse）。claude の JSON・codex の TOML への変換は plugin |
| outputSchema | worker の構造化の結果の JSON schema |
| permissionPolicy | `{ mode: string, allowedTools?, disallowedTools?, sandbox? }`。mode は今の permissionMode の値をそのまま運ぶ |
| resumeRef / newSessionId | 続きの会話の id / 新しく始める時に使う会話の id |
| timeoutMs / closeGraceMs | 時間の上限 / 終了後に pipe を閉じるまでの猶予 |
| providerOptions | plugin ごとの型付きの追加。`claude: { extraArgs, workerArgs }` など今の互換の為の物だけ |
| hooks | `onSpawn({pid,pgid})` / `onExit()` / `onRawLine(line)`（下） |
| input | `{ text, attachments? }` |

## event

`events` は center の `ConversationEventBody` と同じ物（**型の正本は bridge の `./runtime/events`**。center の `conversation/types.ts` はそこから再 export する。写しは無い）に、run の終端 `run_end` を足した物。`seq` / `at` / `sessionId` は host が付ける。

```ts
RunEnd = { kind: "run_end"; result: RunResult }
RunResult = { outcome: "ok"|"error"|"cancelled"; providerSessionId?; finalText?; structuredOutput?;
  usage?: { contextTokens: number | null; contextWindow: number | null }（両方 null なら付けない）; durationMs?; signal?; timedOut?; error?: { code; message } }
RunErrorCode = auth_missing | permission_denied | unsupported_platform | executable_missing | session_missing
             | timed_out | crashed | output_invalid | provider_error
```

- `structuredOutput` は `outputSchema` を渡し、その schema で検証済みの時だけ残る（包みが検める。通らなければ消し、ok なら `output_invalid` の error にする。`outputSchema` を渡したのに ok で `structuredOutput` が無い時も `output_invalid`。どちらも `finalText`・`providerSessionId`・`usage`・`durationMs` は結果に残す）。
- `outputSchema` が使える keyword は `type` / `enum` / `const` / `properties` / `required`（own property のみ）/ `items` / `additionalProperties`（boolean）。`title`・`description`・`$schema`・`$id`・`$comment`・`default`・`examples` は検証に関わらないので通す。それ以外（anyOf・oneOf・allOf・$ref・pattern・minLength・minimum など）は黙って通さず、`start` で `invalid_request`。
- probe の「使えない理由」も同じ code: `{ available: false; code; reason }`。

## 会話の操作と許可

### 発言・割り込み・起動（interactive）

- interactive の `start` は発言を受けない（`input` は空。空でなければ `invalid_request`）。最初の発言も `send` で送る。起動が済んだ事（ready）は最初の `status: idle` で知らせる。それまでに `send` が呼ばれたら plugin が待たせる。
- `send(input)` は `SendReceipt = { accepted: true; queued: boolean; ref?: Record<string,string>; started?: Promise<{ ok: true } | { ok: false; code; reason }> } | { accepted: false; code; reason }` を返す。「渡せた」(`accepted`) と「始まった」(`started`) を分ける。`accepted` は、相手に渡せた所ですぐ返す（相手の仕事の始まりを待たない）。`started` は最初の発言の結末と、始まらなかった時の扱いに使う（無い = 渡せた時に始まったと見なす）。plugin が上限を持ち（JAI は 30 秒）、止めた・落ちた時は必ず `ok:false` で決着する。始まらなかった時の notice（`turn_start_failed`・`turn_start_timeout`）と `status: idle` は plugin が出す。`queued` = 今の turn の後ろに積まれた / 割り込みで入った。`ref` は provider の側の id（Claude の `uuid`、Codex の `thread`）で、host が sent-log に残す。形の違う返りは包みが `plugin_error` にする（`started` の形違い・reject は `ok:false` で決着させる）。
- 順の決まり: その発言が原因の event は `accepted` を返した後に出す。包みも守る: `send` の返事を待つ間に plugin から来た event は返事の後に渡す。溜めた物が残っている間は、送信中でなくても新しい event を必ずその後ろに積む（追い越さない。問いの取り消し `ask_resolved: cancelled` も、溜めが在れば後ろ）。溜めが空で送信中の時だけ、取り消しは止めずに通す。終端は溜めを先に全部流してから出す（止まっている間も中止は効く）。流す時機は返事の次の macrotask: 返事を受けた側の継続（`user_message` の発行）は microtask だけで終わるので、時間ではなく順で「受け手の継続の後」になる。溜めは `maxBuffered` まで。ただし、plugin が発言をまだ相手へ書かずに待っている間（前の発言の返事・起こし直しを待つ）は、来た event はその発言が原因ではないので溜めない: plugin は待ち始めに `{ kind: "send_wait", waiting: true }`、待ち終わりに（相手へ書く前に必ず）`waiting: false` を `events` に流し、包みはその間の event を順のまますぐ渡す（画面の文が止まらない）。印は host に配らない。
- 3 者の当てはめ:

| | accepted を返す時機 | started | 最初の発言の結末 |
|---|---|---|---|
| Claude | 行を書けた時 | 無い（= 渡せた時に始まった） | 書けた |
| Codex | turn/start を出した時 | turn/start の成否（失敗は `turn_start_failed`） | turn/start の成否 |
| JAI | 子へ書けた時 | 30 秒以内の run の始まり（越えたら `turn_start_timeout`） | run の始まり |

  ダミー（`dummyCli`=すぐ始まる、`dummyLateStart`=後で始まる、`dummyNeverStart`=始まらない）を `runContractSuite` に通す。
- `StatusBody.cause: "output"` = 発言が無いのに相手が自分で始めた turn。付けるのは plugin。
- `StatusBody.stateOnly: true` = 会話の状態だけを動かし、画面への記録には入れない（`record: true` の逆）。turn の始まりの `running` は画面へ 1 つだけ出す: Claude は stream の init の status（`record`）が出すので、状態の `running` に `stateOnly` を付ける。問いの答えの後に同じ turn へ戻る `running` にも付ける（Codex。待機中に子の問いを待つ間に始まった turn の `running` は新しい turn なので付けない。利用者の発言で始まった turn も、相手が自分で始めた turn（`cause: "output"`）も同じ）。どちらの印も Center が外してから流す。
- `interrupt()` は止める turn が無い時、`AgentRuntimeError("not_running")`。
- **発言と操作の順**: host は、発言（`send`）を前の返事を待たずに頼まれた順で渡す。順は plugin が守る（`src/plugins/shared/send-order.ts`）。中断・モデル・権限の mode の変更は、先に頼まれた発言の自分の側の仕事（添付の読み・書き込み）だけを待ち、相手の返事・準備を待つ発言は待たない（待つと、相手が答えない間、止める指示が届かない）。Codex の追加の発言（`turn/steer`）は前の返事を待たずに出し、断られた物の送り直しだけを頼まれた順に行う。`turn/start` の発言の後は、turn の id が分かる（答えか `turn/started` の知らせ。早い方）まで、次の発言を待たせる。
- **Codex の送り直しと待つ上限**（`codex/session.ts`）: 追加の発言をはっきり断られた（-32600）時だけ、`turn/start` で 1 回だけ送り直す。受けられた物・時間切れや切断で届いたか分からない物は送り直さない（2 重に届けない）。送り直しの順を守る為に、後の発言は、終わった turn への追加の返事を待つ。待つのは turn が終わってから 2 秒まで（`STEER_REPLY_GRACE_MS`。返事の無い発言が何個在っても合わせて 2 秒）。上限の後に断りが来た発言は、順が後になっても 1 回だけ送り直す。
- **中断より前に頼まれた発言を、中断の後に新しい turn で走らせない**（Codex）: 止める turn が在れば、待っている発言をその turn への追加として出し切ってから止める。走る turn が無く、待っている発言だけが在れば、出さずに断りとして返す（`accepted: false`）。どちらも、後から断られた追加の発言は送り直さない。`turn/start` を出した後で turn の id がまだ分からない間の中断は、今までどおり `turn_starting`（届いていない）で、何も取りやめない。
- **Codex の子の thread（subagent）**: 子の知らせは親と同じ口に来る。`params.threadId` が自分の thread と違う turn の始まり・終わりと使用量は、親の状態・context・worker の結果（文・使用量・失敗の理由・終わり）に使わない。子の文・道具の枠・知らせは会話に出す。threadId の無い知らせ（古い Codex）と、自分の thread が決まる前の知らせは自分の物と見る。
- **Codex の turn の id の当てはめ**: 始まりの知らせは、まだ id の分からない `turn/start` の発言のうち最初の物（`turn/start` を出した順。待つ上限の後に断られて送り直した発言は、頼んだ順が先でも出した順は後）に当てる。答えで分かった id・今の turn と同じ id・終わった id の知らせは当てない（終わった id の知らせでは作業中にも戻さない）。答えの id が知らせから当てた id と違えば、答えに直す。今の turn でない turn の終わり（次の turn が始まった後に遅れて来た・2 度目に来た・知らない turn）では、今の turn を終わりにせず、host に `turn_end` も出さない（host は `turn_end` で道具の枠を閉じる）。ただし `turn/start` の答えを待つ間（今の turn の id がまだ無く、作業中）は、まだ終わっていない知らない id の終わりを今の turn の終わりと見る（始まりの知らせより先に終わりが来た turn）。答えで id が分かっただけで始まりの知らせの無い turn（同時に出した `turn/start` の後の方）は、ほかの turn の始まりで終わった事にしない。その turn の始まりの知らせで作業中に戻し（こちらの発言の turn なので `cause` は付けない。答えより先に始まりの知らせが来て、答えを待つ `turn/start` に当てた turn も同じ）、終わりで `turn_end` を出す。同時に出した `turn/start` は出した順に始まるので、先に出した `turn/start` の id が分からない間は、後の答えの id を今の turn にしない（中断は `turn_starting`、次の発言は待つ。先に出した物の id が分かれば、その turn が今の turn。先に出した物が失敗すれば、後の答えの turn が今の turn。失敗と後の答えが続けて来た時も同じ）。待機から出した `turn/start` は、前に答えで id が分かったが始まらなかった turn（codex が前の turn に混ぜた・中断で捨てた等）と取り違えない（その turn を今の turn にしない）。答えより先に終わった turn を、遅れた答えで今の turn に戻さない。動いている turn・答えを待つほかの `turn/start` が在る間の `turn/start` の失敗で、待機に戻さない。
- **Codex の発言が待つ間の落ち**: 前の返事・turn の id を待つ発言は、起こし直しの間も待ち、済んだら頼んだ順に送る（届いたか分からない発言は送り直さない。はっきり断られて送り直しを待つ発言は、起こし直しの後に先に送る）。起こし直しに失敗したら `run_closed`（「codex が止まったので送りませんでした」）で断る。起こし直しの間の中断は、待っている発言を取りやめて `not_running`。
- **Codex の発言の待つ上限**: 頼まれてから `sendTimeoutMs`（既定は包みの `DEFAULT_SEND_TIMEOUT_MS`）の 9 割を過ぎても出せない発言は、`accepted: false`（`timed_out`、理由の文つき）で返し、後から出さない。包みの上限（結末の分からない失敗）より前に plugin が決めるので、「失敗」と返した発言が後から届かない。
- **送れなかった理由**: 渡す前に中断で取りやめた断りには `interrupted: true` を付ける（Center の `sendMessage` は `interrupted` を返し、画面は「中断したので送りませんでした」と出す。ほかの断りは `refused`）。断られた追加の発言の知らせ（`steer_failed`）は、送り直すかが決まった所で 1 件だけ出す。送り直さない時は、相手の英語の文でなく理由の文（中断・codex が止まった）にする。利用者が止めた時は出さない。
- 起動の準備の間（Claude の `initialize` の答えの前）の操作も、すぐ相手へ渡す。渡す相手の turn がまだ無い中断（Codex の起動の途中）は `not_running` に `undelivered: true` を付け、host は「届いていない」と返す。
- 問いの signal の `reason` が `ASK_RUN_ENDED` なら、process・run が終わった為の取り消し（host は center が取り消したと記録する）。無ければ相手の取り下げ。
- **問いの順**: 問いは `deps.approval` を呼ぶので、`events` の列を通らない。そのままでは、先に出した説明の文・道具の行より問いの札が先に見える。plugin は呼ぶ直前に `{ kind: "ask_order", askId }` を `events` に流し、`inOrder: true` を付けて `approval` を呼ぶ。registry の包みは、印より前の event を host が読み終えた所（次の `next()` を待っている所）で問いを host に渡す。印は host に配らない。host がまだ `events` を読み始めていない（最初の `next()` が来ていない）時は、守る順が無いので、すぐ渡す。印が届く前に signal が abort された問い・印の届かないまま run が終わった問いは、host に渡らず deny になる（札が残らない）。`send` の返事を待つ間の問いは待たせず、溜めた event ごと先に渡す（Codex の追加の発言の返事は、問いの答えを待つ事が在る）。
- `ApprovalRequest.askId` は相手の側の id を元にした一意な値で、host はそれをそのまま問いの id に使う。`description` は問いの説明（任意）。allow の `remember` は今後も許可（今の ask-broker は来た suggestions を丸ごと返すので、選んだ案を返す `updatedPermissions` は足さない）。
- `ProbeResult` の available の `catalog?: ModelCatalog | null` は実行時に変わる一覧。在れば manifest の一覧より優先。包みが #4 の検証（`validateCatalog`）を通し、通らない物は捨てて warn。

### plugin の責任（包みは代行しない）

- 必ず `run_end` を 1 回出す。`run_end` の後に何も出さない。
- 終わる時に、終わりの知らせの来ていない task（notification）・tool_call（tool_result）を閉じる。`close`・abort で終わる時も同じ（下の「閉じる時」）。
- 問いの signal の abort（下）。
- 対話の子が落ちたら、理由に依らず 1 回だけ続きから起こし直す（起動が済んだ後だけ。済む前に落ちたら起動の失敗）。前の turn の失敗・stderr の文字で、起こし直しをやめない。利用者の中断を、CLI が失敗の result で返す事が在る（Claude）。失敗の理由は、もう起こし直せずに終わる時の終端にだけ使う。
- 失敗で終わる時（起動・起こし直しの失敗、もう起こし直せない落ち）は、理由の分かる notice を 1 件出す（code は `spawn_failed`・`initialize_failed`・`restart_failed`・`process_exited`）。Center は、この code の notice が出ていれば同じ失敗を重ねて知らせない。「timeout」の様な答えの種類だけの語を文にしない。
- 起動の上限は plugin が段ごとに持つ（Claude の準備 30 秒。Codex の `initialize` 30 秒と、`thread/start`・`thread/resume` 30 秒は別々）。Center の `startTimeoutMs`（既定 120 秒）は、plugin が何も知らせない時の最後の保険で、切れた時は子が終わってから lock を外して返る。

- handle: `send`・`interrupt`・`setModel(value | null)`・`close`。`setModel` が使えない plugin は `AgentRuntimeError("unsupported_operation")`。
- 許可の問いは deps の `approval(req)`: `{ askId, toolName, input, mode, signal }` を渡し、`{ decision: "allow" | "deny", reason? }` を返す。signal は問いの取り消し。**run の終了（close・abort・終端）で、plugin が待っている問いの signal を abort する。これは plugin の責任**（問いを出すのは plugin なので包みは代行できない。abort した後は待ち続けない）。契約 test が守る。**host に届くのは `mode === "interactive"` の問いだけ**。worker・未知・無指定の問いは registry の包みが host に届けず deny する（自動許可しない）。

### 閉じる時（close・signal の abort。worker の run でも同じ）

`close` は「すぐ捨てる」ではなく「片付け終わるまで聞く」。動いていた subagent・道具を閉じる event は、plugin が閉じている間に出る物だからである（捨てると、画面の枠が「実行中」のまま残る。Issue #8）。

| | 包み（`guardHandle`）がする事 | plugin がする事 |
|---|---|---|
| 1. 閉じ始め | 新しい send・setModel・setPermissionMode は `run_closed`、interrupt は何もしない。終端はまだ出さない | 待っている問いの signal を**すぐ** abort する（子の終わりを待たない）。新しい問いを host に届けない |
| 2. 閉じている間 | plugin の `close()` を 1 回呼び、済むか `closeGraceMs`（既定は worker 5 秒、会話 9 秒）が来るまで、plugin の event を順のまま読む側へ流す | 子を止める → 開いている tool_call・task を閉じる event → `run_end` の順に出し、**全部出してから `close()` を返す** |
| 3. 終端 | `cancelled` を 1 回だけ出す（`reason` は close なら "closed"、abort なら `signal.reason`）。plugin が閉じている間に出した `run_end` は `cancelled` に揃え、`providerSessionId`・`finalText`・`usage` などは残す（`error` は消す） | `run_end` の outcome は気にしなくてよい |
| 4. 終端の後 | 来た物は全部捨てる。`close()` はここで返る | — |

- **失敗の理由を、停止の間の close に取られない（「止められる前に自分で決めた」印）**: 失敗（is_error の result・起動の失敗・Codex の turn の失敗など）で終わると決めてから `run_end` を出すまでの間には、子を止める待ち（`driver.stop`・`stopAll`）がある。その間に `close` が来ると、`run_end` が「閉じ始めた後」に届き、上の規則で `cancelled` になって、利用者には「失敗」が「中断」と見える。これを防ぐ決まり:
  1. 終わる理由を決める所を plugin の中の **1 か所**にする。先に決めた方が勝つ（2 度目の `finish` は、同じ Promise・同じ理由を返す。`close` が後から来ても理由は変わらない）。
  2. 理由を **子を止める前に**決めた `run_end` には、`decidedBeforeStop: true` を付ける（`RunEnd` の項目。`result` の中ではない）。付けるのは `error`・`ok` など、plugin が自分で決めた物だけ。`close`・abort が決めた `cancelled` には付けない。
  3. 包みは、閉じ始めた後に届いた `run_end` が **印を持ち、outcome が `cancelled` でない時だけ**、`outcome`・`error`・`providerSessionId` などをそのまま残す。**印の無い `run_end` は今までどおり `cancelled` に揃える**。終端は必ず 1 回。
  4. 理由が決まる**前**に来た `close` は、今までどおり `cancelled`。対話の Claude で、is_error の result を受けただけの時は process が終わらない（run は続く）ので、**その後**に利用者が止めたなら `cancelled` が正しい（印は付けない）。
  5. worker の Claude は、stdout の最後の `result` の行で結果が決まる（`worker.ts` の `createRunDecision`）。失敗の `result` はその時に決まる。成功の `result` は、終わっていない裏の仕事が無い時だけ決まる: CLI は裏の仕事（background の Bash・subagent）が在ると、途中の答えを `result` で返した後、仕事の終わりを待って次の turn を続ける。仕事は `task_started`・`task_updated`・`task_progress`・`background_tasks_changed` の一覧に出たら在ると見て、`task_notification` が来たら終わったと見る（来ない仕事は残ったままと見る）。成功に決まった後に、仕事の行か次の turn の行（`system/init`・`assistant`・`user`・`stream_event`）が来たら捨てる。決まった後の close・abort・時間切れ・signal では替えず、止める側はその結果を `decidedBeforeStop` 付きで出す。決まっていなければ、終わり方（時間切れ・落ち・`cancelled`）がそのまま結果になる。ただし自分で普通に終わった（exit 0）時は、成功の `result` の後に次の turn も `task_notification` も来ていなければ、続きは無かったと分かるので、後ろに別の行が在っても、終わりの知らせの来ない仕事が残っていても、最後の答えを使う。
  6. Center の `finishStopped` などは outcome を見ないので、失敗の理由は、画面に出る event（notice など）でも利用者に見える様にする。
- 閉じ始める**前に**包みが受けた `run_end` は、その理由のまま（plugin が先に自分で終わっていた）。境は「包みが受けた順」で決まる。
- 上限で必ず終わる: plugin の `close()` が返らない・例外を投げる、stream が終わらない・例外を投げる、誰も events を読まない、のどれでも、上限までに終端を出して返す。plugin の `close()` が済めば上限は待たない（`run_end` が無くても、出してある event を受け終えたら終端を出す）。timer・listener は残らない。
- plugin の `close()` は 1 回しか呼ばれないが、**signal の abort と `close()` は続けて来る**（包みは abort を受けると `close()` も呼ぶ）。2 度目の停止にすぐ返すと、包みは「片付けが済んだ」と見て終端を出してしまう。停止の処理は 1 つの Promise にして、どちらにも同じ物を返す。
- 子の止め方（stdin を閉じる → SIGTERM → SIGKILL）は `closeGraceMs` の中に収める。段の合計が上限を越えると、子が終わる前に終端が出て、閉じる event が捨てられる。段の長さは `./runtime/process` の 2 つが返す。worker は `stopStages(request.closeGraceMs)`（既定の 5 秒なら 3 秒で SIGTERM、4 秒で SIGKILL）、会話は `conversationStopStages(request.closeGraceMs)`（既定の 9 秒なら 5 秒で SIGTERM、8 秒で SIGKILL）。会話は作業中の turn と会話の記録を書き終える間が要るので、worker より長い（会話の管理を plugin に移す前と同じ段）。
- 途切れた本体の turn の `turn_end`（interrupted）は、出しても出さなくてもよい（出さなければ Center が足す）。出すなら 1 回で、**tool_result・task より後ろ**に置く（前に出すと、Center が「まだ開いた turn」と見て 2 つ目を足す）。
- 止めた為の失敗（答えの来なかった要求など）を notice で知らせない。
- 読む側は終端まで読み切ってから「止まった」とする。Center の `agent-conversation` の `stop()` はそうしていて、包みの上限 + 1 秒（会話は 10 秒）を自分の上限に持つ（読む側が止まっていても返る）。plugin が閉じ残した枠は、run の終わりに Center が閉じる（保険。plugin の責任は変わらない）。
- 包みの書き方の注意: 終わった stream の `next()` を呼び続けない・閉じている間も溜まりの上限を外さない。どちらも microtask だけで回り、event loop を塞いで、上限の timer も test の時間切れも動かなくなる（`test/runtime/guard-close.test.ts` が別の process で守る）。

## process の知らせ（hooks）

- `onSpawn({pid, pgid})`: plugin が子を起こすたびに呼ぶ（対話の起こし直しでは複数回。worker は 1 回）。同じ pid の二重は包みが 1 回にまとめる。worker の running の登録と、Center の guard への pid の記録し直しに使う。
- `onExit(pid?)`: その子が終わるたびに 1 回で（pid はその子の pid。Claude・Codex の plugin は渡す。今の子と違う pid の onExit は包みが捨て、旧い子の遅れた知らせが新しい子の記録を消さない。pid の無い onExit は、包みが旧い子の分を先に届けていれば 1 回だけ吸収する）、**次の `onSpawn` より前**（呼び忘れて次の子を起こしても、包みが先に届ける）。最後の子の分は**同期で、終端の event より前**に必ず 1 回。onSpawn の無い run では呼ばれない。plugin が呼び忘れても、包みが終端を出す直前に同期で呼ぶ。host の hook の例外は run を壊さない。test/guard.test.ts が守る。
- `onRawLine(line)`: log の生の行。
- `send` の返事には上限の時間がある（包みの `DEFAULT_SEND_TIMEOUT_MS`、request の `sendTimeoutMs` で短くできる）。切れた send は `{accepted:false, code:"timed_out"}`（結末が分からない失敗）で返し、自動で送り直さない。溜めた event は流し、後の send は進める。遅れて届いた結末は捨てる。
- 終端の後の `onSpawn` / `onExit` は host へ届けない（`onSpawn` は logger に warn を残す）。abort が spawn に勝って子が遅れて起きた時は、plugin が自分でその子を止める（契約 test が守る。plugin の `close` は包みが必ず呼ぶ）。

## 守る事（runtime の包み `guardHandle` が守る。plugin に任せない）

- 終端は 1 run に必ず 1 回。終端の後の event と 2 回目の終端は捨てる。plugin が終端を出さずに stream を終えた・例外を投げた時は `error`（`crashed`）の終端を作る。signal の abort・`close` は、plugin が片付け終わるのを上限まで待ってから `cancelled`（上の「閉じる時」。abort の `reason` は `signal.reason`: Error は message、文字列はそのまま、200 文字で切る。無ければ "aborted"）。abort と close が同時でも 1 回。
- 順序は plugin が出した順のまま。読む側が遅くても欠けない。読まれない event は捨てず、溜まりが `MAX_BUFFERED_EVENTS`（1,000 件）を越えたら plugin からの取り出しを止め、読まれたら再開する。終端・close・abort は止まっている間も効く。`events` は 1 回だけ回せる。`next()` の並行呼びは全部、順に返る。
- events を途中でやめる（break / return）と run を閉じる（終端 = cancelled、`reason` つき）。plugin の close も呼ぶ。
- `close` は何度でも・並行して呼んでよい（plugin の close は 1 回）。返るのは終端を出した後（上の「閉じる時」。上限は request の `closeGraceMs`、既定は worker が `DEFAULT_CLOSE_GRACE_MS` = 5,000ms、registry を通した会話が `CONVERSATION_CLOSE_GRACE_MS` = 9,000ms）。plugin の iterator の `return()` は終端の後に呼ぶ（返りを待たない）。timer は残さない。
- 読まれずに溜まった物が上限で止まっている時に閉じると、上限をもう 1 つ分だけ広げて、閉じる event を受ける。
- plugin の create / probe / start / send / interrupt / setModel の例外は `plugin_error` の `AgentRuntimeError` に包む（元は `cause`）。未知の `mode` は `invalid_request`、未知の `outcome` は error の終端にする。
- manifest は検証時に own property だけから複製して freeze する。registry と guard はその複製だけを使う（plugin 側を後で書き換えても効かない）。`createRegistry([null])` などは `invalid_manifest`。
- start の前に manifest の capabilities で検める（`unsupported_mode` / `invalid_request`）。modelValue は検めない。

## deps（host が注入。plugin は fs・child_process・console を直に使わない）

`{ fs, cli（CLI の起動）, logger, credentials, approval, resolveExecutable? }`。型は `contract.ts`。`resolveExecutable(name): Promise<string | null>` は host が実行 file の場所を決める口（任意。無ければ plugin の今の探し方）。

## registry と error

`createRegistry(plugins)` は固定の一覧だけ。外部の code の動的 load は無い。`AgentRuntimeError.code`:
`unknown_agent` / `duplicate_agent` / `schema_version_mismatch` / `invalid_manifest` / `invalid_request` / `unsupported_mode` / `unsupported_operation` / `run_closed` / `plugin_error`。

## 後の Issue が守る事

- plugin は `AgentPlugin`（manifest + create）を export し、`agent-bridge/src/plugins/index.ts` の `builtinPlugins` に足す。
- test は `runContractSuite(name, () => plugin)`（`@agent-hand/bantou-agent-bridge/runtime/testing`）をそのまま通す。
- 新しい event の語彙は bridge の `src/runtime/events.ts` に足す（center は再 export）。host 依存は deps 経由だけ。

## モデルの catalog と選択（Issue #4）

- `AgentManifest.catalog: ModelCatalog | null`。null = 使えない（JAI の SDK 無し）。選ぶと `catalog_unavailable`。
- 固定の catalog: `agent-bridge/src/plugins/{claude,codex}/models.json`（`<id>/catalog.ts` が `validateCatalog` を通して export）。Claude = sonnet/opus/haiku（推奨 sonnet）、Codex = gpt-5.4。JSON は `import … with { type: "json" }` で読む（Node 22・bun・tsc は確認済み）。
- JAI: 値は非公開の SDK から作る。SDK を置く時に `packages/agent-bridge/scripts/jai/sdk.mjs` が置き場の `models.json` を作る（検証はそこの 1 つ。`validateCatalog` と同じ判定になる事は `packages/center/test/jai-sdk-script.test.ts` が同じ入力の表で照らす）。plugin は `jaiCatalogNow(sdk)`（= `readJaiModels` → `jaiCatalogFrom`）で呼ぶ度に読み、無い・壊れていれば `catalog: null`（選べない。probe の可否には関わらない）。
- 選択: `resolveSelection(manifest|{id,catalog}, pluginId, modelId)` → value。`ModelSelectionError.code` = `unknown_model` / `wrong_plugin` / `catalog_unavailable` / `model_required`。value を id として受けない。`resolveNewSelection` は `{kind:"legacy"}` も実行時に断る。入口は `./catalog`（browser-safe）。
- 古い記録: `LegacyModel = {kind:"legacy", value}`（読取専用）。`classifyStoredModel(catalog, stored)` は **value とだけ**照合（記録の文字列は実行時に渡した値）→ `selected(id,value)` / `legacy(value)` / `unresolved`。新しい記録の id は `resolveStoredId(catalog, id)`（無くなった id は `unknown_model`、別のモデルに替えない）。catalog の id・value は `MODEL_PATTERN`・200 字、label は 100 字・制御文字なし・前後の空白なし、value の重複も不可。legacy は新しい定義・編集で選べない（`resolveSelection` は id しか受けず、型は string）。
- Codex の追加: `./model-list`。`extendCatalogFromModelList(fixed, call, opts)`。`hidden` を除き、壊れた行・重複は logger.warn で捨てる。固定と id/value が同じ物は固定優先、追加分は id 昇順で後ろ。失敗・時間切れ・-32601・同じ cursor・頁数の上限（既定 20）では固定だけを `extraError` 付きで返す。実際の接続は #6。

## 境界・browser の test

- `test/runtime/boundary.test.ts`: TypeScript の構文木で import / export from / `import()` / `require` / `import.meta.resolve` の指定子を全部取り、workspace の package.json から集めた名前（と `bantou`・`bantou-center-app`・`bantou-web`）、agent-bridge の外へ出る相対・絶対 path、文字列でない動的 import を落とす。package.json の依存も見る。
- browser の入口（`./manifest`・`./events`）から import を辿り、全 file に node の module（`fs` など `node:` 無しも）と `process` が無い事を見る。
- `test/guard-contract.test.ts`: 終端・send・close・順序・溜まりの上限・並行 next・error の形を、悪い plugin のダミー（`misbehavingPlugin`）で守る。

## Center のつなぎ（`ConversationSupervisor.send` を `Promise<boolean>` に替える時に直す所）

共通の supervisor（`packages/center/src/conversation/agent-conversation.ts`）の `send` は `Promise<boolean>`（true = plugin が受け取った）。今の `ConversationSupervisor.send` は同期の真偽なので、呼ぶ側を次の通り直す。まだ直していない（呼ぶ側の切替の作業）。決まり: 真偽を見る所は `await` して同じ真偽で分岐する。`queued` は送る前に `state === "busy"` で決めている所を変えない（送る前の値を先に控える）。知らせ直し（通知・pending の再送）は、false の時だけ今のまま残す。

| 場所 | 今の動き | 直し方 |
|---|---|---|
| `graphql/resolvers/conversation.ts:135` | `send(...) ? "ok" : "not_running"` | `await` して同じ三項。resolver は async にする |
| `sessions.ts:490` | `queued = s.state === "busy"` を先に控え、`s.send` の真偽で `{ok}` | `queued` を `await` の前に控えたまま、`await s.send` の真偽で返す（戻りを Promise にする） |
| `sessions.ts:631` | `s.start()` の後、替わった supervisor には触らない | `start()` は最初の発言の `accepted` で返る（`started` の待ちは外で続き、入力の lock と `onFirstMessage` の結末はそこで決まる。`inputLocked` は結末まで true）。待つ間に替わったかの照合（`convStopSeq`）を `await` の後でも保つ |
| `sessions.ts:652` | 止める時に `convStopSeq` を進め、`convError` を消す | `stop()` は未決の send・started を false で決着させる。順は今のまま（`closeForMain` → seq 加算 → stop） |
| `sessions.ts:2336`（`conversationSend`） | 同期の真偽を返す | `Promise<boolean>` にし、`resession.ts`・`daemon.ts` の型も合わせる |
| `daemon.ts:483` | `sessions.conversationSend?.(...) === true` | `(await sessions.conversationSend?.(...)) === true` |
| `resession.ts:188・519` | `if (!deps.conversationSend?.(...)) throw` | 型を `Promise<boolean>`、呼びを `await`。`blocked`（lock・起動中の理由）の確認は `await` の前のまま |
| `approval-notify.ts:52・93・98` | `conv.send(text)` が true の時だけ `s.sent()`、false なら知らせ直しに残す | 型を `Promise<boolean>`、`await` して同じ分岐。`await` の間に同じ pending を二重に送らない（in-flight の印を付ける） |
| `temp/temp-chats.ts:40・166・283` | `mainSend` の `SendToMainResult`・`createSendToMain.deliver`・`sup.start()` | `mainSend`・`deliver` を Promise にし、`SendToMainResult` の組み立てを `await` の後に。`sup.start()` は `accepted` で返る（`started` は待たない。結末は `onFirstMessage`） |
| `agents/{claude,codex,jai}/conversation.ts` の包み | 今の supervisor に同期で転送（codex は `inner.send(...)` をそのまま返す） | 共通の supervisor を返す形にそろえ、`send` を `Promise<boolean>` で通す。`queued` の決め方・`inputLocked`・`onFirstMessage` の意味は変えない |

### 制御の返り値の写し方（切り替え前と同じにする）

`agent-conversation.ts` の `result` が、契約の error の code を切り替え前の `ControlResult` に写す。resolver（`graphql/resolvers/conversation.ts`）はこの返り値を今のまま読む。test: `test/agent-conversation-control-map.test.ts`（resolver まで通す）。

| 操作 | 契約の code | 切り替え前の返り値 | 写し方（切り替え後） |
|---|---|---|---|
| interrupt | 成功 | ok | ok |
| interrupt（待機中: 送った発言も走っている turn も無い） | `not_running` | Claude: ok（相手へ送って ok）/ Codex: not_sent → false | ok（決め: 待機中だけ ok） |
| interrupt（発言を送った後で turn がまだ始まっていない） | `turn_starting`（Codex: 送る途中・turn/start の答え待ち。turn の id が無い。Claude は発言を書いた時点で busy なので無い） | Codex: not_sent → false（届いていない） | `not_sent` → false |
| interrupt（走っている最中） | 成功 | ok | ok |
| interrupt（stop を始めた後・終わった） | `run_closed`（center は stop 開始後 plugin を呼ばず not_sent） | not_sent → false | false |
| setModel | `not_running` | not_sent（記録は保存済み・次の起動から効く） | `not_sent` |
| setModel | `run_closed` | exited（同上） | `exited`（同上。resolver は not_sent・exited を同じに扱う） |
| setPermissionMode | `not_running` | not_sent の失敗（OPERATION_FAILED, reason not_sent） | `not_sent` |
| setPermissionMode | `run_closed` | exited の失敗 | `exited` |
| 3 操作 | `unsupported_operation` | unsupported | `unsupported` |
| 3 操作 | `invalid_request`（Codex の未対応 mode）・`plugin_error`・その他 | error | `error` |
| 許可の答え・問い | （plugin の control を通らない。ask-broker と ToolApproval の橋） | 変わらない | 変わらない |
| stop | （`close()` は error を投げず、待ちは上限で切る） | 変わらない | 変わらない |
| 使用量の取得 | （この supervisor の control には無い。契約の `usage` は別の道） | 変わらない | 変わらない |

注: Claude の `cancelled` は `run_closed` に畳まれるので、setModel / setPermissionMode では今の cancelled の失敗でなく exited（setModel は「次の起動から効く」）になる。区別が要るなら契約に code を足す（未決）。

### 切り替えの file の分け方（Claude・Codex を別々の worker が並行で行う為）

- 共通（この回で確定。切り替えでは触らない）: `conversation/agent-conversation.ts`（session の記録・claim・log・許可の問い・通知とのつなぎ）、`conversation/conversation-supervisor.ts` の `send: Promise<boolean>`、呼ぶ側（sessions・resolver・daemon・approval-notify・resession・temp-chats）。
- Claude の切り替え: `agents/claude/` と対応する test だけ（`conversation/conversation-supervisor.ts` の削除・`agents/claude/conversation.ts` の差し替え）。
- Codex の切り替え: `agents/codex/` と対応する test だけ（`conversation/codex-conversation-supervisor.ts` の削除・`agents/codex/conversation.ts` の差し替え）。
- 共通の file に足したい物が出たら、切り替えの worker は直さず cap へ報告する（衝突の元）。
- 呼ぶ側の test の `send` は `await` 済み。await 忘れは `test/send-await-guard.test.ts` が見つける。

### 見直しで出た注意

- `graphql/resolvers/conversation.ts:135` のような三項は、`await` を忘れると Promise が真として扱われ、必ず真（`"ok"`）になる。型を `Promise<boolean>` にしても三項は型エラーにならないので、1 件ずつ `await` を確かめる。
- `resession.ts:554` の説明の文は、同期の真偽を前提に書かれている。型を替える時に文も直す。
- `sessions.ts:2192` は端末用（plugin の会話ではない）で対象外。
- 最初の発言の `send` 自体が返事を返さない時は、`firstStartedCapMs` の上限で「渡せなかった」と同じ結末になる（契約では plugin の責任。保険）。
- 対話の起こし直しで子の pid が変わると、包みは `onExit`（前の子）→ `onSpawn`（新しい子）の順で届け、Center は新しい pid で guard に attach し直す（孤児の掃除・二重起動の判定が依る）。

## JAI の plugin の決まり（Issue #7）

- 起動の失敗の code は文から決めない。実行子が原因（`src/plugins/jai/start-failure.ts` の `JaiStartCause`）を決めて親へ渡し、親が契約の code と、設定の値・path を写さない決まった文にする。probe の code も、SDK を探した結果の種類（`JaiUnavailable.code`）から決める。
- 認証: SDK 0.2.0 から（Issue #117）は Project の鍵だけで話す。probe は鍵の在りかの有無だけを見る（`JAI_PROJECT_API_KEY` → `<config>/jai-tui/project.json` → 旧 jai-studio の設定の profile `jai`（env が production の時だけ）。上位が在れば下位は見ない。値は外へ出さない）。個人の認証（`credentials.enc`・`secret.key`・`JAI_API_KEY`・`JAI_USER_ID`）は見ない・要らない。jai-tui の config.json の `project` は補わない（project は `jai` か無指定だけが通る）。
- 追加の指示は SDK の `instructions` で渡す（system prompt の後ろに付き、サブエージェントにも届く）。
- run の途中の発言は、道具の区切りで今の run に合流する（`steer: true`、`queued: true`。発言 2 つに `turn_end` は 1 回）。区切りが来ないまま run が終われば、続けて次の run になる。`started` は発言の id で照らし、合流した時か、その run が始まった時に決着する。
- 実行子が落ちた時: 話した会話は続きから 1 回だけ起こし直す。1 回も run の始まっていない会話は記録が無いので、新しい会話で起こし直す（`provider_session` で id の替わりを知らせる）。
- 道具の command は SDK が別の process group で起こす。道具が動いている間だけ子孫の pid・group・始まりの時刻を控え（argv・env は読まない）、実行子が落ちた時・signal で終わった時に止める（`descendants.ts`）。

## JAI のコンテキスト使用量（Issue #23。#7 の実行子と #8 の supervisor が守る事）

型の正本は `./plugins/jai-usage`（`src/plugins/jai/context-usage.ts`）。center は type だけを import する（写しを書かない）。JAI の使用量は会話の stream・履歴・保存に流さない（使用量の経路 = `AgentEvent` の usage だけ）。

- 実行子（#7）: session ごとに `createJaiUsageProbe` を 1 つ作り、run の終わりに `onRunEnd(runId, query, { model, startedAtMs })` を 1 回だけ呼ぶ（待たない・投げない）。`model` と `startedAtMs` は必須。`startedAtMs` はその run を始めた時の `now()`（同じ process の時計）。不正なら部品が「測れない」にする。
- 渡す `model` の意味: その run を始めた時に、その session に設定されていたモデルの値。既定のままなら `null`。実行子が解決した実モデル名ではない（center の session の設定と比べる為）。
- 出口: 実行子は検証済みの知らせ（`JaiUsageReport`）を会話の event と別の行で親へ渡す。plugin の対話は `providerOptions.jai.onUsage`、#8 までの Center の対話の道は `ConversationCreateInput.onJaiUsage` で受け、どちらも `bridge.jaiUsage(report)` へ渡す。取得は実行子の 1 か所だけ。
- `runAgeMs` は、知らせを作る時の経過（取得を待った分を含む）。run の情報が不正な時の「測れない」には、その欄を載せない。
- 再開・停止では `advance()` を呼ぶ。モデルが前の run と違えば `onRunEnd` が自分で世代を進める。
- supervisor（#8）/ Center: モデル変更・起こし直し（起動・再開・リセッション・眠りからの起床）・agent の切り替え（眠っている session の種類替えを含む）で `onUsageEpoch` を呼び、使用量の世代を進める。値（`measured: true`）は `runModel`（string か null）と `runAgeMs`（有限で 0 以上）が揃い、世代が合う時だけ受ける。「測れない」は、旧い run の物と分かれば捨て、情報が欠けていれば前の値を消す。

### 切り替わった今の形（S3a〜S3d）

- Claude・Codex・一時チャットの会話は、共通の管理（`conversation/agent-conversation.ts`）+ 各 plugin（Claude は `startInteractive`、Codex は app-server の対話）で動く。`ConversationSupervisor.capabilities` の型は契約の `HandleCapabilities | null` に 1 つに揃え、Codex の薄い包みは外した。画面・GraphQL へ出る値は変えない（supervisor の capabilities は外へ使われていない）。
- 一時チャット（`temp/temp-chats.ts`）: `claudeInteractivePlugin`（`agents/claude/conversation.ts` で共有）+ `createAgentConversation`。道具の判定（`judgeTool`）は plugin の `approval` の中で行い、allow / deny は画面に出さず返し、ask だけ `approvalBridge(askBroker, reason)` で AskBroker へ。`maxRestarts: 0`、準備の上限は plugin の `initializeTimeoutMs`。実行 file の存在は見ない（`resolveClaude`）。起動失敗の log の stderr と pid は、driverFactory の包みで横取りする。
- `providerOptions.codex.extraArgs`: Codex の app-server の起動に足す引数（agent-bridge の対話の plugin が受ける）。
- 消した物: `conversation/codex-conversation-supervisor.ts`・`codex-app-server-driver.ts`・`codex-app-server-types.ts`（S3b）。
- 消した物（S3h）: `createConversationSupervisor` と、それだけが使った `conversation/claude-stream-driver.ts`・`control-channel.ts`・`capabilities.ts`・`context-poll.ts`・`attachment-input.ts` の `claudeUserContent`、agent-bridge の公開の口 `./plugins/claude/control-channel`・`./plugins/claude/capabilities`。`conversation/conversation-supervisor.ts` は型だけ（`ConversationSupervisor`・`SupervisorState`・`SupervisorStartResult`・`ControlResult`。JAI の会話も使う）。問いの形の型は `conversation/ask-broker.ts`。
- Codex の会話も registry（契約の包み）を通す（S3h まで `startInteractive` を直に呼んでいて、終端・上限・順の保証が無かった）。
- 止める（`agent-conversation` の `stop()`）: 問いをすぐ取り消す → plugin を閉じる → 終端まで読み切る → 作業中だった turn に `turn_end`（interrupted、reason 無し = 画面は「中断した」）を 1 回 → `stopped`。止めている間の `status` は状態を動かさず、止まった後に来た event は会話に足さない。起き直しで付ける印（reason `restart` = 「再起動で中断した」）は、印の無い時だけ付くので 2 つにならない。center が止めた為の終わりは `AgentEvent` の `turn-ended` に `stopped: true` が付き、スリープの依頼の「依頼の turn が中断で終わった」には数えない（利用者が止めた session を、代わりに眠らせない）。
- 続きから起こし直す為に止める時（作業中のモデルの変更など）は、`stop({ restarting: true })`。途切れた turn と道具の印は「再起動で中断した」（reason `restart`）になる。途切れた turn の `turn_end` は、起こし直しの時は plugin が reason `restart` を付けて出し、run の終わりでは plugin は出さずに Center が足す（止めた為か、起こし直す為かは Center が知っている）。
- 切り替えの前後で動きが同じ事は、`packages/center/test/conversation-parity.test.ts` と `packages/agent-bridge/test/plugins/claude/worker-parity.test.ts` が守る。期待は切り替える前の版（a9c18335）で取った答えで、良くした場面だけ理由（`why`）つきで今の答えを置く。

