# 名前つきの agent（named agents）— 仕様と設計

> **0.1.102 の注**: 端末の道（pty・pty-wrapper・TerminalView・端末の画面の読み取り・statusLine の受け口を使う起動）は 0.1.102 で消えた。全 session が会話の道（claude は stream-json、codex は app-server）で動く。`packages/pty-wrapper` は外れ、`externalBin` は `bantou-center` だけ。以下の pty・wrapper・端末の画面・TerminalView の記述は、0.1.102 より前の設計の記録であり、今の作りではない。今の決定は `docs/design/conversation-view.md` の「0.1.102 の決定」。

> **0.1.112**: 下の「0.1.112 の決定」の章（エージェントの色・新しい session の既定・行の文字を消す）が、0.1.111 の章に足される。0.1.111 の決定は変えない。

> **0.1.111**: 下の「0.1.111 の決定」の章が、以降の章より優先する（既定の agent・token を受け取らない事・未確認の状態は取り消し。末尾の A.16）。

状態: 設計（code は未変更）。前提の change: openspec `add-agent-adapters`、`add-agent-logins`（後者は本書の「openspec へ反映する差分」で直す）。
起点: develop 0726a6b。並行: `feat/session-model-agent-switch`（Session.model・setSessionModel）、`design/conversation-view`（claude を stream-json で動かす作り替え）。

## 0.1.112 の決定（エージェントの色と、新しい session の既定）

起点: develop 6d28b103（0.1.111）。**エージェントは全て同列**（0.1.111）のまま。色は見分けの印、既定は「新しい session を作る時の初めの選び」であり、行に格の違いは付けない。

### B.0 利用者の指示（原文）

- 「使ってるエージェントの文字列表示は不要。エージェントの設定で、設定したエージェント設定に色を設定できるように。今セッション一覧のセッション名前にアイコンが紫で表示されてるが、この色を設定したエージェント設定の色に合わせるように修正」
- 「全体共通のエージェントで、デフォルトのエージェントを指定しておけるようにする」

### B.1 決めた事

| 論点 | 決め |
|---|---|
| 文字 | session 一覧の行と session の見出し（SessionModelMark）から、使っているエージェントの名前・種類の文字（「Claude · 既定」の「Claude ·」、行の 2 段目の札）を消す。model（「既定」など）は残す。どのエージェントかはアイコンの色で分かる。title / aria-label には名前が残る（色だけに頼らない為）。session の設定のエージェントの選択は名前のまま |
| 色 | 決まった 8 色の名前（`indigo sky emerald lime amber orange rose fuchsia`）。自由な色は置かない。値（hex）は画面が持つ（indigo は今のアイコンの紫 #6366f1）。agents.json の行の `color`。GraphQL `NamedAgent.color`、`updateNamedAgent(color)`、`createNamedAgent(color)` |
| 初めの色 | 色の無い（不正な）行を読むと、id `claude` は indigo、ほかは使っていない色を file の順に（使われている回数が最も少ない色。同数なら palette の順 = 全部使っていれば順に回る）。新しい行は同じ規則で初めの色を持ち、追加の画面で変えられる。読んだ時に決めるだけで、次に file を書く時に残る |
| アイコン | session 一覧の名前の左と見出しのアイコンを、その session の `agentId`（無ければ kind の id）の行の色で出す。行が無い（外された）session は灰色（#64748b）。色が変わると `namedAgentChanged`（`color` を含む）で開いたままの画面も替わる。一覧が未読・0.1.111 の center（色が無い）は今の紫 |
| 既定 | agents.json の上の段に `defaultAgentId`。GraphQL: `NamedAgent.isNewSessionDefault`、`Query.defaultAgentId`、`Mutation.setDefaultAgent(agentId: String)`（null = 無し。変わった行を返し、`namedAgentChanged` を流す）。web の許可: `updateNamedAgent` は元から、`setDefaultAgent` を足す |
| 既定の効く所 | ① session の追加の画面で初めから選ばれている（変えられる。2 件以上でも作れる）② `coordinator_session_create` の agent 省略 = 既定（既定が無ければ 1 件ならその行、複数は断る = 今の動き）③ 古い画面の createSession（agent も agentId も無い）も既定を先に使う（`pickAgentRow` の `defaultId`。種類や agentId の指定が先） |
| 既定の決まり | 既定の行を外したら null（無し）。全く新しい環境（行が 0 件・key 無し）では最初に足した行が既定。key が無く行が在る前からの環境（0.1.111 から上げた時）は id `claude` の行が在ればそれ、無ければ無し。**どれも key が無い時に 1 回だけ**: file に `defaultAgentId`（文字か null）が書かれた後は勝手に変えない（key の無い = まだ決めていない、null = 利用者が無しにした） |
| 一覧の印 | 既定の行に小さな印「新しい session の既定」。「メイン」などの格の違いに見える言葉は使わない。選ぶのは「新しい session の既定」の select（無しも可） |
| 互換 | agents.json の version は 2 のまま |

### B.1b 定義の既定モデルと既定の行の決まり（Issue #10）

- 行に任意の `defaultModelId`（catalog の id。version は 2 のまま）。無い = モデル未定。新規・編集は種類の catalog で検証する（`model_required` / `unknown_model` / `wrong_plugin` / `catalog_unavailable`）。保存の層は常に必須。
- 起動時、v1 → v2 の移行の後に `fillDefaultModels`（欠けた行だけ・冪等・backup は 1 つ）。claude の行は center 共通の model が catalog に在ればその id、他は推奨。落ちても起動し、行は未定のまま。
- `defaultAgentId` の決め: 0 件 → 無し。行を指す → そのまま。**key が無い → 今の版の既定を保つ（id `claude` の行が在ればその行、無ければ最古）**。null・無い id → 最古（createdAt、同じなら id の昇順）。null は 0 件の時だけ設定できる。
- GraphQL の古い画面の補い: 入力に `defaultModelId` の項目そのものが無い時だけ、作成は plugin の推奨、編集は今の値（未定の行は推奨）。項目が在って null・空・catalog に無い値は断る。補いは `agent-model-input.ts` の 1 か所。

### B.2 0.1.111 の center との互換

- 読み手（`parseRows`）は行を `{ ...a }` で写し、書き手は `agents` の行をそのまま書く。**行の `color` は 0.1.111 の center が書き戻しても残る**。
- 0.1.111 の `load()` は `{ version, agents }` だけを持つので、**上の段の `defaultAgentId` は 0.1.111 が file を書き戻す時（agent の追加・変更・外す・ログインの成功）に消える**。0.1.112 に戻ると key が無いので、前からの環境の規則（id `claude` の行が在ればそれが既定）で既定が入り直るだけで、壊れない（`named-agents-0112.test.ts`）。利用者が選んだ既定は、0.1.111 を挟むと claude の行か無しに戻る。
- 新しい画面 + 古い center: `color` `isNewSessionDefault` を含む document は検証で断られる。画面は 0.1.111 の field に落として（記憶する）読み直し、アイコンは今の紫、既定の選択・色の選択は出さない。`namedAgentChanged` の document も同じに落とす。更に古い center（0.1.111 より前）は今まで通り 3 段目（古い field）。
- 古い画面 + 新しい center: 画面は新しい field を頼まないだけで、`createSession` は既定を先に使う。

## agents.json の書き手と保存（#10）

- **同時に書くのは 1 process だけ**。根拠: agents.json を書くのは `migrateAgentsV2`・`fillDefaultModels`・`createNamedAgentStore`（create・update・remove・setLogin・setDefault・prepareHome）だけで、呼ぶのは `daemon.ts` の 1 か所のみ。`daemon.ts` は、それらより前（`acquireStateLock(stateDir)`、state の排他）に state を取る。排他を取れない 2 つ目の Center は何にも触らず終わる（busy=73）。CLI（`cli.ts` の mcp・memory・status-line 等）・scripts・desktop・center-app・center-client・web・ui は agents.json を直接書かない（desktop の e2e は偽の center の mock で、実 file に触れない）。排他の外で書く所は見つからなかった。同じ process の中の書き手は `serial()` の列で直列。
- **排他の test**: `state-lock.test.ts`。別 process の busy・SIGKILL 後の再取得は Darwin（`O_EXLOCK`）だけで動く。Linux には、O_EXLOCK が効かない環境は排他を外して起動せず invalid(78) にする test を足した。Linux では Center の起動自体が排他未対応で断られる事に注意。
- **保存**: 一時 file（同じ dir）→ fsync → rename → dir の fsync。落ちた時は前の内容か新しい内容のどちらかが完全に在る（`agents-file-durability.test.ts` が open 後・書き途中・fsync の前後・rename の前後を差し替えで再現）。
- **symlink**: agents.json が symlink なら、辿った先の実体に書き、link は残す（一時 file は実体の dir に作るので、先が別の file system でも rename は同じ file system の中）。先が無い link は先の path に作る。先の dir が無い・輪は投げて何も変えない。
- **知らない key**: 読んだ時の知らない top-level の key は書き戻しで残す。移行（v1 → v2）も `defaultAgentId` と知らない key を引き継ぐ。

