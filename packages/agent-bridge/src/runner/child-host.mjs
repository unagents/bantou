// 管理下の実行子（子 process）。パックの entrypoint をここでだけ読み込む。本体の process には load しない。
// 行 JSON の protocol: 本体→子 {id, op, ...}、子→本体 {t:"ready"|"res"|"ev"}。stdout は protocol 専用（plugin の console.log は stderr へ回す）。
import { createRequire } from "node:module";
import { delimiter, join } from "node:path";
import { accessSync, constants, statSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { createInterface } from "node:readline";

const PROTOCOL = 1;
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

let mod;
try {
  if (kind === "native-addon") {
    if (entry.endsWith(".node")) { const m = { exports: {} }; process.dlopen(m, entry); mod = m.exports; }
    else mod = createRequire(import.meta.url)(entry);
  } else mod = await import(pathToFileURL(entry).href);
} catch (e) { fail("load_failed", String(e?.message ?? e)); }
mod = mod?.default && typeof mod.create !== "function" ? mod.default : mod;
if (typeof mod?.create !== "function") fail("output_invalid", "entrypoint does not export create()");
const deps = { pluginId: process.env.BANTOU_PLUGIN_ID, version: process.env.BANTOU_PLUGIN_VERSION, settings: JSON.parse(process.env.BANTOU_EXEC_SETTINGS ?? "{}") };
if (kind === "cli-adapter") {
  deps.cliPath = resolveCli(mod.cliName);
  deps.cliMissing = deps.cliPath === null;
}
let instance;
try { instance = await mod.create(deps); } catch (e) { fail("load_failed", String(e?.message ?? e)); }
let handle;
out({ t: "ready", protocol: PROTOCOL });

const ops = {
  async probe(m) {
    if (kind === "cli-adapter" && deps.cliMissing) return { available: false, code: "executable_missing", reason: `CLI "${mod.cliName}" was not found on PATH` };
    return instance.probe(m.host);
  },
  async start(m) {
    if (handle) throw Object.assign(new Error("already started"), { code: "invalid_request" });
    handle = instance.start(m.request, new AbortController().signal);
    (async () => { try { for await (const ev of handle.events) out({ t: "ev", event: ev }); } catch (e) { out({ t: "ev", event: { kind: "run_end", result: { outcome: "error", error: { code: "provider_error", message: String(e?.message ?? e) } } } }); } })();
    return { capabilities: handle.capabilities };
  },
  send: (m) => handle.send(m.input),
  interrupt: () => handle.interrupt(),
  async close() { await handle?.close(); setTimeout(() => process.exit(0), 20); return null; },
};
createInterface({ input: process.stdin }).on("line", async (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  try { out({ t: "res", id: m.id, ok: true, result: (await ops[m.op]?.(m)) ?? null }); }
  catch (e) { out({ t: "res", id: m.id, ok: false, error: { code: e?.code ?? "plugin_error", message: String(e?.message ?? e) } }); }
}).on("close", () => process.exit(0));
