# 名前つきの agent（named agents）— 仕様と設計

> **0.1.102 の注**: 端末の道（pty・pty-wrapper・TerminalView・端末の画面の読み取り・statusLine の受け口を使う起動）は 0.1.102 で消えた。全 session が会話の道（claude は stream-json、codex は app-server）で動く。`packages/pty-wrapper` は外れ、`externalBin` は `bantou-center` だけ。以下の pty・wrapper・端末の画面・TerminalView の記述は、0.1.102 より前の設計の記録であり、今の作りではない。今の決定は `docs/design/conversation-view.md` の「0.1.102 の決定」。

状態: 設計（code は未変更）。前提の change: openspec `add-agent-adapters`、`add-agent-logins`（後者は本書の「openspec へ反映する差分」で直す）。
起点: develop 0726a6b。並行: `feat/session-model-agent-switch`（Session.model・setSessionModel）、`design/conversation-view`（claude を stream-json で動かす作り替え）。

## 0. 利用者の指示（元）

1. session が使う model・agent の入れ替えが外から見えない。session ごとに個別に入れ替えられるようにする。
2. 設定画面で名前を入力 → 使う agent を claude / codex から選ぶ → 選択に応じて path を任意で指定 → 保存すると credential の取得を画面上で行い、保存完了。
3. ここで作った物を、session の追加・session ごとの設定の変更で agent として使う。
4. 「path」= claude / codex の実行 file の場所（別の版・別の場所）。省けば既定の物。

## 1. 用語

| 語 | 意味 |
|---|---|
| 名前つきの agent（以下 agent） | `{ id, 名前, 種類（claude / codex）, 実行 file の path（任意）, credential の置き場 }`。center の host に複数置ける |
| 種類（kind） | `claude` / `codex`。今の `agent` 文字列（adapter の id）と同じ値 |
| 実行 file の path | 絶対 path。省くと今の探し方（config → login shell → 既定の場所 → PATH）で決まる既定の物 |
| credential の置き場（login home） | center の host の、その agent 専用の dir。claude は `CLAUDE_CONFIG_DIR`、codex は `CODEX_HOME` として子 process に渡す。今の型 `AgentHome`（agents/types.ts）がそのまま入れ物になる |
| 既定の agent | 最初から在る 2 つ: 名前「claude」「codex」。既定の実行 file・今の host の login（`~/.claude`・`~/.codex`）を使う。消せない |
| 共通物 | skill・command・個人の設定・plugin・過去の会話。login ごとに分けず全 agent（同じ種類）で共通にする |

id は center が振る不変の文字列（`claude`・`codex` は既定の agent の id。新規は `a-<短い乱数>`）。名前は表示用で変えられる（一意。1〜40 文字）。session の記録は id を持つ。

## 2. 利用者に見える流れ

desktop（bantou-center.app・desktop 版）と web で同じ画面・同じ操作。幅の狭い画面（スマホ）では一覧を 1 列の card にし、操作は card の「…」の menu に入れる。

### 2.1 設定画面（center の設定 → 「エージェント」）

一覧（行 = 1 agent）:

| 名前 | 種類 | 実行 file | login | 使っている session |
|---|---|---|---|---|
| claude（既定） | claude | 既定（解決した path と版を小さく） | ログイン済み / 未ログイン / 確認できない | 3 |
| work-claude | claude | /opt/claude-2.1.337/bin/claude（2.1.337） | ログイン済み | 1 |

行の操作: 「ログインし直す」「編集（名前・path）」「外す」。既定の agent は「外す」を出さず、path の編集は出す（既定の探し方に戻す「既定に戻す」も）。

**足す**（「エージェントを足す」）:
1. 名前を入れる（重複・空は即その場で赤字）。
2. 種類を選ぶ（claude / codex。center が使えない種類は灰色で理由を出す）。
3. 実行 file の path（任意。空 = 既定）。入れた時は「確かめる」で center が検査し、版を出す（4.1・7.1）。
4. 「保存してログイン」。center が agent を作り（login 状態 = 未ログイン）、すぐ login の段に進む。
5. login の段（2.4）。成功で「完了」。途中で閉じても agent は残り、一覧に「未ログイン」と出る（後で「ログインし直す」）。

**編集**: 名前・path を変える。path を変えると次に起動する session から効く（動いている session は再起動まで今の実行 file。画面に「動いている N 個の session は再起動の後に新しい実行 file を使う」と出す）。種類は変えられない（変えるなら新しく足す）。

**外す**: 使っている session が在る時は外せない（「この agent を使う session: a, b。先に別の agent に入れ替えるか、session を外す」と出し、入れ替えの画面への link を出す）。外すと credential の置き場の dir も消す（確認の文に「この agent のログインは消える（claude / codex のアカウント自体は消えない）」）。

### 2.2 session の追加（AddSessionDialog）

今の「エージェント: claude / codex」の選択肢が、agent の一覧（名前。横に種類の小さな印と login 状態）になる。既定の選択 = 「claude（既定）」。未ログインの agent は選べるが「未ログイン。起動後に session 上でログインが要る」と注意を出す。使えない種類（実行 file が無い等）は灰色で理由。

### 2.3 session ごとの設定（ProjectSettingsDialog の「エージェント」節）

- 今の agent の名前・種類・実行 file の版、今の model（feat/session-model-agent-switch の Session.model）を出す。
- 「エージェントを替える」: agent の一覧から選ぶ。種類が同じか違うかで確認の文が変わる（第 6 章）。
- 「モデルを替える」: setSessionModel（並行 branch）をそのまま使う。agent を替えた時、model は新しい agent の既定に戻す（種類が違えば model の名前の空間が違う。同じ種類なら保つ）。
- session の一覧の行（board）にも agent の名前を小さく出す（今は種類だけ）。「外から見えない」への答え。

### 2.4 login の段（画面上で credential を取る）

（詳しい形は 4 章。claude は URL を開き code を貼る、codex は画面の code を browser に入れる。成功は claude / codex の終了 code と状態の確認で決める）

共通の形（種類で文言だけ違う）:
1. center が login を始める → 画面に「認証 URL」（開く button と copy）を出す。
2. 利用者が browser で開いて認可し、出たコードを画面の欄に貼る（claude）／画面に出たコードを browser 側に入れる（codex の device code）。
3. center が結果を待つ → 「ログイン済み」（アカウントの表示名・email は出さない。4.2）または理由つきの失敗（コード違い・保存失敗・時間切れ）と「やり直す」。

bantou は URL・コード・結果の文言を中継するだけで、token を受け取らず・読まず・保存しない（保存は claude / codex 自身が置き場の dir に行う）。

## 3. 保存の形と file

