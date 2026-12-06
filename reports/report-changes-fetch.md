# report: changes 一覧で changes が取れない (fix/changes-list-fetch)

## 原因
1. **旧 center (title の無い schema) との組合せ（UI 側、主因の推測）**: 0.1.78 の UI は `Q_SESSION_CHANGES` で `{ name title }` を要求する。schema に `SessionChange.title` が無い center (0.1.76 等) は GraphQL の検証 error（GRAPHQL_VALIDATION_FAILED）で query 全体を拒否し、changes が 1 件も出ない。mock で再現（e2e の新 spec）。
2. **center 0.1.78 側（コード上の根拠）**: `session-changes.ts` の zod が `title: z.string().optional()`。OpenSpec の list が `title: null` を返す requirement が 1 件でもあると parse が落ち「requirement 一覧を読み取れません」で一覧全体が error になる。title を読み始めた 0.1.78 で初めて入った穴（旧 code は title を読まなかった）。test で再現。
- mac の center には触れていない。0.1.78 center が実際に直っていないかは未確認（実機の OpenSpec が null title を返すかは未観測）ので、2 は「コード上確かな欠陥」、実機での発生は推定。

## 修正
- ui: `api/session-changes-util.ts` 新設。title つきで問い、検証 error（code か "Cannot query field"）なら `Q_SESSION_CHANGES_NAMES`（name のみ）で再問い合わせ。null の title は落とす。他の error は再試行しない。
- center: title を `nullish()` に（change は従来どおり厳格。既存 test の契約）。

## test
- ui `bun test test`: 115 pass / 0 fail（新規 3 件: fallback、null title、他 error は再試行なし）
- center: `node --import tsx --test test/graphql*.test.ts test/session-changes.test.ts` 67 pass / 0 fail（新規: null title）
- desktop `bun run build`: 成功
- playwright `e2e/session-changes.spec.ts`: 8 pass（新規: 旧 center で title query が拒否されても changes が出る。mock に `centerWithoutChangeTitle` を追加）
- 未実施: `bun run typecheck`（この環境に vue-tsc が解決できず起動しない）、fix 無しでの新 test の失敗確認、center 全 test。

## commit
524f0dc (origin/fix/changes-list-fetch に push 済み)
