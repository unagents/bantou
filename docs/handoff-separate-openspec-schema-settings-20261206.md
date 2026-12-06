# 引継ぎ: separate-openspec-schema-settings

## 1. 現状と最初にすること（2026-12-06 更新）

- 対象: bantou。作業ディレクトリ `/Users/koube/work/orchestration/bantou`。
- OpenSpec store: `bantou`。
- change: `separate-openspec-schema-settings`。
- requirement UUID: `58d47f4f-eceb-4bd2-9294-e53339d9cb32`。
- requirement の題: `OpenSpec向けschema設定を分離し、タブ切り替え・schema一覧・steps編集に対応する`。
- 調査段階。見えている結果では、実装ソースの変更・テスト実行・planning artifact 作成・承認・apply start／finish の成功を確認していない。
- 古い会話は省略されている。requirement 本文と元の合意仕様は、現在の可視範囲では取得できていない。題からタブ構成や steps のデータ形式を推測して実装しない。
- 最新の依頼は「引継ぎを作成」。この文書の更新以外に作業を進める必要はない。
- 最新の調査結果・結果待ちの操作は末尾の「9. 追加調査と最新の再開地点」を優先する。実装・planning 作成・承認・apply start／finish は、その後の可視結果でも成功を確認していない。

### 再開時に受け取る結果

引継ぎ依頼の直前に、次の操作を依頼した。結果はまだ渡されていない。

1. OpenSpec MCP に `show` を実行:
   `{"store":"bantou","id":"58d47f4f-eceb-4bd2-9294-e53339d9cb32","artifact":"requirement"}`。
2. 同 MCP の `tools/list` の全ツール概要と、名前に `vault`／`spec`／`store`／`exec`／`read`／`create`／`change` を含むツールの完全な定義を取得。
3. root の `CLAUDE.md` 1–160 行と `AGENTS.md` 1–160 行を読む。

まずこの結果を受け取る。結果がなければ必要な読み取りだけ再実行する。requirement 本文を確認してから設計・実装へ進む。

## 2. 作業ツリーとリポジトリ規則

以前の `git status --short` は次のとおり。最新ではないため再確認する。

```text
?? .codex/
?? .worktrees/
?? AGENTS.md
```

既存の未追跡ファイル。勝手に削除・commit・整理しない。

前の引継ぎには root `CLAUDE.md`（47 行）と `AGENTS.md`（41 行）を読了したとあるが、現在の可視会話では本文がない。上記の再読み取り結果を確認する。AGENTS.md の旧配置 `desktop/`・`server/` より、実在する `packages/*` の配置を優先して確認する。

`packages/desktop/CLAUDE.md` は全 73 行を今回の可視範囲で確認済み。重要な規則:

- 共有 UI は `packages/ui/`（Nuxt layer）。desktop は `extends: ["../ui"]` で取り込む。
- UI から Tauri package を直接 import しない。必要なら `~/tauri` 経由。
- desktop から共有 UI を参照する alias は `#bantou-ui`。ui 内の相対参照に `~/` を使わない（`~/tauri` を除く）。
- `bun install` は repo root。desktop の typecheck・Tauri 等は `packages/desktop/` で行う。
- 本作業の公開・リリース依頼は可視範囲にない。勝手に publish・push・release しない。

## 3. OpenSpec の確認済み状態

### status の直近の成功結果

`status` を store と requirement UUID で呼んだ結果:

- schema: `spec-driven`。
- planningHome: repo、root `/workspace`、changesDir `/workspace/openspec/changes`。
- changeRoot: `/workspace/openspec/changes/separate-openspec-schema-settings`。
- `isPlanningComplete: false`、`isComplete: false`。
- proposal は `ready`。specs／design は proposal 待ち、tasks は specs／design 待ち。
- proposal／specs／design／tasks の `existingOutputPaths` はすべて空。
- `applyRequires: ["tasks"]`。
- actionContext: `repo-local`、sourceOfTruth は `repo`、allowedEditRoots は `[/workspace]`、affected area selection は不要。

MCP の `/workspace` はサーバー側の解決先。ローカル Mac のパスとして書き込まない。ローカルと MCP 側 planning artifact の作成経路は、ツール定義と指示で確認する。

`list` の対象 requirement は `status: todo`、`steps: draft`、`schema: spec-driven`。本文や承認状況は、結果待ちの `show` で確認する。

### 接続と呼び方

OpenSpec MCP: `http://192.168.1.200:3000/mcp`。