- 新しい file `agents.json`（center の設定 dir。sessions.json の隣）:
  ```json
  { "version": 1, "agents": [
    { "id": "a-7k2q", "name": "work-claude", "kind": "claude", "path": "/opt/claude-2.1.337/bin/claude", "createdAt": "…" }
  ] }
  ```
  既定の 2 つは file に書かない（center が常に持つ。path の上書きだけ `defaults: { claude: { path } }` で持つ）。
- credential の置き場: `<center の設定 dir>/agent-homes/<id>/`（dir は 0700、親 `agent-homes/` も 0700）。中身は claude / codex が書く。center は dir を作る・消す・env で指すだけ。中の file は読まない（login 状態は 4.3 の方法で claude / codex に聞く）。
- session の記録（SavedSession）: 今の `agent?: string`（種類）はそのまま残し、`agentId?: string` を足す。
  - `agentId` 無し → 種類の既定の agent（`agent` 無し = `claude`）。古い記録はそのまま読める（移行で書き換えない）。
  - 置き場の file の分け方（claude = sessions.json、それ以外 = agent-sessions.json）は種類で決める今の決まりを保つ。名前つきの claude の agent の session も sessions.json（古い center は agentId を知らず、既定の claude として起こす。害は「既定の login で起きる」だけで、記録は消えない。7.3 参照）。

## 4. credential を画面上で取る道

（2026-12-14 改訂。login 済みの macOS・claude 2.1.346・codex-cli 0.174.0 の実測で直した。実測は login を完了させていない。以下「実測 n」は改訂の元の実測の番号）

### 4.1 部品の分け方（作り替えの後も残る形）

login を **session に紐づかない部品** に切り出す（agents/claude/login-runner.ts、agents/codex/login-runner.ts、共通の型は agents/login-runner.ts）:

```ts
interface AgentLoginRunner {            // 種類ごとに 1 つ
  start(t: LoginTarget): Promise<LoginAttempt>;          // 短命の process を起こし、URL（と codex は user code）が出るまで待つ
  code?(attemptId: string, code: string): Promise<void>; // claude だけ: stdin に code + "\n" を書く。codex は無し
  cancel(attemptId: string): Promise<void>;              // process を group ごと止める
  status(t: LoginTarget): Promise<LoginStatus>;          // auth status / login status を短命で走らせる
}
interface LoginTarget { agentId: string; kind: AgentKind; executable: string | null; home: string }
interface LoginAttempt { attemptId: string; url: string; userCode: string | null; expiresAt: number }
type LoginStatus = "logged-in" | "logged-out" | "unknown";
type LoginPhase = "starting" | "waiting-browser" | "waiting-code" | "verifying" | "done" | "failed" | "cancelled" | "expired";
```

- **決定: 対話の TUI（pty の `/login`）は使わない**。理由（実測 5）: 置き場の TUI は theme の選択 → `Select login method` → URL の順で画面が多く、置き場に settings.json を書き、Ctrl-C 3 回でも終わらず SIGKILL が要った。代わりに `auth login` を **短命の子 process（pipe）** で起こす。
- **決定: pty は使わず pipe（stdin / stdout / stderr）で足りる**。実測 2: stdin が端末でなくても同じ出力で code を待つ。pty が要らないので node-pty にも session の supervisor にも依らない（作り替えの後も残る）。
  - 起こし方: `spawn(executable, args, { env, stdio: "pipe", detached: true })`（自分の process group）。止める時は group に SIGINT → 2 秒で SIGTERM → 2 秒で SIGKILL（実測 2 は Ctrl-C 1 回で終わるが、版の違いに備える）。
  - 出力の読み: stdout・stderr を合わせ、ANSI の制御列を除いて直近 4 KiB だけを memory に持つ（log・file に書かない）。
- 1 つの agent に同時に走る login は 1 つ。動いている attempt が在る時の start は、その attempt を返す（cancel しない）。
- 開始の制限（R27 M3）: 同じ agent の開始の間隔は 10 秒。center 全体の開始は 1 分に 6 回まで（越えたら「ログインの開始が多すぎる。少し待ってからやり直す」）。同時の数は login 独自の上限 2 で、child の process が生きている物を final の状態でも数える。名前つきの agent は 50 個まで。
- claude が code 待ちの文だけを出して URL を出さない時も waiting-code にして code を受ける（loginUrl は null。画面は「認証の URL を取れなかった。やり直す」を出す）。
- 直さない物（事実）: (1) center が落ちた時、login の process が残り得る（claude は stdin の EOF で止まる見込み、codex は最大 15 分）。(2) 他の client も agentId から動いている attempt を読め、操作できる（3 層の守りの内側は同じ利用者、という前提）。(3) 実行 file が env（CLAUDE_CONFIG_DIR・CODEX_HOME）を無視・上書きする時は、logout の守り（両方を置き場に向ける）が効かない。
- 時間の上限: claude 10 分（URL が出るまで 20 秒）、codex 15 分（device code の有効期限。実測 10）。過ぎたら group を止め `expired`。
- 認証を始めるたびに相手の server に届く（実測 14）。画面の「やり直す」は前の attempt が終わってから押せる形にし、start は 1 agent で 10 秒に 1 回まで（それより早い要求は「少し待って」で断る）。
- 実行 file: 名前つきの agent の path（launchFor と同じ checkExecutableQuick の後、解決した path）。path 無し = 既定の探し方（起動と同じ resolveClaude / codex の探し方）。
- env（両方の種類に共通の作り）: center の process の env を元に、
  - 除く: `CLAUDE*`・`ANTHROPIC*`（親が bantou の session の中で動く等で入っている物。実測 13）、codex 側は `CODEX_*`・`OPENAI_API_KEY`。
  - 置く: home の env（`CLAUDE_CONFIG_DIR` / `CODEX_HOME` = 置き場）、`BROWSER` = 何もしない実行 file（下）。
- **BROWSER の実行 file**（実測 4）: center が `<center の設定 dir>/bin/bantou-no-browser`（dir 0700、file 0700、中身は `#!/bin/sh\nexit 0`）を起動の時に作る（在って中身が同じなら触らない）。claude は BROWSER が在るとそれを呼び、browser を開かない。BROWSER を置かない時に macOS の `open` を使うかは未確認なので、必ず置く。引数（長い URL。実測 3）は捨てる（読まない・記録しない）。

### 4.2 claude

