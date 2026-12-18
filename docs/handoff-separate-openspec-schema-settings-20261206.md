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
- **最新の状態は末尾の「11. 2026-12-18 の結論」。この requirement は origin/develop で実装済みで、この文書がある手元の develop は古い系統。1〜9 節は 2026-12-06 時点、10 節は 11 節の調査より前の記録で、どちらも現状と合わない記述がある。**
- 2026-12-06 時点の調査結果・結果待ちの操作は「9. 追加調査と最新の再開地点」にある。実装・planning 作成・承認・apply start／finish は、その後の可視結果でも成功を確認していない。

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

## 10. 2026-12-18 の作業状況（11 節の調査より前）

1〜9 節は 2026-12-06 時点の記録。この節が最新。この節を書いた会話は古い発言が省略されており、省略部分の作業内容はここに含めていない。

### ブランチと作業ツリー

- ブランチ `develop`。worktree は使っていない（`/Users/koube/work/orchestration/bantou` 直下）。
- HEAD は `e16e16e3 wip(ui): separate OpenSpec settings and add schema step editing`。実装の本体はこの WIP コミットに入っている（設定画面のタブ分割、`SchemaStepsField.vue`、`schemaSteps.ts`、`settings-openspec.spec.ts` など 13 ファイル）。
- 未コミットの変更（2026-12-18 時点、コミットしていない）:
  - `packages/ui/components/SchemaStepsField.vue`
  - `packages/ui/components/GuardrailSchemasField.vue`
  - `packages/desktop/e2e/session-servers.spec.ts`
  - `packages/desktop/e2e/settings-remote-center.spec.ts`
  - `CLAUDE.md`（「作業終了時の引継ぎ（必須）」8 行の追加。この作業の編集ではない。誰の変更かは未確認）
  - この引継ぎ文書
- 未追跡の `.codex/`、`.worktrees/`、`AGENTS.md` は以前からのもの。触っていない。

### 実施内容

- step を削除しても欄が 1 つ多く残る不具合（WIP コミットのメッセージにある 1 failed）の修正。`SchemaStepsField.vue` が 1 回の変更で `update:modelValue` と `problem` の 2 つを出していたのを `change` 1 つ（`{ schema?, problem }`）にまとめ、`GuardrailSchemasField.vue` が 1 回の `patch` で受けるようにした。親は event ごとに行の配列を置き換えるため、同じ tick の 2 つ目が古い配列で 1 つ目を上書きしていた。
- タブ化に合わせた既存 E2E の修正。共通設定の欄は初期非表示になったので、`session-servers.spec.ts`（1 か所）と `settings-remote-center.spec.ts`（複数か所）に `settings-tab-common`／`settings-tab-center` のクリックを足した。
- `settings-remote-center.spec.ts` の「a port out of range is not saved」を、保存ボタンのクリックから `toBeDisabled()` の確認に変えた。WIP コミットが保存ボタンの disabled 条件に `saving` と `serverPortError` を足したため、クリックが待ち続けて落ちていた。「server が保存されない」の確認は残している。

### 確認できた事実

- 保存ボタンを `serverPortError` で disabled にした意図は、コミットメッセージにもこの文書にも書かれていない。テスト側を合わせたのは、同じ spec の他のテストが入力エラー時に `settings-save` の disabled を確認しているため。意図の確認は取れていない。
- `packages/ui/test/session-board-sleep-failed.test.ts` は 22 行目の `mock.fn is not a function` で止まる（bun 1.3.13）。そこまでに読むのは `node:assert`・`node:test`・`vue` だけ。このファイルは WIP コミットでも今回の修正でも変更していない。WIP コミットより前の状態で流して確かめてはいない。
- OpenSpec MCP `http://192.168.1.200:3000/mcp` は 2026-12-18 に curl が 8 秒でタイムアウトした（終了コード 28）。

### テスト・検証の結果（すべて Mac、`--workers=1`）

