// The request detail's pure parts: what each item shows, what an unreadable one says, how the artifacts are laid out.
// Nothing here talks to the center; the screens call these and the API separately. Moved from binone's
// client/app/utils/requests.ts for the detail (no dependency on it), onto the center's `SessionRequestDetail`.
// Pure (no Tauri / Nuxt import), tested on its own.
import type { RequestArtifact, RequestHistoryEntry, RequestMissingSource, RequestStep, SessionRequestDetail } from "../types";

/** What is shown in place of a body that cannot be read, when no reason is known (not an empty body). */
export const BODY_UNREADABLE_TEXT = "本文を取り出せません（openspec-mcp に本文を読む口がありません）";

/** The body could not be read: the center gave none (`null`), or a row of the missing sources says so. */
export function isBodyUnreadable(detail: Pick<SessionRequestDetail, "body" | "missingSources">): boolean {
  return detail.body === null || detail.missingSources.some((s) => s.item === "body");
}

const BODY_REASON_TEXT: Record<string, string> = {
  change_not_set: "change が未記入のため、openspec-mcp から本文を読めません",
  show_unsupported: "接続先の openspec-mcp が、本文を読む操作（show）に未対応です",
  not_found: "openspec-mcp に、この依頼の本文が見つかりません",
  unavailable: "openspec-mcp に届かないため、本文を読めません",
};

/** The sentence for a reason the center gives on a missing source; `undefined` for none or one not known here. */
export function missingReasonText(reason: string | null | undefined): string | undefined {
  return reason ? BODY_REASON_TEXT[reason] : undefined;
}

/**
 * The sentence for a body that cannot be read, by the reason on the `body` item of `missingSources`. No reason, or one not
 * known here: "本文を取り出せません" with the center's `detail` (the old sentence when there is no `detail` either).
 */
export function describeBodyUnreadable(sources: readonly RequestMissingSource[] | null | undefined): string {
  const source = (sources ?? []).find((s) => s.item === "body");
  const known = missingReasonText(source?.reason);
  if (known) return known;
  const detail = source?.detail?.trim();
  return detail ? `本文を取り出せません（${detail}）` : BODY_UNREADABLE_TEXT;
}

/** The words for an item of the managed ones (protocol, project, kind, tags) that could not be read. */
export const MANAGED_UNREADABLE_TEXT = "読めません";

/** What one of the managed items shows: the value, an empty one, or "not readable". */
export type ManagedItem = { kind: "value"; text: string } | { kind: "empty"; text: string } | { kind: "unreadable"; text: string };

export interface ManagedView {
  protocol: ManagedItem;
  project: ManagedItem;
  kindItem: ManagedItem;
  tags: ManagedItem[];
  tagsUnreadable: boolean;
}

/**
 * The managed items. When the body could not be read (a `body` row in the missing sources, or no body), or the center gave
 * the title as `null` (the request could not be drawn), they are "読めません", never empty. A request that was read but has
 * no frontmatter has them empty (`—`, `未設定` for the protocol).
 */
export function managedView(detail: Pick<SessionRequestDetail, "title" | "body" | "missingSources" | "protocol" | "project" | "kind" | "tags">): ManagedView {
  const unreadable = isBodyUnreadable(detail) || detail.title === null;
  const bad: ManagedItem = { kind: "unreadable", text: MANAGED_UNREADABLE_TEXT };
  const text = (v: string | null | undefined, empty: string): ManagedItem => {
    if (unreadable) return bad;
    return v === "" || v === null || v === undefined ? { kind: "empty", text: empty } : { kind: "value", text: v };
  };
  const tagsUnreadable = unreadable || !Array.isArray(detail.tags);
  return {
    protocol: text(detail.protocol, "未設定"),
    project: text(detail.project, "—"),
    kindItem: text(detail.kind, "—"),
    tags: tagsUnreadable ? [] : (detail.tags ?? []).map((t) => ({ kind: "value" as const, text: t })),
    tagsUnreadable,
  };
}

/** `null` is a title that could not be read; an empty one is a requirement without a title (`（無題）`). */
export function titleState(title: string | null | undefined): "unreadable" | "untitled" | "titled" {
  if (title === null || title === undefined) return "unreadable";
  return title === "" ? "untitled" : "titled";
}