- 起こす物: `<executable> auth login --claudeai`（env は 4.1）。**`--console`・`--sso` は使わない**（実測 8: Console の sign-in は置き場の外に保存される事が在り、agent ごとに分からない）。
- 出力の形（実測 2・3）: 4 行ほど。`If the browser didn't open, visit:` → URL の行 → `Paste code here if prompted > ` で stdin を待つ。theme・方法の選択は出ない。
- URL の拾い方（版で変わる前提で広く拾う。今の短い形と前の長い形の両方に当たる）:
  ```ts
  // https:// で始まり、host が claude.ai / claude.com / anthropic.com（とその sub domain）、path に oauth を含む物。query は任意の長さ
  const AUTH_URL_RE = /https:\/\/(?:[a-z0-9-]+\.)*(?:claude\.ai|claude\.com|anthropic\.com)\/[A-Za-z0-9._~\/-]*oauth[A-Za-z0-9._~\/-]*(?:\?[A-Za-z0-9._~%&=+\/:#-]*)?/
  ```
  - 当たらない時の控え: `visit:` の直後の行の `https://` で始まる語を採る（host の検査はする: 上の 3 つの domain 以外は採らない。画面に出す URL は利用者が開くので、他の host に誘う文を出さない）。
  - 当たった URL は画面へ出すだけ。log には host と path だけ（query は書かない）。
- 待つ文: `Paste code here` を含む行（照合は空白を詰めて小文字で `pastecodehere`）。URL と待つ文の両方が揃ったら `waiting-code`。URL が出て待つ文が出ない版でも、URL が出れば `waiting-code` にする（code は stdin に書けば読まれる見込み）。
- code の投入: 画面の欄の値を今の `LOGIN_CODE`（英数字と `# _ -`、512 文字まで）で検査し、stdin に `code + "\n"` を書く。書いたら `verifying`。値は保存しない・log に出さない。
- 成功・失敗の判定（実測 12。文言に頼らない）:
  1. process の終了を待つ（code の投入から 60 秒まで）。
  2. 終了 code 0 → 直後に `<executable> auth status --json`（同じ env、5 秒）。json の loggedIn が true なら `done`。それ以外は `failed`（「ログインは終わったが確かめられない」）。
  3. 終了 code ≠ 0 → `failed`。画面に出す理由は出力の最後の 3 行（URL・code に当たる文字列は伏せる）と、知っている文言の読み替え（`Invalid code` → 「コードが違う」、`Couldn't save your login` → 「保存できない（keychain）」）。読み替えに当たらなくても失敗は終了 code で決める。
  4. 60 秒で終わらない → cancel して `failed`（「結果が出ない」）。code の投入の後の出力（成功・code 違い）は未実測なので、判定を出力に依らせない。
- 状態: `<executable> auth status --json`。読むのは loggedIn（真偽）だけ。他の項目（email 等）は 1 つも保存しない・返さない（画面に出す「アカウントの表示名」は出さない事にした。理由: 認証の情報の扱いを最小にする）。終了 code 1 + loggedIn=false = `logged-out`（実測 1）。json が読めない・時間切れ = `unknown`。
- keychain（macOS）: 項目は置き場ごとに分かれる（実測 1、docs も同旨）。既定の項目が在っても読まない。

### 4.3 codex

- 起こす物: `<executable> login --device-auth`（env は 4.1）。既定の `codex login`（localhost の callback）は使わない。
- 出力（実測 10）: 固定の URL `https://auth.openai.com/codex/device` と、`[A-Z0-9]{4}-[A-Z0-9]{5}` の形の code（15 分有効）。入力は要らない。browser も開かない（BROWSER は念のため置く）。
- 拾い方: URL は `https://` で始まり host が `openai.com`（sub domain 含む）の物、code は `\b[A-Z0-9]{4}-[A-Z0-9]{5}\b`（版で桁が変わる前提で `\b[A-Z0-9]{3,8}-[A-Z0-9]{3,8}\b` を控えにする）。両方が揃ったら `waiting-browser`。
- 判定: process の終了 code 0 → 直後に `<executable> login status`（同じ env）の終了 code 0 で `done`。他は `failed`。15 分で `expired`。
- 状態: `<executable> login status` の終了 code だけ（0 = logged-in、1 = logged-out。実測 10: 空の CODEX_HOME で `Not logged in`・1）。出力の文は使わない。
- auth.json は置き場の下（keychain は使わない。実測 10）。center は読まない。

### 4.4 置き場の中身（共通にする物・agent ごとの物）

0.1.98 の ensureHome は空の dir を作るだけ（symlink は作っていない）。S3 で次の一覧を足す。一覧は種類の部品の定数。作る時は、在る物を上書きしない（lstat で在れば触らない）。共通物の元が無い物は張らない。

| 種類 | 共通（既定の home への symlink） | agent ごと（置き場の中の実物） |
|---|---|---|
| claude | `skills/`・`commands/`・`agents/`・`plugins/`・`output-styles/`・`CLAUDE.md`・`projects/`・`todos/` | `settings.json`（agent ごと。M1・M2）、`.claude.json`（信頼の確認・初回の状態。実測 7）、credential（file か keychain の項目）、その他 claude が作る物 |
| codex（最初の版） | `prompts/`・`skills/`・`AGENTS.md` | `config.toml`（agent ごと。M1・M2）、`auth.json`・`sessions/`・`state_*.sqlite`・`thread_history_*.sqlite`・`session_index.jsonl`・その他全部 |

- **settings.json（claude）と config.toml（codex）は agent ごと**（決定。2026-12-14 に U7 の「共通」を取り消した）。理由: 認証の設定の素通りと、login 前の書き換えを防ぐ。既定の settings.json の env（ANTHROPIC_API_KEY・ANTHROPIC_BASE_URL 等）・apiKeyHelper・forceLoginMethod が symlink 越しに名前つきの agent に入ると login を分けた意味が無くなり `auth status` が偽の OK を返す。また login していない agent の TUI の初回の流れが置き場の settings.json を書くと、symlink 越しに既定の側が書き換わる。
  - 結果: 利用者の既定の settings.json の中身（hook・許可・env）は名前つきの agent の session には効かない。効くのは bantou が起動の時に渡す `--settings`（今のまま）と、置き場の settings.json だけ。
  - codex の config.toml を外す事で失う物: 既定の codex の model・provider・mcp_servers・承認の方針等の設定が名前つきの codex に引き継がれない（置き場の config.toml に別に書く）。
  - 前の版が張った settings.json・config.toml の symlink は、起動のたびの linkSharedEntries で link だけを外す（先の実体は消さない。置き場に実体が在る時は触らない）。
  - 既定の置き場（realpath）が置き場そのもの・その下・agent-homes の下に在る時（名前つきの session の中から center が起こされた等）は、共通物を張らずに log を出す（輪を作らない）。