## 0.1.111 の決定（エージェントは全て同列）

状態: 設計（code は未変更）。起点: develop 53c5ea59（0.1.110）。**この章が本書の他の章より優先する**。食い違う記述は本章末の「取り消す記述」に列挙した。事実の出典は 0.1.110 の code（file:line は読んだ時点。実装で動く）。

### A.0 利用者の指示（原文）

- 「ログインボタンは常に押せる状態で、クレデンシャルを貼り直せるようにしつつ、クレデンシャル保存済みでログイン認証がそれ以上任意での操作を除き不要な事を表現として見せ、クレデンシャルが切れていたりでログインが必要な場合はそれもわかるように表現するべきでは？今のログインが出たり出なかったりは混乱する」
- 「メインのという括りが間違い。エージェントにメインやサブの扱いはなく全て同列。完全な初期状態でのファーストステップとして、bantouアプリを立ち上げて初めの操作はエージェント追加設定になりここで、claudeやcodexを指定し使うエージェントのログイン処理をbantouアプリが代行してクレデンシャルを作るのが正しい流れ」
- 「セッションを新規で作る場合の選べるエージェントは全体設定で追加したエージェントから選ぶ。セッション毎で個別にエージェント設定を追加するような仕様は想定してない」

### A.1 今の作り（0.1.110。変える所の根拠）

- `DEFAULT_AGENT_IDS = ["claude","codex"]` が暗黙の 2 行を作る（named-agents.ts:13, :410 `all()`）。`isDefault` が update・remove・ensureHome・launchFor・logoutForRemoval で特別扱い（:448, :472, :494, :523、agent-login.ts の `cachedAgentLogin`・`logoutForRemoval`）。agents.json の読み手は id が claude / codex の行を**捨てる**（:374, :383, :391）。version の値は見ない。
- 既定の行は launchFor が null を返し、起動は今のまま（env を渡さない = 端末の `~/.claude`・`~/.codex`）。名前つきの行は `agent-homes/<id>/` を `CLAUDE_CONFIG_DIR` / `CODEX_HOME` で渡す（:515-:525）。
- login の状態は `cachedAgentLogin`（agent-login.ts:468）が覚え（60 秒 `checkCacheMs`）を読むだけ。**一覧を開いても確かめない**。既定の行は常に UNKNOWN。確かめるのは `checkAgentLogin` mutation（:452）だけ。
- session の認証切れ: claude は `normalize.ts:260` が assistant の `error: "authentication_failed"` を notice（error, code `auth_required`）にする。agent の状態には戻していない。codex 側の同じ物は **未確認**（agents/codex に該当の変換は見当たらない）。
- session の記録に agentId が無い時は `agent ?? "claude"` を id とみなす（sessions.ts:540, :1024-:1029）。agentId の在る session の起動は `namedLaunch(agentId)`（:272）。
- 画面: NamedAgentsSection.vue（427 行。login の panel・「ログイン」の出し分け）、SessionAgentField.vue（`isDefault` で「（既定）」:78）、AddSessionDialog.vue（:64 で `isDefault && kind === DEFAULT_AGENT` を初めに選ぶ、:83 `!n.isDefault` で分岐）、composables/agentLogin.ts・namedAgents.ts。web の許可: center-client/src/graphql-guard.ts:31-:40 の `WEB_ALLOWED_MUTATIONS`。
- 暗黙に claude を選んでいる所: agents/registry.ts:14 `DEFAULT_AGENT`・:16 `agentOf`・:18 `isDefaultAgent`・:53。coordinator.ts:124 の `coordinator_session_create`（agent を渡さない）。unread-handoff.ts:91、sessions.ts:614（`config.remoteControl.claude ?? "claude"`）。temp/temp-sandbox.ts（一時チャットの claude）。**これらの洗い出しは別 worker I-0111 が行っている。実装 worker はその結果を先に読む**（A.11 は決めた方針）。

### A.1b 決めた事の要点

| 論点 | 決め | 理由 |
|---|---|---|
| 保存 | agents.json を version 2 にし、claude・codex も普通の行にする。行に `home`（terminal / own）と `method` を足す | 同列にするには特別扱いの元の「暗黙の行」を無くすのが最小 |
| 前の版への戻し | v1 の読み手は claude・codex の行を捨てる。だから v2 に書いても 0.1.110 は起動し、既定の行で動く（端末のログイン）。0.1.110 が file を書き直して version 1 に戻しても、次の新しい起動で移行が再実行され元に戻る（移行は冪等） | 読み手の code を確かめた（A.1） |
| 失敗の印 | 「会話で認証に失敗」の印を `agent-auth.json` に持ち、center の再起動を越える。ログインの成功か、その agent の session の turn の成功で消す | `auth status` は手元の判定だけなので、無効な token は起動後の確認で「済み」に戻ってしまう |
| codex の貼り付け | `sk-` で始まる物 = API key（`--with-api-key`）、JWT の形（`eyJ…`が 3 つの塊）= access token（`--with-access-token`）。どちらも stdin。形が合わなければ断る | 見分けが形だけで済み、利用者に選ばせない |
| 状態の通知 | 新しい subscription `namedAgentChanged`。古い center では 3 秒の poll | 「読み直さずに替わる」 |
| 移行しても session は無傷 | 移行は行を足すだけで session の記録は書き替えない | 前の版に戻しても動く |

### A.2 保存の形

agents.json（center の設定 dir。0600。一時 file → rename は今のまま `save()` :402）:

```json
{
  "version": 2,
  "agents": [
    { "id": "claude", "name": "claude", "kind": "claude", "createdAt": "2026-12-17T00:00:00.000Z",
      "home": "terminal", "method": null },
    { "id": "a-7k2q", "name": "work-claude", "kind": "claude", "path": "/opt/claude/bin/claude", "createdAt": "…",
      "home": "own", "method": "token" }
  ]
}
```

- `home`: `"terminal"` = 端末と同じログイン（`~/.claude`・`~/.codex`。env を渡さない。読むだけ）、`"own"` = `agent-homes/<id>/`（0700）。**行に `home` が無い（v1 から来た名前つきの行）は `"own"`**。
- `method`: `"browser"` | `"token"` | `null`（不明。移行した行・v1 の行）。**外す時と、ブラウザでログインした後の token 除去の判断にだけ使う**。値そのものは書かない。
- `defaults`（v1 の既定の path の上書き）は起動に効いていなかった（:380 のコメント）ので捨てる。
- id の形は今のまま（`AGENT_ID_RE`。`claude`・`codex` は移行した行の id としてだけ予約。新しい行は `a-<乱数>`）。
- **同列の結果**: `isDefault` は code から無くす。GraphQL の `isDefault` は古い画面の為に残し、**常に false**（A.5）。`DEFAULT_AGENT_IDS`・`DEFAULT_PATH_REFUSAL`・「既定の agent は外せない」・`defaults` を消す。名前の一意・40 文字・50 件の上限（`MAX_NAMED_AGENTS`）は全行に同じに効く。どの行も path の編集・名前の変更・外すが出来る。使う session が在る時に外せない理由は今と同じ（:478-479）。
- agent-homes/<id>/ の中に空の印 file `.bantou-own-login`（0600）を置く。**行が失われた時の復元**に使う（A.3）。
- 失敗の印: `<center の設定 dir>/agent-auth.json`（0600）。`{ "version": 1, "failed": { "<agentId>": { "at": "ISO", "reason": "authentication_failed" } } }`。reason は固定の語だけ（会話の本文・error の文を書かない）。

### A.3 移行（center の起動の 1 回目）

場所: `createNamedAgentStore` の生成の直後に `migrateAgentsV2()`（新しい file `agents-migrate.ts` に分けてよい）。center の起動は 1 つの process で直列。

