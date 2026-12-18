// 名前つきの agent の、画面上の login の runner（設計 docs/design/named-agents.md の 4.1〜4.3・4.5）。
// session に紐づかない短命の子 process（pipe・自分の process group・shell を通さない）で
// `claude auth login --claudeai` / `codex login --device-auth` を起こし、URL（と codex の device code）を拾う。
// URL・code・token は log・file に書かない（attempt の記録は memory だけ）。
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, chmodSync, lstatSync, unlinkSync, existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { claudeTrusts, readClaudeJson, type TrustStore } from "./conversation/launch-gate.js";
import { log as logMsg } from "./log.js";
import { copyClaudeSettings, copyCodexHome, discardTokenBackup, recoverTokenBackups, finalizeOwn, hasSwitchingMark, markSwitching, restoreSettings, stripOauthToken, SwitchCopyError } from "./agent-home-switch.js";
import { findAuthUrl, isAuthUrl } from "./agents/claude/auth-url.js";
import { LOGIN_CODE } from "./agents/claude/login.js";
import { SHELL_ENV_EXCLUDE_PATTERNS } from "./agents/codex/mcp.js";
import { agentDescriptors, descriptorOf, type AgentLoginSpec } from "./agents/registry.js";
import { AGENT_GONE, checkExecutableQuick, homeEnvName, homeOfRecord, type AgentKind, type NamedAgentRecord, type NamedAgentStore } from "./named-agents.js";

/** 種類ごとの login の記述（記述表から。null = bantou から login を扱わない種類）。 */
const loginOf = (kind: AgentKind): AgentLoginSpec | null => descriptorOf(kind)?.login ?? null;

/** 外す時の logout の上限（L7）。 */
export const LOGOUT_TIMEOUT_MS = 5000;

/** logout の引数（L7）。claude: `auth logout`、codex: `logout`。 */
export function logoutArgs(kind: AgentKind): string[] {
  return [...(loginOf(kind)?.logoutArgs ?? [])];
}

export type AgentLoginState = "starting" | "waiting-code" | "waiting-device" | "verifying" | "succeeded" | "failed" | "cancelled" | "timeout";
export type AgentLoginCheck = "OK" | "NONE" | "UNKNOWN";
/** 一覧の login の値（login が動いている最中は IN_PROGRESS）。 */
export type AgentLoginListValue = AgentLoginCheck | "IN_PROGRESS";

export interface AgentLoginAttemptView {
  attemptId: string;
  agentId: string;
  kind: AgentKind;
  state: AgentLoginState;
  loginUrl: string | null;
  deviceCode: string | null;
  reason: string | null;
  startedAt: number;
  expiresAt: number;
}

export class AgentLoginError extends Error {}

/** 確かめの結果（A.7）。claude: auth status --json の loggedIn・loginExpiresAt、codex: login status の終了 code。それ以外は読まない・残さない。 */
export type ProbeResult =
  | { state: "in"; expiresAt: number | null }
  | { state: "out" }
  | { state: "unavailable"; reason: string };

export interface AgentLoginTimings {
  claudeMs: number;
  codexMs: number;
  startIntervalMs: number;
  keepFinishedMs: number;
  checkCacheMs: number;
  statusTimeoutMs: number;
  killStepMs: number;
  /** claude: URL も code 待ちの文も出ない時の上限（設計 4.2）。 */
  urlMs: number;
  /** claude: code を入れてから process が終わるまでの上限（設計 4.2）。 */
  verifyMs: number;
  /** 外す時の logout の上限（L7。省く = 5 秒）。 */
  logoutMs?: number;
  /** ログイン・貼り付けの後の確かめ直し: 間（ms）・回数（2 回目以降）・合わせての上限（ms）。claude が credential を書き終える前に聞く競り合いの備え。 */
  confirmGapMs: number;
  confirmRetries: number;
  confirmMaxMs: number;
}
export const DEFAULT_AGENT_LOGIN_TIMINGS: AgentLoginTimings = {
  claudeMs: 10 * 60_000,
  codexMs: 15 * 60_000,
  startIntervalMs: 10_000,
  keepFinishedMs: 10 * 60_000,
  checkCacheMs: 60_000,
  statusTimeoutMs: 5_000,
  killStepMs: 2_000,
  urlMs: 20_000,
  verifyMs: 60_000,
  confirmGapMs: 1_500,
  confirmRetries: 3,
  confirmMaxMs: 10_000,
};
export const AGENT_LOGIN_MAX_CONCURRENT = 2;
/** center 全体の login の開始の上限（M3: 1 分に 6 回まで）。 */
export const AGENT_LOGIN_GLOBAL_WINDOW_MS = 60_000;
export const AGENT_LOGIN_GLOBAL_MAX_STARTS = 6;
export const TOO_MANY_LOGIN_STARTS = "ログインの開始が多すぎる。少し待ってからやり直す";
export const STATUS_MAX_CONCURRENT = 2;
const TAIL_BYTES = 4096;
const NO_BROWSER = "#!/bin/sh\nexit 0\n";

export interface TrustCarry { store: TrustStore; dirsOf: (agentId: string) => string[] }