- **`.claude.json` は agent ごと**（決定）: 信頼の確認・初回の画面が agent ごとに 1 回出る（実測 7）。center は確認の画面に答えない決まりのまま。今の起動の確認の扱い（screen-block → inputLock の unlock → 画面に「確認の画面で止まっている」）にそのまま乗る（新しい作りは要らない）。
- **projects/ を共通にする**: 会話の記録は既定の側に書かれる（実測 6、設計の意図どおり）。symlink の projects での resume と、会話の持ち主の確認の画面は**未確認**。抜け道の候補 `--allow-account-switch` は `--print` だけなので、TUI の session には使えない（会話の表示への作り替えの後に検討）。
- **codex の会話は最初の版では agent ごと**（決定）: 実測 11 で、会話は sessions/ だけでなく sqlite（state_5.sqlite・thread_history_1.sqlite）と session_index.jsonl に分かれる。sessions/ だけを共通にすると resume が通らない疑いが強く、sqlite を共通にすると既定の codex と同時に書いて壊す恐れが在る。よって codex は会話を共通にせず、同じ種類の入れ替え（codex → 名前つきの codex）は「新しい会話で始める」（引継ぎの file で文脈を渡す）。共通にする案は別の change（sqlite の同時の書きを codex が許すかの確認が先）。
- 外す時: symlink は辿らずに link だけ消す（今の rm と同じ）。

### 4.5 一覧の「ログイン」の状態

- NamedAgent.login: `LOGGED_IN | LOGGED_OUT | UNKNOWN | CHECKING`（memory だけ。file に書かない）。既定の agent は `UNKNOWN`（既定の login は今の道で扱い、ここで status を走らせない。走らせると既定の home を触る command が増えるため）。
- 取る時: (1) 設定画面の一覧を開いた時（その時点で 60 秒より古い物だけ）、(2) login の attempt が終わった時、(3) 明示の「確かめる」の釦、(4) 名前つきの agent の session が login_required になった時（`LOGGED_OUT` にする。status は走らせない）。
- 同時の実行は M3 の上限に乗せる。1 agent に 1 本（走っている間の要求は同じ結果を待つ）。

### 4.6 agent を外す時・変える時

- 外す時: 置き場を消す前に、claude は `<executable> auth logout`（同じ env、10 秒、失敗は無視して続ける）を流す。理由: macOS では keychain の項目が置き場の外に残る（実測 13）。codex は auth.json が置き場の中なので dir を消せば足りる。外す確認の文に「このエージェントのログインを消す」と出す。
- path を変えた時: login はそのまま（置き場は id に紐づく）。変えた後に status を取り直す。
- 種類は変えられない（前の決定のまま）。

### 4.7 GraphQL と画面

```graphql
type NamedAgent { …; login: AgentLoginState! }
enum AgentLoginState { LOGGED_IN LOGGED_OUT UNKNOWN CHECKING }
type AgentLoginAttempt { attemptId: ID!, agentId: ID!, phase: String!, url: String, userCode: String, expiresAt: String, error: String }

mutation startAgentLogin(agentId: ID!): AgentLoginAttempt!
mutation submitAgentLoginCode(attemptId: ID!, code: String!): AgentLoginAttempt!   # claude だけ
mutation cancelAgentLogin(attemptId: ID!): Boolean!
mutation checkAgentLogin(agentId: ID!): NamedAgent!
query agentLoginAttempt(attemptId: ID!): AgentLoginAttempt                         # 画面は 1 秒で poll
```

- 購読でなく poll（決定）: 今の center の GraphQL に subscription が無く、SSE の events は session の変化の通知。attempt は数分の物なので poll で足りる。events に `agent-login` の changed を足す案は後で。
- 許可一覧（center-client/src/graphql-guard.ts）に上の 5 つを足す（U1 = B: web は desktop と同じ操作）。
- 守り: URL と user code は attempt を始めた呼び手だけでなく、同じ center の画面に流れる（attemptId を知る者）。attemptId は推測できない乱数（128 bit）。attempt が終わったら url・userCode を memory から消す（以後の poll は phase と error だけ）。URL・code・利用者の貼った code は log・記録・events に載せない。
- ui の流れ: 設定 → エージェント → 「保存」→ そのまま login の段（dialog の中で続ける）。
  - claude: URL（「開く」= openExternalUrl・「写す」）→ code の欄（貼る）→「送信」→ 確かめ中 →「ログイン済み」。
  - codex: URL（開く・写す）と code（大きく、写す釦）→「browser で code を入れて承認する」→ 終わるまで待つ（残り時間を出す）→「ログイン済み」。
  - 失敗: 理由（4.2 の 3、4.3）と「やり直す」。取り消し: 「やめる」で cancel（agent は保存のまま、一覧で「未ログイン」）。
  - 一覧の行: 「ログイン済み」「未ログイン」「不明」の札と、「ログイン」（未ログイン）・「ログインし直す」（済み）・「確かめる」の釦。
  - LoginDialog.vue の URL の行と code の欄の部品は共用する（session の再 login と見た目を揃える）。

### 4.8 session 上の再 login との関係

- 名前つきの agent の session が login_required（`Please run /login`）になった時: session の端末に `/login` を打たず、この runner を同じ置き場で走らせる。画面の「再ログイン」は agentId が在れば startAgentLogin を呼ぶ。login が済んだら session を再起動する（今の LoginDialog の再起動の釦と同じ）。
- 既定の agent（claude）の session は今の道（session の pty に `/login`）のまま。ただし 9.1 の正規表現の直しが要る。
- 会話の表示への作り替え（branch design/conversation-view）: stream-json の session には `/login` を打てないので、session の再 login は既定の agent も含めてこの runner に寄せる（既定の agent の置き場 = 今の home。env の CLAUDE_CONFIG_DIR を置かない）。runner は pty・session に依らないので、そのまま共用できる。

### 4.9 bantou は token を持たない事との整合

- center が扱うのは置き場の path と、claude / codex が出す URL・user code・終了 code・status の真偽だけ。credential の file・keychain を読まない、copy しない、GraphQL・log・記録に載せない。
- 利用者が貼る code は 1 回限りの物で、stdin に書くだけで保存しない。
- 外す時に dir を消すのは center（中身を読まずに dir ごと消す）。

## 5. center の中の形

### 5.1 GraphQL

```graphql
type NamedAgent {
  id: String!
  name: String!
  kind: String!              # claude | codex
  isDefault: Boolean!
  path: String               # 指定された path。null = 既定
  resolvedPath: String       # 実際に使う path（確かめられなければ null）
  version: String
  available: Boolean!
  reason: String
  login: AgentLoginState!    # OK | NONE | UNKNOWN | IN_PROGRESS
  sessions: [String!]!       # この agent を使う session の名前
  capabilities: AgentCapabilities
}
extend type Query { namedAgents: [NamedAgent!]! }
extend type Session { agentId: String!  agentName: String! }   # agent（種類）は今のまま残す

extend type Mutation {
  createNamedAgent(name: String!, kind: String!, path: String): NamedAgent!
  updateNamedAgent(id: String!, name: String, path: String, clearPath: Boolean): NamedAgent!
  deleteNamedAgent(id: String!): Boolean!              # 使う session が在れば OPERATION_FAILED
  checkAgentExecutable(kind: String!, path: String!): ExecutableCheck!   # 保存前の検査（版・理由）
  startAgentLogin(id: String!): AgentLoginStart!       # { loginUrl, userCode }
  submitAgentLoginCode(id: String!, code: String!): LoginCodeResult!
  cancelAgentLogin(id: String!): Boolean!
  setSessionAgent(name: String!, agentId: String!, acknowledgeNewConversation: Boolean): Session!
}
# createSession(agent: String) は「agent の id」を受ける（claude / codex は既定の id と同じなので古い画面のままで動く）
extend type Subscription { namedAgentsChanged: [NamedAgent!]! }
```