1. agents.json が version 2 → 何もしない。
2. 「前からの環境」= sessions.json か agent-sessions.json か v1 の agents.json（version 1 か version 無し）のどれかが在る。無ければ（全く新しい環境）→ **agents.json を作らない**（一覧は 0 件。A.4）。
3. 前からの環境なら:
   a. 元の agents.json が在れば `agents.json.v1.bak`（0600。無ければだけ。上書きしない）へ copy。**中に秘密は無い**（path と名前だけ。token は置き場の settings.json に在る）。
   b. 行を組む: 元の行は全部そのまま（`home` を足さない = own）。そこへ
      - `claude` の行（無ければ）: `{ id:"claude", name:"claude", kind:"claude", home:"terminal", method:null }`。名前「claude」が元の行で使われていたら、既に使っている行を壊さず `name` を `claude (端末)` にする（id は `claude` のまま）。
      - `codex` の行: **codex の実行 file が在る（`checkExecutableQuick` が ok）か、codex を使う session の記録が在る時だけ**足す。
      - ただし、`agent-homes/claude/.bantou-own-login` が在る（前に切り替えた後で 0.1.110 が行を捨てた）なら `home:"own"`。codex も同じ。
   c. 一時 file → rename で書く（version 2）。途中で落ちても、v1 のまま残るか v2 になるかのどちらか。v1 のままなら次の起動で同じ手順をやり直す（冪等: 同じ id の行が在れば足さない）。
4. session の記録は**書き替えない**。agentId の無い記録は `agent ?? "claude"` を id として `claude` / `codex` の行を引く（sessions.ts:1024 の考えをそのまま行の引きに使う）。記録の `agent: "codex"` で `codex` の行が無い時（実行 file が無いが記録が在る）は 3-b の条件で足してあるので在る。
5. 利用者の mac の v1（名前つきの claude 1 つ。置き場の settings.json の env に CLAUDE_CODE_OAUTH_TOKEN）: その行はそのまま own・method null。**起動も login の確認も今と同じ**。`claude` の行が terminal で新しく足される（既定の claude を使っていた session は無傷）。
6. 戻す時（0.1.110 の center）: v2 の file を v1 の読み手が読む → `claude`・`codex` の行は捨てられ、他の行は残る → 既定の agent は端末のログインで動く（own に切り替えた行の session も端末のログインで動く。会話は A.7 で写してあるので続く）。0.1.110 が agents.json を書く（agent を足した時等）と version 1 の file に戻り、次の新しい center の起動で 3 が再実行される（印 file で own を復元）。**実装 test で確かめる項目に入れる**（B.3 の T-M）。

### A.4 初回（完全な初期状態）

- 全く新しい環境: 一覧は 0 件（`namedAgents` が `[]`）。
- 画面（desktop・web・スマホ）が `namedAgents` を最初に読んで 0 件だった時、**全体設定の「エージェントの追加」と同じ部品（`AddAgentWizard`。NamedAgentsSection から切り出す）を modal で自動で開く**。1 つの画面の開きにつき 1 回だけ（閉じたら再び自動では開かない）。
- 段: ① 種類（claude / codex。実行 file が見つからない種類には「実行 file が見つからない」と入れ方（claude: 公式の install 手順、codex: `npm i -g @openai/codex` 等）と path の指定欄を出す。path の検査は `checkAgentExecutable`）。② 名前（種類の名前を初めから入れる。重複は赤字）。③ ログイン（A.8: 「ブラウザでログイン」「クレデンシャルを貼る」）。④ 「ログイン済み」→「閉じる」。
- 途中で閉じた時: 行は ② の「保存」で作られている（ログインが済んでいなくても行は残る = 状態は「ログインが必要」）。① ② で閉じたら行は作られない。
- 閉じた時（行が 0 件のまま）: 本体（session 一覧の場所）に空の状態の案内「エージェントを追加する」（button で同じ wizard を開く）。AddSessionDialog の「追加」は押せず、理由「先にエージェントを追加する」を横に出す。
- 追加・ログイン・貼り直し・削除は全体設定（NamedAgentsSection）と wizard だけ。**SessionAgentField・AddSessionDialog には足す操作・ログインの操作を置かない**（無ければ作らない）。

### A.5 GraphQL の契約（全文。center と画面の両方が先に要る）

**schema-types.ts（足す・直す）**:

```graphql
enum AgentLoginStatus {
  """ ログイン済み。それ以上の操作は不要。 """
  SIGNED_IN
  """ ログインが必要（切れた・済んでいない・会話で認証に失敗）。理由は loginReason。 """
  NEEDS_LOGIN
  """ center が今確かめている。結果は namedAgentChanged で来る。 """
  CHECKING
  """ 確かめられない（実行 file が無い・時間切れ等）。理由は loginReason。 """
  UNAVAILABLE
  """ ログインの試みが動いている。 """
  IN_PROGRESS
}
enum AgentLoginHome { TERMINAL OWN }
enum AgentLoginMethod { BROWSER TOKEN }

type NamedAgent {
  # 既存の field は全部残す。isDefault は古い画面の為に残し、常に false
  id: String!  name: String!  kind: String!  isDefault: Boolean!
  path: String  version: String  versionReason: String  warning: String
  login: AgentLoginState!          # 古い画面の為。loginStatus から導く（下の対応表）
  sessions: [String!]!  sessionCount: Int!
  # 足す
  loginStatus: AgentLoginStatus!
  loginReason: String               # NEEDS_LOGIN・UNAVAILABLE の理由の文。秘密を含まない
  loginExpiresAt: Float             # epoch ms。claude の loginExpiresAt があれば。無ければ null
  loginHome: AgentLoginHome!
  loginMethod: AgentLoginMethod     # 不明は null
  checkedAt: Float                  # epoch ms。最後に確かめた時刻。確認中・まだ無いは null
}
```

`login`（古い値）への対応: SIGNED_IN→OK、NEEDS_LOGIN→NONE、IN_PROGRESS→IN_PROGRESS、CHECKING・UNAVAILABLE→UNKNOWN。

**Query**: `namedAgents(refreshVersions: Boolean): [NamedAgent!]!`（引数は同じ）。**返す前に、覚えが 60 秒より古い／無い行の確認を裏で始める（待たない）。覚えが一度も無い行だけ `CHECKING` で返し、前の結果が在る行は、裏で確かめている間も前の結果を返す**（60 秒ごとに「確認中」が光って消えるのを避ける。`CHECKING` は結果がまだ無い行と、利用者が「確認し直す」を押した行だけ）。結果が変わった時だけ `namedAgentChanged` が流れる（同じ中身は流さない）。

**Mutation（足す・変える）**:

```graphql
type AgentCredentialResult { ok: Boolean!  reason: String  agent: NamedAgent }
extend type Mutation {
  """ クレデンシャルの貼り付け。値は戻さず・log に出さない。成功した時だけ保存される。 """
  submitAgentCredential(agentId: String!, credential: String!): AgentCredentialResult!
}
# 変える（引数は同じ）
#   startAgentLogin(agentId)    : 行が home=TERMINAL でも出来る（A.7）。「既定の agent」の断りを無くす
#   checkAgentLogin(agentId)    : 今すぐ確かめ直す（覚えを使わない）。戻りは今の NamedAgent
#   updateNamedAgent / deleteNamedAgent : 全行に同じ（既定の断りを無くす）
#   createSession(…, agent, agentId) : agentId が在ればそれだけで決める（agent は無視）。無ければ A.11
```

**Subscription**:

```graphql
extend type Subscription {
  """ 1 つの agent の状態が変わった時（確認の結果・ログインの進み・失敗の印・追加・変更）。削除は removed=true。 """
  namedAgentChanged: NamedAgentChange!
}
type NamedAgentChange { id: String!  removed: Boolean!  agent: NamedAgent }
```

古い center（この subscription が無い）: 画面は購読の失敗を見て、`CHECKING` の行が在る間だけ 3 秒ごとに `namedAgents` を読む。

**web の許可（center-client/src/graphql-guard.ts）**: `WEB_ALLOWED_MUTATIONS` に `"submitAgentCredential"` を足す（desktop と同じ操作。理由: web でも貼り直せる）。Subscription と Query は通る。**値を守る**: guard・access log・error の記録が `variables` を記録していない事を test で確かめる（B.3 の T-S）。`credential` の変数は log・error・GraphQL の extensions に出さない。

**center の中の型（agent-login.ts）**:

