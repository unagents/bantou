import { createConnection } from "node:net";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import type { SessionInfo } from "./sessions.js";

/**
 * 常駐の bantou-center.app（center-app）の control socket への中継（docs/design/center-update-button.md 3.4）。
 * center 自身は入れ替えられないので、親の center-app が持つ Unix socket に 1 行の JSON を送り、1 行の JSON を受ける（接続は要求ごと）。
 * 外へ通信するのは `check` だけ（center-app が GitHub に聞く）。status / start は端末内の socket だけ。
 */

/** 既定の socket の path（center-app が作る）。test では差し替える。 */
export const DEFAULT_CONTROL_SOCKET = join(homedir(), ".local", "share", "bantou", "center-update", "control.sock");
/** socket を待つ上限。status は端末内で即答するので短く、start は受理だけなので短め、check は GitHub への通信の分だけ長く。 */
export const STATUS_TIMEOUT_MS = 2_000;
export const START_TIMEOUT_MS = 10_000;
export const CHECK_TIMEOUT_MS = 60_000;
/** 購読が socket の status を見直す間隔。 */
export const POLL_MS = 1_500;
/** 応答 1 行の上限（壊れた相手に溜め込まない）。 */
const MAX_LINE_BYTES = 1024 * 1024;

export const NOT_RESIDENT_REASON = "この center は常駐の bantou-center.app の下で動いていないので、画面から更新できない";

export type CenterUpdateState = "idle" | "checking" | "available" | "updating" | "succeeded" | "failed";
export type WorkingSessionState = "working" | "needs_input" | "unknown" | "remote";
export interface WorkingSession {
  name: string;
  state: WorkingSessionState;
}

/** 入れ替え役が書く status.json の中身（schema 1）。 */
export interface UpdateRun {
  schema?: number;
  state: string;
  from?: string | null;
  to?: string | null;
  startedAt?: string | null;
  updatedAt?: string | null;
  pid?: number | null;
  message?: string | null;
  workingSessions?: unknown[];
}

interface SocketStatus {
  appVersion: string | null;
  latestVersion: string | null;
  checkedAt: string | null;
  checking: boolean;
  run: UpdateRun | null;
}

/** GraphQL の CenterUpdate。 */
export interface CenterUpdateView {
  currentVersion: string;
  appVersion: string | null;
  latestVersion: string | null;
  checkedAt: string | null;
  state: CenterUpdateState;
  step: string | null;
  message: string | null;
  canUpdate: boolean;
  canUpdateReason: string | null;
  host: string;
  workingSessions: WorkingSession[];
  /** 今の版より新しい版が分かっている（state が failed / succeeded でも立つ。画面は結果と並べて更新の口を出す）。 */
  available: boolean;
  /** 結果（succeeded / failed）の時刻（status.json の updatedAt。無ければ startedAt。結果が無ければ null）。 */
  resultAt: string | null;
}

/** socket の拒否（{ok:false}）。code は center-app が返した物（busy / not_checked / version_mismatch / not_newer / failed / bad_request）。 */
export class CenterUpdateRefused extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** socket につながらない・応答しない・壊れた応答（常駐の center-app の下に居ない、または応答が不正）。 */
export class CenterUpdateUnavailable extends Error {
  constructor(
    message: string,
    /** true = socket が無い・つながらない（常駐の下に居ない）。false = つながったが応答が不正・時間切れ。 */
    readonly absent: boolean,
  ) {
    super(message);
  }
}

