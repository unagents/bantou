// Kuroco の agent ごとの認証の照会（#143。上位の契約は unagents/kuroco #23・#24）。
//
// 【契約候補の写し】ここの型と検査は、Kuroco の契約候補（unagents/kuroco PR #27、commit c95433a3e1e52b7366859b15a72dbe4fbd66514a、
// docs/auth-contract.md・packages/contract/src/auth.ts）のうち、Bantou が読む分（宣言 schema と AuthStatus）を写した物。
// Bantou が pin している公式 SDK（0.1.0-rc.2）の @kuroco/contract にはまだ無いので import できない。
// 認証つきの版を pin したら、写しを消して @kuroco/contract の型と validateAuthSchema・validateAuthStatus へ替える。
// 写しが契約候補とずれていない事は、Kuroco の fixture（test/fixtures/kuroco-auth/）で確かめる。
//
// Bantou がする事は照会だけ: kuroco.agents[name].auth の schema と status() を読み、追加を確定してよいかを決める。
// - 認証の実行（authenticate）・入力の form・秘密の保存は持たない。認証の画面は Kuroco の共通 MCP App が出す。
// - 画面へ出すのは、方式の種類・id・表示名と、状態・方式の id・期限・非機密の説明だけ。form の項目・URL・code・秘密・plugin の error の本文は通さない。
// - 契約の区別を保つ: schema が null（宣言なし）= 未対応。methods が空 = 認証不要。未対応を認証不要・認証済みに読み替えない。
// - auth そのものが無い agent（公式 SDK 0.1.0-rc.2 の AgentInfo）も未対応。
import type { KurocoPort } from "./kuroco-port.ts";

/** 認証の方式の種類（契約の AUTH_METHOD_TYPES）。 */
export const AUTH_METHOD_TYPES = ["form", "oauth", "deviceCode"] as const;
export type AuthMethodType = (typeof AUTH_METHOD_TYPES)[number];

export const AUTH_FIELD_TYPES = ["string", "number", "boolean"] as const;

/** form の項目の宣言。Bantou は描かないので、形の検査にだけ使う。 */
export type AuthFormField = { key: string; label: string; type: (typeof AUTH_FIELD_TYPES)[number]; required: boolean; secret: boolean; description?: string };

/** plugin が宣言する認証の方式。実行時に得る URL・code・秘密は宣言に置けない（未知の欄として拒否する）。 */
export type AuthMethod =
  | { type: "form"; id: string; label: string; fields: AuthFormField[] }
  | { type: "oauth"; id: string; label: string }
  | { type: "deviceCode"; id: string; label: string };

/** methods が空 = 認証不要。宣言そのものが無い（schema が null）= 認証の契約に未対応。 */
export type AuthSchema = { methods: AuthMethod[] };

/** 認証の状態（契約の AUTH_STATES。6 つを互いに区別する）。 */
export const AUTH_STATES = ["unsupported", "not_required", "unconfigured", "authenticated", "expired", "invalid"] as const;
export type AuthState = (typeof AUTH_STATES)[number];

/** 認証の状態。秘密を含めない。未知の欄は拒否する。 */
export type AuthStatus = { state: AuthState; method?: string; expiresAt?: string; detail?: string };

/** Bantou が読む分だけの口（authenticate は Bantou から呼ばないので持たない）。 */
export interface AgentAuthHandle {
  readonly schema: AuthSchema | null;
  status(): Promise<AuthStatus>;
}

/**
 * 照会の結果の状態。
 * - UNKNOWN_AGENT: その登録名が Kuroco に無い
 * - UNSUPPORTED: 認証の契約に未対応（agent に auth が無い、または schema が null）
 * - NOT_REQUIRED: 認証が要らない（methods が空）
 * - AUTHENTICATED / UNCONFIGURED / EXPIRED / INVALID: status() の答え
 * - BAD_CONTRACT: auth の形・宣言・status() の答えが契約に合わない
 * - STATUS_FAILED: status() が失敗した
 */
