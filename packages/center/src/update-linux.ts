import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { createFetchUpdate } from "./update-fetch.js";

/**
 * Linux で、更新の op（status・check・start）を受けるもの（docs/ops/update-contract.md 7.4・8.4）。
 * macOS では center-app が control socket で受ける op を、同じ JSON の形（update_socket.rs）で返す。
 * 入れ替えそのものは linux/update-center-linux.sh が行う。ここは、それを center とは別の session で起こし、status.json を読むだけ。
 * manifest の取得と署名の検証（契約 7.1）は update-fetch.ts の `createFetchUpdate` が行う。`findUpdate` が渡されなければ linuxUpdateOptions がそれを使う。
 * 対象の arch は x64 だけ（arm64 は実機で未検証なので取得に進めない）。
 */

/** 検証が済んだ、手元に在る新しい binary。 */
export interface LinuxUpdateCandidate {
  version: string;
  /** 絶対 path。 */
  binary: string;
  /** 64 桁の hex。 */
  sha256: string;
}

export type LinuxUpdateResponse =
  | { ok: true; status?: LinuxUpdateStatus }
  | { ok: false; code: string; message: string };

export interface LinuxUpdateStatus {
  appVersion: string;
  latestVersion: string | null;
  checkedAt: string | null;
  checking: boolean;
  run: Record<string, unknown> | null;
}

/** 起こした入れ替え役。exited は終了 code（signal で終わった時は null）。 */
export interface LaunchedUpdate {
  exited: Promise<number | null>;
}

export interface LinuxUpdateControlOptions {
  /** 動いている center の版（X.Y.Z）。 */
  appVersion: string;
  /** update-center-linux.sh の path。 */
  script: string;
  /** status.json と log を置く dir（script の BANTOU_UPDATE_STATE_DIR と同じ所）。 */
  stateDir: string;
  /** 取得と検証。無ければ check は failed を返す。 */
  findUpdate?: () => Promise<LinuxUpdateCandidate>;
  /** 入れ替え役を起こす（test 用）。起きた事が分かってから resolve する。 */
  launch?: (script: string, args: string[], stateDir: string) => Promise<LaunchedUpdate>;
  /** pid が生きているか（test 用）。 */
  alive?: (pid: number) => boolean;
}

export interface LinuxUpdateControl {
  /** 1 要求を処理する。投げない。 */
  handle(req: unknown): Promise<LinuxUpdateResponse>;
}

const VERSION_RE = /^[0-9]{1,9}\.[0-9]{1,9}\.[0-9]{1,9}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
/** script が最後に書く state（update-center.sh と同じ語）。これ以外は途中。 */
const FINAL_STATES = new Set(["succeeded", "failed", "rolled_back", "rollback_failed"]);

export const isVersion = (v: unknown): v is string => typeof v === "string" && VERSION_RE.test(v);

/** a が b より新しい（どちらも X.Y.Z）。 */
export function newerThan(a: string, b: string): boolean {
  const x = a.split(".").map(Number);
  const y = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if (x[i] !== y[i]) return (x[i] ?? 0) > (y[i] ?? 0);
  }
  return false;
}

