/**
 * 定義の削除の引き継ぎ（#11）の test の台。本物の store・本物の引き継ぎ・本物の session manager を daemon と同じ配線でつなぐ（偽物は端末の supervisor と claude・codex の子だけ）。
 * 実行中の判定も daemon と同じ（一覧の状態から引く）。codex は PATH の先頭に置いた偽の実行 file で、使える・使えないを決める（host の codex は使わない）。
 */
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createAgentDeleteHandover, JOURNAL_FILE } from "../../src/agent-delete-handover.js";
import { parseConfig, type ProjectConfig } from "../../src/config.js";
import { createHandoverPort } from "../../src/handover-port.js";
import { createNamedAgentStore, pickAgentRow, type NamedAgentRecord } from "../../src/named-agents.js";
import type { RcStatus, RemoteControlSupervisor } from "../../src/remote-control.js";
import { createSessionManager, type SavedSession } from "../../src/sessions.js";
import { createJsonListStore } from "../../src/store.js";
import { restoreOnStart } from "../../src/startup-restore.js";
import { testTmp } from "./test-tmp.js";

const FAKE_CLAUDE = fileURLToPath(new URL("../fixtures/fake-claude-supervisor.mjs", import.meta.url));
const FAKE_CODEX = fileURLToPath(new URL("../fixtures/fake-codex-conversation.mjs", import.meta.url));

export type Row = Record<string, any>;
export const def = (id: string, kind = "claude", month = 1, extra: object = {}): Row => ({ id, name: id, kind, createdAt: `2026-0${month}-01T00:00:00.000Z`, home: "own", method: null, color: "indigo", ...extra });

/** PATH の先頭に偽の codex を置く。usable = 版を答える / broken = 必ず失敗する。戻り値で元に戻す。 */
export function fakeCodexOnPath(dir: string, how: "usable" | "broken"): () => void {
  const bin = join(dir, `bin-${how}`);
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "codex"), how === "usable" ? '#!/bin/sh\necho "codex-cli 99.0.0"\n' : "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const old = process.env.PATH;
  process.env.PATH = `${bin}:${old ?? ""}`;
  return () => { process.env.PATH = old; };
}

/** 端末の supervisor の代わり。登録の中身（種類・設定・指示）を控え、起動の直前に本物と同じく使う行を引き直す。 */
function fakeSupervisor(regs: Map<string, Row>, launches: Row[], onLaunch?: BootOpts["onLaunch"]) {
  const map = new Map<string, RcStatus>();
  const mk = (p: ProjectConfig): RcStatus => ({ project: p.name, path: p.path, state: "stopped", pid: null, sessionUrl: null, environmentUrl: null, restarts: 0, lastExit: null, startedAt: null, args: null, instructions: false, claude: { path: "claude", source: "PATH" }, auth: "ok", loginUrl: null, loginError: null }) as RcStatus;
  const get = (n: string): RcStatus => { const s = map.get(n); if (!s) throw new Error(`未定義の project: ${n}`); return s; };
  return {
    add: (p: ProjectConfig, o: Row = {}) => { if (map.has(p.name)) throw new Error(`project が既に存在: ${p.name}`); map.set(p.name, mk(p)); regs.set(p.name, { agent: o.agent, agentConfig: o.agentConfig, instructions: o.instructions, namedResolve: o.namedResolve }); },
    remove: async (n: string) => { get(n); map.delete(n); regs.delete(n); },
    start: async (n: string) => ({ ...get(n) }),
    stop: async (n: string) => ({ ...get(n) }),
    setAgent: (n: string, agent: string, agentConfig: unknown) => { get(n); Object.assign(regs.get(n)!, { agent, agentConfig }); },
    setAgentConfig: (n: string, agentConfig: unknown) => { get(n); regs.get(n)!.agentConfig = agentConfig; },
    setInstructions: (n: string, instructions: string) => { get(n); regs.get(n)!.instructions = instructions; },
    setAddDirs() {}, setOutputStyle() {}, setMemory() {},
    status: (n: string) => ({ ...get(n) }),
    list: () => [...map.values()].map((s) => ({ ...s })),
    conversationLaunch: async (n: string) => {
      await onLaunch?.(n, "定義を引く前");
      const r = regs.get(n)?.namedResolve?.();
      if (r && "error" in r) return { ok: false, error: r.error };
      launches.push({ name: n, agentId: r?.env?.HO_AGENT });
      await onLaunch?.(n, "定義を引いた後");
      return { ok: true, command: process.execPath, args: [], env: { ...process.env }, cwd: get(n).path };
    },
  } as unknown as RemoteControlSupervisor;
}

