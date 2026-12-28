// Kuroco の agent ごとの認証の照会（#143。上位の契約は unagents/kuroco #23・#24 の 2026-12-28 の合意）。
//
// 【暫定の契約】ここの型（AuthSchema・AuthStatus・AgentAuthHandle）は、Kuroco の固定の型と fixture がまだ無いので、
// 合意の本文から Bantou 側に置いた仮の物。Kuroco の確定 SHA が出たら @kuroco/contract の型へ差し替える（複製を残さない）。
//
// Bantou がする事は照会だけ: kuroco.agents[name].auth の schema と status() を読み、追加を確定してよいかを決める。
// - 認証の実行（authenticate）・入力の form・秘密の保存は持たない。認証の画面は Kuroco の共通 MCP App が出す。
// - 画面へ出すのは方式の種類・id・表示名と状態だけ。form の項目・URL・code・秘密・plugin の error の本文は通さない。
// - auth が無い agent（今の公式 SDK 0.1.0-rc.2）は「未対応」。認証済みや認証不要には読み替えない。
import type { KurocoPort } from "./kuroco-port.ts";

/** 認証の方式の種類（合意の判別 union: form / oauth / deviceCode）。 */
export const AUTH_METHOD_KINDS = ["form", "oauth", "deviceCode"] as const;
export type AuthMethodKind = (typeof AUTH_METHOD_KINDS)[number];

/** 【暫定】form の項目の宣言（必須・型・秘密入力の属性）。Bantou は描かないので、形の検査にだけ使う。 */
export type AuthFieldDef = { key: string; label: string; type: "string" | "number" | "boolean"; required?: boolean; secret?: boolean };

/** 【暫定】plugin が宣言する認証の方式。実行時に得る URL・code・秘密は schema に入らない。 */
export type AuthMethod =
  | { kind: "form"; id: string; label: string; fields: readonly AuthFieldDef[] }
  | { kind: "oauth"; id: string; label: string }
  | { kind: "deviceCode"; id: string; label: string };

/** 【暫定】認証の schema。方式は 1 件以上。認証が要らない agent は schema が null。 */
export type AuthSchema = { methods: readonly AuthMethod[] };

/** 【暫定】認証の状態（未設定・期限切れ・無効を区別する）。 */
export const AUTH_STATES = ["authenticated", "unconfigured", "expired", "invalid"] as const;
export type AuthStatus = { state: (typeof AUTH_STATES)[number] };

/** 【暫定】Bantou が読む分だけの口（authenticate は Bantou から呼ばないので持たない）。 */
export interface AgentAuthHandle {
  readonly schema: AuthSchema | null;
  status(): Promise<AuthStatus>;
}

/**
 * 照会の結果の状態。
 * - UNKNOWN_AGENT: その登録名が Kuroco に無い
 * - UNSUPPORTED: agent に auth が無い（認証の契約に未対応）
 * - NOT_REQUIRED: schema が null（認証が要らない）
 * - AUTHENTICATED / UNCONFIGURED / EXPIRED / INVALID: status() の答え
 * - BAD_CONTRACT: auth の形が契約に合わない（schema・status() の答え）
 * - STATUS_FAILED: status() が失敗した
 */
export type AgentAuthState = "UNKNOWN_AGENT" | "UNSUPPORTED" | "NOT_REQUIRED" | "AUTHENTICATED" | "UNCONFIGURED" | "EXPIRED" | "INVALID" | "BAD_CONTRACT" | "STATUS_FAILED";

/** 画面へ出してよい方式の情報（種類・id・表示名だけ）。 */
export type AgentAuthMethodView = { kind: AuthMethodKind; id: string; label: string };

export interface AgentAuthView {
  agentName: string;
  state: AgentAuthState;
  /** 宣言された方式（宣言の順）。schema が無い・読めない時は空。 */
  methods: AgentAuthMethodView[];
  /** 追加を確定してよい（NOT_REQUIRED・AUTHENTICATED の時だけ）。 */
  confirmable: boolean;
  /** 認証の画面を出す場面（UNCONFIGURED・EXPIRED・INVALID）。 */
  needsAuth: boolean;
}

const ID_MAX = 100;
const LABEL_MAX = 200;
const METHODS_MAX = 20;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isText = (v: unknown, max: number): v is string => typeof v === "string" && v.length > 0 && v.length <= max;

