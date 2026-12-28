// Kuroco の口（KurocoPort = 公式 SDK の loadAgent・agents）の偽の実装。取得・展開をせず、URL → 配布物の表から台帳を作る。
// 公式 SDK の挙動のうち Center が頼る所だけを写す: archive URL は sha256 必須、sha256 の不一致は失敗、
// 同名が別の URL で登録済みなら agent_name_taken、同じ URL の再 load は上書き（新しい配布物に無い名前は台帳から外れる）。
import { createHash } from "node:crypto";
import { KurocoError, type AgentInfo, type KurocoPort, type KurocoTarget } from "../src/kuroco-port.ts";

export const TARGET: KurocoTarget = { os: "linux", cpu: "x64", libc: "glibc", runtime: "bun" };
export const SRC = { type: "https", url: "https://example.test/demo/versions.json" } as const;
export const sha = (b: Buffer | string): string => createHash("sha256").update(b).digest("hex");

/** 既定の agent（models 2 件、既定は m2）。 */
export const AGENT: AgentInfo = { models: [{ key: "m1", value: "model-one" }, { key: "m2", value: "model-two", contextWindow: 200000 }], defaultModel: "m2" };

/** 配布物 1 件。sha256 は seed から作る。agents は「登録名 → AgentInfo」。bad は検証に落ちる物。 */
export type FakeArchive = { sha256: string; agents: Record<string, AgentInfo>; bad?: boolean };
/** 成果物の URL → 配布物。 */
export type Reg = Record<string, FakeArchive>;
export const archive = (seed: string, agents: Record<string, AgentInfo> = { demo: AGENT }, bad = false): FakeArchive => ({ sha256: sha(seed), agents, ...(bad ? { bad } : {}) });

export type FakeLog = { load: Array<{ url: string; sha256?: string; keys: string[] }> };

export function fakeKuroco(reg: Reg, down = { v: false }, log: FakeLog = { load: [] }): KurocoPort & { log: FakeLog } {
  const ledger = new Map<string, { url: string; info: AgentInfo }>(); // 登録名 → 出所の URL と情報
  return {
    log,
    get agents() { return Object.fromEntries([...ledger].map(([n, x]) => [n, x.info])); },
    async loadAgent(url, options) {
      log.load.push({ url, ...(options?.sha256 ? { sha256: options.sha256 } : {}), keys: Object.keys(options ?? {}).sort() });
      if (down.v) throw new KurocoError("fetch", "network", "offline");
      const x = Object.hasOwn(reg, url) ? reg[url]! : undefined;
      if (!x) throw new KurocoError("unsupported", "not-found", `配布物が無い: ${url}`);
      if (!options?.sha256) throw new KurocoError("unsupported", "bad-source", "archive URL は sha256 が必須");
      if (x.bad || options.sha256 !== x.sha256) throw new KurocoError("integrity", "integrity", "ダイジェストが合わない");
      for (const n of Object.keys(x.agents)) {
        const cur = ledger.get(n);
        if (cur && cur.url !== url) throw Object.assign(new Error(`agent_name_taken: ${n}`), { code: "agent_name_taken" });
      }
      for (const [n, cur] of [...ledger]) if (cur.url === url && !Object.hasOwn(x.agents, n)) ledger.delete(n);
      for (const [n, info] of Object.entries(x.agents)) ledger.set(n, { url, info });
    },
  };
}
