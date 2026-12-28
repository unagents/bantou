# プロジェクト設定（settings）

session（プロジェクト）ごとの設定を、center が session の記録と一緒に持つ。2026-11-04 決定。

## 背景

master-cap への追加指示（`--append-system-prompt`）を session ごとに desktop で設定したい。今後も skills・出力スタイルなど、プロジェクトごとの設定が増える見込み。項目のたびに専用の tool と保存先を作らず、1 つの構造にまとめる。

## 決定

1. 保存先は center の session の記録（`sessions.json` の各 session の `settings`）。desktop の `settings.json` には置かない（session を起動するのは center で、別ホストの desktop からも同じ値を見せる必要があるため）。center の共通設定（`center.json`）にも置かない（全 session 共通になるため。`remoteControl.sessionInstructions` は廃止）。
2. 形は 1 つの object。既知の項目は検証し、未知の項目は JSON のまま保持する（中身を解釈しない）。
3. API は center の MCP tool（desktop の `session_list` と同じ経路）。
   - `session_settings_get { name }` → `{ name, settings }`。未設定と config 由来の project は `settings: {}`。未定義の name は `isError`。
   - `session_settings_update { name, settings }` → `{ name, settings }`（更新後の全体）。
   - `session_create` の `settings`（新規作成時に同じ形で渡す）。
4. 更新はマージ。`settings` に書いた項目だけ変わる（省略した項目は変えない）。値 `null` はその項目を削除する。`instructions` の空文字は削除と同じ（保存しない）。未知の項目も同じ規則で、値は検証せず保持する。
   - 比較した案: (A) 全体を置き換える（desktop が知らない項目を、更新のたびに消す。項目が増えるほど危ない）、(B) 項目ごとの tool（項目のたびに tool が増える）、(C) マージ更新。(C) を採用。古い desktop が新しい項目を持つ記録を更新しても、知らない項目を壊さない。
5. 更新は次の起動から効く。動いている session は起動し直さない（center が master-cap を勝手に止めないため）。
6. config 由来の project（`center.json` の `projects`）には設定を持たせない（center は `center.json` を書き換えない）。get は `{}`、update は拒否。
7. `session_list` / `rc_status` には設定の本文を出さない。`instructions`（真偽、その起動で付けたか）だけ出す。設定の読み出しは `session_settings_get`。

## 項目

| 項目 | 型 | 意味 |
|---|---|---|
| `instructions` | string（16000 文字以内、空文字 = 無し） | master-cap への追加指示。起動のたびに claude へ `--append-system-prompt <値>`（新規・再起動・`--continue`・復元のすべて）。wrapper 経由の session だけが対象 |
| `addDirs` | string[]（絶対パス、20 個以内、空配列 = 無し） | master-cap が参照してよいフォルダ。起動のたびに `--settings` の `permissions.additionalDirectories` で渡す。中の `.claude` の skill・command・agent は、symlink だけの薄い plugin を center の状態 dir に作り `--plugin-dir` で渡す。center 共通の値が先、session の値が後ろ（重複は除く）。2026-12-08 に変更（前は claude の作業フォルダを足す引数で渡し、信頼していないフォルダだと起動のたびに確認で止まった）。比較した案: (A) `additionalDirectories` だけ（中の skill が読み込まれない）、(B) 参照フォルダの `.claude` をそのまま plugin として渡す（2 つ目のフォルダの同じ名前の skill が黙って消え、フォルダの hook が動く）、(C) 薄い plugin。(C) を採用。詳細は `packages/center/README.md` の「参照フォルダ（addDirs）」 |
| `outputStyle` | string（32000 文字以内、空文字 = 無し） | claude の output style の本文（markdown）。起動のたびに session のフォルダの `.claude/output-styles/bantou.md` に書き（2026-12-28、#223: 書く先は起点の下。リポジトリを持つ session では `<path>/repo/.claude/output-styles/bantou.md`、リポジトリの定義の無い session では今まで通り `<path>/.claude/output-styles/bantou.md`）、`--settings {"outputStyle":"bantou"}` で選ぶ。session の値があれば center 共通の値は使わない（1 つしか選べないので連結しない）。2026-11-11 追加。比較した案: (A) 共通の `instructions` に style の本文を貼る（実装不要だが claude 既定の出力指示が残る）、(B) ホストの `~/.claude/output-styles/` の style を名前で指定（bantou 外のファイルが要る）、(C) 本文を設定に持ち center が書き出す。(C) を採用 |
| `servers` | string[]（host 名、50 個以内、重複は除く） | この session が `remote_send` / `worker_reply` で使ってよい server の範囲。**未設定 = 全部。空配列 = どの server も使わない**（保存する。未設定と区別）。`null` で削除（= 未設定、全部に戻る）。**session の設定だけで持つ**（center 共通の設定 `center_settings_*` には無い。共通の設定に `servers` を渡すとエラー、保存済みの共通設定に残っていても読み捨てる）。範囲外の server を明示指定するとエラー「この session の servers に無い」。起動し直し不要で次の呼び出しから効く（他の項目と違い、起動時に claude へ渡さない）。center 全体の除外設定は作らない（利用者の指示） |
| `memory` | MCP の server の設定 1 件（Claude Code の mcp.json の `mcpServers` の値。例 `{ "type": "http", "url": …, "headers": { "Authorization": "Bearer …" } }`）\| null | 外部記憶。設計は `docs/design/external-memory.md`。2026-11-11 追加、2026-11-21 に MCP の設定の形へ（旧形式 `{ url, token?, agentId? }` は起動時に `{ type: "http", url, headers }` へ移す）。起動のたびに `--mcp-config` の `mcpServers` に `memory` として足し、system-instructions に部品 `memory@1` を付ける。session の値があれば center 共通の値は使わない。**center を起動した所だけが読み書きする**（desktop の sidecar の設定の画面。別 host の center に繋いでいる desktop・web は書けず、読みにも出ない）。詳細は `packages/center/README.md` の「外部記憶の設定」 |
| `mcpServers` | 名前 → MCP の server の設定（Claude Code の mcp.json の `mcpServers` と同じ形。stdio・http・sse など。session では `null` も）\| null | 追加の MCP の server。共通は全 session、session の値はその session だけに載る（同じ名前は置き換え、`null` で共通を外す）。統括の道具を出す独立した MCP の server も、普通の 1 項目（`type: "http"`・`url`・`headers`）で書ける。header・env の値は書いたまま server へ届く（center は `${BANTOU_MCP_SECRET_n}` の参照で env 渡しにする）。**center を起動した所だけが読み書きする**（`memory` と同じ）。詳細は `packages/center/README.md` の「追加の MCP の server」 |