/** 切り替えの成功の時: 前の置き場（端末のログイン）で信頼済みの dir だけを center の信頼の記録に足す（.claude.json は写さない・読むだけ）。失敗しても切り替えは成功のまま。 */
export async function carryClaudeTrust(t: TrustCarry | undefined, agentId: string, env: NodeJS.ProcessEnv): Promise<void> {
  if (!t) return;
  try {
    const prev = readClaudeJson(env.CLAUDE_CONFIG_DIR || env.HOME || process.env.HOME || "");
    if (!prev) return;
    for (const d of new Set(t.dirsOf(agentId).map((x) => resolve(x)))) {
      if (claudeTrusts(prev, d)) await t.store.add(agentId, d).catch(() => undefined);
    }
  } catch { /* 引き継げなくても問いが出るだけ */ }
}

export interface AgentLoginOpts {
  store: NamedAgentStore;
  /** center の設定 dir（bin/bantou-no-browser を置く）。 */
  dir: string;
  timings?: Partial<AgentLoginTimings>;
  /** 元の env（既定 process.env）。 */
  baseEnv?: NodeJS.ProcessEnv;
  /** path の無い agent の実行 file（既定: 種類の名前を PATH で探す）。 */
  defaultExecutable?: (kind: AgentKind) => string | Promise<string>;
  now?: () => number;
  /** その行を使っていて動いている session の名前（codex の会話の写しの前に、動いていれば断る）。 */
  runningSessions?: (agentId: string) => string[];
  /** 引き継いだ行（terminal）の切り替えに成功した時（行を own に替えた後・試みの終わりの前）。失敗の印を消し、通知を流す。 */
  onSwitched?: (agentId: string) => void;
  /** 信頼の引き継ぎ（claude の行の切り替えの成功の時）: center の信頼の記録と、その行を使う session の作業 dir・参照 dir。両方在る時だけ働く。 */
  trust?: TrustCarry;
}

export interface AgentLoginManager {
  startAgentLogin(agentId: string): Promise<AgentLoginAttemptView>;
  submitAgentLoginCode(attemptId: string, code: string): Promise<AgentLoginAttemptView>;
  cancelAgentLogin(attemptId: string): Promise<AgentLoginAttemptView>;
  agentLoginAttempt(attemptId: string): AgentLoginAttemptView | null;
  checkAgentLogin(agentId: string): Promise<AgentLoginCheck>;
  /** 状態の確かめ（A.7）。覚えを使わず 1 回走らせる。terminal の行は置き場の env を渡さない。同じ行に同時に 1 本（走っている間は同じ結果を待つ）。 */
  probeAgentLogin(agentId: string): Promise<ProbeResult>;
  /** 動いている login の試み（ブラウザ・貼り付けの確かめ）が在るか。 */
  hasActiveAttempt(agentId: string): boolean;
  /**
   * 貼り付けの確かめの枠（A.8。1 行に 1 つ）。ブラウザの試み・別の貼り付けが動いていれば断る。center 全体の開始の上限と同時の数に乗る。
   * 枠の間は hasActiveAttempt が true（状態は IN_PROGRESS）。終えたら必ず end を呼ぶ。
   */
  beginPaste(agentId: string): { end(): void };
  /** 指定の env で `auth status` / `login status` を 1 回流す（置き場を作らない）。 */
  probeWith(kind: AgentKind, exe: string, env: Record<string, string>): Promise<ProbeResult>;
  /** probeWith と同じだが、ログイン済み以外（false・読めない・時間切れ）なら短い間を置いて数回まで確かめ直す（ログイン・貼り付けの直後用）。 */
  confirmWith(kind: AgentKind, exe: string, env: Record<string, string>): Promise<ProbeResult>;
  /** login の試みが終わった時（成功・失敗・取り消し・時間切れ）。解除関数を返す。 */
  onAttemptEnd(fn: (agentId: string, state: AgentLoginState) => void): () => void;
  /** 一覧の login（process を起こさない。覚えが無ければ UNKNOWN）。 */
  cachedAgentLogin(agentId: string): AgentLoginListValue;
  /** path を変えた時など: login の状態の覚えを消す（次の確かめで取り直す）。 */
  forgetAgentLoginCheck?(agentId: string): void;
  /** center が止まる時: 動いている login を止める。 */
  shutdown(): Promise<void>;
  /**
   * agent を外す時（L7）: 動いている login を止め、置き場の env で logout を 1 回流す（shell を通さない・上限 5 秒・失敗は無視）。
   * 既定の agent・置き場が空の時は何もしない。結果は終了 code（流さなかった・失敗は null）。
   */
  logoutForRemoval(agent: NamedAgentRecord, home: string): Promise<number | null>;
}

interface Attempt {
  id: string;
  agentId: string;
  kind: AgentKind;
  state: AgentLoginState;
  url: string | null;
  deviceCode: string | null;
  sawPrompt: boolean;
  reason: string | null;
  startedAt: number;
  expiresAt: number;
  child: ChildProcess | null;
  pgid: number | null;
  tail: string;
  exe: string;
  env: Record<string, string>;
  timer: NodeJS.Timeout | null;
  stepTimer: NodeJS.Timeout | null;
  exited: Promise<number | null>;
  finishing: boolean;
  removeAt: number;
  /** terminal の行の試み（置き場は試みの間だけの物。created = この試みで置き場を作った）。 */
  switching: { home: string; created: boolean; srcHome: string; switched: boolean } | null;
}

