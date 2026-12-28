import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, writeFile, access, stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { defaultExecutableResolveDeps, findInPath } from "@agent-hand/bantou-agent-bridge/runtime/executable";
import { createBuiltinRegistry, type BuiltinRegistryOptions } from "@agent-hand/bantou-agent-bridge/plugins";
import { defaultJaiSdkDeps, jaiChildEnv, nodeJaiSessionLaunch } from "@agent-hand/bantou-agent-bridge/plugins/jai";
import { createJaiPlugin, jaiCatalogNow } from "@agent-hand/bantou-agent-bridge/plugins/jai/plugin";
import type { AgentDeps, AgentPlugin, AgentRegistry, CliProcess, ProbeResult, RunErrorCode } from "@agent-hand/bantou-agent-bridge/runtime";
import { CAPABILITY_LABEL_MAX_LENGTH, CAPABILITY_MAX_AGENTS, CAPABILITY_MAX_MODELS, isValidModelId, isValidPluginId, type WorkerCapabilities } from "@agent-hand/bantou-protocol";
import { claudeModelChoices } from "@agent-hand/bantou-agent-bridge/plugins/claude";
import { stripNpxEnv } from "./child-env";
import { DEFAULT_AGENTS_ALLOWED, type Config } from "./config";

/** probe を取り直す間隔（ms）。probe は重いので、答える度には行わない。 */
export const PROBE_INTERVAL_MS = 5 * 60 * 1000;

/** 使えない理由の短い日本語（path・認証・生の応答は入れない）。probe の code ごと。 */
export const REASON_TEXT: Record<RunErrorCode | "not_allowed" | "catalog_unavailable" | "probing" | "unknown", string> = {
  auth_missing: "認証されていない。その host で認証すると使える",
  permission_denied: "権限が足りず動かせない",
  unsupported_platform: "この host では動かせない",
  executable_missing: "実行 file が見つからない。その host に入れると使える",
  session_missing: "前の会話が見つからない",
  timed_out: "時間切れ",
  crashed: "起動の確認で落ちた",
  output_invalid: "応答を読み取れなかった",
  provider_error: "provider の error で使えない",
  not_allowed: "この server の設定（agents.allowed）で許可していない",
  catalog_unavailable: "モデル一覧を用意できない",
  probing: "確認中",
  unknown: "この server は知らない plugin",
};

export type LaunchCheck =
  | { ok: true; pluginId: string; modelId?: string; modelValue?: string }
  | { ok: false; code: string; message: string };

/** CliLauncher の node 実装（detached で起こす）。 */
export const nodeCli: AgentDeps["cli"] = {
  async launch(cmd, args, opts) {
    const child = spawn(cmd, args, { cwd: opts.cwd, env: opts.env ?? process.env, stdio: ["pipe", "pipe", "ignore"], detached: true });
    const exited = new Promise<number>((res) => { child.on("exit", (c) => res(c ?? -1)); child.on("error", () => res(-1)); });
    child.on("error", () => {});
    child.stdout.setEncoding("utf8");
    const p: CliProcess = {
      stdout: child.stdout,
      write: async (d) => { child.stdin.write(d); },
      kill: async () => { try { if (child.pid) process.kill(-child.pid, "SIGKILL"); } catch { /* 終わっている */ } },
      exited,
    };
    return p;
  },
};

export function makeAgentDeps(log: (m: string) => void): AgentDeps {
  return {
    cli: nodeCli,
    fs: { readFile: (p) => readFile(p, "utf8"), writeFile: (p, d) => writeFile(p, d), exists: (p) => access(p).then(() => true, () => false), mode: (p) => stat(p).then((s) => s.mode & 0o777, () => null) },
    logger: { debug: () => {}, info: (m) => log(m), warn: (m) => log(m), error: (m) => log(m) },
    credentials: { resolve: async () => null },
    approval: async () => ({ decision: "deny", reason: "worker run: permission requests are denied" }),
  };
}

