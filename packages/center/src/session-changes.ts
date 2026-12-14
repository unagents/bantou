import { OpenspecFailure, withOpenspecSession, type OpenspecOptions } from "./openspec-session.js";
import { changesOf, parseRequirementList, type SessionChange, type SessionChangeWithStatus } from "./session-requests.js";

export { CHANGE_STATUSES, type ChangeStatus, type SessionChange, type SessionChangeWithStatus } from "./session-requests.js";

/** The changes of a session (requirement id, name and title), without the status. */
export async function listSessionChanges(session: string, options: OpenspecOptions): Promise<SessionChange[]> {
  return (await listSessionChangesWithStatus(session, options)).map(({ status: _status, ...change }) => change);
}

/** One row per request (requirement) of a session, in the order of the list, each with its own status (absent when the list gives no known status). */
export async function listSessionChangesWithStatus(session: string, options: OpenspecOptions): Promise<SessionChangeWithStatus[]> {
  const result = await withOpenspecSession(options, async (openspec) => {
    try {
      return await openspec.callRaw("list", {
        store: session,
        artifact: "requirement",
        filter: { key: "status", value: "draft", not: true },
      });
    } catch (cause) {
      throw new Error("OpenSpec MCP の requirement 一覧を取得できません", { cause });
    }
  }).catch((failure: unknown) => {
    // つなげなかった時も、SDK の例外を cause にして同じ文で返す（今までと同じ）
    if (failure instanceof OpenspecFailure && failure.kind === "unavailable") {
      throw new Error("OpenSpec MCP の requirement 一覧を取得できません", { cause: failure.cause });
    }
    throw failure;
  });
  if (result.isError) throw new Error("OpenSpec MCP の list がエラーを返しました");
  try {
    if (result.text === undefined) throw new Error("text content is missing");
    return changesOf(parseRequirementList(result.text));
  } catch (cause) {
    throw new Error("OpenSpec MCP の requirement 一覧を読み取れません", { cause });
  }
}

/**
 * Asks for the same session made while one is still answering share that answer (each open desktop refreshes the list
 * every 15 s, so without this every refresh is its own OpenSpec MCP connection and `list` call). Nothing is kept after
 * the answer (or failure) arrives: the next ask calls again.
 */
export function coalesceBySession<T>(list: (session: string) => Promise<T>): (session: string) => Promise<T> {
  const inFlight = new Map<string, Promise<T>>();
  return (session) => {
    const running = inFlight.get(session);
    if (running) return running;
    const answer = list(session).finally(() => inFlight.delete(session));
    inFlight.set(session, answer);
    return answer;
  };
}