/** The lane to show: none when the center gave none (`null`: it could not be read). */
export function laneShown(detail: Pick<SessionRequestDetail, "lane">): string | null {
  return detail.lane ?? null;
}

export function formatDateTime(at: number | string | null | undefined): string {
  const ms = typeof at === "string" ? Date.parse(at) : at;
  if (typeof ms !== "number" || !Number.isFinite(ms)) return "—";
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const SERVICE_NAMES: Record<string, string> = { bantou: "bantou", open_spec: "openspec", openspec: "openspec", memory: "memory" };

/**
 * Sources the center could not read (the history row is the name and the detail only: no reason of its own). They are shown by name and cause, never as an empty value: "nothing happened" and
 * "could not look" are different. When the center gives a reason known here, the cause is the same sentence the body's
 * place shows (`describeBodyUnreadable`), so the two never disagree; without one, the cause is told from the kind.
 */
export function describeMissingSource(source: RequestMissingSource): { name: string; reason: string; detail: string } {
  // An artifact row: the same sentence as the artifact area, which already carries the detail.
  if (source.item === ARTIFACT_ITEM) {
    const service = SERVICE_NAMES[source.service] ?? source.service;
    return { name: source.artifact ? `${service}（${source.artifact}）` : service, reason: describeArtifactUnreadable(source), detail: "" };
  }
  // There is nothing to read the history from (design Decision 14): not a failure of a source.
  if (source.item === "history" && source.reason === "no_source") {
    return { name: "履歴", reason: "", detail: source.detail };
  }
  // The reasons are the body's: on another item (the title...) they would say the body is unreadable.
  const reason =
    (source.item === "body" ? missingReasonText(source.reason) : undefined) ??
    (source.kind === "external_unavailable"
      ? "未接続（届きません）"
      : source.kind === "invalid_input" || source.kind === "not_found"
        ? "未対応（この情報を返せません）"
        : source.kind === "external_outcome_unknown"
          ? "結果が分かりません"
          : "読み出しに失敗しました");
  return { name: SERVICE_NAMES[source.service] ?? source.service, reason, detail: source.detail };
}

// -- steps and history (the center has no source for either: it says so, and makes nothing up) -----------------------

/** The step area's sentence: the protocol's steps cannot be read (OpenSpec MCP's `list` has no list of steps). */
export const STEPS_NO_SOURCE_TEXT = "protocol の手順を読む元がありません（openspec-mcp は手順の一覧を返しません）";

/** The history area's sentence when the center gave no row: nothing to read it from (never "履歴はまだありません"). */
export const HISTORY_NO_SOURCE_TEXT = "履歴を取り出せる元がありません（bantou は依頼ごとの履歴を持たず、openspec-mcp にも履歴がありません）";

/** The history area's sentence: the center's detail on its `history` row as it is (once, no brackets around it), else the fixed one. */
export function describeHistoryNoSource(sources: readonly RequestMissingSource[] | null | undefined): string {
  const row = (sources ?? []).find((s) => s.item === "history");
  const detail = row?.detail?.trim();
  return detail ? detail : HISTORY_NO_SOURCE_TEXT;
}

/** Newest first, whatever order the center sent (a stable sort on the time). */
export function newestFirst(history: readonly RequestHistoryEntry[]): RequestHistoryEntry[] {
  return history
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => b.entry.atMs - a.entry.atMs || a.index - b.index)
    .map(({ entry }) => entry);
}

/** The step the request is at: the first active one, else the first pending one; none if there are no steps. */
export function currentStep(steps: readonly RequestStep[]): RequestStep | null {
  const ordered = [...steps].sort((a, b) => a.position - b.position);
  return ordered.find((s) => s.status === "active") ?? ordered.find((s) => s.status === "pending") ?? null;
}

export function stepStatusText(status: RequestStep["status"]): string {
  return status === "done" ? "完了" : status === "active" ? "進行中" : "これから";
}

/** The sentence of the always-shown notice for the operations this screen does not have (no binone operation names). */
export const UNSUPPORTED_OPERATIONS_TEXT = "承認・修正の指示・質問への回答: この画面では未対応です";

// -- artifacts ----------------------------------------------------------------------------------------------------

