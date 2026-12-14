import { z } from "zod";
import { OpenspecFailure, type OpenspecSession } from "./openspec-session.js";
import { parseRequirementList, type ListedRequirement } from "./session-requests.js";

/**
 * 依頼の詳細・成果物・削除が OpenSpec MCP の答えを読む部分（binone の server: openspec.rs・detail.rs の読み方と同じ規則）。
 * store は session の名前（1 つ）。答えは残さない。
 */

/** 依頼の詳細・成果物・削除の失敗。GraphQL では `extensions.code`・`reason`・`missing` になる。 */
export type RequestErrorCode = "NOT_FOUND" | "BAD_USER_INPUT" | "EXTERNAL_UNAVAILABLE" | "OUTCOME_UNKNOWN";
export type RequestErrorReason = "not_deletable" | "multiple_stores" | "change_shared" | "delete_failed" | "outcome_unknown" | "unsupported_by_openspec_mcp";

export class RequestError extends Error {
  readonly code: RequestErrorCode;
  readonly reason: RequestErrorReason | undefined;
  /** reason が unsupported_by_openspec_mcp の時: OpenSpec MCP に無い道具。 */
  readonly missing: string[] | undefined;

  constructor(code: RequestErrorCode, message: string, extra: { reason?: RequestErrorReason; missing?: string[]; cause?: unknown } = {}) {
    super(message, extra.cause === undefined ? undefined : { cause: extra.cause });
    this.name = "RequestError";
    this.code = code;
    this.reason = extra.reason;
    this.missing = extra.missing;
  }
}

/** 読めなかった情報の 1 行（binone の missing_sources）。 */
export type MissingSource = {
  service: string;
  kind: string;
  detail: string;
  /** 読めなかった項目（body・artifact・history など。供給元ごと読めない時は無し）。 */
  item: string | null;
  reason: string | null;
  /** item が artifact の行で、capability を取れなかった成果物の名前。 */
  artifact: string | null;
};

export const BODY_ITEM = "body";
export const ARTIFACT_ITEM = "artifact";
export const HISTORY_ITEM = "history";
/** `list` から読む項目（読めない時の行の item）。 */
export const LIST_ITEMS = "title, status, store, kind, tags, change, updatedAt";

/** 失敗の kind の語（binone の error kind）。 */
export function kindOf(failure: OpenspecFailure): string {
  switch (failure.kind) {
    case "unavailable":
    case "lost":
      return "external_unavailable";
    case "tool_failed":
      return "external_tool_failed";
    case "not_supported":
      return "unsupported_by_openspec_mcp";
    case "bad_answer":
      return "external_bad_answer";
  }
}

/** OpenSpec MCP の失敗を、GraphQL の失敗にする。 */
export function toRequestError(failure: OpenspecFailure, doing: string): RequestError {
  if (failure.kind === "not_supported") {
    return new RequestError("EXTERNAL_UNAVAILABLE", `OpenSpec MCP に ${failure.missing.join("・")} が無いため、${doing}できません`, {
      reason: "unsupported_by_openspec_mcp",
      missing: failure.missing,
      cause: failure,
    });
  }
  return new RequestError("EXTERNAL_UNAVAILABLE", `OpenSpec MCP で${doing}できません: ${failure.message}`, { cause: failure });
}

/** 想定外の失敗（OpenspecFailure でない）はそのまま返し、OpenspecFailure なら変換する。 */
export function asRequestError(e: unknown, doing: string): unknown {
  return e instanceof OpenspecFailure ? toRequestError(e, doing) : e;
}

const bad = (tool: string, detail: string, cause?: unknown): OpenspecFailure =>
  new OpenspecFailure("bad_answer", `OpenSpec MCP の ${tool} の答えを読めない: ${detail}`, { tool, ...(cause === undefined ? {} : { cause }) });

function parseJson<T>(tool: string, text: string, read: (value: unknown) => T): T {
  try {
    return read(JSON.parse(text));
  } catch (cause) {
    throw bad(tool, cause instanceof Error ? cause.message : String(cause), cause);
  }
}

/** store の requirement を全て読む（draft も含む。順は list の順）。 */
export async function listRequirements(openspec: OpenspecSession, store: string): Promise<ListedRequirement[]> {
  const text = await openspec.call("list", { store, artifact: "requirement" });
  return parseJson("list", text, () => parseRequirementList(text));
}

const requirementShow = z.object({
  requirements: z.array(z.object({ id: z.string(), title: z.string().nullish(), change: z.string().nullish(), updatedAt: z.number().nullish(), body: z.string().default("") })),
});
export type RequirementDoc = { id: string; title?: string | null | undefined; change?: string | null | undefined; updatedAt?: number | null | undefined; body: string };