export interface Fx { agents: Row[]; defaultAgentId: string | null; main?: Row[]; others?: Row[] }
export interface BootOpts {
  /** 引き継ぎの書き込みの点（write: / wrote: / rm:）。投げると「そこで落ちた」。 */
  fault?: (point: string) => void;
  /** 起動の組み立ての途中で待たせる・投げる（起動を組む時に 2 回呼ぶ）。 */
  onLaunch?: (name: string, when: "定義を引く前" | "定義を引いた後") => Promise<void> | void;
  /** 実行中の判定を差し替える（省略 = daemon と同じ）。 */
  isRunning?: (name: string) => boolean;
  makeHandoff?: (name: string) => Promise<unknown>;
  /** この定義では起動を組めない（実行 file が無い等）。 */
  brokenAgents?: { has(id: string): boolean };
  /** sessions.json を読んだ後、手元に並べる前に待たせる（起動の途中の場面）。 */
  onLoad?: () => Promise<void>;
  /** sessions.json の保存で、中身を決めた後・書く前に待たせる（遅い保存の場面）。 */
  onSave?: () => Promise<void> | void;
  /** 保存の列を受け取る（直列の外からの保存を起こす。createSessionManager の testPersistProbe）。 */
  persistProbe?: (persist: () => Promise<void>) => void;
  /** 前の版の接続の設定（createSessionManager の legacyConnections）。 */
  legacyConnections?: unknown;
  /** 資格情報の置き場を消す前（daemon は logout。最大 5 秒）。待たせると、止まった削除の続きの間の場面になる。 */
  beforeRemoveHome?: (id: string) => Promise<void>;
  /** sessions.json の読み込みを、最初の n 回だけこの理由で失敗させる（読み直しの間の場面）。onRead は失敗を返す前に待たせる。 */
  readFails?: { n: number; code: string; onRead?: () => Promise<void> };
  /** createSessionManager にそのまま足す物（center 共通の設定の store 等）。 */
  manager?: Row;
}

export class HandoverCenter {
  readonly dir = mkdtempSync(join(testTmp(), "ho-"));
  readonly logs: string[] = [];
  private open: { mgr: any }[] = [];
  /** 起動の途中の center（boot が返る前に操作する test 用）。 */
  last: { mgr: any; port: ReturnType<typeof createHandoverPort>; launches: Row[]; store: ReturnType<typeof createNamedAgentStore>; events: Row[] } | null = null;
  private restorePath: () => void = () => undefined;

  constructor(codex: "usable" | "broken" = "usable") { this.codex(codex); }
  codex(how: "usable" | "broken"): void { this.restorePath(); this.restorePath = fakeCodexOnPath(this.dir, how); }

