# 現行28分類と新設計の対応

[現行利用箇所の監査・コード参照](./bantou-agent-current-usage.md) と同じ番号・機能名・順序で対応を整理する。

| # | 元の機能名 | 新設計での対応 |
|---:|---|---|
| 1 | 使えるかの確かめ | `LoadAgent`・可用性確認 |
| 2 | モデルの一覧 | `agent.listModels()` |
| 3 | 対話の起動 | `createKuroco()` |
| 4 | 続きから・新しい会話の id | `resume`・`sessionId` |
| 5 | 逐次出力・確定・Tool・task | `query()` の出力 |
| 6 | 会話の id の知らせ | 各message共通の `sessionId` |
| 7 | 状態 | `query()` の出力（具体のmessage定義は未確定） |
| 8 | 発言・追加の発言・添付 | `query({ prompt })` |
| 9 | 最初の発言 | Bantouの既存処理・`query()` |
| 10 | 中断 | `abort()` |
| 11 | 承認・質問・計画 | `canUseTool` |
| 12 | 許可の mode の変更 | `permissionMode` を指定して再生成 |
| 13 | モデルの変更 | `model` を指定して再生成 |
| 14 | 停止・起こし直し・眠り・リセッション | 実行終了・再生成 |
| 15 | 予期しない終了からの復帰 | Bantouの復帰処理 |
| 16 | 使用量 | `query()` の出力（具体のmessage定義は未確定） |
| 17 | 追加指示・MCP | `systemPrompt`・`mcpServers` |
| 18 | Worker の実行・構造化結果 | `query()`・`outputFormat`・`result` |
| 19 | Worker の中止・時間切れ | `abort()`・Bantouのタイマー |
| 20 | 子の終わりを待つ | 出力ストリーム終端 |
| 21 | 診断の記録 | Bantouの既存ログ処理 |
| 22 | 残った実行の後始末 | 各プラグイン内部 |
| 23 | 一時チャット | `createKuroco()` |
| 24 | ログイン | 既存認証処理 |
| 25 | 資格情報の投入 | 既存資格情報管理 |
| 26 | 履歴の取り込み | 既存履歴処理 |
| 27 | エージェント固有の起動の設定 | 既存起動設定（新I/Fでの受け渡し方法は未確定） |
| 28 | 画面（UI・Web・Desktop） | 既存GraphQL・Hub |

[実行設計](./bantou-agent-class-design.md)に生成引数を定義する。