Python `urllib.request` で HTTP POST し、JSON-RPC 2.0 を送る方法で読み取りに成功している。

- Headers: `Content-Type: application/json`、`Accept: application/json, text/event-stream`。
- 定義取得: `{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}`。
- 呼出し: `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"show","arguments":{...}}}`。
- 応答はこれまで JSON として読めている。
- JSON-RPC の `error` と `result.isError` を必ず検査する。HTTP 成功だけで操作成功としない。

### planning の指示・未解決点

以前 `instructions` を `{"store":"bantou","change":"separate-openspec-schema-settings","artifact":"proposal"}` で取得済み。その要点:

- Why／What Changes／Capabilities（New・Modified）／Impact を書く。
- capability は既存 inventory と関連 spec の requirement・scenario を読んで決める。
- 既存 capability の exact path を再利用し、近似名を増やさない。
- behavior が変わらない純 refactor／tooling／docs の場合だけ `.openspec.yaml` の `skip_specs: true` で opt out できる。validation を通すためだけの requirement を作らない。

既存 capability inventory の正規の取得経路がまだ不明。ローカル `openspec` は `shutil.which` で `None`。以前の調査ではローカル `openspec/` もなかった。MCP の `list` は requirement 専用で、spec inventory ではない。結果待ちのツール定義から取得方法を確認する。

### ツール契約

- `list`: requirements の概要のみ。`artifact` は `requirement` のみ。`changes` は不可。store 省略は全 store。本文は返らない。
- `show`: DB の artifact 本文を返す。requirement は UUID または change で読む。proposal／design／tasks は UUID または change。specs は UUID がない場合 capability が必要。仕様上の「DB の本文」と status の「repo が sourceOfTruth」を混同しない。
- `update`: requirement は UUID 必須。steps／tags／title／body を更新できるが、change・artifacts・status をここで書かない。schema artifact の更新には schema が必要。
- `approve`: store、requirement UUID、artifact を指定。未作成 artifact は承認できない。利用者の承認を仮定しない。
- `apply`: operation は start／finish。finish は start がなければ error。既設定の日付は上書きしない。
- apply 前に必ず `instructions` の artifact `apply` を UUID 付きで読み、state と lifecycle actions に従う。`apply` 自体は適用可能性を検査しない。実装変更前に start、全 task 完了後に finish。
- `delete` は恒久削除。調査に使わない。

## 4. 既存 UI と保存契約

### GuardrailSchemasField.vue（全 108 行読了）

`packages/ui/components/GuardrailSchemasField.vue`:

- `defineModel<GuardrailRow[]>({ required: true })` と `idPrefix` prop。
- 現在は全 schema の名前・YAML textarea・template 群を縦に並べる。
- 保存済みの名前は disabled。名前変更は削除と追加。
- schema／template の追加・削除・更新は配列を置き換える。
- YAML と template はテキストのまま保存する旨を表示。
- test ID: `${idPrefix}-section`、`-empty`、`-row`、`-name`、`-remove`、`-text`、`-template`、`-template-path`、`-template-remove`、`-template-body`、`-template-add`、`-add`。

### guardrailSchemas.ts（全 100 行読了）

`packages/ui/composables/guardrailSchemas.ts`:

- center 共通設定の `guardrailSchemas` は `Record<string, { schema: string; templates: Record<string, string> }>`。
- フォームは `{ name, schema, templates: { path, body }[], saved }[]`。
- 名前は `/^[A-Za-z0-9][A-Za-z0-9._-]*$/`、case-sensitive。
- template path は templates/ からの相対 path。空、空区間、`.`、`..`、バックスラッシュ、NUL は不可。
- `guardrailDraftOf` は名前順・path 順で draft を作る。壊れた形は除外、templates 省略は空。
- `cloneGuardrailDraft` は template も複製し、baseline の追従を防ぐ。
- `guardrailDraftError` は名前・重複・path を検査するが、YAML は解釈しない。壊れた YAML や空文字も許可。
- `guardrailUpdate` は変更名だけ定義全体を送り、削除した保存済みの名前は `null`。変更なしは `null` を返す。
- template は `Object.fromEntries` で作り、`__proto__` path も own key として保持する。

steps の表示・編集に YAML 解析が必要か、どの形式を扱うかは requirement 本文で確認する。既存の無解釈保存契約を推測で変更しない。

### SettingsDialog.vue

`packages/ui/components/SettingsDialog.vue`（全 713 行）の今回読了範囲は 1–300 行。以前の引継ぎでは 600–713 行も確認済み。301–599 行と現在の template は変更前に読む。

