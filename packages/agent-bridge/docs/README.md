# Agent Bridge 共通規約

このディレクトリを、Bantou のエージェントプラグインが Center／Server と共有する契約の正本とする。契約はすべてのプロバイダーに共通で、接続方法などの個別仕様は各プラグイン側に置く。

| 規約 | 内容 |
| --- | --- |
| [リセッション](resession.md) | 開始・確定・失敗、引継ぎ、Desktop／Web の表示境界 |

既存の実行インターフェース: [runtime/contract.ts](../src/runtime/contract.ts)。規約を足した時点で未実装の経路は、実装と試験が済むまで対応済みと表記しない。
