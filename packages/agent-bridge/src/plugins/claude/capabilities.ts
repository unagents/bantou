/**
 * claude の initialize の答えを読み、機能の有無を引く（計画の単位 B3。設計 2.1 の capabilities.ts、1 節の実測 15・18）。
 *
 * - 保存する物: `commands, models, agents, account, capabilities, remote_control_available`、と答えの全体（raw）。
 * - 知らない版でも落ちない: 形の崩れた field は空にする（投げない）。
 * - capabilities（実測 claude 2.1.346）は control の subtype の一覧ではなく、機能の印の文字列の配列
 *   （`interrupt_receipt_v1`, `msg_lifecycle_v1`, `lifecycle_idle_v1` 等。system/init の行にも同じ物が在る）。
 *   `features` / `hasFeature(flag)` で引く。control の subtype の有無はこれで決めない。
 * - control の subtype の有無（`supports(subtype)`）:
 *     - "no"      = 実際に呼んで unsupported_request が返った（`markUnsupported`）。以後は呼ばない
 *     - "unknown" = それ以外（呼んでみる。docs に無い subtype も実在する: interrupt, set_model, get_context_usage 等）
 * - 印の形は docs に無い。配列（文字列、または `{name}` の object）と、object（名前 → true。false・null は無い扱い）を受ける。
 */

type Loose = { [key: string]: unknown };

const isObject = (v: unknown): v is Loose => typeof v === "object" && v !== null && !Array.isArray(v);

export type CapabilitySupport = "no" | "unknown";

/** initialize の答えの account（実測 15: tokenSource は無い。email, organization, subscriptionType, apiProvider 等）。 */
export type ClaudeAccount = {
  email?: string;
  organization?: string;
  subscriptionType?: string;
  apiProvider?: string;
} & Loose;

export type ClaudeCapabilities = {
  /** slash command の一覧（補完の元）。各要素は答えの形のまま */
  readonly commands: unknown[];
  readonly models: unknown[];
  readonly agents: unknown[];
  readonly account: ClaudeAccount | null;
  readonly remoteControlAvailable: boolean | null;
  /** capabilities（機能の印）が答えに在ったか */
  readonly capabilitiesKnown: boolean;
  /** 機能の印（例 `interrupt_receipt_v1`）。答えに無ければ空 */
  readonly features: ReadonlySet<string>;
  /** claude の版（`claude_code_version`）。無ければ null */
  readonly version: string | null;
  /** 答えの全体（知らない field もここに残る） */
  readonly raw: Loose;
  /** 機能の印が在るか */
  hasFeature(flag: string): boolean;
  /** control の subtype を呼んでよいか（"no" = 一度 unsupported_request が返った） */
  supports(subtype: string): CapabilitySupport;
  /** 呼んで unsupported_request が返った機能を覚える（以後 "no"）。 */
  markUnsupported(subtype: string): void;
};

const asArray = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

function readCapabilityNames(v: unknown): Set<string> | null {
  if (Array.isArray(v)) {
    const names = new Set<string>();
    for (const item of v) {
      if (typeof item === "string") names.add(item);
      else if (isObject(item)) {
        const n = typeof item.name === "string" ? item.name : undefined;
        if (n !== undefined && item.supported !== false && item.enabled !== false) names.add(n);
      }
    }
    return names;
  }
  if (isObject(v)) {
    const names = new Set<string>();
    for (const [k, val] of Object.entries(v)) if (val !== false && val !== null && val !== undefined) names.add(k);
    return names;
  }
  return null;
}

/** initialize の答え（control_response の `response.response`）を読む。何が来ても投げない。 */
export function parseInitializeResponse(value: unknown): ClaudeCapabilities {
  const raw: Loose = isObject(value) ? value : {};
  const names = readCapabilityNames(raw.capabilities);
  const unsupported = new Set<string>();
  const account = isObject(raw.account) ? (raw.account as ClaudeAccount) : null;
  const rca = raw.remote_control_available;
  return {
    commands: asArray(raw.commands),
    models: asArray(raw.models),
    agents: asArray(raw.agents),
    account,
    remoteControlAvailable: typeof rca === "boolean" ? rca : null,
    capabilitiesKnown: names !== null,
    features: names ?? new Set<string>(),
    version: typeof raw.claude_code_version === "string" ? raw.claude_code_version : null,
    raw,
    hasFeature(flag) {
      return names?.has(flag) ?? false;
    },
    supports(subtype) {
      return unsupported.has(subtype) ? "no" : "unknown";
    },
    markUnsupported(subtype) {
      unsupported.add(subtype);
    },
  };
}
