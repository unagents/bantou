// Kuroco の agent を、名前をつけて保存する（#238。親 #83、依存 #143・#207・#91）。
//
// 保存の形: 行は { 名前, Kuroco の登録名, model の key（任意）}。#207 の session の作成の欄（kuroco: { agent, modelKey }）へそのまま渡せる物だけを持つ。
// 置き場は agents.json と別の file（kuroco-agents.json）にする:
// - agents.json の行は種類（kind = 記述表に在る部品）で読み、知らない種類の行は読む時に落ちて、次の書き込みで file から消える。
//   Kuroco の行を混ぜると、この行を知らない版の center が 1 度書いただけで行が消える。
// - agents.json の行には、実行 file・置き場（home）・login・新しい session の既定・未割当の session の割り当てが付く。
//   どれも Kuroco の agent には当てはまらない（認証は Kuroco と plugin が持つ。起動は #207 の道）。
//
// 認証の関門はこの store の中に置く（呼び手が画面でも MCP の道具でも通る）:
// 保存の直前に、その登録名の認証の状態（#143 の readAgentAuth）を読み、確定できる（認証不要・認証済み）時だけ書く。
// 未設定・期限切れ・無効・未対応・読めない時は、理由つきで断り、file を変えない。未対応（auth の無い agent・宣言の無い plugin）を認証不要として通さない。
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { atomicWriteSync } from "./atomic-file.js";
import { authRefusal, type AgentAuthState, type AgentAuthView } from "./kuroco-auth.js";
import { validateName } from "./named-agents.js";

export const KUROCO_AGENTS_FILE = "kuroco-agents.json";
export const MAX_KUROCO_AGENTS = 50;

export interface KurocoAgentRecord {
  id: string;
  /** 画面に出す名前（名前つきの agent と同じ規則。重複は不可）。 */
  name: string;
  /** Kuroco に登録された agent 名（完全一致）。 */
  agentName: string;
  /** その agent の model の key。無い = 起動の時にその agent の defaultModel を使う。 */
  modelKey?: string;
  createdAt: string;
}

/** Kuroco に登録済みの agent（plugin-catalog-distribution の registeredAgents() の要素と同じ形）。 */
export interface RegisteredKurocoAgent {
  agentName: string;
  models: readonly { key: string }[];
  defaultModel: string;
}

export class KurocoAgentError extends Error {}
/** 認証の関門で断った（code は照会の状態）。 */
export class KurocoAgentAuthError extends KurocoAgentError {
  readonly code = "KUROCO_AUTH_REQUIRED";
  constructor(readonly state: AgentAuthState, message: string) { super(message); }
}

export interface KurocoAgentStoreOpts {
  /** center の状態の dir（agents.json と同じ所）。 */
  dir: string;
  /** その登録名の認証の状態（#143 の readAgentAuth）。保存のたびに呼ぶ（覚えない）。 */
  readAuth: (agentName: string) => Promise<AgentAuthView>;
  /** Kuroco に登録済みの agent（保存のたびに引く。写しを持たない）。 */
  registered: () => readonly RegisteredKurocoAgent[];
  /** ほかで使われている名前（名前つきの agent）。同じ名前の行を作らせない。無ければ、この file の中だけで確かめる。 */
  otherNames?: () => Promise<readonly string[]>;
  now?: () => Date;
  newId?: () => string;
  log?: (m: string) => void;
}

export interface KurocoAgentStore {
  list(): Promise<KurocoAgentRecord[]>;
  get(id: string): Promise<KurocoAgentRecord | null>;
  /** 認証の関門を通ってから保存する。断った時は file を変えない。 */
  create(input: { name: string; agentName: string; modelKey?: string | null }): Promise<KurocoAgentRecord>;
  /** 在れば消して true、無ければ false。 */
  remove(id: string): Promise<boolean>;
}

interface KurocoAgentsFile {
  version: 1;
  agents: KurocoAgentRecord[];
  /** 読んだ時に在った、知らない top-level の key。書き戻しで残す。 */
  extra?: Record<string, unknown>;
}

const isText = (v: unknown, max: number): v is string => typeof v === "string" && v.length > 0 && v.length <= max;
const validRow = (a: unknown): a is KurocoAgentRecord => {
  const r = a as KurocoAgentRecord | null;
  return !!r && isText(r.id, 100) && isText(r.name, 200) && isText(r.agentName, 200) && (r.modelKey === undefined || isText(r.modelKey, 200)) && typeof r.createdAt === "string";
};

function parseFile(raw: string): KurocoAgentsFile {
  const j = JSON.parse(raw) as Record<string, unknown>;
  const agents = Array.isArray(j.agents) ? (j.agents as unknown[]).filter(validRow).map((a) => ({ id: a.id, name: a.name, agentName: a.agentName, ...(a.modelKey !== undefined ? { modelKey: a.modelKey } : {}), createdAt: a.createdAt })) : [];
  const extra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(j)) if (k !== "version" && k !== "agents") extra[k] = v;
  return { version: 1, agents, ...(Object.keys(extra).length ? { extra } : {}) };
}