  seed(fx: Fx): void {
    const full = (r: Row): Row => ({ path: join(this.dir, "work", r.name), permissionMode: "acceptEdits", createdAt: `2026-01-02T00:00:00.000Z#${r.name}`, conversation: true, ...r });
    this.writeAgents(fx.agents, fx.defaultAgentId);
    writeFileSync(join(this.dir, "sessions.json"), JSON.stringify((fx.main ?? []).map(full)));
    writeFileSync(join(this.dir, "agent-sessions.json"), JSON.stringify((fx.others ?? []).map(full)));
    for (const a of fx.agents) {
      mkdirSync(join(this.dir, "agent-homes", a.id), { recursive: true });
      writeFileSync(join(this.dir, "agent-homes", a.id, ".bantou-own-login"), "");
    }
    for (const r of [...(fx.main ?? []), ...(fx.others ?? [])]) mkdirSync(join(this.dir, "work", r.name), { recursive: true });
  }
  writeAgents(agents: Row[], defaultAgentId: string | null): void { writeFileSync(join(this.dir, "agents.json"), JSON.stringify({ version: 2, defaultAgentId, agents })); }
  defaultId(): string | null { return JSON.parse(readFileSync(join(this.dir, "agents.json"), "utf8")).defaultAgentId ?? null; }
  agents(): Row[] { return JSON.parse(readFileSync(join(this.dir, "agents.json"), "utf8")).agents; }

