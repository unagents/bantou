/**
 * JAI の橋（jai-agent-sdk の jai-host）との frame の型と検証。契約は jai-agent-sdk の docs/contract-ipc.md（protocolVersion 1）。
 * 1 行 1 JSON（jsonl.ts）の上に載る。ここは形の検証だけを行い、認証・道具の実行はしない。
 * 検証の失敗の理由に、frame の中身（本文・秘密の値を含み得る）を入れない。受けた物の知らない項目は無視する（契約 7 章）。
 */
import { z } from "zod";

/** frame の protocolVersion と、hello で申し出る版。 */
export const JAI_PROTOCOL_VERSION = 1;
/** hello の sdkVersion。 */
export const JAI_SDK_VERSION = "bantou-center";

const id = z.string().min(1);
const rec = z.record(z.string(), z.unknown());
const run = { runId: id, seq: z.number() };
/** サブエージェントの turn・道具に付く（main の物には無い）。 */
const sub = { subrunId: id.optional() };
const inputIds = z.array(z.string());

const frame = z.object({ protocolVersion: z.number(), kind: z.enum(["request", "response", "event"]), id: z.string(), payload: rec });
export type JaiFrame = z.infer<typeof frame>;

/** 橋の 1 行（jsonl.ts が JSON object にした物）を frame として検める。違えば null。 */
export function parseJaiFrame(value: Record<string, unknown>): JaiFrame | null {
  const r = frame.safeParse(value);
  return r.success ? r.data : null;
}

const out = (kind: string, fid: string, payload: Record<string, unknown>): Record<string, unknown> => ({ protocolVersion: JAI_PROTOCOL_VERSION, kind, id: fid, payload });
/** center → 橋の request（id は `s-` で始める）。 */
export const jaiRequestFrame = (fid: string, method: string, params: Record<string, unknown>): Record<string, unknown> => out("request", fid, { method, params });
/** 橋の request への答え。 */
export const jaiOkFrame = (fid: string, result: Record<string, unknown>): Record<string, unknown> => out("response", fid, { ok: true, result });
/** message に秘密を入れない。 */
export const jaiErrorFrame = (fid: string, code: string, message: string): Record<string, unknown> => out("response", fid, { ok: false, error: { code, message } });

const response = z.union([z.object({ ok: z.literal(true), result: rec }), z.object({ ok: z.literal(false), error: z.object({ code: z.string(), message: z.string() }) })]);
export type JaiResponse = { ok: true; result: Record<string, unknown> } | { ok: false; code: string; message: string };

export function parseJaiResponse(payload: Record<string, unknown>): JaiResponse | null {
  const r = response.safeParse(payload);
  if (!r.success) return null;
  return r.data.ok ? { ok: true, result: r.data.result } : { ok: false, code: r.data.error.code, message: r.data.error.message };
}

const hello = z.object({ hostVersion: z.string().optional(), protocolVersion: z.number(), capabilities: z.array(z.string()).optional() });
/** hello の答え。 */
export type JaiHello = z.infer<typeof hello>;

export function parseJaiHello(result: Record<string, unknown>): JaiHello | null {
  const r = hello.safeParse(result);
  return r.success ? r.data : null;
}

const hostEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("query.ready"), sessionId: id }),
  z.object({ type: z.literal("query.closed"), reason: z.string() }),
  z.object({ type: z.literal("run.started"), ...run, inputIds }),
  z.object({ type: z.literal("input.delivered"), ...run, inputId: z.string() }),
  z.object({ type: z.literal("turn.started"), ...run, ...sub, turnId: id }),
  z.object({ type: z.literal("text.delta"), ...run, ...sub, turnId: id, text: z.string() }),
  z.object({ type: z.literal("tool.requested"), ...run, ...sub, callId: id, toolName: z.string() }),
  z.object({ type: z.literal("tool.started"), ...run, ...sub, callId: id, toolName: z.string() }),
  z.object({ type: z.literal("approval.required"), ...run, ...sub, callId: id, toolName: z.string() }),
  z.object({ type: z.literal("tool.finished"), ...run, ...sub, callId: id, outcome: z.enum(["ok", "error", "denied", "unknown"]) }),
  z.object({ type: z.literal("subrun.started"), ...run, subrunId: id, role: z.string() }),
  z.object({ type: z.literal("subrun.finished"), ...run, subrunId: id, role: z.string() }),
  z.object({ type: z.literal("checkpoint.saved"), ...run }),
  z.object({ type: z.literal("run.completed"), ...run, inputIds, text: z.string() }),
  z.object({ type: z.literal("run.failed"), ...run, inputIds, errors: z.array(z.string()) }),
  z.object({ type: z.literal("run.cancelled"), ...run, inputIds }),
  z.object({ type: z.literal("run.limitReached"), ...run, inputIds, limit: z.string() }),
]);

/** 橋 → center の event（frame の payload）。 */
export type JaiHostEvent = z.infer<typeof hostEvent>;
export type JaiHostEventOf<T extends JaiHostEvent["type"]> = Extract<JaiHostEvent, { type: T }>;

const KNOWN_TYPES: ReadonlySet<string> = new Set(hostEvent.options.map((o) => o.shape.type.value));

export type JaiEventParseResult =
  | { ok: true; event: JaiHostEvent }
  /** unknown_type = この版の center が知らない type（落とさず、呼ぶ側が読み飛ばす）。invalid = 知っている type だが形が違う。type は名前だけ（中身は入れない）。 */
  | { ok: false; reason: "unknown_type" | "invalid"; type: string | null };

/** event の frame の payload を検める。投げない。 */
export function parseJaiHostEvent(payload: Record<string, unknown>): JaiEventParseResult {
  const type = typeof payload.type === "string" ? payload.type : null;
  if (type === null) return { ok: false, reason: "invalid", type: null };
  // type の名前は log に出るので、長さを切る
  if (!KNOWN_TYPES.has(type)) return { ok: false, reason: "unknown_type", type: type.slice(0, 64) };
  const r = hostEvent.safeParse(payload);
  return r.success ? { ok: true, event: r.data } : { ok: false, reason: "invalid", type };
}

const permission = z.object({ runId: z.string().optional(), callId: id, approvalId: z.string(), generation: z.number(), toolName: z.string(), args: z.unknown().optional(), preview: z.string().optional() });
const cancel = z.object({ target: z.string() });

export type JaiPermissionParams = z.infer<typeof permission>;

/** 橋 → center の request（id は frame の id。答えはこの id で返す）。 */
export type JaiHostRequest = { id: string; method: "permission.request"; params: JaiPermissionParams } | { id: string; method: "callback.cancel"; target: string };

export type JaiRequestParseResult = { ok: true; request: JaiHostRequest } | { ok: false; reason: "unknown_method" | "invalid"; method: string | null };

/** request の frame の payload を検める。投げない。appTool.invoke は center が道具を登録しないので unknown_method。 */
export function parseJaiHostRequest(fid: string, payload: Record<string, unknown>): JaiRequestParseResult {
  const method = typeof payload.method === "string" ? payload.method : null;
  if (method === null) return { ok: false, reason: "invalid", method: null };
  if (method === "permission.request") {
    const r = permission.safeParse(payload.params);
    return r.success ? { ok: true, request: { id: fid, method, params: r.data } } : { ok: false, reason: "invalid", method };
  }
  if (method === "callback.cancel") {
    const r = cancel.safeParse(payload.params);
    return r.success ? { ok: true, request: { id: fid, method, target: r.data.target } } : { ok: false, reason: "invalid", method };
  }
  return { ok: false, reason: "unknown_method", method: method.slice(0, 64) };
}
