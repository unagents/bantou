/**
 * stream の process の起動前の関門（計画に無い足しの単位 B21）。
 * stream の process（-p --input-format stream-json）では、TUI で出る 3 つの確認（作業フォルダの信頼・--add-dir の dir の信頼・
 * 会話の持ち主違いの resume）が出ずに「Yes」相当で進む（実測）。そこで center が起こす前に確かめ、当たれば ask を出して待つ。
 *
 * - 信頼: `<configDir>/.claude.json` の `projects["<絶対 path>"].hasTrustDialogAccepted` が true の dir（祖先を含む）、
 *   または center の側の信頼の記録（agent ごと・path ごと。祖先を含む）に在れば信頼済み。~/.claude.json は書かない。
 * - 持ち主: resume する会話の jsonl の `{"type":"session-owner",…}` の行だけを読み（他の行は JSON として解かない）、
 *   accountUuid が今の login（`.claude.json` の oauthAccount.accountUuid）と違えば問う。今の login が取れない時・行が無い時は確かめない。
 * - 答えは AskBroker の requestGate（permission の ask、最初の 1 つで確定）。center は自動で答えない。
 * 会話の本文は読まない・log に出さない。
 */
import { createReadStream, existsSync, readFileSync } from "node:fs";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import type { AskBroker } from "./ask-broker.js";

export const GATE_TRUST_TOOL = "center:trust_folder";
export const GATE_OWNER_TOOL = "center:session_owner";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** dir とその祖先（dir 自身から根まで） */
export function selfAndAncestors(dir: string): string[] {
  const out: string[] = [];
  let cur = resolve(dir);
  for (;;) {
    out.push(cur);
    const up = dirname(cur);
    if (up === cur) return out;
    cur = up;
  }
}

/** `<configDir>/.claude.json` を読む（無い・壊れていれば null） */
export function readClaudeJson(configDir: string): Record<string, unknown> | null {
  try {
    const v = JSON.parse(readFileSync(join(configDir, ".claude.json"), "utf8"));
    return isRecord(v) ? v : null;
  } catch {
    return null;
  }
}

/** claude の側の記録で信頼済みか（祖先を含む） */
export function claudeTrusts(claudeJson: Record<string, unknown> | null, dir: string): boolean {
  const projects = claudeJson && isRecord(claudeJson.projects) ? claudeJson.projects : null;
  if (!projects) return false;
  return selfAndAncestors(dir).some((d) => {
    const p = projects[d];
    return isRecord(p) && p.hasTrustDialogAccepted === true;
  });
}

/** 今の login の accountUuid（取れなければ undefined） */
export function currentAccountUuid(claudeJson: Record<string, unknown> | null): string | undefined {
  const acc = claudeJson && isRecord(claudeJson.oauthAccount) ? claudeJson.oauthAccount : null;
  return acc && typeof acc.accountUuid === "string" && acc.accountUuid ? acc.accountUuid : undefined;
}

/** claude の会話の jsonl の置き場（`<configDir>/projects/<cwd の英数字以外を - にした物>/<id>.jsonl`） */
export function conversationJsonlPath(configDir: string, cwd: string, sessionId: string, configDirIsHome = false): string {
  // E1d: CLAUDE_CONFIG_DIR が無く HOME を渡された時、claude の置き場は ~/.claude/projects
  return join(configDirIsHome ? join(configDir, ".claude") : configDir, "projects", resolve(cwd).replace(/[^a-zA-Z0-9]/g, "-"), `${sessionId}.jsonl`);
}

