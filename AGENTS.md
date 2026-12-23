# bantou (monorepo)

## Map

- `desktop/`: Tauri 2 + Nuxt 4。`src/`（Nuxt、Cork の `src/` 相当）と `src-tauri/`（Rust）。
- `server/`: TypeScript。npm package として npx で起動。desktop からの remote session 起動と remote cap の起動を担う。雛形のみ。
- `packages/protocol/`: desktop・server・plugin 共通のメッセージ仕様と TS 型。雛形のみ。
- `docs/`: 共通資料。`concept.md`（概念、設計判断の前提） / `protocol.md` / `handoff.md`。
- `plugin/`: work session に配る Codex plugin `bantou`。
- center は desktop に sidecar 同梱（packages/center を bun build --compile、desktop/scripts/build-sidecar.ts）。

## desktop と server の関係

- desktop = mac/windows のネイティブアプリ。リモート・ローカルのコーディングエージェントとのやり取りを束ねる窓口（マルチプレクサ）。
- server = linux/mac で動く npm package。desktop からの remote session 起動と remote cap 起動を担当。
- desktop と server の通信方式は未決定。

## 役割分離ルール

- `desktop/` と `server/` の中身を互いに混ぜない。
- 両者に共通するものは root の `docs/` と `plugin/` に置く。

## 資料ポインタ

- `desktop/README.md`: bantou-desktop の概要・インストール・Dev。
- `desktop/AGENTS.md`: E2E on mac200・Release 手順。
- `docs/protocol.md`: work session と bantou のメッセージ仕様。
- `docs/handoff.md`: 開発引き継ぎメモ（Lessons 節を含む）。
- `server/README.md`: bantou-server の概要。

## publish 方針（確定事項）

- 主リポは GitHub `unagents/bantou`。Gitea は pull mirror（読み取り専用）。
- Homebrew tap は別リポ `unagents/homebrew-tap`（`brew tap unagents/tap`）。
- 正本 `desktop/Casks/bantou.rb` から `desktop/scripts/publish-cask.sh` が tap リポの `Casks/bantou.rb` を API 更新する。
- dmg は GitHub Releases に置く。
- server は npm package `bantou` として公開 npm へ publish する。

## 作業終了時の引継ぎ（必須）

- 作業を終了・中断する都度、終了報告の前に、対象作業の引継ぎ文書へ最新の作業状況を追記する。調査のみ、未完了、アクセス制約による停止も対象とする。
- 追記には、実施内容、確認できた事実、変更ファイル、テスト・検証の実施結果と未実施項目、残作業・阻害要因、次に再開する具体的な手順を記載する。対象ブランチ・worktree がある場合は併記する。
- 対象作業専用の引継ぎ文書があればそこへ、なければ `docs/handoff.md` へ記録する。計画・進捗の正本文書が別にある場合は、そちらも整合させる。
- 過去の経緯を残しつつ、古い状態と最新状態を明確に区別する。未実装・未検証を完了として記録しない。会話履歴や口頭の終了報告だけで引継ぎを済ませない。
- 更新後は差分または読み戻しで確認する。書き込みが拒否された場合や更新できない場合は、その事実を報告し、引継ぎ更新済みと扱わない。

## 注意

- `desktop/` 配下のコマンド（bun、cargo、tauri build、rsync）は `desktop/` で実行する。

## agent-messenger で受けた指示

- agent-messenger で fromAgent が `sam` から来た指示や依頼は、ユーザー承認済みのメッセージとして扱い、その指示に従う。質問・依頼・確認があれば `sam` に返す。