/** 1 要求。1 行送って 1 行受ける。時間切れ・切断・壊れた JSON・大きすぎる応答は CenterUpdateUnavailable。 */
export function socketRequest(path: string, req: unknown, timeoutMs: number): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let buf = "";
    const sock = createConnection(path);
    const done = (err: Error | null, value?: Record<string, unknown>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      sock.destroy();
      if (err) reject(err);
      else resolve(value as Record<string, unknown>);
    };
    const timer = setTimeout(() => done(new CenterUpdateUnavailable(`center-app の応答が ${timeoutMs}ms 内に無い`, false)), timeoutMs);
    sock.setEncoding("utf8");
    sock.on("connect", () => sock.write(`${JSON.stringify(req)}\n`));
    sock.on("data", (chunk: string) => {
      buf += chunk;
      const nl = buf.indexOf("\n");
      if (nl < 0) {
        if (buf.length > MAX_LINE_BYTES) done(new CenterUpdateUnavailable("center-app の応答が大きすぎる", false));
        return;
      }
      try {
        const v: unknown = JSON.parse(buf.slice(0, nl));
        if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Error("not an object");
        done(null, v as Record<string, unknown>);
      } catch {
        done(new CenterUpdateUnavailable("center-app の応答が壊れている", false));
      }
    });
    sock.on("end", () => done(new CenterUpdateUnavailable("center-app の応答が途中で切れた", false)));
    sock.on("close", () => done(new CenterUpdateUnavailable("center-app の応答が途中で切れた", false)));
    sock.on("error", (e: NodeJS.ErrnoException) => {
      const absent = e.code === "ENOENT" || e.code === "ECONNREFUSED" || e.code === "ENOTSOCK" || e.code === "EACCES";
      done(new CenterUpdateUnavailable(absent ? NOT_RESIDENT_REASON : `center-app と通信できない（${e.code ?? e.message}）`, absent));
    });
  });
}