const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-_]/g;
const DEVICE_CODE_RE = /\b[A-Z0-9]{4}-[A-Z0-9]{5}\b/;
const DEVICE_CODE_FALLBACK_RE = /\b[A-Z0-9]{3,8}-[A-Z0-9]{3,8}\b/;
/** 伏せる時の code（L1: 1 行の中の全部・小文字も）。 */
const REDACT_CODE_RE = /\b[A-Za-z0-9]{3,8}-[A-Za-z0-9]{3,8}\b/g;
/** scheme の無い URL（L1）。`.tld/…` を先に探し、host の頭は後ろ向きに辿る（host から始める正規表現は、長い連続で 2 乗に遅い）。 */
const REDACT_BARE_URL_RE = /\.[a-z]{2,}\/\S*/gi;
function redactBareUrls(l: string): string {
  let out = "";
  let last = 0;
  REDACT_BARE_URL_RE.lastIndex = 0;
  for (let m = REDACT_BARE_URL_RE.exec(l); m; m = REDACT_BARE_URL_RE.exec(l)) {
    let i = m.index;
    while (i > last && /[a-z0-9.-]/i.test(l[i - 1]!)) i--;
    if (i === m.index) continue; // host が空
    out += l.slice(last, i) + "[url]";
    last = m.index + m[0].length;
  }
  return out + l.slice(last);
}

/** 親の env から除く名前（codex の shell の env と同じ。`*` で終わる物は前方一致）。 */
function excludedByPattern(k: string): boolean {
  return SHELL_ENV_EXCLUDE_PATTERNS.some((p) => (p.endsWith("*") ? k.startsWith(p.slice(0, -1)) : k === p));
}

/** 親の env から認証に関わる物を除き、置き場と BROWSER を置く。 */
export function loginEnv(kind: AgentKind, base: NodeJS.ProcessEnv, home: string, browser: string): Record<string, string> {
  const d = descriptorOf(kind);
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) {
    if (v === undefined) continue;
    if (/^(CLAUDE|ANTHROPIC)/.test(k)) continue;
    if (excludedByPattern(k)) continue;
    if (d?.login?.stripEnv(k)) continue;
    env[k] = v;
  }
  if (d?.home.envName) env[d.home.envName] = home;
  env.BROWSER = browser;
  return env;
}

/** `<dir>/bin/bantou-no-browser`（dir 0700・file 0700・中身は exit 0）。在って中身が同じなら触らない。 */
export function ensureNoBrowser(dir: string): string {
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true, mode: 0o700 });
  chmodSync(bin, 0o700);
  const f = join(bin, "bantou-no-browser");
  // symlink なら消して作り直す（辿って書かない）
  try { if (lstatSync(f).isSymbolicLink()) unlinkSync(f); } catch { /* 無い */ }
  let cur: string | null = null;
  try { cur = readFileSync(f, "utf8"); } catch { /* 無い */ }
  if (cur !== NO_BROWSER) writeFileSync(f, NO_BROWSER, { mode: 0o700 });
  chmodSync(f, 0o700);
  return f;
}

