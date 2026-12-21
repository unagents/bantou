import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CatalogPlugin } from "../../src/contract/index.ts";
import { TARGET, tgz, world } from "../distribution/cache-fixture.ts";

export { TARGET, world };
export type Kind = "node-module" | "cli-adapter" | "native-addon";

const BODY = (extra: string) => `
const ev = (code, text) => ({ kind: "notice", level: "info", code, text });
const make = (deps) => ({
  async probe() { return { available: true, version: ${extra} }; },
  start() {
    const q = []; let w;
    const push = (e) => { q.push(e); w?.(); };
    push(ev("pid", String(process.pid)));
    push(ev("version", String(deps.version)));
    push(ev("env", JSON.stringify(Object.keys(process.env))));
    return {
      capabilities: { interrupt: false, setModel: false, setPermissionMode: false, steer: false, images: false, contextUsage: false, resume: false },
      events: (async function* () { for (;;) { if (q.length) { const e = q.shift(); yield e; if (e.kind === "run_end") return; continue; } await new Promise((r) => { w = r; }); } })(),
      async send(input) {
        if (input.text === "crash") process.exit(3);
        if (input.text === "hang") await new Promise(() => {});
        if (input.text === "grandchild") { const { spawn } = await import("node:child_process"); const c = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: "ignore" }); push(ev("gc", String(c.pid))); }
        else push(ev("echo", input.text));
        return { accepted: true, queued: false };
      },
      async interrupt() {}, async setModel() {}, async setPermissionMode() {},
      async close() { push({ kind: "run_end", result: { outcome: "cancelled", reason: "closed" } }); },
    };
  },
});`;
const ESM = (extra: string) => BODY(extra) + `\nexport const cliName = "fakecli";\nexport function create(deps) { return make(deps); }\n`;
const CJS = BODY("process.pid") + `\nmodule.exports = { create: (deps) => make(deps) };\n`;

export function manifest(version: string, kind: Kind, path: string, over: Record<string, unknown> = {}) {
  return {
    manifestVersion: 1, pluginId: "demo", version, contractVersion: "1.0.0", targets: [TARGET],
    runtimes: [{ name: "node", range: ">=22" }, { name: "bun", range: ">=1.0" }], entrypoint: kind === "cli-adapter" ? { path, kind, cliName: "fakecli" } : { path, kind },
    capabilities: { interactive: true, worker: true, resume: false, interrupt: false, approval: false, usage: false },
    models: { models: [{ id: "m1", label: "M1" }], defaultModelId: "m1" },
    settings: { schemaVersion: 1, fields: [] }, ...over,
  };
}

export function pack(version: string, kind: Kind, over: Record<string, unknown> = {}, entryPath?: string): Buffer {
  const path = entryPath ?? (kind === "native-addon" ? "native/addon.cjs" : "dist/index.mjs");
  const body = kind === "native-addon" ? CJS : kind === "cli-adapter" ? ESM(`await (async () => { const { execFileSync } = await import("node:child_process"); return execFileSync(deps.cliPath, ["--version"], { encoding: "utf8" }).trim(); })()`) : ESM(`"node-" + deps.version`);
  return tgz([
    { name: "package/bantou-plugin.json", data: JSON.stringify(manifest(version, kind, path, over)) },
    { name: `package/${path}`, data: body },
  ]);
}

export function entry(version: string, bytes: Buffer): CatalogPlugin {
  return {
    pluginId: "demo", enabled: true, source: { type: "npm", registry: "npmjs", package: "@bantou/demo" }, pluginVersion: version, contractVersion: "1.0.0",
    artifacts: [{ target: TARGET, artifactId: `bantou-demo-${version}.tgz`, sha256: createHash("sha256").update(bytes).digest("hex") }],
    execution: { modes: ["worker"], startupTimeoutMs: 8000, settingsSchemaVersion: 1, settings: {} },
  };
}

/** 偽の CLI（shell script）を置く dir を返す。 */
export function fakeCliDir(root: string): string {
  const d = join(root, "bin");
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, "fakecli"), "#!/bin/sh\necho fakecli 9.9\n");
  chmodSync(join(d, "fakecli"), 0o755);
  return d;
}

/** 任意の entrypoint の本文（ESM）を持つ pack。node-module。 */
export function packBody(version: string, body: string, over: Record<string, unknown> = {}): Buffer {
  const path = "dist/index.mjs";
  return tgz([
    { name: "package/bantou-plugin.json", data: JSON.stringify(manifest(version, "node-module", path, over)) },
    { name: `package/${path}`, data: body },
  ]);
}
