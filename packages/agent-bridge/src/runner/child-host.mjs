// 管理下の実行子（子 process）。パックの entrypoint をここでだけ読み込む。本体の process には load しない。
// 行 JSON の protocol（stdout は protocol 専用。plugin の console.log は stderr へ回す）:
//   本体→子  {id, op, ...}（request）、{op:"callres"|"callabort"|"cliout"|"cliend"|"cliexit"|"started"...}（id 無しの知らせ）
//   子→本体  {t:"ready"|"fatal"|"res"|"ev"|"call"|"hook"|"log"|"started"}
// deps（approval・credentials・fs・cli・logger・resolveExecutable）と hooks・providerOptions の関数は本体の物を、call / hook で往復して使う。
import { createRequire } from "node:module";
import { delimiter, join } from "node:path";
import { accessSync, constants, statSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { createInterface } from "node:readline";

const PROTOCOL = 2;
const [kind, entry] = process.argv.slice(2);
const out = (m) => process.stdout.write(JSON.stringify(m) + "\n");
console.log = console.error;
const fail = (code, message) => { out({ t: "fatal", code, message }); process.exit(2); };

function resolveCli(name) {
  if (typeof name !== "string" || !/^[A-Za-z0-9._-]+$/.test(name)) return null;
  for (const d of (process.env.PATH ?? "").split(delimiter)) {
    if (!d) continue;
    const p = join(d, name);
    try { if (statSync(p).isFile()) { accessSync(p, constants.X_OK); return p; } } catch { /* 次 */ }
  }
  return null;
}

// ---- 本体への問い合わせ（call） ----
let cidSeq = 0;
const calls = new Map();
const call = (method, args, signal) => new Promise((resolve, reject) => {
  const cid = ++cidSeq;
  calls.set(cid, { resolve, reject });
  out({ t: "call", cid, method, args });
  if (signal) {
    const abort = () => out({ t: "call_abort", cid, reason: typeof signal.reason === "string" ? signal.reason : undefined });
    if (signal.aborted) abort(); else signal.addEventListener("abort", abort, { once: true });
  }
});
const errOf = (e) => Object.assign(new Error(e?.message ?? "error"), { code: e?.code ?? "plugin_error" });

// ---- cli の代理 ----
const procs = new Map();
const procOf = (id) => {
  let p = procs.get(id);
  if (!p) {
    p = { q: [], w: null, ended: false, exited: null, exitRes: null };
    p.exited = new Promise((r) => { p.exitRes = r; });
    procs.set(id, p);
  }
  return p;
};
const cliLauncher = {
  async launch(cmd, args, opts) {
    const { id } = await call("cli.launch", [cmd, args, opts]);
    const p = procOf(id);
    return {
      stdout: (async function* () {
        for (;;) {
          if (p.q.length) { yield p.q.shift(); continue; }
          if (p.ended) return;
          await new Promise((r) => { p.w = r; });
        }
      })(),
      write: (data) => call("cli.write", [id, data]).then(() => undefined),
      kill: () => call("cli.kill", [id]).then(() => undefined),
      exited: p.exited,
    };
  },
};

// ---- 関数の復元（{ $fn: path }）と started の知らせ ----
const restore = (v) => {
  if (Array.isArray(v)) return v.map(restore);
  if (v && typeof v === "object") {
    if (typeof v.$fn === "string") { const name = v.$fn; return (...args) => { out({ t: "hook", name, args }); }; }
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, restore(x)]));
  }
  return v;
};
let sidSeq = 0;