- 今の `agents` query（AgentInfo = 種類の一覧）は残す（古い画面用）。
- login の状態は、center の起動時と login の後と一覧を開いた時に 4.2/4.3 の status で取り、memory に置く（file に書かない）。

### 5.2 web の許可一覧（center-client/src/graphql-guard.ts）

- 足す（U1 の決定 = web は desktop と同じ操作）: query `namedAgents`、mutation `createNamedAgent`・`updateNamedAgent`・`deleteNamedAgent`・`checkAgentExecutable`・`startAgentLogin`・`submitAgentLoginCode`・`cancelAgentLogin`・`setSessionAgent`。
- 守りは経路でなく center の検査で行う: path の検査（7.1）は web・desktop のどちらから来ても center の側で必ず行う。credential は元から GraphQL に出さない。

### 5.3 session の起動

- `addOpts`（sessions.ts）で、記録の `agentId` から agent を引き、`{ agent: kind, executable: resolvedPath, home: AgentHome }` を supervisor に渡す。
- 部品の `LaunchInput` に `executable` と `home` を足す（今の `AgentHome` の注釈「add-agent-logins が選ぶ。今は既定の 1 つだけ」を実装する所）。claude の launch.ts は今 path.ts の解決結果を使うので、ここを input の executable に替える。env は `home.env` を子 process に足す（parent-env.ts は CLAUDE_CONFIG_DIR を親から消さない作りなので、既定の agent は今と同じ）。
- 付随の道具も同じ home を見る: claude の context-usage（`projects/` を読む。symlink なので同じ所）、codex の rollout・`codex queue`（notice.ts は home.env を既に使う）。

### 5.4 remote の cap・master-cap・統括・resession

- remote の cap: remote の server の login は変えない（proposal）。名前つきの agent は center の host の物で、remote 側の session には選択肢を出さない（AddSessionDialog で remote 先を選んだ時は既定だけ）。
- master-cap・統括の session: 起動の経路は普通の session と同じなので `agentId` を持てる。既定 = 既定の claude。master-cap を claude 以外の種類へ替える事は今回の範囲外（stand-in の要る組み合わせは今の決まりに従う）。
- resession・sleep: 同じ session の記録を使うので agentId がそのまま引き継がれる。agent が外された・使えない時は、起こさず「使えない agent」として保持する（今の foreign の扱いと同じ）。

## 6. agent の入れ替えの動き（setSessionAgent）

| 今の状態 | 同じ種類の別 agent | 種類が替わる（claude ⇄ codex） |
|---|---|---|
| 動いていて待機 | 記録の agentId を替え、session を止めて新しい実行 file・home で **resume**（会話の id を保つ） | 確認（`acknowledgeNewConversation: true` が要る）。会話の id を消し、記録を sessions.json ⇄ agent-sessions.json へ移し、新しく起動 |
| 作業中・利用者の入力待ち | 断る（「作業が終わってから」。sleep と同じ判定を使う） | 同左 |
| 眠っている | 記録だけ替える。次に起きた時に新しい agent で resume | 記録だけ替え、会話の id を消す。起きた時は新しい会話（引継ぎは渡す） |
| 止まっている（未起動） | 記録だけ替える | 記録だけ替え、会話の id を消す |

- 同じ種類: 会話を続けるのは「見込み」。claude の版によっては持ち主の確認の画面で止まる（4.2 (c)）。center は答えない。画面に出すだけ。確認の文: 「session を再起動して work-claude で続きから再開する。claude の版によっては、会話の続きを使う前に確認が出る」。
- 種類が替わる: 確認の文: 「claude から codex に替えると会話は引き継がれない（新しい会話で始まる）。作業の引継ぎ（handoff）は渡す」。替える前に、今の agent に引継ぎを書かせる（sleep の流れの「引継ぎ → turn 終わり → 止める」を使い、止まった後に入れ替える）。未読の引継ぎ（unread-handoff）は session に付いた物なので保つ。stand-in（codex の messenger）は種類に従い、起動の時に付け外しされる。
- model: 同じ種類なら保つ、違えば消す（新しい agent の既定）。
- 入れ替えの事実は session の event に残す（「agent を claude → work-claude に替えた」）。

## 7. 守る物

### 7.1 実行 file の path の検査

- 絶対 path だけ。shell を通さない（execFile、引数の配列）。文字列に空白・改行・制御文字を許さない。
- `realpath` で解決した先が通常の file で実行権が在る事（path.ts の isExecutable と同じ）。
- 版の確かめ: `<path> --version` を短い上限（5 秒）で、引数なしの env（home は渡さない）で実行し、出力から種類と版を読む。claude は `(Claude Code)`、codex は `codex-cli` を含む事。最小の版（codex は CODEX_MIN_VERSION、claude は今 center が使う最小）未満は保存を断る。
- 保存の時と、session の起動の時（file が替わっていないか）に確かめる。起動の時に失敗したら、その session は起こさず理由を出す。
- path は web・desktop のどちらからも設定できる（U1 の決定）。検査は上の通り center の側で必ず行う。

### 7.2 web から変えてよいか

**決定（U1 = B）: web からも desktop と同じ操作が出来る**（利用者の前からの決定「web は desktop と同じ操作」に従う）。この設定は「center の host で実行 file を走らせる」事と「center の host の login を作る」事を含むので、path の検査（7.1: 絶対 path・shell を通さない・shell の記号を断る・realpath・実行権・`--version` で種類と最小の版）を center の側で必ず行い、経路で差を付けない。

### 7.3 credential の置き場の権限

- `agent-homes/` と各 dir は 0700、center を動かす user の物。作る時に umask に頼らず mode を指定する。
- symlink を作るのは center が決めた共通物の一覧だけ。外す時は dir の中の symlink を辿らずに消す（symlink の先の共通物を消さない。lstat で確かめる）。
- 古い center（この機能を知らない版）は agent-homes を読まない。名前つきの claude の session は既定の login で起きる（会話は共通物にあるので続く見込み）。

## 8. 既定の agent と移行