const OWNER_PREFIX = /^\{\s*"type"\s*:\s*"session-owner"/;

/** jsonl の session-owner の行の accountUuid（その行だけを JSON として解く。他の行は先頭だけ見て捨てる） */
export async function readSessionOwner(jsonlPath: string): Promise<string | undefined> {
  if (!existsSync(jsonlPath)) return undefined;
  const rl = createInterface({ input: createReadStream(jsonlPath, { encoding: "utf8" }), crlfDelay: Infinity });
  try {
    for await (const line of rl) {
      if (!OWNER_PREFIX.test(line)) continue;
      try {
        const v = JSON.parse(line);
        return isRecord(v) && typeof v.accountUuid === "string" ? v.accountUuid : undefined;
      } catch {
        return undefined;
      }
    }
    return undefined;
  } finally {
    rl.close();
  }
}

/**
 * center の側の信頼の記録。file は `<stateDir>/conversation-trust.json`（0600）、
 * 形は `{ "version": 1, "agents": { "<agent>": ["<絶対 path>", …] } }`。
 */
export interface TrustStore {
  trusts(agent: string, dir: string): Promise<boolean>;
  add(agent: string, dir: string): Promise<void>;
}

export function createTrustStore(file: string): TrustStore {
  const load = async (): Promise<Record<string, string[]>> => {
    try {
      const v = JSON.parse(await readFile(file, "utf8"));
      if (!isRecord(v) || !isRecord(v.agents)) return {};
      const out: Record<string, string[]> = {};
      for (const [k, list] of Object.entries(v.agents)) if (Array.isArray(list)) out[k] = list.filter((x): x is string => typeof x === "string");
      return out;
    } catch {
      return {};
    }
  };
  let chain: Promise<unknown> = Promise.resolve();
  return {
    async trusts(agent, dir) {
      const list = new Set((await load())[agent] ?? []);
      return selfAndAncestors(dir).some((d) => list.has(d));
    },
    add(agent, dir) {
      const next = chain.then(async () => {
        const agents = await load();
        const abs = resolve(dir);
        const list = agents[agent] ?? [];
        if (!list.includes(abs)) list.push(abs);
        agents[agent] = list;
        await mkdir(dirname(file), { recursive: true, mode: 0o700 });
        const tmp = `${file}.${process.pid}.tmp`;
        await writeFile(tmp, `${JSON.stringify({ version: 1, agents }, null, 2)}\n`, { mode: 0o600 });
        await chmod(tmp, 0o600);
        await rename(tmp, file);
      });
      chain = next.catch(() => {});
      return next;
    },
  };
}

export interface LaunchGateOptions {
  /** 信頼の記録の key（名前つきの agent は CLAUDE_CONFIG_DIR が違うので agent ごと） */
  agent: string;
  /** その agent の claude の設定の dir（CLAUDE_CONFIG_DIR か HOME） */
  configDir: string;
  cwd: string;
  addDirs?: string[];
  /** resume する claude の session id（在れば持ち主を確かめる） */
  resumeSessionId?: string | null;
  /** E1d: configDir が HOME（CLAUDE_CONFIG_DIR が無い）か。jsonl は ~/.claude/projects を見る */
  configDirIsHome?: boolean;
  /** E1d: 引き継ぎの session。持ち主の確かめを省く（同じ session の記録の id の jsonl を引き継ぐ） */
  skipOwnerCheck?: boolean;
  /** jsonl の置き場（既定 conversationJsonlPath） */
  jsonlPath?: string;
  store: TrustStore;
  /** X4: agent の側の信頼の記録（在れば .claude.json の代わりに使う。codex は CODEX_HOME の config.toml） */
  agentTrusts?: (dir: string) => boolean;
  /** X4: 持ち主を確かめるか（既定 true。codex は false） */
  checkOwner?: boolean;
  /** R39 H1: 引き継ぎの session。cwd が信頼済みなら、参照フォルダの確かめを省いて center の記録に足す（端末の道では add-dir に問いが無かった） */
  trustAddDirsWithCwd?: boolean;
  /** 問いの文に出す本体の名前（既定 claude） */
  agentLabel?: string;
  broker: Pick<AskBroker, "requestGate">;
  /** askId を作る（既定 gate-<種類>-<連番>-<時刻>） */
  newAskId?: (kind: "trust" | "owner") => string;
  signal?: AbortSignal;
  log?: (msg: string) => void;
}

export type LaunchGateResult = { ok: true } | { ok: false; reason: "trust_denied" | "owner_denied" | "cancelled"; dir?: string };

let seq = 0;

/** 関門を順に確かめ、当たれば問う。全部通れば ok。 */
export async function runLaunchGate(o: LaunchGateOptions): Promise<LaunchGateResult> {
  const log = o.log ?? (() => {});
  const newId = o.newAskId ?? ((k) => `gate-${k}-${++seq}-${Date.now()}`);
  const claudeJson = o.agentTrusts ? null : readClaudeJson(o.configDir);
  const agentTrusts = o.agentTrusts ?? ((d: string) => claudeTrusts(claudeJson, d));
  const label = o.agentLabel ?? "claude";
  const dirs = [o.cwd, ...(o.addDirs ?? [])].map((d) => resolve(d)).filter((d, i, a) => a.indexOf(d) === i);
  let cwdTrusted = false;
  for (const dir of dirs) {
    if (o.trustAddDirsWithCwd && cwdTrusted && dir !== resolve(o.cwd)) {
      if (!agentTrusts(dir) && !(await o.store.trusts(o.agent, dir))) await o.store.add(o.agent, dir).catch((e) => log(`launch-gate: 信頼の記録に足せない (${o.agent}): ${(e as Error).message}`));
      continue;
    }
    if (agentTrusts(dir) || (await o.store.trusts(o.agent, dir))) {
      if (dir === resolve(o.cwd)) cwdTrusted = true;
      continue;
    }
    const kind = dir === resolve(o.cwd) ? "cwd" : "add_dir";
    log(`launch-gate: 信頼の確認を出す (${o.agent} ${kind})`);
    const r = await o.broker.requestGate({
      askId: newId("trust"),
      toolName: GATE_TRUST_TOOL,
      input: { path: dir, kind, agent: o.agent },
      description: kind === "cwd" ? `作業フォルダ ${dir} を信頼して ${label} を起こしますか` : `追加のフォルダ ${dir} を信頼して ${label} に渡しますか`,
      signal: o.signal,
    });
    if (r !== "allow") return { ok: false, reason: r === "deny" ? "trust_denied" : "cancelled", dir };
    await o.store.add(o.agent, dir);
    if (dir === resolve(o.cwd)) cwdTrusted = true;
  }
  if (o.resumeSessionId && o.checkOwner !== false && o.skipOwnerCheck !== true) {
    const current = currentAccountUuid(claudeJson);
    if (current) {
      const owner = await readSessionOwner(o.jsonlPath ?? conversationJsonlPath(o.configDir, o.cwd, o.resumeSessionId, o.configDirIsHome));
      if (owner && owner !== current) {
        log(`launch-gate: 持ち主違いの確認を出す (${o.agent})`);
        const r = await o.broker.requestGate({
          askId: newId("owner"),
          toolName: GATE_OWNER_TOOL,
          input: { sessionId: o.resumeSessionId, agent: o.agent },
          description: "この会話は別の account の物です。今の login で続けますか",
          signal: o.signal,
        });
        if (r !== "allow") return { ok: false, reason: r === "deny" ? "owner_denied" : "cancelled" };
      }
    }
  }
  return { ok: true };
}