let mod;
try {
  if (kind === "native-addon") {
    if (entry.endsWith(".node")) { const m = { exports: {} }; process.dlopen(m, entry); mod = m.exports; }
    else mod = createRequire(import.meta.url)(entry);
  } else mod = await import(pathToFileURL(entry).href);
} catch (e) { fail("load_failed", String(e?.message ?? e)); }
mod = mod?.default && typeof mod.create !== "function" ? mod.default : mod;
if (typeof mod?.create !== "function") fail("output_invalid", "entrypoint does not export create()");
// CLI の名前は manifest の値（本体が env で渡す）。module の申告は使わない。
const CLI_NAME = process.env.BANTOU_CLI_NAME;
const hostDeps = JSON.parse(process.env.BANTOU_HOST_DEPS ?? "{}");
const log = (level) => (m, f) => out({ t: "log", level, m, f });
const deps = {
  pluginId: process.env.BANTOU_PLUGIN_ID, version: process.env.BANTOU_PLUGIN_VERSION, settings: JSON.parse(process.env.BANTOU_EXEC_SETTINGS ?? "{}"),
  approval: (req) => { const { signal, ...rest } = req; return call("approval", [rest], signal); },
  credentials: { resolve: (ref) => call("credentials.resolve", [ref]) },
  fs: { readFile: (p) => call("fs.readFile", [p]), writeFile: (p, d) => call("fs.writeFile", [p, d]).then(() => undefined), exists: (p) => call("fs.exists", [p]) },
  cli: cliLauncher,
  logger: { debug: log("debug"), info: log("info"), warn: log("warn"), error: log("error") },
};
if (hostDeps.resolveExecutable) deps.resolveExecutable = (name) => call("resolveExecutable", [name]);
if (kind === "cli-adapter") {
  deps.cliPath = resolveCli(CLI_NAME);
  deps.cliMissing = deps.cliPath === null;
}
let instance;
try { instance = await mod.create(deps); } catch (e) { fail("load_failed", String(e?.message ?? e)); }
let handle;
const ac = new AbortController();
out({ t: "ready", protocol: PROTOCOL });

const ops = {
  async probe(m) {
    if (kind === "cli-adapter" && deps.cliMissing) return { available: false, code: "executable_missing", reason: `CLI "${CLI_NAME}" was not found on PATH` };
    return instance.probe(m.host);
  },
  async start(m) {
    if (handle) throw Object.assign(new Error("already started"), { code: "invalid_request" });
    handle = instance.start(restore(m.request), ac.signal);
    (async () => { try { for await (const ev of handle.events) out({ t: "ev", event: ev }); } catch (e) { out({ t: "ev", event: { kind: "run_end", result: { outcome: "error", error: { code: "provider_error", message: String(e?.message ?? e) } } } }); } })();
    return { capabilities: handle.capabilities };
  },
  async send(m) {
    const r = await handle.send(m.input);
    if (r && r.accepted && r.started) {
      const sid = ++sidSeq;
      Promise.resolve(r.started).then((value) => out({ t: "started", sid, value }), (e) => out({ t: "started", sid, value: { ok: false, code: "crashed", reason: String(e?.message ?? e) } }));
      return { ...r, started: sid };
    }
    return r;
  },
  interrupt: () => handle.interrupt(),
  setModel: (m) => handle.setModel(m.modelValue),
  setPermissionMode: (m) => handle.setPermissionMode(m.mode),
  async close() { ac.abort(); await handle?.close(); setTimeout(() => process.exit(0), 20); return null; },
};
const notices = {
  callres(m) { const c = calls.get(m.cid); if (!c) return; calls.delete(m.cid); m.ok ? c.resolve(m.result) : c.reject(errOf(m.error)); },
  abort() { ac.abort(); },
  cliout(m) { const p = procOf(m.id); p.q.push(m.data); p.w?.(); },
  cliend(m) { const p = procOf(m.id); p.ended = true; p.w?.(); },
  cliexit(m) { procOf(m.id).exitRes(m.code); },
};
createInterface({ input: process.stdin }).on("line", async (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  // cliout / cliend / cliexit は id に cli の番号を持つ。request の id と混ざらないよう、知らせは op で先に分ける。
  if (Object.hasOwn(notices, m.op) || m.id === undefined) { notices[m.op]?.(m); return; }
  try { out({ t: "res", id: m.id, ok: true, result: (await ops[m.op]?.(m)) ?? null }); }
  catch (e) { out({ t: "res", id: m.id, ok: false, error: { code: e?.code ?? "plugin_error", message: String(e?.message ?? e) } }); }
}).on("close", () => process.exit(0));