- 既定の agent（id `claude`・`codex`）は最初から在る扱い。file の移行は無い（agents.json が無い = 既定の 2 つだけ）。
- 既定の claude の home = 今と同じ（`CLAUDE_CONFIG_DIR` を親から受けていればそれ、無ければ `~/.claude`）。symlink は作らない（それ自身が共通物の元）。
- sessions.json・agent-sessions.json: 書き換えない。`agentId` は入れ替えた・新しく作った session にだけ書く。
- center の設定（config）: 今 claude の実行 file を config で指定している所は、既定の claude の path として読む（defaults.claude.path が無ければ config の値）。
- 互換:
  - 古い画面 + 新しい center: `agents` query と `createSession(agent: "claude"|"codex")` が今のまま動く。Session.agentId 等は読まないだけ。
  - 新しい画面 + 古い center: `namedAgents` が無い（GraphQL の validation error）→ 画面は今の「claude / codex」の選択に戻す（feature の有無を query の失敗で見分ける。今の版の見分けの作りに従う）。
  - 古い center で新しい記録を読む: agentId は無視され、種類の既定の login で起きる（上記）。記録は消えない（未知の項目を保つ作りか要確認 → 段階 1 の test に入れる）。

## 9. 段階（出せる単位）

| 段 | 内容 | 完了の条件（観測できる状態） | test |
|---|---|---|---|
| S1 | 起動の入口に executable・home を通す（LaunchInput・addOpts）。既定の agent だけで振る舞いは今と同じ | 既存の test が全部通る。claude / codex の session が今と同じ path・env で起きる（unit で plan を比べる） | center unit: launch plan の executable・env |
| S2 | agents.json・NamedAgent の型・`namedAgents`・create/update/delete・path の検査。session の追加で選べる（login は端末で済ませた物を使う） | 設定画面に一覧が出る。path つきの agent を足し、その agent で session を作ると、その実行 file で起動している（ps の実行 file） | unit: 検査（相対・存在しない・実行権なし・違う種類・低い版）、store の読み書き、古い記録の読み。e2e（web/desktop mock）: 足す → session の追加の選択肢に出る |
| S3 | login の runner と置き場（細かい単位は 9.2 の L1〜L7） | 「保存」→ URL → code →「ログイン済み」。その agent の session で skill が見える | 9.2 の各単位 |
| S4 | codex の login（device auth）。会話は agent ごと（4.4） | 同上（codex） | 9.2 の L4 |
| S5 | setSessionAgent（同じ種類・違う種類。状態ごと）と画面 | 入れ替えた session の agentName が替わり、同じ種類は続きから（または確認の画面で止まり、その事が出る）、違う種類は新しい会話 | unit: 状態ごとの可否・記録の移動・会話の id・model の扱い。e2e: 入れ替えの確認の文 |
| S6 | web の許可一覧（名前つきの agent の query・mutation を全部足す。S2 で先に足した） | web からも作成・編集・削除・確かめる・login が出来る | unit: graphql-guard |

S1・S2 は conversation-view の作り替えと独立に出せる。S3 の runner は pty も session も使わない短命の process なので、作り替えの後も残る（4.8）。

### 9.1 既存の再 login への影響（claude 2.1.346 の短い URL）

**結論: 今の session 上の再 login は、claude 2.1.346 では URL が拾えず、画面から login を終えられない（code を読んだ結論。実機は未確認）。** 「ログインが要る」事の表示は今のまま出る。

- 根拠:
  - `packages/center/src/agents/claude/screen.ts:54` の `LOGIN_URL_RE` は `https://claude\.com/cai/oauth/authorize\?…` だけに当たる。2.1.346 が画面に出す `https://claude.ai/oauth/authorize?<値>`（実測 3）には当たらない。`findLoginUrl`（:60）は undefined を返し、`authEvents`（:152 付近）は `login-url` の event を出さない。
  - よって `remote-control.ts:998` の `setAuth(e, { loginUrl })` が呼ばれず、status の loginUrl は null のまま。
  - `agents/claude/login.ts:88-90` の start は loginUrl を `urlTimeoutMs`（15 秒、:40）待って「認証 URL が出ない」を投げる。
  - `packages/ui/components/LoginDialog.vue:43` の start が失敗 → step は idle に戻り、URL の行（:145 の `v-if="loginUrl"`）も code の欄（`step === 'code'` の時だけ）も出ない。利用者は code を送れない。MCP の session_login（tools.ts:222）も同じく失敗する。
  - 一方、`Please run /login` の文言（screen.ts:32）の照合は URL と別なので、login_required の札（TerminalView.vue:523、MainBoard.vue:185、PhoneSessionPage.vue:36）は今のまま出る。
  - 副作用: start は Esc・`/login`・Enter を session に打った後に失敗するので、session の端末に login の画面（URL と code 待ち）が開いたまま残る。端末を直接見れば URL は見え、端末に code を打てば通る見込み（未確認）。
  - 2.1.346 の session 内の `/login` で、方法の選択の先頭が今も「Claude account with subscription」かは未確認（login.ts:85 は Enter で先頭を選ぶ）。
- test の fixture: `packages/center/test/login.test.ts`・`remote-control-wrapper.test.ts`・`not-connected-when-stalled.test.ts`・`sessions.test.ts`・`tools.test.ts`・`agent-claude-golden.test.ts`・`test/golden/claude/screen.md`、`packages/center-client/test/sessions.test.ts` は全部 `https://claude.com/cai/oauth/authorize?…` の長い形だけを使う。短い形の test は無い。
- 直し方（次の worker。直す file）:
  1. `screen.ts`: `LOGIN_URL_RE` を 4.2 の `AUTH_URL_RE` と同じ広い形にする（claude.ai・claude.com・anthropic.com と sub domain、path に oauth、query は任意）。`LOGIN_URL_CHARS` に `~` を足す。正規表現は runner と 1 か所で共有する（agents/claude/auth-url.ts 等）。末尾の切れ（直後に URL 以外の文字が要る）の決まりは保つ。
  2. `login.ts`: URL が拾えなくても、`/login` の後に code 待ちの文（`Paste code here`）が出たら start を「URL 無し」で返す（loginUrl: null、「session の端末に出た URL を開く」と案内）。code の投入はそのまま出来るようにする。
  3. `LoginDialog.vue`: loginUrl が null の返りでも code の欄を出す（URL の行の代わりに「端末に出た URL を開く」の文）。型 `CenterLoginStart.loginUrl` を nullable にする（ui/types/index.ts:316、center の GraphQL の型も）。古い center は今のまま非 null を返すので互換。
  4. test: 上の fixture に短い形（`https://claude.ai/oauth/authorize?` + 43 文字）の場合を足す（screen の golden、login.test の start が URL を返す、折返しで分かれた短い URL）。長い形の場合は残す。

### 9.2 login の段の単位（13 分の worker の単位）