script の確認事項:

- `common`／`commonBaseline`、`guardrail`／`guardrailBaseline`、`openspecUrl`／baseline を持つ。
- `commonDirty` は baseline がある場合に、共通設定・schema・URL の差分をまとめる。
- `commonProblem` は `draftError(common) ?? guardrailDraftError(guardrail)`。
- `loadCommon()` は `centerCommonSettingsGet()` から draft と baseline を作る。
- `saveCommon()` は `toCenterUpdate` に変更 schema のみを足し、URL が変わった場合のみ trim して送る。成功応答で draft と baseline を更新。
- `load()` は webMode では接続確認後に return するため、その経路では `loadCommon()` を呼ばない。共有 UI でも設定画面の経路は別途確認が必要。
- desktop では status・IP・共通設定等を並列読込。

以前確認した template:

- `center-common-section` に `ProjectSettingsFields`、`GuardrailSchemasField`（`id-prefix="center-guardrail"`）、`center-openspec-url` を配置。
- fieldset は `commonBaseline === null` で無効。
- 問題／保存エラーは `center-common-problem`／`center-common-error`。
- 全体保存は `settings-save`。配置変更時も dirty・検証・保存失敗時の draft を保つ。

### 依存・既存例

- `packages/ui/package.json` の test: `bun test test`。
- desktop: `typecheck: nuxt typecheck`、`e2e: playwright test`、`pree2e: playwright install chromium`。
- root／ui／desktop の package.json に、名前に yaml を含む直接依存はなかった。parser 採用・依存追加はしていない。
- `McpSnippetField.vue:87` に `UTabs v-model="tab" :items="TABS" size="sm" :content="false"` の既存例があると前の調査で所在確認。

## 5. テスト・関連資料

### 既存テスト

前の引継ぎで `packages/ui/test/guardrail-schemas.test.ts` 全 108 行を確認済み:

- draft の並び・壊れた形・名前・path・重複。
- YAML の無解釈保存。
- schema／template の追加・変更・削除・path 変更の差分。
- 全 schema 削除時の名前別 null、`__proto__` path の保持。

`packages/desktop/e2e/settings.spec.ts` は前の調査が 1–260 行、今回 261–426 行を読了。後半は center ON/OFF と値保持、IP 消失時の表示・維持・変更・保存等。`guardrailSchemas` の検索はこの E2E ディレクトリでは一致しなかったが、別名のテストまで不存在とは断定しない。

関連テストの所在:

- center の `project-settings.test.ts`、`sessions.test.ts`、`graphql-query.test.ts`、`graphql-mutation.test.ts`、`schema-server.test.ts`。
- `schema-server.test.ts` と `project-settings.test.ts` に schema.yaml の短い artifacts サンプルはあったが、steps の正式な仕様サンプルは確認できていない。
- center では `schemaSource` が `daemon.ts` と `schema-server.ts` およびテストに存在。接続方式変更は別 requirement の可能性があるため、本件へ混ぜない。

### 読了した設計書

`docs/design/guardrail-schema-server.md` 全 171 行を読了。2026-11-23 の設計であり、現状コードそのものではない。

- schema 定義は center の host に保存し、既存の共通設定更新口を使う。
- schema／template 本文は無解釈で保存・配信する方針。
- OpenSpec 側のプロトコルを bantou 側で独断で設計しない。
- review の仕組みや cap の層をなくす話はこの機能の後で、この作業に混ぜない。
- 当時のプロトコル待ち・未決を現在も未実装と断定しない。現行コードを優先する。

### 検証制約

- E2E 全件・重い処理は center が動く利用者の Mac で流さない。標準は remote Linux host の worker（remote-cap）。ssh で入り実行しない。
- Mac で許されるのは軽い spec 1 file を `--workers=1` 程度。
- 1 host で同時に E2E は 1 本。別 tree は `E2E_PORT` を変え、既存 server を使い回さない。
- Playwright は test 用 chromium。system Chrome は使わない。
- E2E 全件は review の 1 回だけ。実装中・再 review は関連 spec／`--last-failed`。
- UI 変更後は screenshot を自分で確認してから報告する。
- desktop typecheck: `cd packages/desktop && bun run typecheck`。
- center test は期限付き。`cd packages/center && env -u BANTOU_SESSION_TOKEN node --import tsx --test --test-timeout=120000 test/*.test.ts`。timeout は file 指定より前。
- Rust が必要なら `bun run build:sidecar` を cargo の前に行う。

