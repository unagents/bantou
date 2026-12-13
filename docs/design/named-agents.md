# 名前つきの agent（named agents）— 仕様と設計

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

共通の形（種類で文言だけ違う）:
1. center が login を始める → 画面に「認証 URL」（開く button と copy）を出す。
2. 利用者が browser で開いて認可し、出たコードを画面の欄に貼る（claude）／画面に出たコードを browser 側に入れる（codex の device code）。
3. center が結果を待つ → 「ログイン済み（アカウントの表示名 / email はclaude / codex が出す物を出すだけ）」または理由つきの失敗（コード違い・保存失敗・時間切れ）と「やり直す」。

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

### 4.1 部品の分け方（作り替えの後も残る形）

login を **session に紐づかない部品** に切り出す:

```ts
interface AgentLoginRunner {            // 種類ごとに 1 つ（agents/claude/login-runner.ts, agents/codex/login-runner.ts）
  start(t: LoginTarget): Promise<{ loginUrl: string; userCode?: string }>;
  code?(t: LoginTarget, code: string): Promise<LoginCodeResult>;   // claude: コードを貼る型。codex の device code は無し
  status(t: LoginTarget): Promise<"ok" | "none" | "unknown">;
  cancel(t: LoginTarget): Promise<void>;
}
interface LoginTarget { agentId: string; executable: string; home: AgentHome }
```

- 今の `createClaudeLoginFlow`（動いている session の pty に `/login` を打つ）は「session の上でのログインし直し」として残し、実装を「pty に打つ物（sender）」と「URL・結果を読む物（screen）」の 2 つに分ける。新しい runner は **専用の短命の pty** を center が起こして同じ sender・screen を使う。session の pty か専用の pty かは差し替えの部品。
- conversation-view（stream-json）への作り替えの後は、session の上の `/login` が使えなくなる（端末が要る）が、専用の pty の runner は session と無関係なので形が残る。session の上のログインし直しは、runner を同じ home で走らせる操作に置き換える。

### 4.2 claude

- 置き場: `CLAUDE_CONFIG_DIR=<agent-homes/<id>>` で `<path> auth login --claudeai` を専用の pty で起こす（2.1.330 の `claude auth login --help` に在る。`--console`・`--sso` も在る）。
  - **未確認**: `claude auth login` が端末の無い所で URL を出しコードの入力を待つ形か（browser を同じ host で開こうとする形なら、pty で URL の行を拾い、コードの入力欄に貼る今の流れと同じになる見込み）。出来なければ代案: 同じ env で `<path>` の TUI を pty で起こし、今の login.ts の流れ（Esc → /login → Enter → URL → コード）をそのまま使う。初回の起動は信頼の確認・テーマ等の初期画面が出るので、setup-screens.ts の既存の通し方を使う。
- 状態: `<path> auth status --json`（同じ env）。出力のうち「ログインの有無」だけを使い、他の値は保存しない・log に出さない。
- 共通物の共有（proposal の決まり）: `CLAUDE_CONFIG_DIR` は設定・skill・会話の記録（`projects/`）を全部その dir に置く作り。そこで agent 専用の dir に、既定の `~/.claude` の共通物への **symlink** を center が作る:
  `settings.json, CLAUDE.md, skills/, commands/, agents/, plugins/, output-styles/, projects/, todos/`（一覧は種類の部品が持つ定数）。credential と `.claude.json`（login の付随の状態）は symlink にしない。
  - **未確認**: (a) macOS で credential の置き場が keychain の時、CLAUDE_CONFIG_DIR ごとに別の項目になるか（Linux は dir の中の file）。(b) symlink の `projects/` で `--resume`/`--continue` が既定の login で始めた会話を読めるか。(c) 2.1.339 は会話の持ち主と login が違うと確認の画面で止まる（記録）。→ 同じ種類の入れ替えで会話を続ける事は「出来る見込み、ただし版によって確認の画面で止まる」とし、center は確認の画面に答えない（利用者の前の決定）。止まった事は画面に「claude が確認を求めている。session の画面で答える」と出す。
- 実行 file の path が指定された時は、login も状態の確認も **その path の実行 file** で行う（login の形式が版で違う事が在るため）。