/** The generic mark of an artifact row in `missingSources`; which artifact is in the row's `artifact`, when it has one. */
export const ARTIFACT_ITEM = "artifact";

/** The rows of `missingSources` of the artifacts, named or not. Only those warn in the artifact area. */
export function missingArtifactSources(sources: readonly RequestMissingSource[]): RequestMissingSource[] {
  return sources.filter((s) => s.item === ARTIFACT_ITEM);
}

/**
 * Why an artifact could not be read, as one sentence. `null`: the center gave no `artifacts` and no row says why. A row: by its
 * reason (`unavailable`: openspec-mcp not reached; `unreadable`: it answered but it could not be read), with the row's detail
 * as it is. A row with no name (the status could not be read) says "成果物" (all of them). The same sentence is used in the
 * artifact area and in the list at the top.
 */
export function describeArtifactUnreadable(source: RequestMissingSource | null): string {
  if (!source) return "center が成果物の情報を返していません（成果物を読めていません）";
  const name = source.artifact || "成果物";
  const object = source.artifact ? `${name} を` : "成果物を";
  const head =
    source.reason === "unavailable"
      ? `openspec-mcp に届かないため、${object}読めません`
      : source.reason === "unreadable"
        ? `openspec-mcp は答えましたが、${object}読めませんでした`
        : `${object}読めません`;
  const detail = source.detail?.trim();
  return detail ? `${head}（${detail}）` : head;
}

/**
 * Whether the frame and the card show an approval: only an approved one with a day, as written. An approval without a day
 * is not shown (the center sends one only when the document's frontmatter has the approval and a real day).
 */
export type ApprovalShown = { shown: true; approvedAt: string } | { shown: false };

export function approvalShown(entry: { approval?: RequestArtifact["approval"] | null } | null | undefined): ApprovalShown {
  const approval = entry?.approval;
  if (approval?.approved === true && typeof approval.approvedAt === "string" && approval.approvedAt !== "") {
    return { shown: true, approvedAt: approval.approvedAt };
  }
  return { shown: false };
}

/** The words of a shown approval, one place for the frame and the card (the day as written). */
export function approvalText(approvedAt: string): string {
  return `承認済み（承認日 ${approvedAt}）`;
}

/** A document that is there (frame and card): its name, its capability when it has one, and whether an approval is shown. No status word. */
export interface AreaDocument {
  name: string;
  capability?: string;
  approval: ApprovalShown;
}

/** An artifact not there yet, with OpenSpec MCP's status word as it is. */
export interface AreaAbsent {
  name: string;
  capability?: string;
  status: string;
}

/**
 * What the artifact area shows, decided at once from the whole `artifacts`:
 * - `noField`: the center did not read the artifacts (`null`); the rows say why (`unreadable`), else a sentence of ours.
 * - `documents`: the entries that are there, in the order of the answer.
 * - `absent`: the entries not there yet, with their words, in the order of the answer.
 * - `unreadable`: the rows of the artifacts that could not be read, named or not (shown even with documents).
 * - `unset`: no entry, no row, and the request has no change.
 * - `empty`: no entry, no row, and the request has a change (no artifact yet).
 */
export interface ArtifactArea {
  noField: boolean;
  documents: AreaDocument[];
  absent: AreaAbsent[];
  unreadable: RequestMissingSource[];
  unset: boolean;
  empty: boolean;
}

function withCapability<T extends object>(base: T, capability: string | null | undefined): T & { capability?: string } {
  return capability ? { ...base, capability } : base;
}

/** The artifact area by the reading order: from the whole `artifacts`. */
export function artifactArea(detail: Pick<SessionRequestDetail, "change" | "missingSources" | "artifacts">): ArtifactArea {
  const none: ArtifactArea = { noField: false, documents: [], absent: [], unreadable: [], unset: false, empty: false };
  const unreadable = missingArtifactSources(detail.missingSources ?? []);
  if (!Array.isArray(detail.artifacts)) return { ...none, noField: true, unreadable };
  const documents: AreaDocument[] = [];
  const absent: AreaAbsent[] = [];
  for (const entry of detail.artifacts) {
    if (entry.present) documents.push(withCapability({ name: entry.name, approval: approvalShown(entry) }, entry.capability));
    else absent.push(withCapability({ name: entry.name, status: entry.status }, entry.capability));
  }
  const any = documents.length > 0 || absent.length > 0 || unreadable.length > 0;
  return { ...none, documents, absent, unreadable, unset: !any && !detail.change, empty: !any && !!detail.change };
}

