# bantou (monorepo)

## Map

- `packages/desktop/`: Tauri 2 + Nuxt 4。`src/`（Nuxt。`pages/index.vue`・`AppHeader`・`src/tauri/` など desktop 固有の部分）と `src-tauri/`（Rust）。画面の共有部品は `packages/ui` から取り込む（`nuxt.config.ts` の `extends: ["../ui"]`）。
- `packages/ui/`: bantou-ui（private）。desktop（将来は web も）が共有する Nuxt 4 layer。`components/` `composables/` `types/` `assets/` `api/`。Tauri の package に依存しない。
- `packages/server/`: TypeScript。npm package として npx で起動。desktop からの remote session 起動と remote cap の起動を担う。雛形のみ。
- `packages/agent-bridge/`: `@agent-hand/bantou-agent-bridge`（private ESM。center・server が共有する agent の runtime と built-in の plugin を 1 つに集めた物）。公開面は exports の `./runtime`（契約・registry・events・process・testing）と `./plugins`（catalogs）の 2 つの根だけ。`src/runtime`・`src/plugins`・`test/{runtime,plugins}`・`scripts/jai/`（JAI の取得・catalog・staging・build の入口）。center・server・ui を import しない。設計は `docs/design/agent-plugins.md`。
- `packages/protocol/`: desktop・server 共通のメッセージ仕様と TS 型。雛形のみ。
- `docs/`: 共通資料。`concept.md`（概念、設計判断の前提） / `protocol.md` / `handoff.md`。
- `packages/memory/`: 外部記憶（Nuxt 4 + MCP server、PostgreSQL + pgvector）。設計は `docs/design/external-memory.md` / `memory-design.md`。
- center は app に同梱（packages/center を bun build --compile、packages/desktop/scripts/build-sidecar.ts）。起動の形は 2 つ: desktop が裏で起こす形（(a)。`packages/desktop/src-tauri/src/center.rs`）と、窓の無い `bantou-center.app` が launchd に常駐する形（(b)。`packages/center-app/`）。設計は `docs/design/center-graphql-server.md`、手順と移行は `docs/ops/center-server.md`。
- `packages/center-app/`: bantou-center.app（Dock に出ない常駐。center を子 process で起動し、launchd に自己登録する。menu bar の「設定」から設定の画面を開く。画面は `ui/` の静的な HTML）。

## desktop と server の関係

- desktop = mac/windows のネイティブアプリ。リモート・ローカルのコーディングエージェントとのやり取りを束ねる窓口（マルチプレクサ）。
- server = linux/mac で動く npm package。desktop からの remote session 起動と remote cap 起動を担当。
- desktop と server の通信方式は未決定。

## 役割分離ルール

- `packages/desktop/` と `packages/server/` の中身を互いに混ぜない。
- 両者に共通するものは root の `docs/` に置く。
- 画面（Nuxt の components / composables / types / api）の共有部品は `packages/ui/` に置く。`packages/ui/` は Tauri の package を import しない。ui 内の file が `~/tauri` を import する形で、利用側 project の `src/tauri/`（desktop では Tauri 実装）に解決させる。desktop 固有の部分（`pages/index.vue`・`AppHeader`・`src/tauri/`・Rust）は `packages/desktop/` に残す。

## 資料ポインタ

- 基本方針: Claude Code の hooks を設計の前提にしない（例外は利用者の判断）。`docs/concept.md` の原則 7。今の使用は `docs/design/hooks-inventory.md`。
- `packages/desktop/README.md`: bantou-desktop の概要・インストール・Dev。
- `packages/desktop/CLAUDE.md`: E2E（test 用 browser、remote の Linux host が標準）・Review check・Release 手順。
- `docs/protocol.md`: work session と bantou のメッセージ仕様。
- `docs/handoff.md`: 開発引き継ぎメモ（Lessons 節を含む）。
- `packages/server/README.md`: bantou-server の概要。
- `docs/ops/install-layout.md`: Server と Center の設置契約（実行 user `bantou`、HOME は `/opt/bantou/server` と `/opt/bantou/center`）・移行・rollback・実装が要る箇所。

## publish 方針（確定事項）

- 主リポは GitHub `unagents/bantou`。Gitea は pull mirror（読み取り専用）。
- Homebrew tap は別リポ `unagents/homebrew-tap`（`brew tap unagents/tap`）。
- 正本 `packages/desktop/Casks/bantou.rb` から `packages/desktop/scripts/publish-cask.sh` が tap リポの `Casks/bantou.rb` を API 更新する。
- dmg は GitHub Releases に置く。
- server は npm package `bantou` として公開 npm へ publish する。

## 注意

- `packages/desktop/` 配下のコマンド（bun、cargo、tauri build、rsync）は `packages/desktop/` で実行する。
- workspace は root `package.json` の `packages/*`（bun）。`bun install` は repo root で行う。
- npm package `bantou`（`packages/server/`）の protocol 依存は workspace 経由（`^0.2.0`）。desktop の package 名は `bantou-desktop`（server と名前が衝突するため）。