### 4.3 codex

- 置き場: `CODEX_HOME=<agent-homes/<id>>`。今の adapter も `CODEX_HOME` を home として渡している（agents/codex/adapter.ts）。
- login: `<path> login --device-auth`（device code。URL とコードを出し、利用者が browser でコードを入れる。端末の上の callback を要らない）。既定の `codex login` は host の localhost に callback を受ける形で、browser が別の機器だと届かないため使わない。
  - **未確認**: この host に codex が無く、`--device-auth` の有無・出力の形を確かめていない（記録の実測は codex-cli 0.174.0）。device auth が使えない版では、その agent の「画面上の login」は出来ないと出す（「端末で `CODEX_HOME=… codex login` を行う」と案内）。
- 状態: `<path> login status`（同じ env。終了の code だけ使う）。
- 共通物の共有: `config.toml`（ただし bantou が session ごとに `-c` で渡す物とは別）、`prompts/`、`skills/`（在れば）、`sessions/`（会話の記録）、`AGENTS.md` を既定の `~/.codex` への symlink にする。`auth.json` は分ける。**未確認**: codex が `sessions/` の symlink を辿って resume できるか。

### 4.4 bantou は token を持たない事との整合

- center が扱うのは dir の path と、claude / codex が画面（pty）に出す URL・コード・結果の文言だけ。credential の file・keychain を読まない、copy しない、GraphQL・log・記録に載せない。
- 利用者が画面に貼る「認証コード」は 1 回限りの物で、pty に打つだけで保存しない（今の login.ts と同じ）。
- agent を外す時に dir を消すのは center（中身を読まずに dir ごと消す）。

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
| S3 | credential の置き場と login の runner（claude）。共通物の symlink。設定画面から login | 「保存してログイン」→ URL → コード → 「ログイン済み」。その agent の session で skill・過去の会話が見える | unit: runner（fake pty で URL・結果の読み）、symlink の作り・消し（先を消さない）。e2e: mock の runner で画面の流れ |
| S4 | codex の login（device auth）と symlink | 同上（codex） | 同上 |
| S5 | setSessionAgent（同じ種類・違う種類。状態ごと）と画面 | 入れ替えた session の agentName が替わり、同じ種類は続きから（または確認の画面で止まり、その事が出る）、違う種類は新しい会話 | unit: 状態ごとの可否・記録の移動・会話の id・model の扱い。e2e: 入れ替えの確認の文 |
| S6 | web の許可一覧（名前つきの agent の query・mutation を全部足す。S2 で先に足した） | web からも作成・編集・削除・確かめる・login が出来る | unit: graphql-guard |

S1・S2 は conversation-view の作り替えと独立に出せる。S3 の runner は専用の pty を使うので作り替えの後も残る。

## 10. 決めた事（worker の判断）

- 種類は作った後に変えない（変えると credential の置き場の意味が替わるため）。
- 使う session が在る agent は外せない（勝手に既定へ戻すと、利用者の知らない所で login が替わる）。
- 既定の 2 つは消せない・file に書かない（移行を要らなくする）。
- session の記録は種類（agent）と id（agentId）の両方を持つ（古い center が種類で file を分ける決まりを壊さない）。
- 上限に当たっても自動で切り替えない（proposal のまま）。
- login の状態は memory だけに置き、file に書かない。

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

## 12. 未確認の点

1. `claude auth login` が端末の無い pty で URL を出し、コードの入力を待つ形か（2.1.330 の help には在る）。駄目なら TUI の `/login` の流れを専用 pty で使う。
2. macOS の keychain の項目が CLAUDE_CONFIG_DIR ごとに分かれるか。
3. symlink の `projects/`（claude）・`sessions/`（codex）で resume が動くか。
4. 2.1.339 以降の持ち主の確認の画面の出方（同じ種類の入れ替え）。
5. codex の `login --device-auth`・`login status` の有無と出力（この host に codex が無く未確認）。
6. 古い center が sessions.json の未知の項目（agentId）を保って書き直すか。
7. openspec の store は読めなかった（repo に openspec の dir が無く、この worker に openspec の MCP の道具が無い）。proposal の要点は cap の指示の要約に依った。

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
