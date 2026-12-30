# JAI連携の方針

2026-12-20決定。Bantouの [エージェント共通化 #2](https://github.com/unagents/bantou/issues/2)、[単一ブリッジへの移行 #21](https://github.com/unagents/bantou/issues/21)、[JAI接続 #7](https://github.com/unagents/bantou/issues/7) の設計を記録する。本書は実装や対応環境の受入完了を宣言するものではない。

## 現在の決定

| 所有者 | 責務 |
| --- | --- |
| JAI（現リポジトリ名 `jai-tui`） | `packages/tui`、`packages/core`、`packages/sdk` の正本、TypeScript SDKとN-API addonのビルド、版と配布。TUIはCoreを直接利用する。 |
| Bantouの `packages/agent-bridge` | `src/plugins/jai` にJAI用アダプタ、`scripts/jai/` に承認済みSDKの取得・版とダイジェストの照合・オフラインモデルカタログ生成・OS/CPU別addonの配置・Bantouビルドへの組み込みを置く。同じ入口をCenterとServerから使う。 |
| Center／Server | Centerは対話・セッション、Serverはワーカー・ジョブを管理する。どちらもBantouの共通ブリッジを使い、JAI取得・ビルド処理を別々に持たない。 |

- 呼び出し経路は **Bantou → JAI用アダプタ → TypeScript SDK → N-API → JAI Core**。BantouはRust Coreの別コピーを管理せず、TUIバイナリや旧JAIホストも実行しない。Bantou自身の障害隔離用の実行子は残す。
- 旧SDK単独リポジトリは統合前の履歴保管。今後の取得元・ビルド元・公開先にしない。Bantou側のインストールで同名の公開レジストリにフォールバックしない。
- 実SDKは認可された経路の固定Releaseアセットから取得する。秘密値、非公開アセット、非公開配布先URLはこの公開リポジトリや公開ログ・配布物に置かない。公開Actionsは合成fixtureで契約を検証。本物のBun Center／Node・Nitro Serverは認可済み環境で検証する。
- OS／CPUの対応は**固定したSDKアセットに実際に同梱され、Bantou成果物で試験済みの組み合わせだけ**とする。最新Releaseを無条件に採用しない。JAIが未導入または非対応なら理由を示してJAIだけを無効化する。

## 今後の方針

- 当面はリポジトリ名を `jai-tui` のまま運用する。内部は既にモノレポなので、まずREADMEで「JAI本体・TUI・TS SDKのモノレポ」と伝える。TypeScriptを使っていることよりSDKとしての役割を表すため、上流のディレクトリ名は `packages/sdk` を維持する。
- SDKをTUIと並ぶ主要な入口として公開案内する段階で、リポジトリ名を `jai` にするか再検討する。今回のBantou統合には混ぜない。改名する場合はRelease取得先、Homebrew tap、直接配置版の更新、SDK取得設定、ドキュメントとリンクを洗い出す。旧版からの更新とBantouの認可済みビルドを実際に検証し、名前変更とパッケージ名変更を同時に強制しない。