export interface AgentHost {
  registry: AgentRegistry;
  deps: AgentDeps;
  /** 起動の時の probe を済ませ、一定の間隔で取り直す。失敗しても投げない。 */
  start(): Promise<void>;
  stop(): void;
  /** server-info の workerCapabilities（キャッシュから。probe は行わない）。今「使える」と答えた物だけ。古い答えは載せない。 */
  workerCapabilities(): WorkerCapabilities;
  /** launch / reply の plugin・model の検査（起動の時点）。worker を起こす前に使う。 */
  check(pluginId: string, modelId: string | undefined, opts: { requireModel: boolean }): LaunchCheck;
  /**
   * registry を差し替える。消えた id・増えた id・中身が変わった id（manifest が違う物と opts.changed の物）だけ、instance と probe の答えを捨てる。
   * 変わらない id の答えは残す。増えた・変わった id は、次の probe が済むまで「確認中」で断る（allowed と probe の両方が要るのは今まで通り）。
   * 既に start した handle は呼び出し側が持つ物で、ここでは触らない。
   */
  switchRegistry(next: AgentRegistry, opts?: { changed?: readonly string[] }): { added: string[]; removed: string[]; changed: string[] };
  /** host を作る時に Kuroco と明示した id で、今の registry に在る物だけ true。無い host（test の偽物）は Kuroco 無しとして扱う。 */
  isKuroco?(id: string): boolean;
}

export interface AgentHostOptions {
  config: Config;
  log: (m: string) => void;
  /** registry の組み方（テストで偽の plugin・偽の実行 file を渡す）。既定は組み込み（claude は config.session.claude で決める）。 */
  registry?: AgentRegistry;
  builtin?: BuiltinRegistryOptions;
  intervalMs?: number;
  /** 時計（テスト用）。 */
  now?: () => number;
  /** JAI の実行子の entry の絶対 path。省くと内部用の env BANTOU_JAI_SESSION_ENTRY（bin/bantou.mjs が自分の package の物を入れる）。null = 載せない。 */
  jaiSessionEntry?: string | null;
  /** Kuroco の Worker 接合口（kurocoWorkerPlugin）として載せた plugin の id。ここに明示した id だけを Kuroco として扱う（transport などからは推測しない）。 */
  kurocoWorkerIds?: readonly string[];
}

/** 内部用の env。bin/bantou.mjs（jai-entry.mjs）が、同梱した実行子の絶対 path を入れる。無ければ JAI を載せない。 */
export const JAI_SESSION_ENTRY_ENV = "BANTOU_JAI_SESSION_ENTRY";

/**
 * Server の registry に載せる JAI の plugin（既存の createJaiPlugin を node の独立 entry で起こす）。
 * entry が無い・絶対 path でない・file が無い時は載せない（undefined）。SDK・認証の有無は probe が答える（ここでは決めない）。
 * 載せても、使えるのは config の agents.allowed に jai が在る時だけ（既定は許可しない）。
 */
export function serverJaiPlugin(entry: string | null | undefined, env: NodeJS.ProcessEnv, log: (m: string) => void): AgentPlugin | undefined {
  if (!entry) return undefined;
  if (!isAbsolute(entry) || !existsSync(entry)) {
    log("JAI は載せない: 実行子の entry が絶対 path でないか、file が無い");
    return undefined;
  }
  const sdk = { ...defaultJaiSdkDeps(), env };
  // 一覧が壊れていても server は止めない（一覧なし = catalog_unavailable として断る）
  const catalog = () => { try { return jaiCatalogNow(sdk); } catch { return null; } };
  const base = nodeJaiSessionLaunch(entry, env);
  // 子の env（SDK の dir・addon の path）は起こす度に決める: server を起こした後に SDK を置いても、次の実行から届く
  const launch = { command: base.command, args: base.args, get env(): NodeJS.ProcessEnv { return jaiChildEnv(env, sdk); } };
  return createJaiPlugin({ sdk, launch, catalog });
}

/** config.session.claude（実行 file を決める口）を、実際にある file にする。無ければ null（probe は executable_missing）。 */
async function resolveClaude(name: string, env: Record<string, string | undefined>): Promise<string | null> {
  if (isAbsolute(name) || name.includes("/")) return access(name).then(() => name, () => null);
  return findInPath(name, { ...defaultExecutableResolveDeps(), env: env as NodeJS.ProcessEnv });
}

const clip = (s: string, n: number): string => (s.length > n ? s.slice(0, n) : s);