/**
 * 登録名と model の key の検査（#207 の resolveKurocoSelection と同じ規則。#207 が入ったら、そちらを呼ぶ形へ寄せる）。
 * 保存する model の key（指定が無ければ undefined = 起動の時の既定）を返す。合わなければ理由を投げる。
 */
export function checkKurocoChoice(agentName: unknown, modelKey: unknown, registered: readonly RegisteredKurocoAgent[]): { agentName: string; modelKey?: string } {
  if (typeof agentName !== "string" || agentName === "") throw new KurocoAgentError("Kuroco の agent 名が空");
  const hits = registered.filter((a) => a.agentName === agentName);
  if (hits.length === 0) throw new KurocoAgentError(`Kuroco に登録されていない agent: ${agentName}`);
  if (hits.length > 1) throw new KurocoAgentError(`Kuroco の登録に同じ agent 名が複数在る: ${agentName}`);
  const a = hits[0]!;
  if (modelKey === undefined || modelKey === null) {
    if (!a.models.some((m) => m.key === a.defaultModel)) throw new KurocoAgentError(`agent ${agentName} の既定の model（${String(a.defaultModel)}）が model の一覧に無い`);
    return { agentName };
  }
  if (typeof modelKey !== "string" || modelKey === "") throw new KurocoAgentError(`model の key が空（agent ${agentName}）`);
  if (!a.models.some((m) => m.key === modelKey)) throw new KurocoAgentError(`agent ${agentName} に無い model の key: ${modelKey}`);
  return { agentName, modelKey };
}

export function createKurocoAgentStore(opts: KurocoAgentStoreOpts): KurocoAgentStore {
  const file = join(opts.dir, KUROCO_AGENTS_FILE);
  const now = opts.now ?? (() => new Date());
  const newId = opts.newId ?? (() => `k-${randomBytes(3).toString("hex")}`);
  const log = opts.log ?? (() => undefined);

  async function load(): Promise<KurocoAgentsFile> {
    let raw: string;
    try { raw = await readFile(file, "utf8"); } catch { return { version: 1, agents: [] }; }
    try { return parseFile(raw); } catch { throw new KurocoAgentError(`${KUROCO_AGENTS_FILE} が壊れている（JSON として読めない）`); }
  }
  function save(f: KurocoAgentsFile): void {
    const { extra, ...known } = f;
    atomicWriteSync(file, JSON.stringify({ ...(extra ?? {}), ...known }, null, 2) + "\n");
  }
  // 読む → 検査 → 書くを 1 つずつ行う直列の列（同時の create・remove で行が消えないように）
  let chain: Promise<unknown> = Promise.resolve();
  function serial<T>(fn: () => Promise<T>): Promise<T> {
    const r = chain.then(fn, fn);
    chain = r.catch(() => undefined);
    return r;
  }
  /** 認証の関門。確定できなければ投げる（file には触れない）。 */
  async function gate(agentName: string): Promise<void> {
    const v = await opts.readAuth(agentName);
    const why = authRefusal(v);
    if (why === null && v.confirmable) return;
    log(`Kuroco の agent を保存しない（${agentName}: ${v.state}）`);
    throw new KurocoAgentAuthError(v.state, why ?? `${agentName}: 認証の状態を確かめられない`);
  }
  async function nameTaken(f: KurocoAgentsFile, name: string): Promise<boolean> {
    if (f.agents.some((a) => a.name === name)) return true;
    return opts.otherNames ? (await opts.otherNames()).includes(name) : false;
  }

  return {
    async list() { return (await load()).agents; },
    async get(id) { return (await load()).agents.find((a) => a.id === id) ?? null; },
    async create(input) {
      const bad = validateName(input.name);
      if (bad) throw new KurocoAgentError(bad);
      const choice = checkKurocoChoice(input.agentName, input.modelKey, opts.registered());
      // 列の外で先に断れる物（認証は時間が掛かり得るので、ここで 1 度確かめる）
      await gate(choice.agentName);
      return serial(async () => {
        const f = await load();
        if (f.agents.length >= MAX_KUROCO_AGENTS) throw new KurocoAgentError(`Kuroco の agent は ${MAX_KUROCO_AGENTS} 個までしか保存できない`);
        if (await nameTaken(f, input.name)) throw new KurocoAgentError(`名前「${input.name}」は使われている`);
        // 書く直前に読み直す: 登録（外された・model が変わった）と認証（切れた・無効になった）
        const again = checkKurocoChoice(choice.agentName, choice.modelKey, opts.registered());
        await gate(again.agentName);
        let id = newId();
        while (f.agents.some((a) => a.id === id)) id = newId();
        const rec: KurocoAgentRecord = { id, name: input.name, agentName: again.agentName, ...(again.modelKey !== undefined ? { modelKey: again.modelKey } : {}), createdAt: now().toISOString() };
        f.agents.push(rec);
        save(f);
        return rec;
      });
    },
    async remove(id) {
      return serial(async () => {
        const f = await load();
        const i = f.agents.findIndex((a) => a.id === id);
        if (i < 0) return false;
        f.agents.splice(i, 1);
        save(f);
        return true;
      });
    },
  };
}