```ts
type AgentCheck = { loggedIn: boolean; expiresAt: number | null; at: number }   // claude: auth status --json の loggedIn・loginExpiresAt
interface AgentAuthState {                                                     // 新しい部品 agent-auth.ts（status の導出と通知）
  statusOf(agentId: string): { status: "SIGNED_IN"|"NEEDS_LOGIN"|"CHECKING"|"UNAVAILABLE"|"IN_PROGRESS"; reason: string | null; expiresAt: number | null; checkedAt: number | null };
  checkAll(why: "list"|"startup"|"login"): void;           // 全行の確認を裏で始める（待たない）
  markAuthFailed(agentId: string): void;                   // 会話の認証失敗。agent-auth.json に書く
  clearAuthFailed(agentId: string, why: "login"|"turn-ok"): void;
  onChange(fn: (id: string) => void): () => void;          // namedAgentChanged の元
}
```

### A.6 一覧の状態と釦（画面の文）

状態は必ず次のどれか。「未確認」は出さない。

| loginStatus | 表示の文 | 理由の文（loginReason の元） | 釦（常に押せる） |
|---|---|---|---|
| SIGNED_IN | 「ログイン済み（操作は不要）」。loginExpiresAt が在れば「〇月〇日まで」を小さく | – | 控えめな「ログインし直す」 |
| NEEDS_LOGIN | 「ログインが必要」 | 「期限が切れた（〇月〇日）」「ログインしていない」「会話で認証に失敗した」 | 目立つ「ログイン」 |
| CHECKING | 「確認中」（回る印） | – | 控えめな「ログインし直す」 |
| UNAVAILABLE | 「確認できない」＋理由 | 「実行 file が見つからない」「確認が時間切れ」「実行 file が壊れている」 | 控えめな「ログインし直す」 |
| IN_PROGRESS | 「ログイン中」 | – | 「続きを開く」 |

- 釦は `home` にも `method` にも依らず、どの行・どの状態でも出る。押すと A.8 のログイン panel（ブラウザ / 貼り付けの 2 つ）が開く。「ログイン済み」に「操作は不要」と書くのは、貼り直しが任意の操作である事を示す為。
- 行の他の操作（編集・外す・確認し直す）は全行同じ。スマホは card の「…」。
- 「確認し直す」は `checkAgentLogin`。確認中は押せるが連打しても 1 回だけ走る（今の `checking` map :453 のまま）。

### A.7 自動の確かめと、状態の移り方

**確認の契機**（全行が対象。`isDefault` の除外を無くす）: ① `namedAgents` の読み（覚えが 60 秒より古い行だけ。裏で）② center の起動の後（`checkAll("startup")`。起動を待たせない・同時 3 行まで）③ ログインの試みの終わり（成功・失敗・時間切れ・取り消し。成功なら印を消して確かめ直す）④ `checkAgentLogin`（「確認し直す」。この時だけ CHECKING を見せる）。**結果が前と違う時だけ `namedAgentChanged` で配る**。確かめは 1 行につき同時に 1 本、一覧の読みでは 60 秒に 1 回まで。terminal の行も確かめる（置き場の env を渡さない）。

**確認の中身**:
- claude: `auth status --json`（env は loginEnv。:4.1）。`loggedIn:false` → NEEDS_LOGIN（「ログインしていない」）。`loggedIn:true` で `loginExpiresAt`（ISO か null。2.1.347 の実測）が過去 → NEEDS_LOGIN（「期限が切れた」）。それ以外 → SIGNED_IN。json が読めない・5 秒の時間切れ・実行 file が無い → UNAVAILABLE（理由つき）。
- codex: `codex login status` の終了 code（0 = SIGNED_IN、1 = NEEDS_LOGIN）。期限は無い（null）。他は UNAVAILABLE。
- `home: "terminal"` の行は env を渡さず確かめる（端末のログインを読むだけ）。**確認済み（macOS・claude 2.1.347）**: `CLAUDE_CONFIG_DIR` を渡さない `auth status --json` は端末のログインを読む（loggedIn true、authMethod claude.ai、loginExpiresAt は ISO の時刻）。読めない環境では UNAVAILABLE（「端末のログインを読めない。ログインし直す」）にして釦を出す。

**状態の導出の優先順**: IN_PROGRESS（動いている試み）> 失敗の印（NEEDS_LOGIN「会話で認証に失敗した」）> 確認中（覚えが一度も無い・「確認し直す」の間だけ。古い覚えは前の結果のまま）→ CHECKING > 確認の結果。

**印を付ける event の条件（実装）**: center の起動より後に起きた event だけ（会話の記録の読み直しでは付けない）。同じ session の `divider`（起こし直し・切り替え）より前の失敗は付けない。一時チャットは親の session の行に付く。印は、その行の session の「後の turn が成功で終わった」時に消える（失敗した turn の終わりでは消えない）。

**失敗の印（会話の認証失敗）**:
- 立てる: claude は session の notice `auth_required`（normalize.ts:260）が出た時、**その session の agentId の行に** `markAuthFailed`。codex は `conversation/codex-normalize.ts:205` が codexErrorInfo の unauthorized を notice `auth_required` に変えている（**確認済み**）。**失敗の印は claude・codex の両方に付ける**（その session の agentId の行に `markAuthFailed`）。
- 保つ: `agent-auth.json` に書き、center の起こし直しを越えて保つ。**確認が SIGNED_IN でも印が在れば NEEDS_LOGIN**（`auth status` は server で無効になった token を見つけられない）。
- 消す: ① そのログイン（ブラウザ・貼り付け）の成功 ② その行を使う session の**後の turn が認証の失敗なく終わった**（turn の完了の event が印の `at` より後）③ 行の削除。確認の結果では消さない。
- 持ち方の理由: 起動のたびに印が消えると、無効な token が「ログイン済み」に戻り、次の turn でまた失敗する。

**ログインの試みの終わり**: SUCCEEDED → 印を消す・`checkAll("login")`（その行）・`namedAgentChanged`。FAILED・CANCELLED・TIMEOUT → 状態は元（確認の結果と印）に戻る。

**切り替え（terminal → own）**: A.9。**動いている session は次の起動から新しいログインを使う**。画面の文: 「動いている N 個の session は、起こし直すまで今のログインのまま。起こし直すと新しいログインに替わる」＋「今すぐ起こし直す」の釦（押した時だけ。今のログインの後の扱い（9.1。自動では起こし直さない）に合わせる）。

### A.8 ログイン panel とクレデンシャルの貼り付け

panel（行の下か wizard の ③）に 2 つの選択:

1. **ブラウザでログイン**: 今の流れ（4.2・4.3。URL を開く → claude は code を貼る、codex は画面の code）。**4.9 の「bantou は token を受け取らない」は取り消す**（貼り付けは token を受け取る。下）。ブラウザの道の URL・code の扱いは今のまま。
2. **クレデンシャルを貼る**: 欄は `type=password`（autocomplete off。表示の切り替えは置かない）。送った後（成功・失敗とも）欄を空にし、値を画面の state にも残さない。説明文: claude「`claude setup-token` で作った長期の token（`sk-ant-oat` で始まる）」、codex「API key（`sk-`）か access token」。

**claude の貼り付け（`submitAgentCredential`）**:
1. 形の検査: `^sk-ant-oat[A-Za-z0-9_-]{20,}$`（長さは上限 512）。合わなければ「token の形が違う」（値は文に入れない）。
2. **保存の前に 1 回だけ短い問い合わせで確かめる**: 使い捨ての置き場 `agent-homes/.verify-<乱数>/`（0700。作業 dir の外には出さず、終わったら必ず消す）に `CLAUDE_CONFIG_DIR` を向け、env の `CLAUDE_CODE_OAUTH_TOKEN` に値を置き（**引数には出さない**）、`claude -p ok --model haiku --output-format json` に道具なし・記録なしの flag を付けて走らせる（30 秒で時間切れ）。flag は **確認済み（2.1.347）**: `claude -p … --no-session-persistence --output-format json --model haiku` が動く（成功は is_error false・subtype success・終了 code 0）。flag が無い版では「確かめられない版」として保存の前の確認だけ断る（保存はしない）。成功（終了 code 0 で result が成功）なら次へ。失敗なら**保存せず**理由（「token が無効」「ネットワークに届かない」「時間切れ」。出力の最後の行は token に当たる文字列を伏せて）を返し、前のログインはそのまま。
3. 置き場: 行が `own` ならその置き場、`terminal` なら A.9 の手順で `agent-homes/<id>/` を作る（まだ行は切り替えない）。
4. `agent-homes/<id>/settings.json`（0600。無ければ A.9 の写し）を読み、`env.CLAUDE_CODE_OAUTH_TOKEN` に値を置いて一時 file → rename で書く。**この形は Bash・hook・MCP の子 process に値が渡らない事を実測済み**（利用者の mac の v1 の行も同じ形）。
5. その置き場で `auth status --json` を流し、`loggedIn:true` を確かめる（**確認済み**: 置き場の settings.json の env の `CLAUDE_CODE_OAUTH_TOKEN` は `auth status` に効く（loggedIn true、authMethod oauth_token、loginExpiresAt null）。それでも効かない版では書いた token を戻して失敗にする）。
6. 成功 → 行を `home:"own"`・`method:"token"` にし（terminal からの切り替えはここ。A.9）、印を消し、`namedAgentChanged`。戻り値は `{ ok:true, agent }`（値を含まない）。

