/**
 * JAI の橋の実行 file の確かめ。探し方は claude/path.ts と共用（名前だけ替える）。
 * 橋は jai-agent-sdk の `jai-host`（1 行 1 JSON の frame。docs/contract-ipc.md）。引数を読まず、`--version` も持たないので、
 * 実際に起こして hello を送り、返事の protocolVersion と hostVersion で見る。話せなければ理由を返す（記述表では available: false）。
 */
import { spawn } from "node:child_process";
import { defaultClaudeResolveDeps, findInPath, findViaLoginShell, type ClaudeResolveDeps } from "../claude/path.js";
import type { Logger } from "../../log.js";

export const JAI_EXECUTABLE = "jai-host";
/** 橋の実行 file を指す env（設定の path が無い時に見る）。 */
export const JAI_HOST_PATH_ENV = "JAI_HOST_PATH";
export const JAI_PROBE_TIMEOUT_MS = 5000;
/** この center が話す frame の版（contract-ipc.md の protocolVersion）。 */
export const JAI_HOST_PROTOCOL_VERSION = 1;
/** 確かめの hello の frame の id。 */
const HELLO_ID = "s-probe";

export type JaiSource = "config" | "env" | "PATH" | "login-shell";

export type JaiResolve = { ok: true; path: string; source: JaiSource; version: string } | { ok: false; reason: string };

/** 橋の版の読み（hello の往復）の結果。 */
export type JaiHostCheck = { ok: true; version: string } | { ok: false; reason: string };

export interface JaiResolveDeps extends ClaudeResolveDeps {
  /** `<path>` を引数なしで起こし、input を stdin に書いて閉じ、終わるまでの stdout を返す。起こせない・時間切れは reject。 */
  host: (path: string, input: string, timeoutMs: number) => Promise<string>;
}

export const defaultJaiResolveDeps = (): JaiResolveDeps => ({
  ...defaultClaudeResolveDeps(),
  host: (path, input, timeoutMs) =>
    new Promise((resolve, reject) => {
      const child = spawn(path, [], { stdio: ["pipe", "pipe", "ignore"] });
      let out = "";
      let done = false;
      const end = (fn: () => void) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        fn();
      };
      const timer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          /* 居ない */
        }
        end(() => reject(new Error("timeout")));
      }, timeoutMs);
      child.stdout?.setEncoding("utf8");
      child.stdout?.on("data", (c: string) => {
        // 確かめに要るのは最初の返事だけ。壊れた物が大量に書いても抱えない
        if (out.length < 65536) out += c;
      });
      child.stdin?.on("error", () => undefined);
      child.on("error", (err) => end(() => reject(err)));
      child.on("close", () => end(() => resolve(out)));
      child.stdin?.end(input);
    }),
});

/** 確かめに送る hello の frame（1 行）。 */
export const jaiHelloFrame = (): string =>
  `${JSON.stringify({ protocolVersion: JAI_HOST_PROTOCOL_VERSION, kind: "request", id: HELLO_ID, payload: { method: "hello", params: { sdkVersion: "bantou", protocolVersions: [JAI_HOST_PROTOCOL_VERSION], capabilities: [] } } })}\n`;

/** 橋の stdout から hello の返事を読む。この center の版で話せる返事が在れば hostVersion（無ければ空文字）、返事が無ければ null。 */
export function parseJaiHello(out: string): { hostVersion: string } | null {
  for (const line of out.split("\n")) {
    const t = line.trim();
    if (!t.startsWith("{")) continue;
    let v: unknown;
    try {
      v = JSON.parse(t);
    } catch {
      continue;
    }
    const f = v as { kind?: unknown; id?: unknown; payload?: { ok?: unknown; result?: { hostVersion?: unknown; protocolVersion?: unknown } } };
    if (f.kind !== "response" || f.id !== HELLO_ID) continue;
    const r = f.payload?.result;
    if (f.payload?.ok !== true || !r || r.protocolVersion !== JAI_HOST_PROTOCOL_VERSION) return null;
    return { hostVersion: typeof r.hostVersion === "string" ? r.hostVersion : "" };
  }
  return null;
}

/**
 * path の実行 file が橋を話せるかを、起こして hello を往復させて見る。話せれば版（hello の hostVersion）、話せなければ理由（path の値は入れない）。
 * 名前つきの agent の追加の検査（named-agents.ts の checkExecutable）もここを通る（記述表の version.read）。
 */
export async function jaiHostVersion(path: string, deps: Pick<JaiResolveDeps, "host"> = defaultJaiResolveDeps()): Promise<JaiHostCheck> {
  const cannot = `この実行 file は bantou との橋（${JAI_EXECUTABLE}、protocolVersion ${JAI_HOST_PROTOCOL_VERSION}）を話せない`;
  let answer: string;
  try {
    answer = await deps.host(path, jaiHelloFrame(), JAI_PROBE_TIMEOUT_MS);
  } catch {
    return { ok: false, reason: `${cannot}（起こせないか、時間切れ）` };
  }
  const h = parseJaiHello(answer);
  if (!h) return { ok: false, reason: cannot };
  if (h.hostVersion === "") return { ok: false, reason: `${JAI_EXECUTABLE} の版を読めない（hello の hostVersion が無い）` };
  return { ok: true, version: h.hostVersion };
}

/**
 * JAI の橋を探す。順: 設定の path > env（JAI_HOST_PATH）> PATH > login shell の PATH。見つからない・実行できない・橋を話せない・版が読めない時は理由を返す（path の値は理由に入れない）。
 * 設定の path・env の path が使えない時は、他を探さずに断る。
 */
export async function resolveJai(configured: string | undefined, log: Logger, deps: JaiResolveDeps = defaultJaiResolveDeps()): Promise<JaiResolve> {
  let path: string | null = null;
  let source: JaiSource = "PATH";
  const fromEnv = deps.env[JAI_HOST_PATH_ENV];
  if (configured !== undefined) {
    if (!(await deps.isExecutable(configured))) return { ok: false, reason: `設定の ${JAI_EXECUTABLE} の path が実行できる file ではない` };
    path = configured;
    source = "config";
  } else if (fromEnv !== undefined && fromEnv !== "") {
    if (!(await deps.isExecutable(fromEnv))) return { ok: false, reason: `${JAI_HOST_PATH_ENV} の path が実行できる file ではない` };
    path = fromEnv;
    source = "env";
  } else {
    path = await findInPath(JAI_EXECUTABLE, deps);
    if (!path) {
      path = await findViaLoginShell(JAI_EXECUTABLE, deps, log);
      source = "login-shell";
    }
    if (!path) return { ok: false, reason: `${JAI_EXECUTABLE} が見つからない（${JAI_HOST_PATH_ENV} も無く、PATH にも login shell の PATH にも無い）` };
  }
  const r = await jaiHostVersion(path, deps);
  if (!r.ok) return { ok: false, reason: r.reason };
  log(`${JAI_EXECUTABLE} 実行ファイル: ${path} (source=${source} version=${r.version})`);
  return { ok: true, path, source, version: r.version };
}