/** schema の形の検査。合えば画面へ出す方式の一覧、合わなければ null。 */
export function authMethodsOf(schema: unknown): AgentAuthMethodView[] | null {
  if (!isObj(schema) || !Array.isArray(schema.methods)) return null;
  const list: unknown[] = schema.methods;
  if (list.length === 0 || list.length > METHODS_MAX) return null;
  const out: AgentAuthMethodView[] = [];
  for (const m of list) {
    if (!isObj(m) || !isText(m.id, ID_MAX) || !isText(m.label, LABEL_MAX)) return null;
    const kind = AUTH_METHOD_KINDS.find((k) => k === m.kind);
    if (!kind) return null;
    if (out.some((x) => x.id === m.id)) return null;
    if (kind === "form" && !isFields(m.fields)) return null;
    out.push({ kind, id: m.id, label: m.label });
  }
  return out;
}

function isFields(v: unknown): boolean {
  if (!Array.isArray(v)) return false;
  const keys = new Set<string>();
  for (const f of v as unknown[]) {
    if (!isObj(f) || !isText(f.key, ID_MAX) || !isText(f.label, LABEL_MAX)) return false;
    if (f.type !== "string" && f.type !== "number" && f.type !== "boolean") return false;
    if (f.required !== undefined && typeof f.required !== "boolean") return false;
    if (f.secret !== undefined && typeof f.secret !== "boolean") return false;
    if (keys.has(f.key)) return false;
    keys.add(f.key);
  }
  return true;
}

const view = (agentName: string, state: AgentAuthState, methods: AgentAuthMethodView[] = []): AgentAuthView => ({
  agentName,
  state,
  methods,
  confirmable: state === "NOT_REQUIRED" || state === "AUTHENTICATED",
  needsAuth: state === "UNCONFIGURED" || state === "EXPIRED" || state === "INVALID",
});

const STATE_OF: Record<AuthStatus["state"], AgentAuthState> = { authenticated: "AUTHENTICATED", unconfigured: "UNCONFIGURED", expired: "EXPIRED", invalid: "INVALID" };

export interface ReadAgentAuthOptions {
  /** status() を待つ上限（ms）。既定は 10 秒。過ぎたら STATUS_FAILED。 */
  timeoutMs?: number;
  /** 失敗の記録（code だけ。plugin の error の本文は渡さない）。 */
  log?: (m: string) => void;
}

/** その登録名の認証の状態を読む。投げない（失敗は状態で返す）。 */
export async function readAgentAuth(kuroco: Pick<KurocoPort, "agents">, agentName: string, o: ReadAgentAuthOptions = {}): Promise<AgentAuthView> {
  const agents = kuroco.agents;
  if (!Object.hasOwn(agents, agentName)) return view(agentName, "UNKNOWN_AGENT");
  const info: unknown = agents[agentName];
  if (!isObj(info) || !Object.hasOwn(info, "auth") || info.auth === undefined) return view(agentName, "UNSUPPORTED");
  const auth: unknown = info.auth;
  if (!isObj(auth) || typeof auth.status !== "function" || !Object.hasOwn(auth, "schema")) return view(agentName, "BAD_CONTRACT");
  if (auth.schema === null) return view(agentName, "NOT_REQUIRED");
  const methods = authMethodsOf(auth.schema);
  if (!methods) return view(agentName, "BAD_CONTRACT");
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const status = auth.status as () => unknown;
    const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error("timeout"), { code: "timeout" })), o.timeoutMs ?? 10_000); });
    const s: unknown = await Promise.race([Promise.resolve().then(() => status.call(auth)), late]);
    const state = isObj(s) ? AUTH_STATES.find((x) => x === s.state) : undefined;
    return view(agentName, state ? STATE_OF[state] : "BAD_CONTRACT", methods);
  } catch (e) {
    const c = (e as { code?: unknown } | null)?.code;
    o.log?.(`${agentName} の認証の状態を読めない（${typeof c === "string" && /^[\w.-]{1,60}$/.test(c) ? c : "code なし"}）`);
    return view(agentName, "STATUS_FAILED", methods);
  } finally {
    clearTimeout(timer);
  }
}

/** 確定できない理由（画面・log 向けの固定の文。秘密・plugin の文は含まない）。確定できる時は null。 */
export function authRefusal(v: AgentAuthView): string | null {
  switch (v.state) {
    case "NOT_REQUIRED":
    case "AUTHENTICATED": return null;
    case "UNKNOWN_AGENT": return `${v.agentName}: Kuroco に登録されていない`;
    case "UNSUPPORTED": return `${v.agentName}: 認証の契約に未対応（auth が無い）`;
    case "UNCONFIGURED": return `${v.agentName}: 認証が済んでいない`;
    case "EXPIRED": return `${v.agentName}: 認証の期限が切れている`;
    case "INVALID": return `${v.agentName}: 認証が無効`;
    case "BAD_CONTRACT": return `${v.agentName}: 認証の宣言が契約に合わない`;
    case "STATUS_FAILED": return `${v.agentName}: 認証の状態を読めない`;
  }
}
