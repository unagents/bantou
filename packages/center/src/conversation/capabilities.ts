/**
 * claude の initialize の答えを読み、機能の有無を引く（計画の単位 B3。設計 2.1 の capabilities.ts、1 節の実測 15・18）。
 *
 * - 保存する物: `commands, models, agents, account, capabilities, remote_control_available`、と答えの全体（raw）。
 * - 知らない版でも落ちない: 形の崩れた field は空にする（投げない）。
 * - 機能の有無（`supports(subtype)`）:
 *     - "yes"     = capabilities に載っている
 *     - "no"      = capabilities が在るのに載っていない、または実際に呼んで unsupported_request が返った（`markUnsupported`）
 *     - "unknown" = capabilities が答えに無い・読めない形（古い版）。呼んで unsupported_request で見分ける
 *   control-channel は "no" の機能を呼ばずに unsupported を返す。
 * - capabilities の形は docs に無い（実測 18）。配列（文字列の名前、または `{name}` / `{subtype}` の object）と、
 *   object（名前 → true / object。false・null は無い扱い）の両方を受ける。
 */

type Loose = { [key: string]: unknown };

const isObject = (v: unknown): v is Loose => typeof v === "object" && v !== null && !Array.isArray(v);

export type CapabilitySupport = "yes" | "no" | "unknown";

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
  /** capabilities が答えに在ったか（無ければ機能の有無は全部 "unknown"） */
  readonly capabilitiesKnown: boolean;
  /** 答えの全体（知らない field もここに残る） */
  readonly raw: Loose;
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
        const n = typeof item.name === "string" ? item.name : typeof item.subtype === "string" ? item.subtype : undefined;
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
    raw,
    supports(subtype) {
      if (unsupported.has(subtype)) return "no";
      if (names === null) return "unknown";
      return names.has(subtype) ? "yes" : "no";
    },
    markUnsupported(subtype) {
      unsupported.add(subtype);
    },
  };
}