- `e2e/settings-openspec.spec.ts`: 3 passed。
- `e2e/session-servers.spec.ts` と `e2e/settings-remote-center.spec.ts`: 修正後に 2 本合わせて 27 passed・1 failed。落ちたのは `settings-remote-center.spec.ts:410` で、上記の `toBeDisabled()` への変更で対応した。
- `e2e/settings-remote-center.spec.ts`、`e2e/session-instructions.spec.ts`、`e2e/settings-mcp-servers.spec.ts`: 3 本合わせて 55 passed。
- `e2e/approval.spec.ts` 単独: 22 passed。
- ui 単体（`cd packages/ui && bun test test`）: 118 pass・1 fail・1 error。落ちているのは `session-board-sleep-failed.test.ts` だけ。
- desktop typecheck（`cd packages/desktop && bun run typecheck`）: 終了コード 0。出力の末尾に `vue-router/volar/sfc-route-blocks` を解決できないという警告がある。以前からの警告かは未確認。

### 未実施・未確認

- **E2E 全件**: 未実施。Mac で一度流してしまい（5 節の検証制約に反する。繰り返さない）、最初の `approval.spec.ts` で 5 failed、`maxFailures: 5` で打ち切られて 266 件が did not run。その 5 件は単独では通っており、全件実行時に落ちた原因は未確認（そのときは 1 件に 47 秒〜1.3 分かかっていた）。E2E は 30 本あり、単独で流したのは上の 6 本だけ。
- **requirement 本文**: 未読。MCP に届かない。実装が requirement と合っているかは照合していない。
- **OpenSpec の planning と apply**: proposal／specs／design／tasks の有無、承認、apply start の状態は、この節を書いた時点で確認していない。9 節の `state: blocked` は 2026-12-06 の値で、その後の状態は不明。finish は記録していない。
- **screenshot による画面確認**: この節を書いた会話の見える範囲では行っていない。
- **コミット**: していない。push・release もしていない。
- `session-board-sleep-failed.test.ts` の修正: していない（本件の範囲外と見ている）。

### 次に再開する手順

1. `git status --short` と `git log --oneline -3` で、上の未コミット 4 ファイルと HEAD が変わっていないか見る。
2. OpenSpec MCP に届くか確かめ、届けば requirement `58d47f4f-eceb-4bd2-9294-e53339d9cb32` の本文を `show` で読み、`status` と `instructions`（artifact `apply`）で planning と apply の状態を取り直す。届かなければ利用者に本文と状態を確認する。
3. requirement 本文と実装（タブ構成・schema 一覧・steps 編集）を照合する。保存ボタンを `serverPortError` で disabled にする変更が意図どおりかも、ここで利用者に確認する。
4. 設定画面の 3 つのタブと steps 編集の screenshot を撮って自分で確認する。
5. 未コミットの 4 ファイルをコミットする（`CLAUDE.md` と未追跡のものは含めない。`CLAUDE.md` の扱いは利用者に確認する）。
6. E2E 全件を remote Linux host の worker で 1 回流す。Mac では流さない。
7. 全 task が完了し、apply start が記録されていることを確かめてから finish を記録する。

## 11. 2026-12-18 の結論（最新）

10 節を書いた後に OpenSpec MCP に届き、git の系統を調べた。10 節の「requirement 本文: 未読」「planning と apply: 未確認」「コミット: していない」は、この節で置き換わる。

### 結論

- requirement `58d47f4f-eceb-4bd2-9294-e53339d9cb32`（change `separate-openspec-schema-settings`）は、OpenSpec の記録では完了している。`instructions`（artifact `apply`）は `state: all_done`、tasks 18 件中 18 件完了。`show` の `apply_start_date` は 2026-12-10T23:14:29Z、`apply_finish_date` は 2026-12-12T09:57:26Z。この finish はこの節を書いた会話が記録したものではない。
- その実装は `origin/develop` に入っている。tasks 4.3 の `67bacd18` と、`3db9c747`（header の「接続」「center」と center の画面の 4 タブ）、`79a4c2ef` は `origin/develop` の祖先。`origin/develop` には `CenterStatusPanel.vue`・`GuardrailSchemaEditor.vue`・`GuardrailSchemaStepFields.vue`・`guardrailSchemaSteps.ts`・`settings-tabs.spec.ts`・`settings-openspec.spec.ts` がある。
- 手元の `develop` は古い系統。`origin/develop`（`53c5ea59` bantou 0.1.110 cask）より 2 コミット進み、1112 コミット遅れている。分岐点は `5ff8de13`（bantou 0.1.78、2026-12-06）。進んでいる 2 つは `e16e16e3`（2026-12-06 の WIP）と `230119d2`（2026-12-18）。どちらも `origin/develop` に入っていない。push していない。
- 手元の系統の実装（1 つの `SettingsDialog` に 3 タブ、`SchemaStepsField.vue`、`schemaSteps.ts`、`GuardrailSchemasField.vue` の変更）は、requirement の「利用者の決定（2026-12-11）」より前の形で、本文（header の釦 2 つ、center の画面の 4 タブ）と合わない。`SchemaStepsField.vue`・`schemaSteps.ts`・`GuardrailSchemasField.vue` は `origin/develop` に無い（tasks 3.1 は `GuardrailSchemasField.vue` を消したとしている）。
- したがって 10 節の「実施内容」（step 削除の修正、既存 E2E のタブ対応、範囲外 port のテスト）は、古い系統に対する作業。`230119d2` としてコミットしたが、本流には要らないと見ている。本流の部品に同じ不具合があるかは調べていない。