  /** center の起動 1 回（daemon と同じ順 = startup-restore.ts: 止まった削除の続き → session の復帰）。 */
  async boot(o: BootOpts = {}) {
    let mgr: any;
    const handover = createAgentDeleteHandover({
      dir: this.dir,
      isRunning: o.isRunning ?? ((name) => { if (mgr?.inUse) return mgr.inUse(name); const i = mgr?.list().find((x: Row) => x.name === name); return !!i && i.sleeping !== true && i.state !== "stopped" && i.state !== "error"; }),
      ...(o.fault ? { fault: o.fault } : {}),
      ...(o.makeHandoff ? { makeHandoff: o.makeHandoff } : {}),
      ...(o.beforeRemoveHome ? { beforeRemoveHome: (def: Row) => o.beforeRemoveHome!(def.id) } : {}),
    } as never);
    const regs = new Map<string, Row>();
    const launches: Row[] = [];
    const dropped: string[] = [];
    const events: Row[] = [];
    const sleeps: string[] = [];
    const row = (id: string): Row | undefined => this.agents().find((a) => a.id === id);
    let fails = o.readFails?.n ?? 0;
    const readFile = async (p: string): Promise<string> => {
      if (fails-- > 0) { await o.readFails!.onRead?.(); throw Object.assign(new Error(`${o.readFails!.code}: 読めない`), { code: o.readFails!.code }); }
      return readFileSync(p, "utf8");
    };
    const main = createJsonListStore<SavedSession>(join(this.dir, "sessions.json"), (m) => void this.logs.push(m), o.readFails ? { waits: [5, 5, 5], readFile } : {});
    const held = <T,>(f: (() => Promise<T>) | undefined) => (f && o.onLoad ? async () => { const v = await f(); await o.onLoad!(); return v; } : f);
    mgr = createSessionManager({
      config: parseConfig({ conversationView: false, workspace: join(this.dir, "ws") }, join(this.dir, "c.json")),
      supervisor: fakeSupervisor(regs, launches, o.onLaunch),
      ...(o.persistProbe ? { testPersistProbe: o.persistProbe } : {}),
      store: { ...main, save: async (items: Row[] | (() => Row[])) => { const snap = typeof items === "function" ? items() : items; await o.onSave?.(); return main.save(snap as never); }, load: held(main.load)!, loadStrict: held(main.loadStrict) },
      agentStore: createJsonListStore<SavedSession>(join(this.dir, "agent-sessions.json"), (m) => void this.logs.push(m)),
      log: (m: string) => void this.logs.push(m),
      waitMs: 0,
      conversationIdWaitMs: 300,
      handover,
      events: { publish: (e: Row) => void events.push(e) },
      onDeleted: (name: string) => void dropped.push(`消した:${name}`),
      onRenamed: (from: string, to: string) => void dropped.push(`改名:${from}:${to}`),
      ...(o.legacyConnections ? { legacyConnections: o.legacyConnections } : {}),
      onSleepChange: (name: string, sleeping: boolean) => void sleeps.push(`${name}:${sleeping}`),
      namedAgentInfo: (id: string) => { const a = row(id); return a ? { kind: a.kind, name: a.name } : null; },
      namedLaunch: (id: string) => (o.brokenAgents?.has(id) ? { error: "実行 file が無い" } : row(id) ? { env: { HO_AGENT: id } } : { error: "行が無い" }),
      pickAgent: (rec: Row) => pickAgentRow(this.agents() as NamedAgentRecord[], rec),
      conversation: { claudePath: process.execPath, prefixArgs: [FAKE_CLAUDE], codexPath: process.execPath, codexPrefixArgs: [FAKE_CODEX] },
      ...(o.manager ?? {}),
    } as never);
    const port = createHandoverPort(handover, () => mgr);
    this.open.push({ mgr });
    // 画面からの削除・追加が通る口（daemon と同じく、引き継ぎの間口を渡す）
    const store = createNamedAgentStore({ dir: this.dir, handover: port, sessionsUsing: (id: string) => mgr.sessionsUsingAgent(id), log: (m: string) => void this.logs.push(m) });
    this.last = { mgr, port, launches, store, events };
    let resumed: Awaited<ReturnType<typeof handover.resume>> | null = null;
    await restoreOnStart({ sessions: mgr, handover: { resume: async () => (resumed = await handover.resume()) }, log: (m) => void this.logs.push(m) });
    return { mgr, handover, regs, launches, events, sleeps, dropped, resumed: resumed as Awaited<ReturnType<typeof handover.resume>> | null, port, store };
  }
  /** center が終わる（投げ済みの保存を待つ。daemon の終わりと同じ）。 */
  async shutdown(): Promise<void> {
    for (const { mgr } of this.open.splice(0)) {
      await mgr.flushPersists(3000);
      for (const s of mgr.list()) await mgr.stop(s.name).catch(() => undefined);
      await mgr.flushPersists(3000);
    }
    // center の終了の再現: 実際の終了は止めた印を残さない（mgr.stop は利用者の stop で印を残す）ので、終了しただけの記録にする
    for (const f of ["sessions.json", "agent-sessions.json"]) {
      if (!existsSync(join(this.dir, f))) continue;
      // test がわざと壊した・読めなくした file は、そのまま残す（Center が上書き・移動しない事を test が見る）
      let rows: Row[];
      try { rows = this.read(f); } catch { continue; }
      if (!Array.isArray(rows) || !rows.some((r) => "userStopped" in r)) continue;
      for (const r of rows) delete (r as { userStopped?: unknown }).userStopped;
      writeFileSync(join(this.dir, f), JSON.stringify(rows));
    }
  }
  async close(): Promise<void> {
    await this.shutdown();
    this.restorePath();
    for (const f of ["sessions.json", "agent-sessions.json"]) if (existsSync(join(this.dir, f))) chmodSync(join(this.dir, f), 0o600);
    rmSync(this.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
  private read(f: string): Row[] { return JSON.parse(readFileSync(join(this.dir, f), "utf8")); }
  writeMain(rows: Row[]): void { writeFileSync(join(this.dir, "sessions.json"), JSON.stringify(rows)); }
  main(): Row[] { return this.read("sessions.json"); }
  others(): Row[] { return this.read("agent-sessions.json"); }
  /** 2 つの file を通して、その名前の行（1 行だけの時。0 行は undefined、2 行以上は投げる）。 */
  row(name: string): Row | undefined {
    const l = [...this.main(), ...this.others()].filter((r) => r.name === name);
    if (l.length > 1) throw new Error(`${name} が ${l.length} 行在る`);
    return l[0];
  }
  journal(): Row | null { const p = join(this.dir, JOURNAL_FILE); return existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : null; }
}

export const until = async (f: () => boolean, what = "条件", ms = 8000): Promise<void> => {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) assert.fail(`待っても来ない: ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
};