## session のフォルダ（path）

> **改訂（2026-12-28、#223。プロジェクトのリポジトリ）**: この節の下の記述は 2026-11-04 の決定の記録。#223 の実装で次が変わった。設計の記録は `docs/design/project-repository.md`、口の説明は `packages/center/README.md` の「プロジェクトのリポジトリ」。
>
> - **`path` の意味**: `path` はプロジェクトのパス。`session_create` で作る session は記録に `repository`（リポジトリの定義）を持ち、cap の cwd（起点）は `<path>/repo` になる。`path` 自体は cwd ではない。
> - **作成**: center は `path` を作った後、その下に `repo/`（リポジトリの置き場）も作る。追加ダイアログは「フォルダ」欄の代わりに「リポジトリ」の 3 択（既存のリポジトリから選ぶ／新規に作る／まだ用意しない = ローカル git を自動で作る）を出し、`path` を送らない（置き場所は center が `<workspace>/<name>` に決める）。center の口の `path` は残っている。リポジトリの接続の口を持たない古い center に対してだけ、ダイアログは今まで通り「フォルダ」欄を出す。
> - **断り**: 今までの error（相対パス・別 session と同じ path・作れない）に加えて、リポジトリの断りが code つきで返る（`no_connection` / `needs_reauth` / `exists` / `not_found` / `forbidden` / `git_unavailable` / `layout_conflict` / `failed`。MCP は `{ error, code }`、GraphQL は `extensions.repoCode`）。center の host に git が無い時は `git_unavailable`、`path` の下に形の違う `repo` が在る時などは `layout_conflict`。
> - **変更**: 下の「作成時にだけ決まり、変更しない」は、その後に足した `session_update` の `path`（`packages/center/README.md`）で既に変わっていた。#223 の後は、リポジトリを持つ session の `path` は移動（`move: true`）でだけ変えられる（center が git の作業ツリーの繋ぎを直す）。
> - **歯車のダイアログ**: リポジトリを持つ session では、「プロジェクトのパス」と「リポジトリ」（種類・接続・owner/name）を表示するだけで、変える欄は出さない。リポジトリの定義の無い session では、今まで通り「フォルダ」欄（変更と移動）を出す。
> - **この変更の前に作った session**: 記録に `repository` が無い間は、今まで通り `path` が cwd で、下の記述のまま動く。center が新しい配置へ移す（リセッションの再起動・引継ぎつきの起床で起点を `<path>/repo` に替える。`docs/design/project-repository.md` の 5.1）と、上の形になる。

settings の項目ではなく、session の記録の `path`（master-cap の claude の cwd）。作成時にだけ決まり、変更しない（desktop の歯車では読み取り専用）。2026-11-04 決定。

- 作成: desktop の追加ダイアログの「フォルダ」欄（既定は空）。空なら `session_create` に `path` を渡さず、center が `<workspace>/<name>` に決める。入力は絶対パス。center は無ければ作り、相対パス・別 session と同じ path・作れない場合は error を返す（desktop はそのままダイアログに出す）。
- プレースホルダ: center の `workspace`。desktop が取る手段として center に tool `center_info`（引数なし → `{ workspace: string | null }`）を足した。旧 center（tool が無い）や取れない時は汎用文。
- フォルダ選択ダイアログ: 自分の sidecar center で macOS / Windows の時だけ。別ホストの center ではフォルダは center のホスト上のパスなので、手入力のみ。
- 表示: 歯車のダイアログは `session_list` の `path` を読み取り専用で出す（`session_settings_get` は変えない）。
- 比較した案（workspace の取り方）: (A) `session_list` の返り値を `{sessions, workspace}` に変える（既存の読み手を壊す）、(B) `session_settings_get` に載せる（追加ダイアログの時点では session が無い）、(C) 新 tool `center_info`。(C) を採用。

## 項目を足す手順

skills など新しい項目を足す時は、次を同じ場所に足す（`addDirs`・`outputStyle` はこの手順で足した）。

1. `packages/center/src/project-settings.ts` の `ProjectSettings` に型、`projectSettingsPatchSchema` に検証（`nullable().optional()`。`null` で削除できる形を保つ）を足す。値の空の扱い（`instructions` の空文字のような正規化）が要る項目は `mergeSettings` に規則を足す。
2. その項目を使う起動の引数は `buildWrapperArgs` と `launch`（`remote-control.ts`）に足す。supervisor の entry に値を持たせ、更新は `setInstructions` と同じ形の関数で次の起動に反映する。
3. tool（`session_settings_get` / `session_settings_update` / `session_create`）の形は変えない。desktop は新しい項目をその名前で読み書きできる（未知の項目は center が保持するので、desktop が先に対応しても壊れない）。
4. この表に項目を足し、`packages/center/README.md` を更新する。