export type AgentAuthState = "UNKNOWN_AGENT" | "UNSUPPORTED" | "NOT_REQUIRED" | "AUTHENTICATED" | "UNCONFIGURED" | "EXPIRED" | "INVALID" | "BAD_CONTRACT" | "STATUS_FAILED";

/** 画面へ出してよい方式の情報（種類・id・表示名だけ）。 */
export type AgentAuthMethodView = { type: AuthMethodType; id: string; label: string };

export interface AgentAuthView {
  agentName: string;
  state: AgentAuthState;
  /** 宣言された方式（宣言の順）。宣言が無い・読めない時は空。 */
  methods: AgentAuthMethodView[];
  /** 状態の対象の方式の id（status() が返した時だけ）。 */
  method: string | null;
  /** 期限（UTC の ISO 8601。status() が返した時だけ）。 */
  expiresAt: string | null;
  /** 利用者へ見せてよい非機密の説明（status() が返した時だけ。契約で 500 文字まで）。 */
  detail: string | null;
  /** 追加を確定してよい（NOT_REQUIRED・AUTHENTICATED の時だけ）。 */
  confirmable: boolean;
  /** 認証の画面を出す場面（UNCONFIGURED・EXPIRED・INVALID）。 */
  needsAuth: boolean;
}

// ---- 契約候補の検査の写し（packages/contract/src/auth.ts の checkAuthSchema・validateAuthStatus と同じ規則。issue は作らず、合否だけ）----
const RESERVED = ["then", "__proto__", "constructor", "prototype"];
const LABEL_MAX = 128;
const TEXT_MAX = 500;
const MAX_METHODS = 16;
const MAX_FIELDS = 32;
const METHOD_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const FIELD_KEY = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const onlyKeys = (o: Record<string, unknown>, keys: readonly string[]): boolean => Object.keys(o).every((k) => keys.includes(k));
const hasControl = (s: string): boolean => { for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) < 32) return true; return false; };
const isLabel = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= LABEL_MAX && v === v.trim() && !hasControl(v);
const isTimestamp = (v: unknown): v is string => typeof v === "string" && TIMESTAMP.test(v) && !Number.isNaN(Date.parse(v));

function isFieldList(v: unknown): boolean {
  if (!Array.isArray(v) || v.length === 0 || v.length > MAX_FIELDS) return false;
  const seen = new Set<string>();
  for (const f of v as unknown[]) {
    if (!isObj(f) || !onlyKeys(f, ["key", "label", "type", "required", "secret", "description"])) return false;
    if (typeof f.key !== "string" || !FIELD_KEY.test(f.key) || RESERVED.includes(f.key) || seen.has(f.key)) return false;
    seen.add(f.key);
    if (!isLabel(f.label)) return false;
    if (!AUTH_FIELD_TYPES.some((t) => t === f.type)) return false;
    if (typeof f.required !== "boolean" || typeof f.secret !== "boolean") return false;
    if (f.secret && f.type !== "string") return false;
    if (f.description !== undefined && (typeof f.description !== "string" || f.description.length > TEXT_MAX)) return false;
  }
  return true;
}

/** 宣言 schema の検査。合えば画面へ出す方式の一覧（認証不要は空の配列）、合わなければ null。 */
export function authMethodsOf(schema: unknown): AgentAuthMethodView[] | null {
  if (!isObj(schema) || !onlyKeys(schema, ["methods"]) || !Array.isArray(schema.methods)) return null;
  const list: unknown[] = schema.methods;
  if (list.length > MAX_METHODS) return null;
  const out: AgentAuthMethodView[] = [];
  for (const m of list) {
    if (!isObj(m)) return null;
    const type = AUTH_METHOD_TYPES.find((t) => t === m.type);
    if (!type) return null;
    // oauth / deviceCode に URL・code・client の値を置けない（実行時に plugin が出す）
    if (!onlyKeys(m, type === "form" ? ["type", "id", "label", "fields"] : ["type", "id", "label"])) return null;
    if (typeof m.id !== "string" || !METHOD_ID.test(m.id) || RESERVED.includes(m.id) || out.some((x) => x.id === m.id)) return null;
    if (!isLabel(m.label)) return null;
    if (type === "form" && !isFieldList(m.fields)) return null;
    out.push({ type, id: m.id, label: m.label });
  }
  return out;
}

