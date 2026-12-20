/**
 * app-server の `model/list` を呼ぶ口。`fetchAllModelPages`（agent-bridge/runtime）に渡せる形の `call` を、1 回の接続の間だけ貸す。
 * 対話の session の app-server は使い回さない。終わったら（失敗でも）必ず止める。例外は外へ出さず、理由を返す。
 */
import { startCodexAppServer } from "./app-server-driver.js";

export type ModelListParams = { cursor?: string; limit?: number; includeHidden?: boolean };
export type ModelListPage = { data?: unknown; nextCursor?: unknown };
export type ModelListCall = (params: ModelListParams) => Promise<ModelListPage>;

export type ModelListConnect = {
  codexPath: string;
  prefixArgs?: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** 接続（initialize）と 1 回の request の待ち上限 */
  rpcTimeoutMs?: number;
  closeGraceMs?: number;
};

export type ModelListOutcome<T> = { ok: true; value: T } | { ok: false; code: "failed" | "timeout" | "method_not_found"; message: string };

export async function withCodexModelList<T>(c: ModelListConnect, use: (call: ModelListCall) => Promise<T>): Promise<ModelListOutcome<T>> {
  let spawnError = false;
  const d = startCodexAppServer({
    codexPath: c.codexPath,
    prefixArgs: c.prefixArgs,
    cwd: c.cwd,
    env: c.env,
    defaultTimeoutMs: c.rpcTimeoutMs,
    closeGraceMs: c.closeGraceMs,
    onError: () => {
      spawnError = true;
    },
    // 許可の問い等は答えない既定（decline / error）に任せる
  });
  try {
    const init = await d.initialize({ clientInfo: { name: "bantou-models", version: "0" } }, { timeoutMs: c.rpcTimeoutMs });
    if (!init.ok) {
      if (init.kind === "timeout") return { ok: false, code: "timeout", message: "initialize に応答が無い" };
      return { ok: false, code: "failed", message: spawnError ? "codex を起こせない" : `initialize が失敗（${init.kind}）` };
    }
    const call: ModelListCall = async (params) => {
      const r = await d.request<ModelListPage>("model/list", params);
      if (r.ok) return r.result;
      if (r.kind === "timeout") throw Object.assign(new Error("model/list timed out"), { timedOut: true });
      if (r.kind === "error") throw Object.assign(new Error(r.error?.message ?? "model/list failed"), { code: r.error?.code });
      throw new Error(`model/list: ${r.kind}`);
    };
    return { ok: true, value: await use(call) };
  } catch (e) {
    return { ok: false, code: "failed", message: e instanceof Error ? e.message : String(e) };
  } finally {
    try {
      await d.stop();
    } catch {
      /* 止められなくても例外は出さない */
    }
  }
}