### この節で確認した事実（2026-12-18）

- `git status -sb`: `develop...origin/develop [ahead 2, behind 1112]`。最後の fetch は 2026-12-18 01:40（`.git/FETCH_HEAD` の時刻）。その後の remote の変化は見ていない。
- worktree `.worktrees/jai-driver`（branch `feat/jai-driver`、`53c5ea59`）に `CenterStatusPanel.vue`・`settings-tabs.spec.ts`・`settings-openspec.spec.ts` がある。この worktree には未コミットの変更（`packages/center/src/` 以下）があり、この作業のものではない。触っていない。
- `origin/develop` の `docs` にある handoff は `docs/handoff.md` だけ。この文書は `origin/develop` に無い。
- `origin/develop` の `CLAUDE.md` に「作業終了時の引継ぎ」の文字列は無い。手元の `CLAUDE.md` の未コミットの 8 行は手元だけの変更。
- `origin/develop` の `packages/desktop/src/components/AppHeader.vue` を `data-testid="open-..."` で grep した結果は 0 件。file の場所か testid の書き方が変わったのかは調べていない。
- OpenSpec MCP は 2026-12-18 の 2 度目の試行で届いた（1 度目は 8 秒でタイムアウト）。引数は `status` が `{store, requirement}`、`instructions` が `{store, change, requirement, artifact}`、`show` の design は `{store, change, artifact}`。
- design の本文は読んだ。tasks は `instructions` の一覧で読んだ（5.2 の説明は途中で切れた出力しか見ていない）。proposal と specs の本文は読んでいない。

### コミット

- `230119d2 fix(ui): emit one change event per schema step edit; adapt e2e to settings tabs`: 10 節の未コミット 4 ファイルとこの文書（10 節まで）。
- この 11 節の追記は別のコミット（下の「次に再開する手順」1 の `git log` で確かめる）。
- `CLAUDE.md` はコミットしていない。未追跡の `.codex/`・`.worktrees/`・`AGENTS.md` も触っていない。

### 未実施・未確認

- 手元の `develop` を `origin/develop` に合わせる操作（reset・rebase・merge）はしていない。利用者の判断が要る。
- `origin/develop` の code でのテスト（E2E・unit・typecheck）は、この会話では流していない。tasks 4.1・4.2 の「通過」は OpenSpec の記録で、自分では確かめていない。
- screenshot による画面確認はしていない。tasks 5.2 は master-cap が mock の PNG で確かめたとしている。
- E2E 全件は未実施（10 節のとおり）。10 節の「E2E は 30 本」は手元の古い系統の数。
- 10 節の `session-board-sleep-failed.test.ts` の失敗と typecheck の警告が `origin/develop` にもあるかは調べていない。

### 次に再開する手順

1. `git fetch` の後、`git status -sb` と `git log --oneline -3` で、手元の `develop` がまだ 2 コミットだけ進んだ古い系統かを見る。
2. 利用者に、手元の `develop` の扱いを確認する。案: 2 コミット（`e16e16e3`・`230119d2` とこの節のコミット）を別名の branch に残してから `develop` を `origin/develop` に合わせる。`CLAUDE.md` の未コミットの 8 行をどうするかも一緒に確認する。確認なしに reset しない。
3. この requirement に対する追加の作業は、OpenSpec の記録上は残っていない。新しい依頼が無ければ、実装は進めない。
4. 本流で作業する時は、`origin/develop` から worktree を切る。手元の `develop` 直下で実装を続けない。