## 6. 接続調査の結果と注意

`.codex/config.toml` に登録された接続先の概要のみ確認済み。秘密値は出力していない。

- cork-bantou-ticket／cork-messenger-ticket: `http://127.0.0.1:8569/mcp`。
- openspec: `http://192.168.1.200:3000/mcp`。

ticket MCP の `tools/list` は未認証だと HTTP 401。設定済み `http_headers` 等をメモリ内で使った呼出しでは HTTP 422。返却 body は確認しておらず、422 の原因は未確定。ツール一覧の取得には成功していない。認証情報をログや引継ぎに貼らない。必要な場合だけ正規の接続手順を確認する。

`packages/desktop/.openspec-store/store.yaml` は `version: 1` と `id: careery` の 2 行。今回対象の store は明示された `bantou` なので、このファイルを根拠に対象を切り替えない。ローカル metadata 調査で見つかったのはこのファイルだけ。

OpenSpec の `list(store=bantou)` は 5 requirements を返した。関連しそうな別件:

- UUID `d8d5a1a0-f522-434c-8248-d9b460f375ba`。
- change `update-server-to-openspec-mcp-spec`。
- 題 `bantou server が openspec-mcp に渡す schema 取得元の指定を schemaSource 方式に更新する`。
- schema `bantou-driven`、status todo、steps draft。

本件とは別 requirement。変更範囲を混ぜない。

## 7. 再開手順

1. 結果待ちの requirement 本文・MCP 定義・root 指示を確認する。
2. 元の依頼と合意 UI、steps の意味・編集対象・保存仕様を確定する。
3. 正規の既存 capability inventory 取得方法を解決し、関連 spec を読む。
4. instructions に従って planning artifact を作成し、必要なユーザー承認を得る。
5. apply instructions の state を確認し、実装可能なら start を記録してから変更する。
6. SettingsDialog の未読部分・関連画面・テストを確認し、保存契約を保って実装する。
7. 制約に沿って単体テスト・typecheck・関連 E2E・画像確認を行う。
8. 実施済み／未実施を区別して報告。全 task が完了するまで finish を記録しない。

## 8. この会話の操作形式

ローカル操作は次のコードブロックを出力して応答を終える。必要なものは複数まとめてよい。結果は次のユーザーメッセージで届く。

```tool
{"tool":"read_file","args":{"path":"相対パス","start_line":1,"end_line":200}}
```

利用可能: read_file、list_files、search、write_file、edit_file、run_command。path は作業ディレクトリ内の相対パスのみ。書込・編集・command はユーザー確認がある。拒否された操作はやり直さない。

委任はユーザーが求めた時、または明らかに分担がよい時だけ。delegate ブロックの task に必要な前提・資料をすべて書き、指定モデルがあれば正式名で指定する。サブエージェントは会話履歴を見られない。現在の可視範囲では委任結果はない。

## 9. 追加調査と最新の再開地点（2026-12-06）

### 今回の終了地点

ユーザーから「引継ぎを作成」と依頼されたため、調査を止めて本書を更新する。以下の読み取り依頼には、まだ結果が届いていない。依頼したことと読了したことを混同しない。

1. root `CLAUDE.md` 1–200 行。
2. root `AGENTS.md` 1–200 行。
3. OpenSpec MCP に次を実行する Python コマンド。
   - `show`: `{"store":"bantou","id":"58d47f4f-eceb-4bd2-9294-e53339d9cb32","artifact":"requirement"}`。
   - `tools/list`: 全ツールの名前と概要。
   - `create`／`show`／`validate`／`schemas`、および名前に vault／store／exec／read／file／spec を含むツールの完全な定義。

まず結果を受け取り、requirement 本文と root 規則を確認する。本文・元の合意仕様・steps の正式な形式は依然として未確認。題名から仕様を補わない。

### 追加で確認できた OpenSpec の状態

`instructions` の artifact `apply` を requirement UUID 付きで取得した結果:

- `state: blocked`。
- `progress: { total: 0, complete: 0, remaining: 0 }`、`tasks: []`。これは完了ではなく、tasks が未作成の状態。
- `missingArtifacts: ["tasks"]`。
- `missingPrerequisites: ["proposal", "specs", "design", "tasks"]`。
- `taskTrackingConfigured: true`。
- apply 前の lifecycle は `apply` に `{"store":"bantou","requirement":"58d47f4f-eceb-4bd2-9294-e53339d9cb32","operation":"start"}`、全 task 完了後は同じ指定の `operation: finish`。
- この調査では instructions を読んだだけ。start／finish は呼んでいない。