偽の実行 file は test の中で作る node の script（`#!/usr/bin/env node`、tmp の dir は test の作業 dir の下）。外の server・本物の claude / codex は使わない。

| 単位 | 内容 | 触る file | 完了の条件 | test |
|---|---|---|---|---|
| L0 | 既存の再 login の URL の直し（9.1 の 1・4） | agents/claude/screen.ts、新 agents/claude/auth-url.ts、test/login.test.ts・golden | 短い形・長い形の両方で session の loginUrl が埋まる | screen の golden に短い形、折返し、domain の外の URL を採らない |
| L1 | 9.1 の 2・3（URL 無しでも code の欄） | agents/claude/login.ts、center の GraphQL の型、ui/components/LoginDialog.vue、ui/types | URL が拾えない時も dialog に code の欄が出て送れる | login.test（URL 無し + `Paste code here`）、ui の unit |
| L2 | runner の共通部（spawn・group の停止・出力の尾・時間切れ・env の除き・BROWSER の file・attempt の表） | 新 agents/login-runner.ts、新 test/login-runner.test.ts | 偽の実行 file を起こし、止め、時間切れで group ごと消える | 偽: 何も出さず待つ物（時間切れ）、子を作る物（孫が残らない）、env を出力する物（CLAUDE*・ANTHROPIC* が無い、BROWSER が在る） |
| L3 | claude の runner（auth login --claudeai、URL・待つ文、stdin、終了 code + auth status） | 新 agents/claude/login-runner.ts、test | 偽の claude で done・failed・expired・cancelled が出る | 偽 claude: URL（短い形 / 長い形）と `Paste code here` を出し stdin を読む。code が `ok` なら 0 で終わり auth status は loggedIn=true、`bad` なら `Invalid code` で 1、何も来なければ待ち続ける |
| L4 | codex の runner（login --device-auth、URL と user code、login status） | 新 agents/codex/login-runner.ts、test | 偽の codex で done・failed・expired | 偽 codex: 固定 URL と `ABCD-12345` を出し、環境変数で決めた秒で 0 / 1 で終わる。login status は置き場の印の file で 0 / 1 |
| L5 | 置き場の symlink の一覧（4.4）と、外す時の auth logout | named-agents.ts（ensureHome・remove）、種類の定数、test | 一覧の物だけが symlink、在る物を上書きしない、外す時に先を消さない、logout を呼ぶ | tmp の偽の既定 home、lstat で確かめ、偽 claude の auth logout が呼ばれた事 |
| L6 | GraphQL（4.7 の 5 つ）・NamedAgent.login・状態の取り方（4.5）・許可一覧 | center の schema / resolver、center-client/src/graphql-guard.ts、test | mutation で attempt が進み、poll で phase が変わる。終わると url が消える | resolver の unit（runner は偽）、graphql-guard の unit |
| L7 | ui: 保存 → login の段、一覧の札と釦、session の再ログインを agentId で runner に寄せる（4.8） | ui の設定のエージェントの画面、LoginDialog の部品、TerminalView の再ログインの道、web | 画面で claude・codex の流れが最後まで進む（mock） | e2e（desktop / web の mock）: claude の code、codex の待ち、失敗とやり直し、取り消し |

L0・L1 は他と独立に先に出せる（今の利用者の再 login を直す）。L2 → L3・L4 → L5 → L6 → L7 の順。

### 9.3 実機でしか確かめられない項目（利用者が実際に login する時に見る物）

1. claude: 「保存」の後の URL を開き、認可して出た code を貼ると「ログイン済み」になる。code を貼った後の出力（成功・code 違い）の実際の文（未実測）。
2. claude: login した agent の session が、その agent の account で動く（既定の account でない）。既定の claude の login が変わっていない（既定の session が今のまま動く）。
3. macOS: keychain の確認の dialog が出るか、出たら何を押すか。外した後に keychain の項目が消えるか（auth logout）。
4. claude: 置き場の初回の session で信頼の確認が出て、画面に「確認の画面で止まっている」と出る（center は答えない）。
5. claude: 共通の projects/ で、既定の login で始めた会話を名前つきの agent で resume できるか。持ち主の確認の画面が出るか。
6. codex: device code を browser に入れて承認すると「ログイン済み」になる。15 分を過ぎると時間切れが出る。
7. BROWSER の file により browser が勝手に開かない（macOS・Linux の desktop）。
8. 既定の claude の session の再 login（L0・L1 の後）: 2.1.346 で URL が画面に出て code が通る。

## 10. 決めた事（worker の判断）

- 種類は作った後に変えない（変えると credential の置き場の意味が替わるため）。
- 使う session が在る agent は外せない（勝手に既定へ戻すと、利用者の知らない所で login が替わる）。
- 既定の 2 つは消せない・file に書かない（移行を要らなくする）。
- session の記録は種類（agent）と id（agentId）の両方を持つ（古い center が種類で file を分ける決まりを壊さない）。
- 上限に当たっても自動で切り替えない（proposal のまま）。
- login の状態は memory だけに置き、file に書かない。

- （2026-12-14 追加）login は対話の TUI でなく `auth login --claudeai` / `login --device-auth` の短命の process（pipe、pty なし）で行う。BROWSER は必ず何もしない実行 file にする。親の CLAUDE*・ANTHROPIC* は渡さない（4.1）。
- 成功の判定は文言でなく終了 code と直後の状態の確認（4.2・4.3）。
- 状態の通知は poll（4.7）。名前つきの agent の session の再 login はこの runner に寄せ、既定の agent は今の道（4.8）。
- agent を外す時は claude の `auth logout` をその置き場に流してから消す（4.6）。

## 11. 利用者に決めてもらう点

- **U1 作成・変更・login を web からも出来るか**
  - **決定: B**（master-cap。利用者の前からの決定「web は desktop と同じ操作」に従い、推奨 A は採らない。守りは center の側の path の検査）。
  - A（元の推奨）: desktop だけ。web は見る・session に割り当てるだけ。— 外から届く画面で host 上の任意の実行 file と login を作れない。
  - B（採用）: web からも全部出来る。— スマホだけで完結するが、web の認証が破られた時に host で任意の file を走らせられる。
  - C: web は login し直しだけ出来る（作成・path は desktop）。— 外出先で login が切れた時に直せる。
- U2〜U5 の決定（master-cap）: U2 = A、U3 = A、U4 = A、U5 = A（各推奨のまま）。
- **U2 同じ種類の入れ替えで、claude が持ち主の確認の画面を出した時**
  - A（推奨）: center は答えず、画面に「確認が出ている」と出す（前の決定のまま）。
  - B: 入れ替えを「新しい会話で始める」に限る（確認の画面が出ない。続きは引継ぎだけ）。