/** status() の答えの検査。合えば写し（契約の欄だけ）、合わなければ null（未知の欄に秘密を載せた答えを通さない）。 */
export function authStatusOf(v: unknown): AuthStatus | null {
  if (!isObj(v) || !onlyKeys(v, ["state", "method", "expiresAt", "detail"])) return null;
  const state = AUTH_STATES.find((s) => s === v.state);
  if (!state) return null;
  const out: AuthStatus = { state };
  if (v.method !== undefined) {
    if (typeof v.method !== "string" || !METHOD_ID.test(v.method)) return null;
    if (state !== "authenticated" && state !== "expired" && state !== "invalid") return null;
    out.method = v.method;
  }
  if (v.expiresAt !== undefined) {
    if (!isTimestamp(v.expiresAt)) return null;
    if (state !== "authenticated" && state !== "expired") return null;
    out.expiresAt = v.expiresAt;
  }
  if (v.detail !== undefined) {
    if (typeof v.detail !== "string" || v.detail.length > TEXT_MAX || hasControl(v.detail)) return null;
    out.detail = v.detail;
  }
  return out;
}

const view = (agentName: string, state: AgentAuthState, methods: AgentAuthMethodView[] = [], s: AuthStatus | null = null): AgentAuthView => ({
  agentName,
  state,
  methods,
  method: s?.method ?? null,
  expiresAt: s?.expiresAt ?? null,
  detail: s?.detail ?? null,
  confirmable: state === "NOT_REQUIRED" || state === "AUTHENTICATED",
  needsAuth: state === "UNCONFIGURED" || state === "EXPIRED" || state === "INVALID",
});

/** 方式を宣言した agent の status() の答えから取り得る状態（未対応・認証不要は宣言と食い違うので、契約に合わない扱い）。 */
const STATE_OF: Partial<Record<AuthState, AgentAuthState>> = { authenticated: "AUTHENTICATED", unconfigured: "UNCONFIGURED", expired: "EXPIRED", invalid: "INVALID" };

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
  // 公式 SDK 0.1.0-rc.2 の AgentInfo には auth が無い = 未対応
  if (!isObj(info) || !Object.hasOwn(info, "auth") || info.auth === undefined) return view(agentName, "UNSUPPORTED");
  const auth: unknown = info.auth;
  if (!isObj(auth) || typeof auth.status !== "function" || !Object.hasOwn(auth, "schema")) return view(agentName, "BAD_CONTRACT");
  // 宣言なし = 未対応の plugin（認証不要ではない）
  if (auth.schema === null) return view(agentName, "UNSUPPORTED");
  const methods = authMethodsOf(auth.schema);
  if (!methods) return view(agentName, "BAD_CONTRACT");
  // methods が空 = 認証不要
  if (methods.length === 0) return view(agentName, "NOT_REQUIRED");
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const status = auth.status as () => unknown;
    const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error("timeout"), { code: "timeout" })), o.timeoutMs ?? 10_000); });
    const s = authStatusOf(await Promise.race([Promise.resolve().then(() => status.call(auth)), late]));
    const state = s ? STATE_OF[s.state] : undefined;
    return state ? view(agentName, state, methods, s) : view(agentName, "BAD_CONTRACT", methods);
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
    case "UNSUPPORTED": return `${v.agentName}: 認証の契約に未対応`;
    case "UNCONFIGURED": return `${v.agentName}: 認証が済んでいない`;
    case "EXPIRED": return `${v.agentName}: 認証の期限が切れている`;
    case "INVALID": return `${v.agentName}: 認証が無効`;
    case "BAD_CONTRACT": return `${v.agentName}: 認証の宣言・状態が契約に合わない`;
    case "STATUS_FAILED": return `${v.agentName}: 認証の状態を読めない`;
  }
}
