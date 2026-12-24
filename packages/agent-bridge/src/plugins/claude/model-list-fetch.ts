/**
 * claude 本体からモデルの一覧を取り、固定の catalog と合わせる（#160）。
 *
 * - claude を stream の形で 1 回起こし、control の initialize を 1 回だけ送って答えの `models` を読む。prompt は送らない。
 * - 終わったら（成功・失敗・時間切れのどれでも）必ず止める。止める待ちにも上限を置く。
 * - どの失敗でも固定の一覧は残る（`extraError` に理由）。例外は出さない。呼ぶのは Center / Server の側。
 * - stderr の本文は読まない・log に出さない。
 */
import type { ModelCatalog } from "../../runtime/manifest.ts";
import { claudeCatalog } from "./catalog.ts";
import { createControlChannel, initializeControl, type ControlChannel } from "./control-channel.ts";
import { claudeCatalogFromInitialize, type ClaudeModelListLogger } from "./model-list.ts";
import { startClaudeStream, type ClaudeStreamDriver } from "./stream-driver.ts";

export type ClaudeModelListConnect = {
  /** claude の実行 file（test では偽の script を起こす node）。 */
  claudePath: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** claude の引数の前に足す物（test 用）。 */
  prefixArgs?: string[];
};

export type ClaudeExtendedCatalog = {
  catalog: ModelCatalog;
  /** 取得元の一覧を使えなかった理由（在る時 catalog は固定のまま）。 */
  extraError?: { code: "timeout" | "failed"; message: string };
};

/** initialize の答えを待つ上限（ms）の既定。 */
export const CLAUDE_MODEL_LIST_TIMEOUT_MS = 20_000;

type Answer = { kind: "answer"; v: Awaited<ReturnType<typeof initializeControl>> };
type Early = { kind: "timeout" | "exit" | "error"; detail: string };

const failureText = (r: unknown): string => {
  const e = r as { error?: unknown; code?: unknown };
  if (typeof e.error === "string" && e.error) return e.error.slice(0, 200);
  if (typeof e.code === "string" && e.code) return e.code.slice(0, 200);
  return "initialize failed";
};

export async function claudeCatalogWithModelList(
  connect: ClaudeModelListConnect,
  opts: { fixed?: ModelCatalog; logger?: ClaudeModelListLogger; timeoutMs?: number; closeGraceMs?: number; killGraceMs?: number } = {},
): Promise<ClaudeExtendedCatalog> {
  const fixed = opts.fixed ?? claudeCatalog;
  const fail = (code: "timeout" | "failed", message: string): ClaudeExtendedCatalog => {
    opts.logger?.warn(`claude models: using fixed catalog only (${code}: ${message})`);
    return { catalog: fixed, extraError: { code, message } };
  };
  const timeoutMs = opts.timeoutMs ?? CLAUDE_MODEL_LIST_TIMEOUT_MS;
  const closeGraceMs = opts.closeGraceMs ?? 1000;
  const killGraceMs = opts.killGraceMs ?? 1000;
  let driver: ClaudeStreamDriver | undefined;
  let ch: ControlChannel | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    let settle: (e: Early) => void = () => {};
    const early = new Promise<Early>((r) => { settle = r; });
    driver = startClaudeStream({
      claudePath: connect.claudePath,
      prefixArgs: connect.prefixArgs,
      cwd: connect.cwd,
      env: connect.env,
      onLine: (l) => { ch?.handleLine(l); },
      onExit: (e) => {
        ch?.close(`exit ${e.code}`);
        settle({ kind: "exit", detail: `claude exited before answering (code ${e.code}, signal ${e.signal})` });
      },
      onError: (e) => settle({ kind: "error", detail: `could not start claude: ${e.message}`.slice(0, 200) }),
      closeGraceMs,
      killGraceMs,
    });
    const d = driver;
    ch = createControlChannel({ send: (v) => d.send(v) });
    timer = setTimeout(() => settle({ kind: "timeout", detail: `no answer to initialize in ${timeoutMs}ms` }), timeoutMs);
    const answered: Promise<Answer | Early> = initializeControl(ch).then(
      (v): Answer => ({ kind: "answer", v }),
      (e: unknown): Early => ({ kind: "error", detail: (e instanceof Error ? e.message : String(e)).slice(0, 200) }),
    );
    const r = await Promise.race([answered, early]);
    if (r.kind === "timeout") return fail("timeout", r.detail);
    if (r.kind !== "answer") return fail("failed", r.detail);
    if (!r.v.ok) return fail("failed", failureText(r.v));
    const c = claudeCatalogFromInitialize(r.v.response.models, { fixed, logger: opts.logger });
    if (!c.fromSource) return fail("failed", "initialize answered without usable models");
    return { catalog: c.catalog };
  } catch (e) {
    return fail("failed", (e instanceof Error ? e.message : String(e)).slice(0, 200));
  } finally {
    if (timer) clearTimeout(timer);
    try { ch?.close("model list done"); } catch { /* 閉じ済み */ }
    if (driver) {
      // 起動に失敗した子は終了を知らせない事がある。止める待ちにも上限を置く
      let t: ReturnType<typeof setTimeout> | undefined;
      const cap = new Promise<void>((res) => { t = setTimeout(res, closeGraceMs + killGraceMs + 1000); });
      await Promise.race([driver.stop().then(() => {}, () => {}), cap]);
      if (t) clearTimeout(t);
    }
  }
}