/** status.json を読む。無い・壊れている時は null。 */
export function readRun(stateDir: string): Record<string, unknown> | null {
  try {
    const o: unknown = JSON.parse(readFileSync(join(stateDir, "status.json"), "utf8"));
    if (typeof o !== "object" || o === null || Array.isArray(o)) return null;
    return typeof (o as { state?: unknown }).state === "string" ? (o as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** 別の session で起こす（center を止めても一緒に止まらないように。macOS の setsid に当たる）。出力は stateDir の update.log に足す。 */
function launchDetached(script: string, args: string[], stateDir: string): Promise<LaunchedUpdate> {
  return new Promise((resolve, reject) => {
    let fd: number;
    try {
      fd = openSync(join(stateDir, "update.log"), "a", 0o600);
    } catch (e) {
      reject(e);
      return;
    }
    const child = spawn("bash", [script, ...args], {
      detached: true,
      stdio: ["ignore", fd, fd],
      env: { ...process.env, BANTOU_UPDATE_STATE_DIR: stateDir },
    });
    closeSync(fd);
    const exited = new Promise<number | null>((done) => child.once("exit", (code) => done(code)));
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve({ exited });
    });
  });
}

const refused = (code: string, message: string): LinuxUpdateResponse => ({ ok: false, code, message });
const why = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function createLinuxUpdateControl(opts: LinuxUpdateControlOptions): LinuxUpdateControl {
  const launch = opts.launch ?? launchDetached;
  const alive = opts.alive ?? pidAlive;
  let latest: LinuxUpdateCandidate | null = null;
  let checkedAt: string | null = null;
  let checking: Promise<LinuxUpdateResponse> | null = null;
  /** 起こしてから終わるまで（status.json が書かれる前の 2 重起動を防ぐ）。 */
  let launched = false;

  const running = (): boolean => {
    if (launched) return true;
    const run = readRun(opts.stateDir);
    if (!run || FINAL_STATES.has(run.state as string)) return false;
    return typeof run.pid === "number" && Number.isInteger(run.pid) && run.pid > 0 && alive(run.pid);
  };
  const status = (): LinuxUpdateStatus => ({
    appVersion: opts.appVersion,
    latestVersion: latest?.version ?? null,
    checkedAt,
    checking: checking !== null,
    run: readRun(opts.stateDir),
  });

  async function doCheck(): Promise<LinuxUpdateResponse> {
    if (!opts.findUpdate) return refused("failed", "Linux の更新の取得と署名の検証は未実装");
    try {
      const c = await opts.findUpdate();
      if (!isVersion(c.version) || !SHA256_RE.test(c.sha256) || !isAbsolute(c.binary)) {
        latest = null;
        return refused("failed", "取得した更新の内容が正しくない");
      }
      latest = { version: c.version, binary: c.binary, sha256: c.sha256 };
      checkedAt = new Date().toISOString();
      return { ok: true };
    } catch (e) {
      // 検証が通らなかった時は、前に通った候補も捨てる（古い候補で start させない）。
      latest = null;
      return refused("failed", why(e));
    }
  }

  async function start(req: Record<string, unknown>): Promise<LinuxUpdateResponse> {
    const version = req.version;
    const working = req.workingSessions ?? [];
    if (!isVersion(version)) return refused("bad_request", "version が X.Y.Z でない");
    if (!Array.isArray(working) || working.some((s) => typeof s !== "string")) {
      return refused("bad_request", "workingSessions が文字列の配列でない");
    }
    if (running()) return refused("busy", "別の更新が動いている");
    if (!latest) return refused("not_checked", "更新を調べていない");
    if (latest.version !== version) return refused("version_mismatch", `調べた版は ${latest.version}`);
    if (!isVersion(opts.appVersion)) return refused("failed", `今の版（${opts.appVersion}）を読めない`);
    if (!newerThan(version, opts.appVersion)) return refused("not_newer", `${version} は、今の版より新しくない`);
    const args = ["apply", "--version", version, "--binary", latest.binary, "--sha256", latest.sha256];
    // script は session 名をカンマ区切りで受ける。名前の中のカンマは区切りと紛れるので空白にする。
    // center が渡す名前は SESSION_NAME（英数字と _ -）の検査を通るのでカンマを含まない。この置換は op を直接送る呼び手への備え。
    const names = (working as string[]).map((s) => s.replace(/,/g, " ")).filter((s) => s !== "");
    if (names.length > 0) args.push("--working", names.join(","));
    launched = true;
    try {
      mkdirSync(opts.stateDir, { recursive: true, mode: 0o700 });
      const run = await launch(opts.script, args, opts.stateDir);
      void run.exited.then(
        () => (launched = false),
        () => (launched = false),
      );
      return { ok: true };
    } catch (e) {
      launched = false;
      return refused("failed", `入れ替え役を起こせない（${why(e)}）`);
    }
  }

  return {
    async handle(req) {
      if (typeof req !== "object" || req === null || Array.isArray(req)) return refused("bad_request", "要求が object でない");
      const r = req as Record<string, unknown>;
      try {
        switch (r.op) {
          case "status":
            return { ok: true, status: status() };
          case "check": {
            if (!checking) checking = doCheck().finally(() => (checking = null));
            const res = await checking;
            return res.ok ? { ok: true, status: status() } : res;
          }
          case "start":
            return await start(r);
          default:
            return refused("bad_request", "知らない op");
        }
      } catch (e) {
        return refused("failed", why(e));
      }
    },
  };
}

/** script の既定の置き場所（暫定。script の BIN_DIR の既定に合わせた。配備先は契約でまだ決まっていない）。 */
export const DEFAULT_LINUX_UPDATE_SCRIPT = "/opt/bantou/bin/update-center-linux.sh";

export interface LinuxUpdateWiring {
  /** process.platform。 */
  platform: string;
  env: Record<string, string | undefined>;
  /** 動いている center の版。 */
  appVersion: string;
  /** center の state dir（config の親）。 */
  centerStateDir: string;
  /** 既に持っている trusted な公開鍵（build の時に埋め込んだ物）。無ければ release から取らない。 */
  pubkey?: string | undefined;
  /** process.arch。 */
  arch?: string | undefined;
  /** 渡せば、release から取る既定の代わりに使う（test 用）。 */
  findUpdate?: () => Promise<LinuxUpdateCandidate>;
  exists?: (path: string) => boolean;
  log?: (msg: string) => void;
}

export type LinuxUpdateRequest = (req: Record<string, unknown>, timeoutMs: number) => Promise<Record<string, unknown>>;

/**
 * center の起動時に、createCenterUpdate へ足す options を作る。
 * Linux で、入れ替えの script が在る時だけ request を返す。それ以外は空（既存の control socket の経路のまま）。
 * script は env の BANTOU_UPDATE_SCRIPT、無ければ DEFAULT_LINUX_UPDATE_SCRIPT。state dir は env の BANTOU_UPDATE_STATE_DIR、無ければ center の state dir の下の center-update。
 */
export function linuxUpdateOptions(w: LinuxUpdateWiring): { request?: LinuxUpdateRequest } {
  if (w.platform !== "linux") return {};
  const exists = w.exists ?? existsSync;
  const script = w.env.BANTOU_UPDATE_SCRIPT || DEFAULT_LINUX_UPDATE_SCRIPT;
  if (!isAbsolute(script) || !exists(script)) {
    w.log?.(`center の更新: 入れ替えの script が無い（${script}）。画面からの更新は使えない`);
    return {};
  }
  const envDir = w.env.BANTOU_UPDATE_STATE_DIR;
  const stateDir = envDir && isAbsolute(envDir) ? envDir : join(w.centerStateDir, "center-update");
  // 取得（契約 8.9）: 公開鍵・版・arch が揃った時だけ release から取る。揃わなければ findUpdate を渡さず、check は断られる（fail closed）。
  let findUpdate = w.findUpdate;
  let noFetch: string | null = null;
  if (!findUpdate) {
    if (!w.pubkey) noFetch = "公開鍵が埋め込まれていない";
    else if (!isVersion(w.appVersion)) noFetch = `今の版が分からない（${w.appVersion}）`;
    // linux-arm64 は実機で未検証なので、取得に進めない（fail closed）。検証が済むまで x64 だけを対象にする。
    else if (w.arch !== "x64") noFetch = `対象でない arch（${w.arch ?? "不明"}）。Linux の更新は x64 だけが対象`;
    else findUpdate = createFetchUpdate({ pubkey: w.pubkey, dir: join(stateDir, "download"), os: "linux", arch: w.arch, currentVersion: w.appVersion });
  }
  const control = createLinuxUpdateControl({
    appVersion: w.appVersion,
    script,
    stateDir,
    ...(findUpdate ? { findUpdate } : {}),
  });
  w.log?.(`center の更新: Linux の入れ替え役を使う（script ${script}、state ${stateDir}）`);
  if (noFetch) w.log?.(`center の更新: release から取らない（${noFetch}）。更新の確認は使えない`);
  return { request: async (req) => ({ ...(await control.handle(req)) }) };
}
