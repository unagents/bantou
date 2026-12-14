import { z } from "zod";

/** OpenSpec の `list`（artifact requirement）が返す、requirement の導出済みの status（札に出す値）。 */
export const CHANGE_STATUSES = ["doing", "plan", "todo", "done"] as const;
export type ChangeStatus = (typeof CHANGE_STATUSES)[number];

/** changes 一覧の 1 行 = 依頼（requirement）1 件。status は list の導出済みの値（知らない値は無し）。 */
export type SessionChange = { requirementId: string; name: string; title?: string };
export type SessionChangeWithStatus = SessionChange & { status?: ChangeStatus };

/** `list` が返す requirement の 1 行（center が読む項目だけ。未知の項目は無視する）。 */
export type ListedRequirement = {
  id: string;
  title?: string | null | undefined;
  /** 導出済みの status（todo / plan / doing / done / draft / archived など。知らない値・文字列でない値もそのまま持つ）。 */
  status?: unknown;
  change?: string | undefined;
  /** 属する store（複数在れば 2 つ以上）。 */
  store: string[];
  schema?: string | null | undefined;
  /** ミリ秒。 */
  updatedAt?: number | null | undefined;
  /** change の成果物と状態の語。list が答えた鍵の順のまま。 */
  artifacts?: [string, unknown][] | undefined;
};

const requirementList = z.object({
  requirements: z.array(
    z.object({
      id: z.string(),
      change: z.string().optional(),
      title: z.string().nullish(),
      status: z.unknown().optional(),
      store: z.array(z.string()).optional(),
      schema: z.string().nullish(),
      updatedAt: z.number().nullish(),
      artifacts: z.record(z.string(), z.unknown()).nullish(),
    }),
  ),
});

/** `list`（artifact requirement）の答えの text を読む。読めなければ throw（呼び側が文を足す）。 */
export function parseRequirementList(text: string): ListedRequirement[] {
  return requirementList.parse(JSON.parse(text)).requirements.map(({ artifacts, store, ...row }) => ({
    ...row,
    store: store ?? [],
    ...(artifacts ? { artifacts: Object.entries(artifacts) } : {}),
  }));
}

const isChangeStatus = (value: unknown): value is ChangeStatus => (CHANGE_STATUSES as readonly unknown[]).includes(value);

/** 依頼の status の語（list の status。無い・空は draft）。binone の `state()` と同じ。 */
export function statusWordOf(row: Pick<ListedRequirement, "status">): string {
  return typeof row.status === "string" && row.status !== "" ? row.status : "draft";
}

/**
 * changes 一覧の行: 依頼 1 件 1 行、`list` の順のまま。change の無い依頼は出さない（下書きは list の filter が除く）。
 * 札の status はその依頼自身の導出済みの値（まとめない）。知らない値は無し。
 */
export function changesOf(requirements: ListedRequirement[]): SessionChangeWithStatus[] {
  const rows: SessionChangeWithStatus[] = [];
  for (const { id, change, title, status } of requirements) {
    if (!change) continue;
    rows.push({
      requirementId: id,
      name: change,
      ...(title ? { title } : {}),
      ...(isChangeStatus(status) ? { status } : {}),
    });
  }
  return rows;
}