/** 理由に出す末尾の行（URL・code・token らしき値を伏せる）。 */
export function redactTail(text: string, lines = 3): string {
  const ls = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0).slice(-lines);
  return ls
    .map((l) => redactBareUrls(l
      .replace(/https?:\/\/\S+/g, "[url]"))
      .replace(REDACT_CODE_RE, "[code]")
      .replace(/[A-Za-z0-9#_\-.]{20,}/g, "[redacted]"))
    .join(" / ");
}

export function createAgentLoginManager(opts: AgentLoginOpts): AgentLoginManager {
  const t: AgentLoginTimings = { ...DEFAULT_AGENT_LOGIN_TIMINGS, ...(opts.timings ?? {}) };
  const now = opts.now ?? Date.now;
  const baseEnv = opts.baseEnv ?? process.env;
  const defaultExe = opts.defaultExecutable ?? ((k: AgentKind) => k);
  // 起動の時: 前の center が試みの途中で落ち、外した token の退避が残っていれば戻す
  void recoverTokenBackups(join(opts.dir, "agent-homes")).then((n) => { if (n > 0) logMsg(`ブラウザのログインの途中で落ちた置き場 ${n} 件の token を戻した`); }).catch(() => undefined);
  const attempts = new Map<string, Attempt>();
  const byAgent = new Map<string, string>();
  const lastStart = new Map<string, number>();
  const checks = new Map<string, { at: number; v: AgentLoginCheck }>();
  const probing = new Map<string, Promise<ProbeResult>>();
  const pasting = new Set<string>();
  const endListeners = new Set<(agentId: string, state: AgentLoginState) => void>();
  const checking = new Map<string, Promise<AgentLoginCheck>>();
  let statusActive = 0;
  const statusWaiters: (() => void)[] = [];

  // 同時の数: child の process が生きている物を、final の状態でも数える（M3）
  const running = () => [...attempts.values()].filter((a) => a.child).length;
  let globalStarts: number[] = [];
  function isFinal(s: AgentLoginState): boolean { return s === "succeeded" || s === "failed" || s === "cancelled" || s === "timeout"; }

  function view(a: Attempt): AgentLoginAttemptView {
    return { attemptId: a.id, agentId: a.agentId, kind: a.kind, state: a.state, loginUrl: a.url, deviceCode: a.deviceCode, reason: a.reason, startedAt: a.startedAt, expiresAt: a.expiresAt };
  }

  function sweep(): void {
    const n = now();
    for (const [id, a] of attempts) if (isFinal(a.state) && a.removeAt <= n) { attempts.delete(id); if (byAgent.get(a.agentId) === id) byAgent.delete(a.agentId); }
  }

  function finish(a: Attempt, state: AgentLoginState, reason: string | null): void {
    if (isFinal(a.state)) return;
    a.state = state;
    a.reason = reason;
    // URL と code を memory から消す。状態と理由だけを保つ
    a.url = null;
    a.deviceCode = null;
    a.tail = "";
    a.removeAt = now() + t.keepFinishedMs;
    if (a.timer) { clearTimeout(a.timer); a.timer = null; }
    if (a.stepTimer) { clearTimeout(a.stepTimer); a.stepTimer = null; }
    checks.delete(a.agentId);
    if (a.switching && state !== "succeeded") void a.exited.then(() => discardSwitch(a));
    for (const fn of [...endListeners]) { try { fn(a.agentId, state); } catch { /* 1 つの購読の失敗で他を止めない */ } }
  }

  /** 失敗・取り消し・時間切れの試みの置き場を片付ける。この試みで作った置き場だけ消す（前から在った置き場は消さない）。 */
  async function discardSwitch(a: Attempt): Promise<void> {
    const sw = a.switching;
    if (!sw || sw.switched) return;
    a.switching = null;
    if (sw.created) await rm(sw.home, { recursive: true, force: true }).catch(() => undefined);
  }

  /** center が落ちて残った試みの置き場（印 file の `.bantou-switching` が在る terminal の行の置き場）を片付ける。動いている試みの在る行は触らない。 */
  async function sweepAbandoned(only?: string): Promise<void> {
    let rows;
    try { rows = await opts.store.list(); } catch { return; }
    for (const r of rows) {
      if (only && r.id !== only) continue;
      if (homeOfRecord(r) !== "terminal" || mgrRef.hasActiveAttempt(r.id)) continue;
      const home = join(opts.dir, "agent-homes", r.id);
      if (hasSwitchingMark(home)) await rm(home, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  function killGroup(a: Attempt, sig: NodeJS.Signals): void {
    try { if (a.pgid) process.kill(-a.pgid, sig); } catch { /* 居ない */ }
  }

  function groupAlive(a: Attempt): boolean {
    if (!a.pgid) return false;
    try { process.kill(-a.pgid, 0); return true; } catch { return false; }
  }

  async function stopGroup(a: Attempt): Promise<void> {
    const wait = (ms: number) => new Promise<boolean>((r) => {
      const tm = setTimeout(() => r(false), ms);
      void a.exited.then(() => { clearTimeout(tm); r(true); });
    });
    for (const sig of ["SIGINT", "SIGTERM"] as const) {
      if (!groupAlive(a)) return;
      killGroup(a, sig);
      await wait(t.killStepMs);
      // 子が終わっても孫が残る事が在るので group で見る
      if (!groupAlive(a)) return;
    }
    killGroup(a, "SIGKILL");
    await a.exited;
  }

  function onOutput(a: Attempt, chunk: string): void {
    if (isFinal(a.state)) return;
    a.tail = (a.tail + chunk.replace(ANSI_RE, "")).slice(-TAIL_BYTES);
    const spec = loginOf(a.kind);
    if (!spec) return;
    if (!a.url) {
      const u = spec.findUrl(a.tail);
      if (u) a.url = u;
    }
    if (spec.flow === "paste-code") {
      if (a.tail.replace(/\s+/g, "").toLowerCase().includes("pastecodehere")) a.sawPrompt = true;
      // URL が出れば code を待つ（待つ文の無い版でも）
      // code 待ちの文だけで URL が出ない時も code を受ける（loginUrl は null のまま）
      if ((a.url || a.sawPrompt) && a.state === "starting") a.state = "waiting-code";
      if ((a.url || a.sawPrompt) && a.stepTimer && a.state !== "verifying") { clearTimeout(a.stepTimer); a.stepTimer = null; }
    } else {
      if (!a.deviceCode) {
        const rest = a.tail.replace(/https?:\/\/\S+/g, " ");
        const m = DEVICE_CODE_RE.exec(rest) ?? DEVICE_CODE_FALLBACK_RE.exec(rest);
        if (m) a.deviceCode = m[0];
      }
      if (a.url && a.deviceCode && a.state === "starting") a.state = "waiting-device";
    }
  }

  function withStatusSlot<T>(fn: () => Promise<T>): Promise<T> {
    const go = async () => { statusActive++; try { return await fn(); } finally { statusActive--; statusWaiters.shift()?.(); } };
    if (statusActive < STATUS_MAX_CONCURRENT) return go();
    return new Promise<void>((r) => statusWaiters.push(r)).then(go);
  }

  /** `auth status --json` / `login status` を同じ env で流す。 */
  function runProbe(kind: AgentKind, exe: string, env: Record<string, string>): Promise<ProbeResult> {
    const spec = loginOf(kind);
    // login を持たない種類は、status の引数が無いので流さない
    if (!spec) return Promise.resolve<ProbeResult>({ state: "unavailable", reason: "この種類の login は bantou からは扱わない" });
    return withStatusSlot(() => new Promise<ProbeResult>((res) => {
      const args = [...spec.statusArgs];
      let child: ChildProcess;
      try { child = spawn(exe, args, { env, shell: false, detached: true, stdio: ["ignore", "pipe", "ignore"] }); } catch { res({ state: "unavailable", reason: "実行 file が見つからない" }); return; }
      let out = "";
      let done = false;
      const kill = () => { try { if (child.pid) process.kill(-child.pid, "SIGKILL"); } catch { /* 居ない */ } };
      const tm = setTimeout(() => { if (!done) { done = true; kill(); res({ state: "unavailable", reason: "確認が時間切れ" }); } }, t.statusTimeoutMs);
      child.stdout?.on("data", (b: Buffer) => { if (out.length < 65536) out += String(b); });
      child.on("error", (e: NodeJS.ErrnoException) => { if (!done) { done = true; clearTimeout(tm); res({ state: "unavailable", reason: e.code === "ENOENT" || e.code === "EACCES" ? "実行 file が見つからない" : "実行 file が壊れている" }); } });
      child.on("close", (code) => {
        clearTimeout(tm);
        kill();
        if (done) return;
        done = true;
        if (kind === "codex") { res(code === 0 ? { state: "in", expiresAt: null } : code === 1 ? { state: "out" } : { state: "unavailable", reason: "実行 file が壊れている" }); return; }
        // claude: json の loggedIn と loginExpiresAt だけを読む（他の項目は保持しない）
        let j: { loggedIn?: unknown; loginExpiresAt?: unknown } | undefined;
        try { j = JSON.parse(out) as typeof j; } catch { j = undefined; }
        if (!j || typeof j !== "object" || typeof j.loggedIn !== "boolean") { res({ state: "unavailable", reason: "確認の結果を読めない" }); return; }
        if (!j.loggedIn) { res({ state: "out" }); return; }
        const ms = typeof j.loginExpiresAt === "string" ? Date.parse(j.loginExpiresAt) : NaN;
        res({ state: "in", expiresAt: Number.isFinite(ms) ? ms : null });
      });
    }));
  }
  const legacy = (r: ProbeResult): AgentLoginCheck => (r.state === "in" ? "OK" : r.state === "out" ? "NONE" : "UNKNOWN");
  /** ログイン・貼り付けの直後の確かめ。ログイン済みと読めるまで、間を置いて最大 confirmRetries 回・合わせて confirmMaxMs まで確かめ直す。 */
  async function confirmProbe(kind: AgentKind, exe: string, env: Record<string, string>, stop?: () => boolean): Promise<ProbeResult> {
    const t0 = Date.now();
    let r = await runProbe(kind, exe, env);
    for (let i = 0; i < t.confirmRetries && r.state !== "in" && !(stop?.() ?? false); i++) {
      if (Date.now() - t0 + t.confirmGapMs >= t.confirmMaxMs) break;
      await new Promise<void>((res) => setTimeout(res, t.confirmGapMs));
      if (stop?.() ?? false) break;
      r = await runProbe(kind, exe, env);
    }
    return r;
  }
  const runStatus = async (kind: AgentKind, exe: string, env: Record<string, string>): Promise<AgentLoginCheck> => legacy(await runProbe(kind, exe, env));

  /** 確かめの相手。terminal の行は置き場の env を渡さない（端末のログインを読むだけ。置き場も作らない）。 */
  async function probeTarget(agentId: string): Promise<{ kind: AgentKind; exe: string; env: Record<string, string> } | { reason: string }> {
    const a = await opts.store.get(agentId);
    if (!a) return { reason: "agent が見つからない" };
    let exe: string;
    if (a.path) {
      const q = checkExecutableQuick(a.path);
      if (!q.ok) return { reason: "実行 file が見つからない" };
      exe = q.resolvedPath;
    } else {
      try { exe = await defaultExe(a.kind); } catch { return { reason: "実行 file が見つからない" }; }
    }
    const browser = ensureNoBrowser(opts.dir);
    if (homeOfRecord(a) === "terminal") {
      const env = loginEnv(a.kind, baseEnv, "", browser);
      { const hn = homeEnvName(a.kind); if (hn) delete env[hn]; }
      return { kind: a.kind, exe, env };
    }
    let home: string | null;
    try { home = await opts.store.ensureHome(agentId); } catch { return { reason: "保存場所を作れない" }; }
    if (!home) return { reason: "保存場所を作れない" };
    return { kind: a.kind, exe, env: loginEnv(a.kind, baseEnv, home, browser) };
  }

  async function target(agentId: string, forLogin = false): Promise<{ kind: AgentKind; exe: string; env: Record<string, string>; switching: Attempt["switching"] }> {
    const a = await opts.store.get(agentId);
    // terminal の行は、ログインの試みの時だけ専用の置き場で扱う（A.9）。確かめは probeAgentLogin（置き場を作らない）
    if (a && homeOfRecord(a) === "terminal" && !forLogin) throw new AgentLoginError("端末と同じログインのエージェントには使えない操作");
    if (!a) throw new AgentLoginError(AGENT_GONE);
    let exe: string;
    if (a.path) {
      const q = checkExecutableQuick(a.path);
      if (!q.ok) throw new AgentLoginError(`agent「${a.name}」の実行 file を使えない: ${q.reason}`);
      exe = q.resolvedPath;
    } else exe = await defaultExe(a.kind);
    if (!loginOf(a.kind)) throw new AgentLoginError(`${a.kind} の login は bantou からは扱わない`);
    const browser = ensureNoBrowser(opts.dir);
    if (homeOfRecord(a) === "terminal") {
      if (a.kind === "codex") {
        const running = opts.runningSessions?.(agentId) ?? [];
        if (running.length > 0) throw new AgentLoginError(`動いている codex の session（${running.slice(0, 5).join(", ")}）を先に止める。会話の写しを作る間は止めておく必要が在る`);
      }
      await sweepAbandoned(agentId);
      let prep: { dir: string; created: boolean };
      try { prep = await opts.store.prepareHome(agentId); } catch { throw new AgentLoginError("保存場所を作れない"); }
      // 試みの印（成功で消す）。前から在った置き場には付けない（消さない物なので）
      if (prep.created) markSwitching(prep.dir);
      const srcHome = opts.store.defaultHomeFor(a.kind);
      if (a.kind === "claude") await copyClaudeSettings(srcHome, prep.dir);
      return { kind: a.kind, exe, env: loginEnv(a.kind, baseEnv, prep.dir, browser), switching: { home: prep.dir, created: prep.created, srcHome, switched: false } };
    }
    const home = await opts.store.ensureHome(agentId);
    if (!home) throw new AgentLoginError("保存場所を作れない");
    return { kind: a.kind, exe, env: loginEnv(a.kind, baseEnv, home, browser), switching: null };
  }

  async function verify(a: Attempt, code: number | null): Promise<void> {
    if (isFinal(a.state)) return;
    a.state = "verifying";
    const tail = redactTail(a.tail);
    if (code !== 0) { finish(a, "failed", readReason(tail) ?? `login が失敗した（終了 code ${String(code)}）`); return; }
    // claude: 置き場の settings.json に貼り付けの token が残っていると新しいログインが効かない。status の前に外し、通らなければ書き戻す
    const cfg = a.kind === "claude" ? a.env.CLAUDE_CONFIG_DIR : undefined;
    let stripped: string | null = null;
    if (cfg) { try { stripped = await stripOauthToken(cfg); } catch { stripped = null; } }
    const st = legacy(await confirmProbe(a.kind, a.exe, a.env, () => isFinal(a.state)));
    if (isFinal(a.state)) { if (stripped !== null && cfg) await restoreSettings(cfg, stripped).catch(() => undefined); return; }
    checks.set(a.agentId, { at: now(), v: st });
    if (st !== "OK") {
      if (stripped !== null && cfg) {
        try { await restoreSettings(cfg, stripped); } catch { /* 書き戻せない時も失敗として終える */ }
        finish(a, "failed", "ブラウザのログインが効かなかった。前の token はそのまま");
        return;
      }
      finish(a, "failed", "login は終わったが、ログイン済みを確かめられない");
      return;
    }
    // 行が外されていたら、置き場も行も作り直さない
    if (!(await Promise.resolve(opts.store.get(a.agentId)).catch(() => null))) { finish(a, "cancelled", "agent が外された"); return; }
    // 成功: terminal の行は codex の会話の写し → 行を own に替える（失敗なら替えず、この試みの置き場を消す）
    let undo: (() => Promise<void>) | null = null;
    try {
      if (a.switching && a.kind === "codex") undo = (await copyCodexHome(a.switching.srcHome, a.switching.home)).undo;
      if (isFinal(a.state)) { await undo?.(); return; }
      await opts.store.setLogin(a.agentId, { ...(a.switching ? { home: "own" as const } : {}), method: "browser" });
    } catch (e) {
      await undo?.().catch(() => undefined);
      if (stripped !== null && cfg) await restoreSettings(cfg, stripped).catch(() => undefined);
      finish(a, "failed", e instanceof SwitchCopyError ? e.message : "ログインの切り替えに失敗した");
      return;
    }
    if (cfg && stripped !== null) await discardTokenBackup(cfg);
    if (isFinal(a.state)) return;
    if (a.switching) { a.switching.switched = true; finalizeOwn(a.switching.home); }
    if (a.switching && a.kind === "claude") await carryClaudeTrust(opts.trust, a.agentId, baseEnv);
    try { opts.onSwitched?.(a.agentId); } catch { /* 通知の失敗で試みを失敗にしない */ }
    finish(a, "succeeded", null);
    checks.set(a.agentId, { at: now(), v: "OK" });
  }

  function readReason(tail: string): string | null {
    if (!tail) return null;
    if (/invalid code/i.test(tail)) return `コードが違う（${tail}）`;
    if (/couldn't save your login/i.test(tail)) return `保存できない（${tail}）`;
    return tail;
  }

  const mgr: AgentLoginManager = {
    forgetAgentLoginCheck(agentId) { checks.delete(agentId); },
    probeAgentLogin(agentId) {
      const p0 = probing.get(agentId);
      if (p0) return p0;
      const p = (async (): Promise<ProbeResult> => {
        const tg = await probeTarget(agentId);
        if ("reason" in tg) return { state: "unavailable", reason: tg.reason };
        return runProbe(tg.kind, tg.exe, tg.env);
      })().catch((): ProbeResult => ({ state: "unavailable", reason: "確かめられなかった" })).finally(() => probing.delete(agentId));
      probing.set(agentId, p);
      return p;
    },
    probeWith: (kind, exe, env) => runProbe(kind, exe, env),
    confirmWith: (kind, exe, env) => confirmProbe(kind, exe, env),
    beginPaste(agentId) {
      sweep();
      const curId = byAgent.get(agentId);
      const cur = curId ? attempts.get(curId) : undefined;
      if (cur && !isFinal(cur.state)) throw new AgentLoginError("この agent のブラウザのログインが動いている。終わるか取り消してから貼る");
      if (pasting.has(agentId)) throw new AgentLoginError("この agent の貼り付けを確かめている。終わってからやり直す");
      const n = now();
      globalStarts = globalStarts.filter((x) => n - x < AGENT_LOGIN_GLOBAL_WINDOW_MS);
      if (globalStarts.length >= AGENT_LOGIN_GLOBAL_MAX_STARTS) throw new AgentLoginError(TOO_MANY_LOGIN_STARTS);
      if (running() + pasting.size >= AGENT_LOGIN_MAX_CONCURRENT) throw new AgentLoginError("他の login が動いている。終わってからやり直す");
      globalStarts.push(n);
      pasting.add(agentId);
      let ended = false;
      return { end() { if (ended) return; ended = true; pasting.delete(agentId); checks.delete(agentId); } };
    },
    hasActiveAttempt(agentId) {
      if (pasting.has(agentId)) return true;
      const id = byAgent.get(agentId);
      const a = id ? attempts.get(id) : undefined;
      return !!a && !isFinal(a.state);
    },
    onAttemptEnd(fn) { endListeners.add(fn); return () => { endListeners.delete(fn); }; },
    async startAgentLogin(agentId) {
      sweep();
      if (pasting.has(agentId)) throw new AgentLoginError("この agent の貼り付けを確かめている。終わってからやり直す");
      const curId = byAgent.get(agentId);
      const cur = curId ? attempts.get(curId) : undefined;
      // 1 agent に 1 つ: 動いている attempt が在れば、それを返す
      if (cur && !isFinal(cur.state)) return view(cur);
      const n = now();
      const last = lastStart.get(agentId);
      if (last !== undefined && n - last < t.startIntervalMs) throw new AgentLoginError("login を始めたばかり。少し待ってからやり直す");
      globalStarts = globalStarts.filter((x) => n - x < AGENT_LOGIN_GLOBAL_WINDOW_MS);
      if (globalStarts.length >= AGENT_LOGIN_GLOBAL_MAX_STARTS) throw new AgentLoginError(TOO_MANY_LOGIN_STARTS);
      if (running() + pasting.size >= AGENT_LOGIN_MAX_CONCURRENT) throw new AgentLoginError("他の login が動いている。終わってからやり直す");
      const tg = await target(agentId, true);
      lastStart.set(agentId, n);
      globalStarts.push(n);
      const spec = loginOf(tg.kind);
      if (!spec) throw new AgentLoginError(`${tg.kind} の login は bantou からは扱わない`);
      const args = [...spec.loginArgs];
      // 上限は login の形ごと（code を貼る形 = claudeMs、device code の形 = codexMs。設定の名前は今のまま）
      const limit = spec.flow === "paste-code" ? t.claudeMs : t.codexMs;
      let child: ChildProcess;
      try { child = spawn(tg.exe, args, { env: tg.env, shell: false, detached: true, stdio: ["pipe", "pipe", "pipe"] }); } catch (e) {
        if (tg.switching?.created) await rm(tg.switching.home, { recursive: true, force: true }).catch(() => undefined);
        throw e;
      }
      let resolveExit!: (c: number | null) => void;
      const exited = new Promise<number | null>((r) => { resolveExit = r; });
      const a: Attempt = {
        id: randomBytes(16).toString("hex"), agentId, kind: tg.kind, state: "starting", url: null, deviceCode: null, sawPrompt: false, reason: null,
        startedAt: n, expiresAt: n + limit, child, pgid: child.pid ?? null, tail: "", exe: tg.exe, env: tg.env, timer: null, stepTimer: null, exited, finishing: false, removeAt: Infinity, switching: tg.switching,
      };
      attempts.set(a.id, a);
      byAgent.set(agentId, a.id);
      child.stdin?.on("error", () => undefined);
      child.stdout?.on("data", (b: Buffer) => onOutput(a, String(b)));
      child.stderr?.on("data", (b: Buffer) => onOutput(a, String(b)));
      child.on("error", () => { finish(a, "failed", "login の process を起こせない"); resolveExit(null); });
      child.on("close", (code) => {
        // 子が終わっても group の孫を残さない
        killGroup(a, "SIGKILL");
        a.child = null;
        resolveExit(code);
        void verify(a, code);
      });
      a.timer = setTimeout(() => {
        if (isFinal(a.state)) return;
        finish(a, "timeout", "時間切れ");
        void stopGroup(a);
      }, limit);
      a.timer.unref?.();
      if (spec.flow === "paste-code") {
        // URL も code 待ちの文も出なければ止める
        a.stepTimer = setTimeout(() => {
          a.stepTimer = null;
          if (isFinal(a.state) || a.url || a.sawPrompt) return;
          finish(a, "failed", "認証の URL が出ない");
          void stopGroup(a);
        }, t.urlMs);
        a.stepTimer.unref?.();
      }
      return view(a);
    },
    async submitAgentLoginCode(attemptId, code) {
      const a = attempts.get(attemptId);
      if (!a) throw new AgentLoginError("login の試みが見つからない");
      if (loginOf(a.kind)?.flow !== "paste-code") throw new AgentLoginError(`${a.kind} の login に code は要らない（画面の code を browser に入れる）`);
      if (a.state !== "waiting-code") throw new AgentLoginError(`code を受けられる状態ではない（${a.state}）`);
      if (!LOGIN_CODE.test(code)) throw new AgentLoginError("code は英数字と # _ - のみ（512 文字まで）");
      a.state = "verifying";
      if (a.stepTimer) clearTimeout(a.stepTimer);
      // code を入れてから process が終わらなければ止める
      a.stepTimer = setTimeout(() => {
        a.stepTimer = null;
        if (isFinal(a.state) || !a.child) return;
        finish(a, "failed", "認証の結果が出ない");
        void stopGroup(a);
      }, t.verifyMs);
      a.stepTimer.unref?.();
      await new Promise<void>((res) => { a.child?.stdin?.write(`${code}\n`, () => res()) ?? res(); });
      return view(a);
    },
    async cancelAgentLogin(attemptId) {
      const a = attempts.get(attemptId);
      if (!a) throw new AgentLoginError("login の試みが見つからない");
      if (!isFinal(a.state)) {
        finish(a, "cancelled", "取り消した");
        await stopGroup(a);
      }
      return view(a);
    },
    agentLoginAttempt(attemptId) {
      sweep();
      const a = attempts.get(attemptId);
      return a ? view(a) : null;
    },
    async checkAgentLogin(agentId) {
      const c = checks.get(agentId);
      if (c && now() - c.at < t.checkCacheMs) return c.v;
      const p0 = checking.get(agentId);
      if (p0) return p0;
      const p = (async () => {
        const tg = await target(agentId);
        const v = await runStatus(tg.kind, tg.exe, tg.env);
        checks.set(agentId, { at: now(), v });
        return v;
      })().finally(() => checking.delete(agentId));
      checking.set(agentId, p);
      return p;
    },
    cachedAgentLogin(agentId) {
      const row = opts.store.getSync(agentId);
      if (!row || homeOfRecord(row) === "terminal") return "UNKNOWN";
      const curId = byAgent.get(agentId);
      const cur = curId ? attempts.get(curId) : undefined;
      if (cur && !isFinal(cur.state)) return "IN_PROGRESS";
      if (pasting.has(agentId)) return "IN_PROGRESS";
      const c = checks.get(agentId);
      return c && now() - c.at < t.checkCacheMs ? c.v : "UNKNOWN";
    },
    async logoutForRemoval(agent, home) {
      if (homeOfRecord(agent) === "terminal" || !home) return null;
      const curId = byAgent.get(agent.id);
      const cur = curId ? attempts.get(curId) : undefined;
      if (cur && (!isFinal(cur.state) || cur.child)) {
        if (!isFinal(cur.state)) finish(cur, "cancelled", "agent を外した");
        await stopGroup(cur);
      }
      checks.delete(agent.id);
      if (!loginOf(agent.kind)) return null;
      let exe: string;
      try {
        if (agent.path) {
          const q = checkExecutableQuick(agent.path);
          if (!q.ok) return null;
          exe = q.resolvedPath;
        } else exe = await defaultExe(agent.kind);
      } catch { return null; }
      let env: Record<string, string>;
      try { env = loginEnv(agent.kind, baseEnv, home, ensureNoBrowser(opts.dir)); } catch { return null; }
      // 種類と実行 file が食い違っても既定の置き場に logout が流れないよう、両方を置き場に向ける
      for (const d of agentDescriptors()) if (d.home.envName) env[d.home.envName] = home;
      return new Promise<number | null>((res) => {
        let child: ChildProcess;
        try {
          child = spawn(exe, logoutArgs(agent.kind), { env, shell: false, detached: true, stdio: ["ignore", "ignore", "ignore"] });
        } catch { res(null); return; }
        let done = false;
        const killGroup = () => { try { if (child.pid) process.kill(-child.pid, "SIGKILL"); } catch { /* 既に居ない */ } };
        const timer = setTimeout(() => { if (!done) { done = true; killGroup(); res(null); } }, t.logoutMs ?? LOGOUT_TIMEOUT_MS);
        child.on("error", () => { if (!done) { done = true; clearTimeout(timer); res(null); } });
        child.on("close", (code) => { clearTimeout(timer); killGroup(); if (!done) { done = true; res(code); } });
      });
    },
    async shutdown() {
      await Promise.all([...attempts.values()].filter((a) => !isFinal(a.state) || a.child).map(async (a) => {
        finish(a, "cancelled", "center が止まった");
        await stopGroup(a);
      }));
    },
  };
  const mgrRef = mgr;
  // center が落ちて残った試みの置き場を片付ける（起動の時。次の試みの前にも行ごとに片付ける）
  void sweepAbandoned();
  return mgr;
}
