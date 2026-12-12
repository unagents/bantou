// center への接続そのものの失敗（fetch・socket・DNS・TLS・timeout など、center から応答を受け取れなかった物）。
// 原文（address を含み得る）は使わず、error の code から決めた種類の決まった文だけを返す。原文は `detail` に持ち、log にだけ出す。
// center が応答として返した物（HTTP の本文、GraphQL の errors、MCP の tool の error）はここを通らない。

export const NO_TARGET = "接続先が無い（center を有効にするか、別ホストの接続設定を貼る）";

export type HealthKind = "no-target" | "refused" | "timeout" | "dns" | "host-unreachable" | "auth" | "error";

export const HEALTH_REASON: Readonly<Record<HealthKind, string>> = {
  "no-target": NO_TARGET,
  refused: "center に接続を拒まれた",
  timeout: "center の応答が時間内に無い",
  dns: "center の名前を引けない",
  "host-unreachable": "center の host に届かない",
  auth: "center に認証を拒まれた",
  error: "center とつながらない",
};

const CODE_KIND: Record<string, HealthKind> = {
  ECONNREFUSED: "refused",
  ECONNRESET: "error",
  ETIMEDOUT: "timeout",
  UND_ERR_CONNECT_TIMEOUT: "timeout",
  UND_ERR_HEADERS_TIMEOUT: "timeout",
  UND_ERR_BODY_TIMEOUT: "timeout",
  ENOTFOUND: "dns",
  EAI_AGAIN: "dns",
  EAI_NONAME: "dns",
  EHOSTUNREACH: "host-unreachable",
  ENETUNREACH: "host-unreachable",
  EHOSTDOWN: "host-unreachable",
  ENETDOWN: "host-unreachable",
};

/** error（と cause の連なり・AggregateError の中身）の code と名前から種類を決める。文は読まない。 */
export function connectKind(e: unknown, timedOut = false): HealthKind {
  if (timedOut) return "timeout";
  const seen = new Set<unknown>();
  const queue: unknown[] = [e];
  while (queue.length > 0) {
    const x = queue.shift();
    if (x === null || typeof x !== "object" || seen.has(x)) continue;
    seen.add(x);
    const o = x as { name?: unknown; code?: unknown; cause?: unknown; errors?: unknown };
    if (o.name === "TimeoutError" || o.name === "AbortError") return "timeout";
    if (typeof o.code === "string" && CODE_KIND[o.code]) return CODE_KIND[o.code]!;
    queue.push(o.cause);
    if (Array.isArray(o.errors)) queue.push(...o.errors);
  }
  return "error";
}

/** 接続の失敗。message は種類の決まった文だけ。原文は `detail`（log 用。応答に載せない）。 */
export class CenterUnreachableError extends Error {
  readonly kind: HealthKind;
  readonly detail: string;
  constructor(kind: HealthKind, detail = "") {
    super(HEALTH_REASON[kind]);
    this.name = "CenterUnreachableError";
    this.kind = kind;
    this.detail = detail;
  }
}

/** 原文（log 用）: message と cause の code・message。 */
export function rawText(e: unknown): string {
  if (!(e instanceof Error)) return String(e);
  const c = (e as { cause?: unknown }).cause;
  const cs = c instanceof Error ? ((c as { code?: string }).code ?? c.message) : undefined;
  return cs ? `${e.message} (${cs})` : e.message;
}

/** 接続の失敗を CenterUnreachableError にする（原文は detail にだけ置く）。 */
export function unreachable(e: unknown, timedOut = false): CenterUnreachableError {
  if (e instanceof CenterUnreachableError) return e;
  return new CenterUnreachableError(connectKind(e, timedOut), rawText(e));
}

/** 決まった文から種類へ（決まった文を含む文も）。決まった文が無ければ、error の code・401・403 の語だけを見る（文そのものは返さない）。 */
export function kindOfText(text: string): HealthKind {
  for (const [k, s] of Object.entries(HEALTH_REASON) as Array<[HealthKind, string]>) if (text.includes(s)) return k;
  const t = text.toUpperCase();
  if (/ECONNREFUSED/.test(t)) return "refused";
  if (/ETIMEDOUT|TIMEOUT|TIMED OUT|ABORT/.test(t)) return "timeout";
  if (/ENOTFOUND|EAI_AGAIN/.test(t)) return "dns";
  if (/EHOSTUNREACH|ENETUNREACH/.test(t)) return "host-unreachable";
  if (/\b401\b|\b403\b|UNAUTHORI[ZS]ED|FORBIDDEN/.test(t)) return "auth";
  return "error";
}