**codex の貼り付け**:
- 形で見分ける: `^sk-[A-Za-z0-9_-]{20,}$` → API key（`codex login --with-api-key`）、`^eyJ[\w-]+\.[\w-]+\.[\w-]+$` → access token（`codex login --with-access-token`）。どちらでもなければ「形が合わない」。理由: codex 0.174.0 は両方を stdin で受け、形が重ならない。
- 値は子 process の **stdin** に書く（引数・env に出さない）。env は loginEnv + `CODEX_HOME` = 置き場。終了 code 0 かつ `login status` が 0 で成功。API key の時は画面に「API の課金になる（契約のログインとは別）」と出す。
- 保存は codex 自身が置き場の auth.json に行う（bantou は値を書かない）。

**ブラウザでログインした後（貼り付けが残る時の扱い）**: claude で置き場の settings.json に `env.CLAUDE_CODE_OAUTH_TOKEN` が在る（env の token が優先され新しいログインが効かない）→ **試みの成功の確認（`auth status`）の前に token を外す**。手順: 元の settings.json の内容を memory に持ち（file には残さない）、token の key だけを消して書く → `auth status` が `loggedIn:true` ならそのまま。失敗したら**元の内容に書き戻して**試みを FAILED（「ブラウザのログインが効かなかった。前の token はそのまま」）にする。`method` を `browser` にする。
**逆（貼り付けた時に前のブラウザのログインが残る）**: 残す（credential の file・keychain の項目は触らない）。token が優先されるので効くのは token。画面に「ブラウザのログインも残っている。もう一度ブラウザでログインすると token を外して戻る」と出す。
**貼り付けの行を外す時**: `claude auth logout` を**流さない**（token が無効になり得る）。置き場の dir だけ消す。流すかは `method` だけでなく、**置き場の settings.json に `CLAUDE_CODE_OAUTH_TOKEN` が在るか**も見る（`method` の無い行が貼り付けの形の事が在る）。在れば流さない。`method:"browser"` で token が無い own の行は今のとおり logout を流してから消す。**`home:"terminal"` の行は logout を流さず、何も消さない**（端末側の file・keychain に触らない。外すのは行だけ）。

**値の守り**: GraphQL の返事・`namedAgentChanged`・events・log・error の文・記録（agents.json・agent-auth.json）・process の引数に値を出さない。error の例外から値を落とす（catch で文を作り直す）。guard と access log が `variables` を残さない事（B.3 T-S）。center の memory にも、処理の後は参照を残さない。

### A.9 引き継いだ行のログインの置き場（terminal → own）

- 初め（`home:"terminal"`）は env を渡さず端末のログインを**読むだけで使う**。
- 「ログイン」「ログインし直す」「貼り付け」を押すと、**`agent-homes/<id>/` に作る**（`ensureHome`。0700。`.bantou-own-login` を置く）。ブラウザなら試みはその置き場に env を向けて走らせ、**成功した時だけ**行を `home:"own"` に切り替える（agents.json を一時 file → rename）。失敗・取り消し・時間切れ → 置き場を消し、行は terminal のまま（この試みで作った置き場だけ。印 file が試みの前から在った置き場は消さない）。**端末側の `~/.claude`・`~/.codex`・keychain は書き換えない**。
- **claude の settings.json の写し**（置き場を作る時に 1 回。同期はしない）: 端末の settings.json を読み、次の key を**除いて**置き場の settings.json（0600）へ写す。除く key: `apiKeyHelper`・`forceLoginMethod`・`forceLoginOrgUUID`・`awsAuthRefresh`・`awsCredentialExport`・`gcpAuthRefresh`・`env` の中の `ANTHROPIC_*`・`CLAUDE_CODE_OAUTH*`・`CLAUDE_CODE_USE_*`・`AWS_*`・`GOOGLE_*`・`VERTEX_*`（`env` の他の key は残す）。会話（`projects/`・`todos/`・`commands/` 等）は 4.4 の共通物の symlink が張られるので続く見込み（**確認済み（2.1.347）**: 専用の置き場へ切り替えても、claude の会話は symlink 越しに続く。既定 → 別 → 既定で同じ会話の id、内容も覚えていた）。
- **新しく足す claude の行も同じ写しにするか（決め: する）**。利点: 同列で、どの行でも hook・許可・env が同じに効き、移行した行と新しい行で挙動が割れない。欠点: 端末の設定との同期は無く（作った時の写し）、認証以外の key を除き漏らすと認証が混ざる（除く key の一覧の保守）。
- **codex の切り替え**: 会話は `sessions/` の jsonl に加え `state_*.sqlite`・`thread_history_*.sqlite`・`session_index.jsonl` にも在るので、置き場が空だと resume できない（**未確認。実機で確かめる**）。決め: 切り替えの成功の**後・行を切り替える前**に、端末の `~/.codex` から `sessions/`・`session_index.jsonl`・`state_*.sqlite*`・`thread_history_*.sqlite*`・`config.toml`（`auth.json` と keychain の物は写さない）を置き場へ**写す**（move しない。sqlite は `-wal`・`-shm` も同じ時点で。動いている codex の session が在る間は写さず、先に止めるよう画面で伝える）。写しが失敗したら切り替えず、理由を出す。**押す前に画面で言う文**: 「codex の過去の会話の写しを作って引き継ぐ（確認できていない。続かない時は新しい会話から始まる）。動いている codex の session を先に止める」。会話が続かなかった時の画面は、session の起こし直しで既に在る「新しい会話」の確認（`acknowledgeNewConversation`、setSessionAgent の流れ）に乗せる。
- 外す時: terminal の行は何も流さない・消さない（A.8）。own に切り替えた行は置き場を消す（端末側は無傷）。

### A.10 状態遷移の概要

```
(行無し) -create-> NEEDS_LOGIN ─login/paste 成功→ SIGNED_IN
SIGNED_IN ─期限過ぎ→ NEEDS_LOGIN       ─会話の認証失敗→ NEEDS_LOGIN(印)
NEEDS_LOGIN(印) ─ログイン成功 | 後の turn 成功→ SIGNED_IN（確認の結果による）
どの状態 ─試みを始める→ IN_PROGRESS ─成功→ CHECKING → SIGNED_IN ／ 失敗→ 元の状態
確認の契機（一覧・起動・ログイン後）→ CHECKING → (SIGNED_IN | NEEDS_LOGIN | UNAVAILABLE)
```

### A.11 暗黙に claude を選んでいる所（0 件で落とさない）

方針: **暗黙の既定を持たない**。行が 0 件の時は、session を起こす・作る道は「エージェントが無い。先に全体設定でエージェントを追加する」と理由つきで断る（例外・crash にしない）。使う行の選び方は次のとおり。結果は別 worker I-0111 の洗い出しで直す。

| 所 | 使う行 |
|---|---|
| 統括の `coordinator_session_create`（coordinator.ts:124） | **道具の引数 `agent`（全体設定で付けた名前。名前か id で行を引く）の行**。省略した時は、行が 1 件ならその行。0 件は「エージェントが無い。先に全体設定でエージェントを追加する」、複数で決まらない時は「どのエージェントで作るか決まらない」と在る名前の一覧つきで断る。知らない名前も一覧つきで断る。黙って claude を選ばない（`pickAgentRow` の `coordinator`） |
| createSession（`agentId` 無し・古い画面） | `agent`（種類）に合う**id が種類と同じ行**（`claude`・`codex`）。無ければ、その種類の行が 1 件ならその行、複数・0 なら断る（古い画面で選び直せ、の文） |
| 一時チャット（temp）・stand-in（unread-handoff.ts:91） | 親の session の agentId の行。親の行が無ければ使えない（一時チャットは開けない理由つき） |
| 実行 file の解決（sessions.ts:614・`config.remoteControl.claude`）・context の使用量・リセッション | その session の行の `path`・種類。行の `path` 無しの時の探し方は今のまま（config → login shell → 既定の場所 → PATH） |
| remote の worker の起動 | **変えない** |