/** requirement 1 件の `show`（id 指定）。答えに id の依頼が無ければ undefined。 */
export async function showRequirement(openspec: OpenspecSession, store: string, id: string): Promise<RequirementDoc | undefined> {
  const text = await openspec.call("show", { store, artifact: "requirement", id });
  return parseJson("show", text, () => requirementShow.parse(JSON.parse(text)).requirements.find((doc) => doc.id === id));
}

const changeStatusAnswer = z.object({
  changeName: z.string(),
  artifacts: z.array(z.object({ id: z.string(), status: z.string() })).default([]),
  changeRoot: z.string().nullish(),
  artifactPaths: z.record(z.string(), z.object({ outputPath: z.string().default(""), existingOutputPaths: z.array(z.string()).default([]) })).default({}),
});
export type ChangeStatusAnswer = z.infer<typeof changeStatusAnswer>;

/** requirement の change の `status`（requirement の uuid を渡す）。成果物は答えの順のまま。 */
export async function readChangeStatus(openspec: OpenspecSession, store: string, requirement: string): Promise<ChangeStatusAnswer> {
  const text = await openspec.call("status", { store, requirement, args: ["--json"] });
  return parseJson("status", text, () => changeStatusAnswer.parse(JSON.parse(text)));
}

/** 成果物の文書の構成。 */
export type Documents = { kind: "single" } | { kind: "capabilities"; list: string[] } | { kind: "unreadable"; why: string };

/**
 * 成果物の outputPath・changeRoot・existingOutputPaths（status の答え）から、文書の構成を取る（binone: documents_of）。
 * glob（`*` を含む）でなければ 1 文書。glob なら capability ごとの文書: file の路から `<changeRoot>/<glob の前の dir>` と最後の部分（file 名）を除いた物が capability。
 * 並べ替えず、重複は最初の位置で 1 つ。
 */
export function documentsOf(outputPath: string, changeRoot: string | null | undefined, existingOutputPaths: string[]): Documents {
  const star = outputPath.indexOf("*");
  if (star < 0) return { kind: "single" };
  const before = outputPath.slice(0, star);
  const base = before.slice(0, before.lastIndexOf("/") + 1);
  if (!changeRoot) return { kind: "unreadable", why: "`status` に changeRoot が無い" };
  if (existingOutputPaths.length === 0) return { kind: "unreadable", why: "`status` の file の一覧が空（または無い）" };
  const prefix = `${changeRoot.replace(/\/+$/, "")}/${base}`;
  const found: string[] = [];
  for (const file of existingOutputPaths) {
    if (!file.startsWith(prefix)) return { kind: "unreadable", why: `file の路 ${JSON.stringify(file)} が ${JSON.stringify(prefix)} の下にない` };
    const rest = file.slice(prefix.length);
    const slash = rest.lastIndexOf("/");
    const capability = slash >= 0 ? rest.slice(0, slash).replace(/^\/+|\/+$/g, "") : "";
    if (capability === "") return { kind: "unreadable", why: `file の路 ${JSON.stringify(file)} から capability が取れない` };
    if (!found.includes(capability)) found.push(capability);
  }
  return { kind: "capabilities", list: found };
}

const artifactShow = z.object({ body: z.string() });

/** change の成果物 1 文書の `show`。body の無い答えは読めない答え（空の文書ではない）。 */
export async function documentText(openspec: OpenspecSession, store: string, change: string, artifact: string, capability?: string): Promise<string> {
  const text = await openspec.call("show", { store, change, artifact, ...(capability === undefined ? {} : { capability }) });
  return parseJson("show", text, () => artifactShow.parse(JSON.parse(text)).body);
}

/** archive 済みの change の依頼か（list の status の語が archived）。 */
export const isArchived = (row: Pick<ListedRequirement, "status">): boolean => row.status === "archived";

/** `list` の status が draft / todo の時だけ消せる（status が無い・空は消せない）。 */
export function isDeletableRow(requirement: Pick<ListedRequirement, "status">): boolean {
  const { status } = requirement;
  return typeof status === "string" && status.trim() !== "" && (status === "draft" || status === "todo");
}

/** list の artifacts の状態の語（文字列でなければ JSON の形のまま）。 */
export const wordOf = (value: unknown): string => (typeof value === "string" ? value : JSON.stringify(value));

const schemaList = z.array(z.object({ name: z.string(), artifacts: z.array(z.string()).default([]) }));

/** store の schema（protocol）の成果物の並び。archive 済みの change の成果物の並べ順に使う。 */
export async function listSchemas(openspec: OpenspecSession, store: string): Promise<{ name: string; artifacts: string[] }[]> {
  const text = await openspec.call("schemas", { store });
  return parseJson("schemas", text, () => schemaList.parse(JSON.parse(text)));
}