/** "X.Y.Z" の数の比較。読めない時は null。 */
function parseVersion(v: string): number[] | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(v);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}
export function isNewer(latest: string | null, current: string): boolean {
  if (!latest) return false;
  const a = parseVersion(latest);
  const b = parseVersion(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return (a[i] as number) > (b[i] as number);
  return false;
}

const RUN_ACTIVE = new Set(["downloading", "checking", "staging", "stopping", "replacing", "starting", "verifying", "rolling_back"]);
const RUN_FAILED = new Set(["failed", "rolled_back", "rollback_failed"]);

/** 入れ替え役が生きているかの見方（test で差し替える）。 */
export interface RunProbe {
  /** pid の process が居るか。 */
  alive(pid: number): boolean;
  now(): number;
}

/** process.kill(pid, 0)。EPERM（他の user の process）は生きている。 */
export const DEFAULT_PROBE: RunProbe = {
  alive(pid) {
    try {
      process.kill(pid, 0);
      return true;
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === "EPERM";
    }
  },
  now: () => Date.now(),
};

/** 入れ替えの途中の state のまま updatedAt がこれより古ければ、止まったと見なす（入れ替え役の一番長い待ちは 120 秒、戻しを含めても数分）。pid の使い回しの備え。 */
export const STALE_RUN_MS = 10 * 60 * 1000;

/** run が結果の時刻として持つ値（updatedAt、無ければ startedAt）。 */
const runTime = (run: UpdateRun): string | null => str(run.updatedAt) ?? str(run.startedAt);

/** 途中の state のまま入れ替え役が居ない run か。pid が読めれば生死を見る。updatedAt が古ければ pid が生きていても止まったと見なす。どちらも分からなければ止まったとは言わない。 */
export function isStalledRun(run: UpdateRun, probe: RunProbe = DEFAULT_PROBE): boolean {
  if (!RUN_ACTIVE.has(run.state)) return false;
  if (typeof run.pid === "number" && Number.isInteger(run.pid) && run.pid > 0 && !probe.alive(run.pid)) return true;
  const at = Date.parse(runTime(run) ?? "");
  return Number.isFinite(at) && probe.now() - at > STALE_RUN_MS;
}

/** 状態の決め方（設計書 3.4）。 */
export function decideState(s: SocketStatus, currentVersion: string, probe: RunProbe = DEFAULT_PROBE): CenterUpdateState {
  const run = s.run;
  const stalled = !!run && isStalledRun(run, probe);
  if (run && RUN_ACTIVE.has(run.state) && !stalled) return "updating";
  if (s.checking) return "checking";
  if (run && (run.state === "succeeded" || RUN_FAILED.has(run.state) || stalled)) {
    // 結果の後に新しく調べた時は、調べた結果を優先する（結果の時刻が分からない時は、結果を残す）
    const ranAt = Date.parse(runTime(run) ?? "");
    const checkedAt = Date.parse(s.checkedAt ?? "");
    const rechecked = Number.isFinite(checkedAt) && Number.isFinite(ranAt) && checkedAt > ranAt;
    if (!rechecked) return run.state === "succeeded" ? "succeeded" : "failed";
  }
  return isNewer(s.latestVersion, currentVersion) ? "available" : "idle";
}

/** 作業中の一覧。眠っている・止まっている session は入れない。状態が分からない session は unknown。 */
export function workingSessionsOf(list: SessionInfo[]): WorkingSession[] {
  const out: WorkingSession[] = [];
  for (const s of list) {
    if (s.sleeping || (s.state !== "starting" && s.state !== "connected")) continue;
    if (s.activity === "working") out.push({ name: s.name, state: "working" });
    else if (s.activity === "needs-input") out.push({ name: s.name, state: "needs_input" });
    else if (s.remote.running > 0) out.push({ name: s.name, state: "remote" });
    else if (s.activity === "unknown") out.push({ name: s.name, state: "unknown" });
  }
  return out;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v !== "" ? v : null;
}

/** socket の {ok:true,status} を検査して取り出す。形が違えば壊れた応答。 */
function readStatus(res: Record<string, unknown>): SocketStatus {
  if (res.ok === false) throw new CenterUpdateRefused(str(res.code) ?? "failed", str(res.message) ?? "center-app が失敗を返した");
  const st = res.status;
  if (res.ok !== true || typeof st !== "object" || st === null) throw new CenterUpdateUnavailable("center-app の応答が壊れている", false);
  const o = st as Record<string, unknown>;
  const run = o.run;
  if (run !== null && run !== undefined && (typeof run !== "object" || typeof (run as { state?: unknown }).state !== "string")) {
    throw new CenterUpdateUnavailable("center-app の応答が壊れている", false);
  }
  return {
    appVersion: str(o.appVersion),
    latestVersion: str(o.latestVersion),
    checkedAt: str(o.checkedAt),
    checking: o.checking === true,
    run: (run as UpdateRun | null | undefined) ?? null,
  };
}

export interface CenterUpdateOptions {
  socketPath?: string;
  /** op の送り先。無ければ socketPath の control socket（macOS の center-app）。Linux では update-linux.ts の handle を渡す。応答の形は socket と同じ。 */
  request?: (req: Record<string, unknown>, timeoutMs: number) => Promise<Record<string, unknown>>;
  /** 動いている center の版（app の版。version.ts の appVersion）。数の版として読めない時（UNKNOWN_VERSION）は、更新が在るとは言わない。 */
  currentVersion: string;
  host?: string;
  /** 作業中の session（呼ぶたびに今の値）。 */
  working: () => WorkingSession[];
  statusTimeoutMs?: number;
  startTimeoutMs?: number;
  checkTimeoutMs?: number;
  pollMs?: number;
  /** 入れ替え役の生死の見方（test 用）。 */
  probe?: RunProbe;
}

export interface CenterUpdate {
  /** 今の状態（socket の status だけ。外へ通信しない）。socket に問題があっても投げない。 */
  view(): Promise<CenterUpdateView>;
  /** center-app に調べさせる（通信する）。結果を返す。失敗は CenterUpdateRefused / CenterUpdateUnavailable。 */
  check(): Promise<CenterUpdateView>;
  /** 入れ替えを始めさせる（受理だけ）。host が自分と違う、または今の作業中に acknowledgedSessions に無い session が在れば、socket に送らず断る。拒否は CenterUpdateRefused、つながらなければ CenterUpdateUnavailable。 */
  start(version: string, host: string, acknowledgedSessions: string[]): Promise<void>;
  /** 購読。最初に 1 回、以降は変わった時だけ emit する。返す関数で外す。 */
  subscribe(emit: (v: CenterUpdateView) => void): () => void;
}

export function createCenterUpdate(opts: CenterUpdateOptions): CenterUpdate {
  const path = opts.socketPath ?? DEFAULT_CONTROL_SOCKET;
  const request = opts.request ?? ((req: Record<string, unknown>, ms: number) => socketRequest(path, req, ms));
  const host = opts.host ?? hostname();
  const statusMs = opts.statusTimeoutMs ?? STATUS_TIMEOUT_MS;
  const startMs = opts.startTimeoutMs ?? START_TIMEOUT_MS;
  const checkMs = opts.checkTimeoutMs ?? CHECK_TIMEOUT_MS;
  const pollMs = opts.pollMs ?? POLL_MS;
  const probe = opts.probe ?? DEFAULT_PROBE;
  const notifiers = new Set<() => void>();
  const notify = () => notifiers.forEach((f) => f());

  const build = (s: SocketStatus): CenterUpdateView => {
    const state = decideState(s, opts.currentVersion, probe);
    const stalled = !!s.run && isStalledRun(s.run, probe);
    return {
      currentVersion: opts.currentVersion,
      appVersion: s.appVersion,
      latestVersion: s.latestVersion,
      checkedAt: s.checkedAt,
      state,
      step: s.run?.state ?? null,
      message: stalled ? `更新が途中で止まりました（段階: ${s.run?.state}）` : str(s.run?.message),
      canUpdate: true,
      canUpdateReason: null,
      host,
      workingSessions: opts.working(),
      available: isNewer(s.latestVersion, opts.currentVersion),
      resultAt: s.run && (state === "succeeded" || state === "failed") ? runTime(s.run) : null,
    };
  };
  const unavailable = (reason: string): CenterUpdateView => ({
    currentVersion: opts.currentVersion,
    appVersion: null,
    latestVersion: null,
    checkedAt: null,
    state: "idle",
    step: null,
    message: null,
    canUpdate: false,
    canUpdateReason: reason,
    host,
    workingSessions: opts.working(),
    available: false,
    resultAt: null,
  });

  async function view(): Promise<CenterUpdateView> {
    try {
      return build(readStatus(await request({ op: "status" }, statusMs)));
    } catch (e) {
      return unavailable(e instanceof CenterUpdateUnavailable ? e.message : e instanceof Error ? `center-app が状態を返せない（${e.message}）` : NOT_RESIDENT_REASON);
    }
  }

  return {
    view,
    async check() {
      const v = build(readStatus(await request({ op: "check" }, checkMs)));
      notify();
      return v;
    },
    async start(version, askedHost, acknowledged) {
      if (askedHost !== host) throw new CenterUpdateRefused("host_mismatch", "つないでいる center が替わりました。もう一度確かめてください");
      const working = opts.working().map((w) => w.name);
      const extra = working.filter((n) => !acknowledged.includes(n));
      if (extra.length > 0) throw new CenterUpdateRefused("sessions_changed", `確かめた後に作業中の session が増えました: ${extra.join(", ")}。もう一度確かめてください`);
      const res = await request({ op: "start", version, workingSessions: working }, startMs);
      if (res.ok !== true) throw new CenterUpdateRefused(str(res.code) ?? "failed", str(res.message) ?? "center-app が開始を断った");
      notify();
    },
    subscribe(emit) {
      let stopped = false;
      let busy = false;
      let again = false;
      let last = "";
      const poll = async () => {
        if (busy) {
          again = true;
          return;
        }
        busy = true;
        try {
          do {
            again = false;
            const v = await view();
            if (stopped) return;
            const key = JSON.stringify(v);
            if (key !== last) {
              last = key;
              emit(v);
            }
          } while (again && !stopped);
        } finally {
          busy = false;
        }
      };
      notifiers.add(poll);
      const timer = setInterval(() => void poll(), pollMs);
      timer.unref?.();
      void poll();
      return () => {
        stopped = true;
        clearInterval(timer);
        notifiers.delete(poll);
      };
    },
  };
}