### A.12 互換

- **古い画面 + 新しい center**: `NamedAgent` の旧 field は全部在る（`isDefault` は false、`login` は A.5 の対応表）。`login` が UNKNOWN の行（CHECKING・UNAVAILABLE）は古い画面で「未確認」と出る（古い画面の表現。許容）。`createSession(agent:"claude")`（agentId 無し）は A.11 で行を引く。行が 0 件だと古い画面は session を作れない（理由の文が返る）。
- **新しい画面 + 古い center**: 新しい画面の query は新 field（`loginStatus` 等）を含む。古い center は検証で断るので、画面は**旧 field だけの query に切り替える**（`isSchemaRejection` :ui/api/center.ts の既存の判定。接続ごとに 1 回）。旧 field だけの時: `login` から OK→SIGNED_IN・NONE→NEEDS_LOGIN・UNKNOWN→UNAVAILABLE（理由「確認できない」）・IN_PROGRESS。`isDefault` の行（claude・codex）も同じ表示・同じ操作にする（外す・path の編集は center が断ればその文を出す）。行が 0 件になる事は古い center では無い。`submitAgentCredential` と `namedAgentChanged` が無い時は、貼り付けの選択を隠し、3 秒の poll にする。
- web は「開いたままの古い画面」が普通に起きる。上の 2 つを両方満たす事を B.3 の T-C で確かめる。

### A.13 実装の分け方（2 体が並行で触れる単位。それぞれ 14 分で 1 つ終わる大きさ）

**契約（先に決まっている物。この章に全文）**: A.5 の GraphQL（schema・型・guard・subscription）、A.2 の agents.json・agent-auth.json の形、A.6 の状態の語。**最初の段 P0 で契約の型だけを入れる**（center と画面が同じ file を触らない為）。