export function createAgentHost(o: AgentHostOptions): AgentHost {
  const { config, log } = o;
  const claudePath = config.session.claude;
  const jaiPlugin = (): AgentPlugin | undefined => o.builtin?.jai
    ?? serverJaiPlugin(o.jaiSessionEntry === undefined ? process.env[JAI_SESSION_ENTRY_ENV] : o.jaiSessionEntry, { ...process.env, ...config.session.env }, log);
  let registry: AgentRegistry = o.registry ?? (() => {
    const jai = jaiPlugin();
    return createBuiltinRegistry({ ...o.builtin, ...(jai ? { jai } : {}), claude: { findExecutable: (env) => resolveClaude(claudePath, env), ...o.builtin?.claude } });
  })();
  const deps = makeAgentDeps(log);
  const allowed = new Set(config.agents?.allowed ?? DEFAULT_AGENTS_ALLOWED);
  const instances = new Map<string, ReturnType<AgentRegistry["create"]>>();
  const probes = new Map<string, { r: ProbeResult; at: number }>();
  const interval = o.intervalMs ?? PROBE_INTERVAL_MS;
  const now = o.now ?? Date.now;
  let probing = false;
  /** probe の途中で registry が替わった: 今の probe の後にもう 1 回取り直す。 */
  let again = false;
  let started = false;
  /** id ごとの世代。registry の切替で捨てた id は進める（切替の前に始めた probe の答えを書かない）。 */
  const revs = new Map<string, number>();
  let timer: ReturnType<typeof setInterval> | undefined;
  let stopped = false;
  const noted = new Map<string, string>();
  const noteOnce = (key: string, msg: string | undefined): void => {
    if (msg === undefined) { noted.delete(key); return; }
    if (noted.get(key) === msg) return;
    noted.set(key, msg);
    log(msg);
  };

  // モデルの一覧は manifest の固定の定義だけ（claude 本体からは取らない。#160）
  const catalogOf = (id: string) => registry.manifest(id).catalog;

  const probeAll = async (): Promise<void> => {
    if (probing) return; // 遅い probe に次の probe を重ねない
    probing = true;
    try {
      do { again = false; await probeEach(); } while (again && !stopped);
    } finally { probing = false; }
  };
  const probeEach = async (): Promise<void> => {
    await Promise.all(registry.ids().filter((id) => allowed.has(id)).map(async (id) => {
      const rev = revs.get(id) ?? 0;
      const current = (): boolean => (revs.get(id) ?? 0) === rev;
      try {
        let inst = instances.get(id);
        if (!inst) { inst = registry.create(id, deps); instances.set(id, inst); }
        const r = await inst.probe({ platform: process.platform, env: { ...process.env, ...config.session.env } });
        if (!stopped && current()) probes.set(id, { r, at: now() });
      } catch (e) {
        // probe の失敗で server は止めない
        log(`agent の probe に失敗（使えない物として扱う）: id=${id} ${e instanceof Error ? clip(e.message, 100) : "error"}`);
        if (current()) probes.set(id, { r: { available: false, code: "crashed", reason: "probe failed" }, at: now() });
      }
    }));
  };

  const state = (id: string): { available: true } | { available: false; code: string; text: string } => {
    if (!registry.ids().includes(id)) return { available: false, code: "unknown", text: REASON_TEXT.unknown };
    if (!allowed.has(id)) return { available: false, code: "not_allowed", text: REASON_TEXT.not_allowed };
    const m = registry.manifest(id);
    if (m.catalog === null) return { available: false, code: "catalog_unavailable", text: REASON_TEXT.catalog_unavailable };
    const e = probes.get(id);
    // 取り直しが 2 回分の間隔を過ぎても済んでいない（遅い・止まっている）なら、前の答えは「今使える」と言わない
    if (!e || now() - e.at > 2 * interval) return { available: false, code: "probing", text: REASON_TEXT.probing };
    const p = e.r;
    return p.available ? { available: true } : { available: false, code: p.code, text: REASON_TEXT[p.code] ?? REASON_TEXT.provider_error };
  };

  return {
    get registry() { return registry; },
    deps,
    isKuroco: (id) => (o.kurocoWorkerIds ?? []).includes(id) && registry.ids().includes(id),
    switchRegistry(next, opts) {
      const prev = registry;
      const before = new Set(prev.ids());
      const after = new Set(next.ids());
      const forced = new Set(opts?.changed ?? []);
      const removed = [...before].filter((id) => !after.has(id)).sort();
      const added = [...after].filter((id) => !before.has(id)).sort();
      const changed = [...after].filter((id) => before.has(id) && (forced.has(id) || JSON.stringify(prev.manifest(id)) !== JSON.stringify(next.manifest(id)))).sort();
      registry = next;
      for (const id of [...removed, ...added, ...changed]) {
        instances.delete(id);
        probes.delete(id);
        revs.set(id, (revs.get(id) ?? 0) + 1);
        noted.delete(`m:${id}`);
      }
      log(`agent の registry を切り替えた: 増えた=${added.length} 消えた=${removed.length} 変わった=${changed.length}`);
      // 起動の後だけ取り直す。probe の途中なら、その後にもう 1 回
      if (started && !stopped && added.length + changed.length > 0) {
        if (probing) again = true;
        else void probeAll();
      }
      return { added, removed, changed };
    },
    async start() {
      started = true;
      await Promise.race([probeAll(), new Promise<void>((r) => { const t = setTimeout(r, 15_000); t.unref?.(); })]);
      timer = setInterval(() => { void probeAll(); }, o.intervalMs ?? PROBE_INTERVAL_MS);
      timer.unref?.();
    },
    stop() { stopped = true; if (timer) clearInterval(timer); },
    workerCapabilities() {
      const all = [...registry.ids()].sort().filter(isValidPluginId);
      const agents = all.slice(0, CAPABILITY_MAX_AGENTS).flatMap((id) => {
        if (!state(id).available) return [];
        const cat = catalogOf(id);
        // claude は版つきの実 ID だけを載せる（通称・default は catalog に残し、check で保存済みの値を解くのにだけ使う。#160）
        const shown = cat ? (id === "claude" ? claudeModelChoices(cat) : { models: cat.models, recommendedModelId: cat.recommendedModelId as string | null }) : null;
        const seen = new Set<string>();
        const valid = (shown?.models ?? []).filter((x) => {
          if (!isValidModelId(x.id) || x.label.length === 0 || seen.has(x.id)) return false;
          seen.add(x.id);
          return true;
        });
        const total = shown?.models.length ?? 0;
        const models = valid.slice(0, CAPABILITY_MAX_MODELS).map((x) => ({ modelId: x.id, label: clip(x.label, CAPABILITY_LABEL_MAX_LENGTH) }));
        // 切った・載せなかった件数は、変わった時だけ 1 回残す（毎回は出さない）
        noteOnce(`m:${id}`, models.length < total ? `能力の通知: ${id} の model ${total} 件中 ${models.length} 件を載せた（上限 ${CAPABILITY_MAX_MODELS}・id の形が契約に合わない物は除く）` : undefined);
        if (models.length === 0) return [];
        const rec = shown?.recommendedModelId ?? undefined;
        return [{ pluginId: id, models, ...(rec !== undefined && models.some((m) => m.modelId === rec) ? { defaultModelId: rec } : {}) }];
      });
      noteOnce("a", all.length > CAPABILITY_MAX_AGENTS ? `能力の通知: agent ${all.length} 件中 ${CAPABILITY_MAX_AGENTS} 件を載せた（上限）` : undefined);
      return { launchSchemaVersion: 1, agents };
    },
    check(pluginId, modelId, opts) {
      const s = state(pluginId);
      if (!s.available) return { ok: false, code: s.code, message: `${pluginId} は使えない: ${s.text}` };
      const cat = catalogOf(pluginId)!;
      if (modelId === undefined) {
        if (opts.requireModel) return { ok: false, code: "model_required", message: `${pluginId} の launch には modelId が要る（省略は推奨のモデルにならない。明示で選ぶ）` };
        return { ok: true, pluginId };
      }
      const hit = cat.models.find((x) => x.id === modelId);
      if (!hit) return { ok: false, code: "model_unknown", message: `${pluginId} の catalog に無いモデル: ${clip(modelId, 60)}` };
      return { ok: true, pluginId, modelId, modelValue: hit.value };
    },
  };
}
