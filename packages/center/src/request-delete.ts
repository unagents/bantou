import { OpenspecFailure, withOpenspecSession, type OpenspecOptions, type OpenspecSession } from "./openspec-session.js";
import { RequestError, isDeletableRow, listRequirements, toRequestError } from "./request-openspec.js";

/** 削除した依頼（GraphQL の DeletedSessionRequest）。 */
export type DeletedRequest = { id: string; title: string; change: string | null };

const NOTHING_DELETED = "何も消していません";

/** OpenSpec MCP の `delete`・`change` の答えから id / change の名前を取る（binone: read_answer）。object の項目か、1 語の文字列。空・形の違う答えは読めない答え。 */
function readAnswer(tool: string, key: string, text: string): string {
  const bad = (detail: string) => new OpenspecFailure("bad_answer", `OpenSpec MCP の ${tool} の答えを読めない: ${detail}`, { tool });
  const trimmed = text.trim();
  let value: string;
  if (trimmed.startsWith("{")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw bad("JSON の object でない");
    }
    const item = (parsed as Record<string, unknown> | null)?.[key];
    if (typeof item !== "string") throw bad(`項目 ${key} が文字列でない`);
    value = item.trim();
  } else if (trimmed.startsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (typeof parsed !== "string") throw new Error("not a string");
      value = parsed.trim();
    } catch {
      throw bad("JSON の文字列でない");
    }
  } else if (trimmed.startsWith("[")) {
    throw bad("JSON の配列");
  } else {
    value = trimmed;
  }
  if (value === "") throw bad("空の答え");
  if (/[\s\p{Cc}]/u.test(value)) throw bad("1 つの id・名前でない");
  return value;
}

/** 消す前（一覧を読む・道具を確かめる）に失敗した。何も送っていない。 */
function beforeSending(failure: OpenspecFailure): RequestError {
  if (failure.kind === "not_supported") return toRequestError(failure, "依頼を削除");
  const reached = failure.kind === "unavailable" || failure.kind === "lost";
  return new RequestError(
    "EXTERNAL_UNAVAILABLE",
    reached ? `OpenSpec MCP に届かないため、${NOTHING_DELETED}` : `OpenSpec MCP の一覧を読めないため、${NOTHING_DELETED}: ${failure.message}`,
    { cause: failure },
  );
}

/** 送った後の失敗。送り直さない。 */
function afterSending(failure: OpenspecFailure): RequestError {
  if (failure.kind === "not_supported") return toRequestError(failure, "依頼を削除"); // 呼ぶ前に弾かれた（何も送っていない）
  if (failure.tool === "tools/list") return beforeSending(failure); // 道具の一覧を読む段（送る前）
  if (failure.kind === "tool_failed") {
    return new RequestError("EXTERNAL_UNAVAILABLE", `OpenSpec MCP が削除に失敗しました（一部だけ消えている場合があります）: ${failure.message}`, { reason: "delete_failed", cause: failure });
  }
  return new RequestError("OUTCOME_UNKNOWN", "削除の結果が分かりません（消えたか分かりません）。自動では送り直しません", { reason: "outcome_unknown", cause: failure });
}

async function deleteWith(openspec: OpenspecSession, session: string, id: string): Promise<DeletedRequest> {
  // 直前に list を読み直し、その答えだけで決める
  let rows;
  try {
    rows = await listRequirements(openspec, session);
  } catch (e) {
    if (e instanceof OpenspecFailure) throw beforeSending(e);
    throw e;
  }
  const item = rows.find((row) => row.id === id);
  if (!item) throw new RequestError("NOT_FOUND", `依頼 ${id} は OpenSpec MCP に無い（既に消えています）`);

  if (!isDeletableRow(item)) {
    const shown = typeof item.status === "string" && item.status.trim() !== "" ? `状態: ${item.status}` : "状態が無い";
    throw new RequestError("BAD_USER_INPUT", `todo より先に進んでいるため削除できません（${shown}）。削除できるのは下書きと todo の依頼だけです`, { reason: "not_deletable" });
  }
  if (item.store.length >= 2) {
    throw new RequestError("BAD_USER_INPUT", "複数の store に属しているため削除しませんでした", { reason: "multiple_stores" });
  }
  const change = item.change ? item.change : null;
  if (change) {
    const other = rows.find((row) => row.id !== id && row.change === change);
    if (other) {
      const who = other.title ? other.title : other.id;
      throw new RequestError("BAD_USER_INPUT", `同じ change に別の依頼が紐づいており、一緒に消えてしまうため削除しませんでした（${who}）`, { reason: "change_shared" });
    }
  }

  // 送る。change が在れば change を依頼ごと、無ければ依頼だけ。道具と入力が無ければ送らずに断る。送った後の失敗は送り直さない
  try {
    if (change === null) {
      readAnswer("delete", "id", await openspec.call("delete", { store: session, artifact: "requirement", id }));
    } else {
      readAnswer("change", "change", await openspec.call("change", { store: session, operation: "delete", name: change, requirement: id }));
    }
  } catch (e) {
    if (e instanceof OpenspecFailure) throw afterSending(e);
    throw e;
  }
  return { id, title: item.title ?? "", change };
}

/**
 * 依頼を削除する。直前に `list` を読み直して判断する: status が draft / todo でなければ not_deletable、store が 2 つ以上なら multiple_stores、
 * 同じ change の別の依頼が在れば change_shared。change が在れば `change`（delete、requirement つき）、無ければ `delete`（requirement）を 1 回だけ送る。
 * 送った後の失敗は delete_failed（OpenSpec MCP が失敗を答えた）または outcome_unknown（切れた・読めない答え）で、送り直さない。
 */
export async function deleteRequest(session: string, id: string, options: OpenspecOptions): Promise<DeletedRequest> {
  if (id.trim() === "") throw new RequestError("BAD_USER_INPUT", "依頼の id が空です");
  try {
    return await withOpenspecSession(options, (openspec) => deleteWith(openspec, session, id));
  } catch (e) {
    if (e instanceof OpenspecFailure && e.kind === "unavailable") throw beforeSending(e);
    throw e;
  }
}