- **U3 共通物の共有（symlink）を既定にするか**
  - A（推奨）: 既定で共有（proposal の決まり）。agent ごとに「分ける」も選べる項目は今は作らない。
  - B: agent ごとに「共有 / 分ける」を選べる。— 別のアカウント用に skill・会話を分けたい時に使えるが、画面と test が増える。
- **U4 種類が替わる入れ替えで、前の agent に引継ぎを書かせるか**
  - A（推奨）: 書かせてから替える（作業中は断る）。— 文脈が新しい会話に渡る。
  - B: すぐ止めて替える。— 早いが文脈は記録の file だけ。
- **U5 remote の cap で名前つきの agent を選べるか**
  - A（推奨）: 選べない（remote の server の login は変えない、proposal のまま）。
  - B: remote の server 側にも同じ一覧を作る（別の change）。
- **U6（2026-12-14 追加）codex の会話を名前つきの agent と既定で共通にするか**
  - A（推奨）: 最初の版は共通にしない。codex の agent を替えると新しい会話になり、文脈は引継ぎの file で渡る。— 壊れる恐れが無い。
  - B: sessions/ と sqlite 等を共通にする。— 続きから話せるが、resume が通るか未確認で、同時に書いて記録を壊す恐れ。
- **U7（2026-12-14 追加）claude の settings.json を共通にするか** → **B に決定**（2026-12-14、R27 の M1・M2 を受けて A を取り消し。codex の config.toml も同じく agent ごと。4.4）
  - A: 共通（symlink）。設定・hook・許可が全 agent で同じになる。— 名前つきの agent の session の画面で設定を変えると、既定の claude にも効く。
  - B: agent ごと（初めは空）。— 名前つきの agent では既定の設定（hook・許可）が効かず、bantou が --settings で渡す物だけになる。
- **U8（2026-12-14 追加）一覧に account の名前（email）を出すか**
  - A（推奨）: 出さない（「ログイン済み」だけ）。— bantou が認証に付随する値を持たない。どの account か分からないので、名前で区別して使う。
  - B: `auth status` の email を画面に出す（保存はしない）。— 取り違えに気付けるが、web にも流れる。

## 12. 未確認の点

（2026-12-14 改訂。前の 1・2・5 は実測で解けた: `claude auth login` は端末なしで URL を出し code を待つ、keychain の項目は置き場ごと、codex の `login --device-auth`・`login status` は在る）

1. symlink の `projects/`（claude）での resume と、会話の持ち主の確認の画面の出方（4.4、9.3 の 5）。
2. codex の会話（sessions/・sqlite・session_index.jsonl）を共通にして resume できるか、同時に書いて壊れないか（最初の版は共通にしない。4.4）。
3. `claude auth login` の code の投入の後の出力（成功・code 違い）。判定は終了 code と auth status なので、文は失敗の理由の表示だけに使う。
4. BROWSER を置かない時に macOS の `open` を使うか（runner は必ず置くので影響は無い）。
5. 2.1.346 の session 内の `/login` の方法の選択の並び（9.1）。今の session 上の再 login が実機で URL を拾えない事（code を読んだ結論、9.1）。
6. 古い center が sessions.json の未知の項目（agentId）を保って書き直すか。
7. `--allow-account-switch` を会話の表示（`--print`）の session で使えるか。
8. openspec の store は読めなかった（前の版と同じ）。

## 13. openspec へ反映する差分（add-agent-logins）

store は書き換えない。反映の時に以下を当てる。

### proposal.md

```diff
- ## What Changes: center の画面に login の一覧（足す・状態を見る・login し直す・外す）。claude と codex それぞれ複数。session ごとに使う login を選ぶ。
+ ## What Changes: center の設定画面に「名前つきの agent」の一覧。agent = { 名前, 種類（claude / codex）, 実行 file の path（任意。省くと既定）, credential }。
+ 足す流れは 名前 → 種類 → path（任意）→ 保存 → 画面上で credential を取る → 完了。login し直す・名前と path の変更・外す（使う session が在る時は外せない）。
+ session の追加と session ごとの設定で、使う agent を名前で選ぶ。session ごとに agent と model を入れ替えられ、今の agent と model が画面に見える。
+ 既定の agent「claude」「codex」（既定の実行 file・今の host の login）が最初から在り、消せない。
  （以下は保つ）login ごとに分かれるのは認証だけ（skill・個人の設定・過去の会話は共通）。bantou は token を受け取らず保存しない。上限で自動に切り替えない。remote の server の login は変えない。
+ 作成・変更・login は web からも desktop と同じに出来る（U1 の決定 B）。path の検査は center の側で必ず行う。
```

### specs（agent-logins → named-agents に改名）

```diff
- ### Requirement: login の一覧
+ ### Requirement: 名前つきの agent の一覧
+ center は名前つきの agent を複数持てる（SHALL）。各 agent は一意の名前、種類（claude / codex）、任意の実行 file の path、専用の credential の置き場を持つ。
+ #### Scenario: path を指定して足す
+ - WHEN 利用者が名前「work」、種類 claude、path に実在する claude の実行 file を入れて保存する
+ - THEN center は版を確かめて agent を作り、画面上で login を始める
+ #### Scenario: 不正な path
+ - WHEN path が相対・存在しない・実行権が無い・別の種類・最小の版未満
+ - THEN 保存を断り理由を出す
+ ### Requirement: 実行 file の path
+ session は、その agent の実行 file で起動する（SHALL）。login と状態の確認も同じ実行 file で行う。
+ ### Requirement: 使う session が在る agent は外せない
+ ### Requirement: 既定の agent
+ 「claude」「codex」は最初から在り、外せない。既定の実行 file と今の host の login を使う。
  ### Requirement: session ごとに login を選ぶ
- session は使う login を選べる
+ session は使う名前つきの agent を選べ、後から入れ替えられる（SHALL）。同じ種類の入れ替えは会話の続きから（claude の持ち主の確認の画面には center は答えない）、種類が替わる入れ替えは利用者の確認の後に新しい会話で始める。
+ ### Requirement: 今の agent と model が見える
```

### design.md（未確定の部分を本書で埋める）

```diff
+ - 置き場: <center の設定 dir>/agent-homes/<id>/（0700）。claude は CLAUDE_CONFIG_DIR、codex は CODEX_HOME で渡す（AgentHome）。
+ - 共通物は既定の dir への symlink（一覧は種類の部品が持つ）。credential は分ける。
+ - login は session と無関係の専用 pty の runner（claude: `auth login`、駄目なら TUI の /login。codex: `login --device-auth`）。
+ - 保存: agents.json（既定の 2 つは書かない）。SavedSession に agentId を足す（agent = 種類は保つ）。
+ - 「login を替えても会話は続きから」は 2.1.337 の実測。2.1.339 は持ち主の確認の画面で止まる事を明記。
```

### tasks.md

第 9 章の S1〜S6 に置き換える。