`instructions` の specs／design／tasks も取得済み。いずれも `schemaName: spec-driven`、planningHome は repo、root `/workspace`、当該 artifact の `existingOutputPaths` は空。

- specs: proposal 待ち。proposal の capability ごとに作り、既存 capability は exact path を確認して使う。既存ファイルは依頼なしに書き直さない。新規 capability のみ冒頭に Purpose（50 文字以上）を置く。requirement は SHALL/MUST、scenario は厳密に `#### Scenario:`、WHEN/GIVEN と THEN が必要。MODIFIED は既存 requirement 全文と全 scenario を保持する。
- design: proposal 待ち。Context、Goals / Non-Goals、Decisions、Risks / Trade-offs 等。仕様・方針・task 分解を変える疑問は Open Questions に先送りせず、先に解決する。
- tasks: specs／design 待ち。番号付きグループと `- [ ] X.Y ...` 形式。各 task に検証方法を含める。各グループで必要なテスト・文書も揃える。archive 等は tracked task にせず Workflow follow-up の通常箇条書きとする。

これらは planning の指示を取得しただけで、artifact を作成した結果ではない。

### ツール契約の追加確認

`change` と `update` の完全な定義を取得済み。

- `change.operation` は new／update／delete の必須指定。
- new は requirement と goal のちょうど一方が必要。既存 requirement は未紐付けである必要がある。本件には既に change があるので作り直さない。
- update は紐付く requirement UUID が必要。description／goal の少なくとも一方を更新し、省略側は保持する。schema・名前・文書は変更しない。
- delete は change と関連文書・requirement の恒久削除。今回の調査・引継ぎには不要。
- `update` の requirement は UUID 必須。steps／tags／title／body の少なくとも一つ。title／steps は空にできず、tags の空配列はタグ削除。steps の具体的な構造・許容値はこの定義からは確定できない。
- schema artifact の update は schema 必須で、change の schema と一致する必要がある。更新対象は body のみ。id または key fields で文書を指定し、両方ある場合は一致が必要。

### ローカル・MCP の探索結果

- MCP `resources/list` は `resources: []`、`resources/templates/list` は `resourceTemplates: []` を返した。この接続の resource 一覧から spec inventory は得られなかった。ほかの正規経路まで不存在とは断定しない。
- `node_modules/@fission-ai`、`node_modules/@openspec`、`node_modules/.bin` の探索と `bun.lock` の openspec 文字列検索では該当出力なし。パッケージ全体の不存在を証明したものではない。
- `.worktrees/changes-list` で名前に openspec を含むものは `packages/desktop/.openspec-store/`、その `store.yaml`、`packages/desktop/fixtures/demo-ws/openspec change 一覧画面.md` が返った。別 tree の内容を本件の正規 planning とみなさない。
- packages／scripts／docs の限定した拡張子・サイズを対象に steps 定義と OpenSpec package 参照を検索したが、正式な steps 形式を確定する結果は得られなかった。検索は全ファイル網羅ではない。

### 今回改めて読了したコードと環境

- `GuardrailSchemasField.vue` 全 108 行、`guardrailSchemas.ts` 全 100 行、`SettingsDialog.vue` 1–300 行。本書の既存記載と同じ構成だった。
- root／ui／desktop の package.json、`packages/desktop/CLAUDE.md` 全文。
- root package は `bantou-monorepo`、workspaces は `packages/*`。
- ui／desktop の直接依存に YAML parser は確認できない。parser の採用や追加は行っていない。
- `.codex/config.toml` の openspec URL は上記 MCP と一致。認証設定の秘密値は出力していない。
- テスト・typecheck・E2E・screenshot 確認は今回も実行していない。

### 再開時の最短手順

1. 上記の結果待ち 3 件を受け取る。結果が失われていれば、その読み取りだけを再依頼する。
2. requirement 本文でタブ構成、schema 一覧、steps の編集対象と保存形式を確定する。取得できなければユーザーに確認する。
3. tools/list の定義から正規の capability inventory と planning artifact 作成経路を特定する。MCP 側 `/workspace` をローカルの書込先にしない。
4. instructions と必要な承認手順に従って planning を揃える。blocked のまま実装しない。
5. 実装に進む許可・条件が整ったら apply instructions を再確認し、実装ファイル変更前に start を記録する。
6. 未読の SettingsDialog template・関連設定画面・テストを確認して実装と検証を行う。全 task 完了まで finish としない。