| 段 | 単位 | 中身 | 触る file |
|---|---|---|---|
| P0（契約。先に 1 体で） | center + ui の型 | schema-types / schema-query / schema-mutation / schema-subscription、ui/api/center.ts の型と query（旧 field だけの fallback も）、graphql-guard の許可、resolver の空の実装（`UNAVAILABLE`・「未実装」を返す） | center/src/graphql/*、ui/api/center.ts、center-client/src/graphql-guard.ts |
| C1 | center | 保存の形（A.2）・同列化（`isDefault` 等を消す）・移行（A.3）。launchFor・ensureHome・list・get・remove を行だけで動かす | named-agents.ts、新しい agents-migrate.ts、sessions.ts の agentId の引き |
| C2 | center | 状態の導出と自動の確認・失敗の印・`namedAgentChanged`（A.7） | agent-login.ts、新しい agent-auth.ts、conversation の notice → markAuthFailed、resolvers/subscription.ts |
| C3 | center | terminal → own の切り替え・settings.json の写し・codex の写し（A.9）、ブラウザ後の token 除去（A.8） | agent-login.ts、新しい agent-home-switch.ts |
| C4 | center | `submitAgentCredential`（claude の検証つき保存・codex の stdin）・値の守り | 新しい agent-credential.ts、resolvers/mutation.ts |
| C5 | center | 暗黙の claude（A.11）。I-0111 の結果から | coordinator.ts、sessions.ts、temp、unread-handoff.ts |
| U1 | 画面 | 同列の表示・状態と釦（A.6）・`AddAgentWizard` の切り出し・初回の自動 open・空の案内・AddSessionDialog（1 件で自動、2 件以上は選ぶまで作れない）・SessionAgentField から足す操作と「（既定）」を消す | ui/components/*、ui/composables/* |
| U2 | 画面 | 貼り付けの panel（password 欄・送信後に消す・文言）・ブラウザ後の文・切り替えの文（A.9）・subscription と poll の fallback・旧 center の fallback | ui/components/*、ui/api/center.ts |

依存: P0 → (C1) → (C2, C3, C4, C5)。画面は P0 の後すぐ U1・U2 を C 系と並行に進められる（模擬の center で）。C1・U1 が最初の 1 組。

### A.14 test の一覧

**center（packages/center/test）**
- T-M 移行: v1 + sessions.json → claude の行（terminal）が足される／codex は実行 file か session が在る時だけ／名前つきの行（own）は不変／agents.json.v1.bak が出来る／2 回目は何もしない／途中で落ちても（rename 前に kill した模擬）v1 のまま次の起動で完了／**0.1.110 の読み手（v1 の読み関数を test に写す）が v2 を読み、claude・codex を捨て他の行を残す**／0.1.110 が書いて version 1 に戻った file から再移行して own を復元／全く新しい環境で agents.json を作らない。
- T-H 同列: `isDefault` が全行 false／claude・codex の行も update（名前・path）・remove が出来る／使う session が在る行は外せない／agentId 無しの session の記録が `claude` の行で起きる／行が 0 件で session を作る・起こすと理由つきで断る（crash しない）。
- T-L 状態: 一覧の読みで CHECKING が返り、確認の後 `namedAgentChanged` が来る／loginExpiresAt が過去 → NEEDS_LOGIN／起動の後に全行が確認される／確認の連打が 1 回だけ走る／UNAVAILABLE の理由／codex の `login status`。
- T-F 失敗の印: notice `auth_required` で NEEDS_LOGIN／確認が SIGNED_IN でも保つ／再起動を越える（agent-auth.json）／ログインの成功・後の turn の成功で消える／agent-auth.json に本文が入らない。
- T-S 切り替え: terminal の行でログイン → 成功の時だけ own／失敗・取り消しで置き場が消え terminal のまま／端末側の file が不変（hash）／settings.json の写しで除く key が落ちる／codex の写しと失敗時の不切り替え／terminal の行を外す時に logout も消去も流れない。
- T-C 貼り付け: 形の検査／検証に失敗したら保存されず前の状態のまま／成功で settings.json（0600）の env に入り argv・env 以外に出ない（偽の実行 file が受けた argv・stdin を記録して確認）／codex の API key と access token の見分けと stdin／ブラウザ後の token 除去と、失敗時の書き戻し／貼り付けの行を外す時に logout が流れない／**返事・events・log・error の全てに値が含まれない**（値を grep）。
- T-U 暗黙の claude: coordinator_session_create が呼んだ session の agentId で作る／0 件・複数件の断り／旧画面の createSession(agent:"claude")。
- T-X 互換: 旧 field の対応表（login）。

**center-client（packages/center-client/test）**: T-S guard が `submitAgentCredential` を通す／**変数（credential）が access log・error の記録に出ない**／subscription が通る。

**ui（packages/ui/test）**: 状態の語と釦の出し分け（5 状態 × 釦。「未確認」が出ない）／同列（`isDefault` を見ない）／AddSessionDialog（0 件で押せない＋理由、1 件で自動、2 件で未選択のまま作れない）／SessionAgentField に足す操作が無い／wizard の段と文／password 欄・送信後に空／旧 center の fallback（旧 field だけの query）／3 秒 poll。

**e2e（packages/desktop/e2e・packages/web/e2e の shared）**: 0 件で wizard が自動で開く → 種類 → 名前 → ログイン → 済み → session を作れる／閉じると案内が出て追加が押せない／貼り付け（偽の center）／開いたままの古い画面。既存の named-agents*.spec を同列に直す。**本物の claude・codex の turn は使わない**（偽の実行 file）。

### A.15 未確認・判断の要る事

- 確認済み（master-cap。2026-12-17）: ① macOS の claude 2.1.347 で、`CLAUDE_CONFIG_DIR` を渡さない `auth status --json` は端末のログインを読む ② `claude -p … --no-session-persistence --output-format json --model haiku` は 2.1.347 で動く ③ 置き場の settings.json の env の `CLAUDE_CODE_OAUTH_TOKEN` は `auth status` に効く ⑤ 専用の置き場へ切り替えても claude の会話は symlink 越しに続く ⑦ codex の認証失敗は `conversation/codex-normalize.ts:205` が notice `auth_required` にする（印は両方に付ける）。外す時の logout は `method` と置き場の token の有無の両方で決める（A.8）。
- 未確認のまま: ④ 貼り付けの行で `claude auth logout` が token を無効にするか（流さない決めで足りる）⑥ codex の会話の写しで resume できるか・sqlite の写しの整合 ⑧ codex の `login --with-api-key` の API key が契約の課金とどう違うか（画面の文）。
- 利用者の判断が要りうる事（承認済みの形から導いて既定を決めた）: 新しい claude の行にも settings.json を写す（A.9。決め: する）／`claude (端末)` の名前の改名（A.3）。

### A.15b C3 の実装メモ（引き継いだ行の切り替え）

- 置き場の印: 試みの間だけ `.bantou-switching`（center が落ちて残った置き場の片付けの目印。次の起動・次の試みで消す）。成功で `.bantou-own-login` に替える。前から在った置き場には `.bantou-switching` を付けず、失敗しても消さない。
- 新しい claude の行の settings.json の写しは、置き場を**初めて作る時**（ensureHome・launchFor）に 1 回。在る settings.json は上書きしない。
- フォルダの信頼: center の記録（conversation-trust.json）は **行の id と dir** が key なので、置き場が替わっても同じ行なら再び問われない。claude 自身の記録は `<CLAUDE_CONFIG_DIR>/.claude.json` の `projects[dir].hasTrustDialogAccepted`（terminal の行は `~/.claude.json`）で、置き場には写さない。**claude 自身の記録だけで信頼されていたフォルダ（center で問われた事が無い）は、own に替わった後の最初の起動で一度問われる**。

### A.15c C4 の実装メモ（クレデンシャルの貼り付け）

- 実体: `packages/center/src/agent-credential.ts`。枠は agent-login.ts の `beginPaste`（1 行に 1 つ・ブラウザの試みと排他・開始の上限と同時の数に乗る。枠の間は `hasActiveAttempt` が true = IN_PROGRESS）。形の検査は枠に入る前（形が違う物は上限を使わない）。
- claude の問い合わせの結果の分け方（`classifyClaudeResult`）: json の `api_error_status` が 401 → 無効、429 → 上限（認証は通った。**保存する**）。状態が無い時は result・stderr の文で、上限の文 → 認証の文 → つながらない文の順に見る。どれでもない → 「確かめられなかった」（保存しない。理由は値と長い列を伏せた 80 文字まで）。実機の文は版で変わりうるので、実機で確かめる（上限・失効の token）。
- 使い捨ての置き場は `agent-homes/.verify-<乱数>/{config,home,work}`（CLAUDE_CONFIG_DIR・HOME・cwd を全部この中の空の dir に）。center の起動で残りを消す。
- codex は使い捨ての CODEX_HOME で先に `login --with-…` と `login status` を通してから本番の置き場へ行く。本番の前の auth.json は memory に持ち、失敗したら書き戻す（file に残さない。center が本番の run の最中に落ちると書き戻せない = 残る危険）。
- 値の守り: server.ts の maskError が、変数の型の誤りの文（graphql-js は値そのものを入れる）を値なしの文に作り直す。

### A.16 取り消す記述（この章が優先）

- 1 章の「既定の agent は最初から在る 2 つ・消せない」→ **取り消し**。claude・codex は移行で出来る普通の行（A.2）。
- 2.1 の「既定の agent は『外す』を出さず」・「（既定）」の表示・2.2 の「既定の選択 = claude（既定）」→ 取り消し。選択は A.4・A.11（1 件で自動、2 件以上は選ぶまで作れない）。
- 3 章の「既定の 2 つは file に書かない・`defaults`」→ 取り消し（A.2）。
- 2.2 の「未ログインの agent は選べる」は残すが、状態の語は A.6 に従う。
- 2.4 末尾・4.9 の「bantou は token を受け取らず・保存しない」→ **取り消し（貼り付けの場合）**。ブラウザの道では今のまま。
- 4.5 の「未確認」の状態・一覧を開いても確かめない作り → 取り消し（A.7）。
- 2.1 の「足す: 保存してログイン」は、全体設定でも wizard と同じ段に揃える（A.4）。

---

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
- 「エージェントを替える」: agent の一覧（リストボックス）から選ぶ。種類が同じか違うかで確認の文が変わる（第 6 章）。使えない agent は選べず、理由を項目の文に出す。
- 「エージェントごとの追加指示」: リストボックスで選んだ agent の文を、この session の設定（`agentInstructions`: agent の id → 文）に持つ。単独で保存し、起こし直さない。次の起動から、session がその agent で動く時だけ「center 共通の追加指示 → session の追加指示 → その agent の文」の順に足す。他の agent の文は付けない。空で保存するとその agent の文だけ消える。center 共通の設定には置けない。この項目を知らない center では欄を出さない。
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
| 止まっている（未起動） | 記録だけ替える | 記録だけ替え、会話の id を消す。center が代替の引継ぎを作り、眠りの形にして次に起こした時に渡す |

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

## F1-0111 の直し（review の指摘）

- codex の config.toml の写し: 落とすのは、根と `[profiles.*]` の直下の `forced_login_method`・`forced_chatgpt_workspace_id`・`cli_auth_credentials_store`・`preferred_auth_method` の完全一致だけ（codex 0.174 の設定でログインの道を替える物）。加えて、どの table でも `experimental_bearer_token`（provider に直に書く token の値）を落とす。`model_provider`・`model_providers`（`env_key` は環境変数の「名前」）は利用者の接続先の設定で値の秘密を持たないので残す。名前に token / auth が入るだけの key・table は残す。落とした key は名前だけ log に出す。TOML の複数行の文字列・配列・inline table・注釈は走査して読み飛ばす（`codex-config-sanitize.ts`）。
- 外した行の記録: 外した claude・codex の id は `agents-removed.json`（0.1.110 は読まない）に残す。v1 → v2 の移行は、その id を使う session の記録（agentId の無い記録は claude）が無い限り足さない。0.1.110 が捨てた行の名前・path・method の復元は見送り。
- 見送った物（0.1.111）: (1) 0.1.110 が捨てた行の名前・path の復元。(2) codex の貼り付けで、前の auth.json の file への退避（memory に持つだけ。center が run の最中に落ちると戻せない）。
- ブラウザのログインで外す前の settings.json は、同じ置き場の `settings.json.bantou-token-backup`（0600）に退避し、成功か書き戻しで消す。center の起動で残っていれば token の key だけを今の settings.json に戻す。
- 失敗の印は付けた時の loginExpiresAt を `exp` として残し、確かめの結果の loginExpiresAt がそれより後なら消す（loggedIn が true なだけでは消さない）。
- codex の sqlite（state_*・thread_history_*）は node:sqlite で readonly に開いて `VACUUM INTO` で写す。-wal・-shm は写さない。開けない・壊れている時は切り替えず理由を出す。node:sqlite が無い runtime では今の写し。
- loginMethod は行の method から、method の無い own の行は確かめの時に見た貼り付けの token の有無（TOKEN）から導く。
- ログインの途中の行は、外す・名前や path の変更を断る。外された行は、終わった試みが作り直さない。

## F2-0111: 信頼の引き継ぎ（claude の行を端末のログインから専用の置き場へ切り替えた時）

- 切り替え（ブラウザのログイン・token の貼り付け）の成功の時だけ、その行を使う session の作業 dir と参照 dir のうち、前の置き場（端末の .claude.json の projects[dir].hasTrustDialogAccepted。祖先を含む、関門と同じ判定）で信頼済みの物を、center の記録（conversation-trust.json、key は行の id と dir）に足す。ほかの行・未信頼の dir には足さない。claude の .claude.json は読むだけで、書かない・写さない。失敗・取り消し・時間切れでは何も書かない。
- 今の起動の形（-p、stream-json）では `claude --help` のとおり workspace trust dialog が省かれるので、center の記録だけで関門は通り、利用者が問いに答えた時と同じ結果になる。codex の行は、切り替えで写す config.toml の projects の信頼が残る（認証の key だけを除く）。
- 空の agent-homes/<id>（ログインの途中で center が落ちて残った物）は、置き場を空として扱い（新しい行の設定の写しも入る）、起動の時に、行の無い空の置き場だけを消す。

## REL-0111 の直し（macOS・本物の claude 2.1.347・codex 0.174.0 で見つけた物）

- codex の sqlite の写し: 配る center の runtime（bun。macOS では OS の SQLite 3.43）は、`-wal`・`-shm` の無い WAL の db（codex を止めた後の普通の形）を readonly で開けず、切り替えが必ず失敗した。node は開けるが、端末の `~/.codex` に `-wal`・`-shm` を作る。端末の側は開かず、file（main・`-wal`・`-journal`）を作業の dir へ写し、写しの側を開いて `VACUUM INTO` する（写しの間に替わったら 3 回まで写し直し。書き込みが続く時だけ端末の側を readonly で開く）。
- codex の会話の記録の path: `state_*.sqlite` の `threads.rollout_path` は絶対 path。そのまま写すと、再開の時に端末の `~/.codex/sessions` の記録へ書き足す。写した db の中だけ、専用の置き場の path に向け直す。これで、認証の無い写しだけで過去の会話の一覧と再開が出来る（A.15 の ⑥ は確認済み）。
- codex の認証の失敗: 無効な API key・ログイン無しの時、codex 0.174.0 は `codexErrorInfo` を `"unauthorized"` でなく `{ httpConnectionFailed: { httpStatusCode: 401 } }` で知らせる（やり直しの間は `responseStreamDisconnected`・`willRetry: true`）。やり直さない 401 も `auth_required` にする。前は印が付かず「ログイン済み」のままだった。
- codex の前の会話の取り込み: `thread/resume` の答えより先に知らせ（`deprecationNotice`）が来ると hub が空でなくなり、前の会話が画面に出なかった（0.1.110 から）。答えを取り込むまで知らせをためる。
- claude の貼り付けの確かめ: つながらない時、claude の既定のやり直しは 30 秒に収まらず「時間切れ」になる。`CLAUDE_CODE_MAX_RETRIES=2` で「つながらない」が出る。
- 動いている own の行の session は、置き場の settings.json の token が替わると、起こし直さなくても次の発言から新しい token を使う（claude 2.1.347 の実測）。起こし直しが要るのは terminal → own の切り替えの時。
- codex の API key の確かめ（`codex login --with-api-key` は値を確かめずに保存し、`login status` も 0 を返すので）: 使い捨ての置き場で `codex exec` を 1 回。model は `gpt-6-luna`、指示は 1 行の file（`model_instructions_file`）、web 検索・権限・環境・apps の指示を切る、sandbox は読むだけ、作業 dir は空、やり直し 0（専用の provider と `features.unbounded_connection_retries=false`。`--disable` は知らない名前で落ちるので使わない）、30 秒で時間切れ。問い合わせは約 26KB（そのままだと既定の model で約 76KB）。分け方: 401 → 無効（保存しない）、403 → 権限が足りない（保存しない）、429・Quota → 上限（認証は通った。保存）、404・400 の model や組織の断り → 認証は通った（保存）、つながらない・時間切れ・見分けられない → 保存しない。この設定を受けない版（turn まで行かない）は、設定を足さずにもう 1 回流す。
- codex の access token: `eyJ…`（agent identity の JWT）に加え `at-` で始まる値（personal access token）も通す。どちらも codex の login 自身が確かめ、偽の物はその場で断る（at- は server が 403）。断られた時の理由は「無効」、つながらない時は「つながらない」。
- 引継ぎを agent が書けない時（center の代替。`center/src/handoff-fallback.ts`、`resession.ts`）: 会話の文章が引き継げない切替は許容し、その代わり「引継ぎの用意 → 起こした時に引継ぎを確かめて再開」をどの経路でも同じに働かせる。agent が session_resession で書けない時は、center が会話の履歴（hub の直近の頁。無ければ session の名前・作業 dir・agent・最後の状態）から代替の本文を作り、通常の引継ぎと同じ置き場・同じ形（sleepHandoff。参照に `fallback: true`）で保存する。本文の先頭に「agent が書いたものではなく、center が履歴から作った代替」と書き、起こした時の最初の発言（形は変えない）にも同じ趣旨の 1 文が入る。代替を使う場面は 4 つ。(a) jai のスリープ（jai には center の http MCP が付かず session_resession を呼べない。system 指示からも呼べという記述を外した。`AgentWording.noResession`。依頼を貼らず直ちに代替で眠らせる）。(b) 上限到達・認証切れ・応答無しでスリープの依頼が 5 分で期限切れになる時、または依頼の turn が引継ぎを渡さずに終わった時（取り消す代わりに代替で眠らせる。眠らせられなければ従来どおり画面へ失敗を知らせる）。(c) 引継ぎも会話の id も無いスリープを起こす時（wake。直近の会話へ繋ぐ・jai は resume できない、を避ける）。(d) 止まっている・引継ぎの無い眠りの session の種類替え（代替を作って眠りの形にしてから替える。次に起こした時に渡る）。動いている session の種類替えを断る挙動は変えない（上限で止まった session は (b) で眠った後に替える）。直近の turn が error で終わった session（上限・認証切れとみなす）は、スリープの依頼・入れ替えの安全確認（working / needs-input / remote 未完了）を適用せず、依頼を貼らず代替で直ちに眠らせる。依頼の turn が error / aborted で終わった時、または 5 分経っても引継ぎが来ない時（turn が始まっていても）も代替に回す（遅れて届いた通常の引継ぎが先に受かれば通常が勝つ）。画面の注意は、眠っている session は「眠る時に書いた引継ぎ（無ければ代替）」、止まっている session は「center が作る代替（agent が書いた物ではない）」と出し分ける。
- 直していない物: (1) 端末の codex のログインが切れていて codex の session が動いている時、スリープの依頼は 5 分待った後に代替の引継ぎで眠らせる（待たずに眠らせる判定は無い。上限・認証切れを session の状態として持たないため）。代替は会話の履歴が無い時（center の再起動の後など）、名前・作業 dir・状態だけになる。

## 定義の削除の引き継ぎ（#11）

- 削除は `agent-delete-handover`（journal を通る回復できる手順）。使う session は新しい既定の定義へ移る（既定なら残り最古、既定でなければ既定を保持）。自動で送信・停止はしない。
- 旧い会話の id は `previousSessions` へ（履歴専用。再開の引数に入れない）。移し先の既定のモデルは `modelId`（一覧の id）と `agentConfig.model`（実行の値）の両方へ明示して書く。読む時は `modelId` を正とし、`agentConfig.model` が食い違えば後者を正として `classifyStoredModel` で読み直す。
- 0 件になる削除は session を未割当にする。`agentId` を残し `unassignedBy` を付け、公開版が Claude として起動しないよう `sleeping` を立てる（元の値は `unassignedBy.wasSleeping`）。起動・送信は「エージェントが割り当てられていない」と断る。最初の追加で、削除由来の未割当だけ自動で再割当（起動・送信はしない）。
- 実行中の session は turn の完了まで旧い記録・資格情報を保ち、次の送信の前・止まった後の次の起動の前に `applyDeferred` で切り替える。削除の後に利用者が選んだモデルは、同じ種類の定義へ移る間は残す。利用者が別の定義に替えた session は移さない。
- 1 行の移しは `Move`（行の名前・計画の時に指していた定義・移し先）で持ち、同じ関数 `moveRow` を file の行と `sessions` の手元の行の両方に当てる。行が計画の時の定義のままの時だけ当たるので、何度当ててもよく、利用者が替えた行は触らない。file に書いた直後に `onWritten` で同期に手元へ当て、**file は読み直さない**（読み直しの失敗・食い違いが起きない）。使えない種類として持っている行（codex の実行 file が無い Mac など）・起動の途中の行も対象。使える種類へ移った行は、その場で普通の session になる（起こさない）。
- 途中で止まった引き継ぎの続きは、計画を今の行に合わせ直してから行う（止まっている間に改名・作成した行も移す。消した行・別の定義に替えた行は戻さない）。
- 起動の時に `sessions.json` / `agent-sessions.json` が在るのに読めない・壊れている時は、空と見なさず、その file への保存を理由つきで断る（直して center を起動し直す）。一時的な失敗（EMFILE・EBUSY など）は、短い間をおいて数回読み直してから「読めない」とする。
- 読めない間（`sessions.recordsProblem()`）は、**一覧に無い事を理由に session の物を捨てない**: 預かりの message（`stand-in-bridge`・`sleep-gate`）は消さず・渡しにも行かず残す。作成と改名は、読めない記録の session と同じ名前になり得る（前の session の承認・預かり・引継ぎを消してしまう）ので断る。リモートの起動は「選択が無い」でなく「読めない」として断る。一覧の答え（GraphQL `sessions`）は `reason` に理由を載せ、`sessions.json` を読めない時は `reachable: false`。
- 起動の組み立て中（会話の id を決めてから会話の登録に入るまで）・一時チャットが開いている間も、定義を使っていると見て（`sessions.inUse`）削除を保留にする。組み立て中は一覧を「起動中」にする。
- 資格情報は Center が作った置き場（`.bantou-own-login` の印）だけを、使用中・共用でなければ消す。
- 古い画面（`deleteNamedAgent`）は、使う session が在れば従来どおり断る。見積り（`agentDeleteEstimate`）を確かめた上で `deleteNamedAgentWithHandover(confirmed: true)`。