/** One item of the list of the artifacts' states: the name, the capability when there is one, and the word as it is. */
export interface StatusItem {
  name: string;
  capability?: string;
  status: string;
}

/** The list of the artifacts' states: one item per entry of `artifacts`, the word as OpenSpec MCP gave it. */
export function statusList(detail: Pick<SessionRequestDetail, "change" | "artifacts">): StatusItem[] {
  if (!Array.isArray(detail.artifacts) || !detail.change) return [];
  return detail.artifacts.map((e) => withCapability({ name: e.name, status: e.status }, e.capability));
}

export const itemKey = (item: { name: string; capability?: string | null }) => `${item.name}|${item.capability ?? ""}`;
export const itemLabel = (item: { name: string; capability?: string | null }) => (item.capability ? `${item.name}（${item.capability}）` : item.name);

export interface AreaNote {
  key: string;
  /** true: a warning (could not be read); false: a quiet note (not there yet, no change, no artifact yet). */
  warn: boolean;
  text: string;
}

/** The artifact area's sentences besides the documents. */
export function areaNotes(area: ArtifactArea): AreaNote[] {
  const notes: AreaNote[] = area.unreadable.map((row, i) => ({ key: `unreadable-${i}`, warn: true, text: describeArtifactUnreadable(row) }));
  if (area.noField && !area.unreadable.length) notes.push({ key: "no-field", warn: true, text: describeArtifactUnreadable(null) });
  for (const item of area.absent) notes.push({ key: `absent-${itemKey(item)}`, warn: false, text: `${itemLabel(item)} はまだありません（状態: ${item.status}）。` });
  if (area.unset) notes.push({ key: "unset", warn: false, text: "change が未記入のため、成果物はありません。" });
  if (area.empty) notes.push({ key: "empty", warn: false, text: "成果物はまだありません。" });
  return notes;
}

// -- preview ------------------------------------------------------------------------------------------------------

/**
 * What the preview shows, from the state of fetching an artifact's content: still fetching, the content, or a failure.
 * An empty text is a failure (could not be read), never empty content.
 */
export type PreviewView = { kind: "loading" } | { kind: "content"; text: string } | { kind: "failed"; error: unknown };

export function previewView(state: { pending: boolean; data: { content: string } | null | undefined; error: unknown }): PreviewView {
  if (state.pending) return { kind: "loading" };
  if (state.error) return { kind: "failed", error: state.error };
  const text = state.data?.content;
  if (typeof text === "string" && text.trim() !== "") return { kind: "content", text };
  return { kind: "failed", error: new Error("中身を読めませんでした（空の答えが返りました）") };
}

/** A failed detail / preview call, as the screen reads it (`RequestDetailError`). */
export interface RequestFailure {
  message: string;
  detail?: string;
  code?: string | null;
  reason?: string;
  missing?: string[];
  unsupported?: boolean;
}

/**
 * What a failed detail or preview says: what happened (never an empty detail), and the center's own text under it. An older
 * center says it does not support the detail; a request that is gone says it was not found; OpenSpec MCP not reached, lacking a
 * tool (named) or an unknown outcome are told apart.
 */
export function describeRequestFailure(error: RequestFailure): { title: string; detail: string } {
  const own = (error.detail ?? error.message).trim();
  const title = (() => {
    if (error.unsupported) return error.message;
    if (error.code === "NOT_FOUND") return "この依頼は見つかりません（既に消えているかもしれません）";
    if (error.code === "BAD_USER_INPUT") return "入力に誤りがあり、読めませんでした";
    if (error.code === "OUTCOME_UNKNOWN") return "結果が分かりません";
    if (error.code === "EXTERNAL_UNAVAILABLE") {
      if (error.reason === "unsupported_by_openspec_mcp") {
        const missing = error.missing ?? [];
        return `openspec-mcp が未対応のため、読めません${missing.length ? `（欠けているツール: ${missing.join("、")}）` : ""}`;
      }
      return "openspec-mcp に届かないため、読めません";
    }
    return error.message;
  })();
  return { title, detail: own && own !== title ? own : "" };
}
