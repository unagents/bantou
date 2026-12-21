/** 既存の契約 test（runtime/testing）を、管理下の子越しの instance に対して流す。加えて承認の往復・setModel・hooks・mcpServers 等。 */
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { after, describe, test } from "node:test";
import { VersionCache } from "../../src/distribution/index.ts";
import { buildChildEnv, createManagedInstance, createManagedPlugin, planLaunch, type LaunchPlan } from "../../src/runner/index.ts";
import type { AgentDeps, AgentPlugin, HandleCapabilities, RunRequest } from "../../src/runtime/contract.ts";
import type { RuntimeEvent } from "../../src/runtime/events.ts";
import { createRegistry } from "../../src/runtime/registry.ts";
import { dummyCapabilities, dummyCli, dummyLateStart, dummyManifest, dummyNative, dummyNeverStart, dummySdk, runContractSuite, testDeps } from "../../src/runtime/testing/index.ts";
import { TARGET, entry, packBody, world } from "./fixture.ts";

const RUNTIME = "Bun" in globalThis ? "bun" : "node";
const ROOT = join(import.meta.dirname, `.tmp-through-${RUNTIME}`);
rmSync(ROOT, { recursive: true, force: true });
mkdirSync(ROOT, { recursive: true });
after(() => rmSync(ROOT, { recursive: true, force: true }));
let n = 0;

async function prepare(body: string): Promise<LaunchPlan> {
  const root = join(ROOT, `c${++n}`);
  mkdirSync(root, { recursive: true });
  const bytes = packBody("1.0.0", body);
  const cache = new VersionCache(root, { fetch: world({ "1.0.0": bytes }) });
  const plugin = entry("1.0.0", bytes);
  const r = await cache.prepare(plugin, TARGET);
  assert.equal(r.status, "ready", JSON.stringify(r));
  const p = planLaunch(cache, plugin, TARGET, RUNTIME);
  assert.ok(p.ok, JSON.stringify(p));
  return p.plan;
}

// ---- 既存の契約 test を子越しに流す ----
const DUMMIES = pathToFileURL(join(import.meta.dirname, "../../src/runtime/testing/dummies.ts")).href;
const sdkCaps: HandleCapabilities = { ...dummyCapabilities, setPermissionMode: false };
const variants: Array<[string, string, () => AgentPlugin, HandleCapabilities]> = [
  ["cli dummy", "dummyCli", dummyCli, dummyCapabilities],
  ["sdk dummy", "dummySdk", dummySdk, sdkCaps],
  ["native-sdk dummy", "dummyNative", dummyNative, dummyCapabilities],
  ["late-start dummy", "dummyLateStart", dummyLateStart, dummyCapabilities],
  ["never-start dummy", "dummyNeverStart", dummyNeverStart, dummyCapabilities],
];
for (const [name, fn, orig, caps] of variants) {
  const plan = await prepare(`import { ${fn} } from ${JSON.stringify(DUMMIES)};\nexport function create(deps) { return ${fn}().create(deps); }\n`);
  const manifest = orig().manifest;
  runContractSuite(`${name} through a child (${RUNTIME})`, () => createManagedPlugin(plan, manifest, { capabilities: caps, closeGraceMs: 500 }));
}

// ---- 子越しの往復の test ----
const ECHO = `
const ev = (code, text) => ({ kind: "notice", level: "info", code, text });
export function create(deps) {
  return {
    async probe(host) { return { available: true, version: "echo-" + host.platform + "-" + (host.env?.X ?? "") }; },
    start(req, signal) {
      const q = []; let w; let model = req.modelValue; let mode = req.permissionPolicy.mode;
      const push = (e) => { q.push(e); w?.(); };
      const { hooks, providerOptions, ...plain } = req;
      push(ev("req", JSON.stringify({ ...plain, env: undefined, hookKeys: Object.keys(hooks ?? {}), poKeys: Object.keys(providerOptions?.codex ?? {}) })));
      push(ev("env", JSON.stringify({ ...Object.fromEntries(Object.entries(process.env).filter(([k]) => /TOKEN|AUTH|PACKAGE|REQ_|HOME|CLAUDECODE/.test(k))) })));
      hooks?.onSpawn?.({ pid: 11, pgid: 11 }); hooks?.onRawLine?.("raw-line"); hooks?.onExit?.(11);
      providerOptions?.codex?.onResumed?.({ t: 1 }, "thr-1");
      deps.logger.info("hello-log", { a: 1 });
      return {
        capabilities: { interrupt: true, setModel: "now", setPermissionMode: "now", steer: false, images: false, contextUsage: false, resume: true },
        events: (async function* () { for (;;) { if (q.length) { const e = q.shift(); yield e; if (e.kind === "run_end") return; continue; } await new Promise((r) => { w = r; }); } })(),
        async send(input) {
          if (input.text === "ask") {
            const ac = new AbortController();
            deps.approval({ askId: "a1", toolName: "Bash", input: { c: 1 }, mode: req.mode, signal: ac.signal, suggestions: [1] }).then((d) => push(ev("answer", JSON.stringify(d))));
          } else if (input.text === "creds") {
            deps.credentials.resolve("prof").then((c) => push(ev("creds", JSON.stringify(c))));
          } else if (input.text === "finish") push({ kind: "run_end", result: { outcome: "ok" } });
          else push(ev("echo", input.text));
          return { accepted: true, queued: false };
        },
        async interrupt() { push(ev("interrupted", "1")); },
        async setModel(m) { if (m === "bad") throw Object.assign(new Error("nope"), { code: "invalid_request" }); model = m; push(ev("model", String(m))); },
        async setPermissionMode(m) { mode = m; push(ev("mode", m)); },
        async close() { push({ kind: "run_end", result: { outcome: "cancelled", reason: "closed" } }); },
      };
    },
  };
}`;
const REQ = (over: Partial<RunRequest> = {}): RunRequest => ({ mode: "interactive", cwd: ROOT, profileRef: "p", modelValue: "m1", env: {}, permissionPolicy: { mode: "default" }, input: { text: "" }, ...over });
const manifest = dummyManifest("echo", "sdk");
async function until(it: AsyncIterator<RuntimeEvent>, pred: (e: RuntimeEvent) => boolean): Promise<RuntimeEvent[]> {
  const out: RuntimeEvent[] = [];
  for (let i = 0; i < 200; i++) { const r = await it.next(); if (r.done) break; out.push(r.value); if (pred(r.value)) break; }
  return out;
}
const text = (evs: RuntimeEvent[], code: string) => (evs.find((e) => e.kind === "notice" && e.code === code) as { text: string } | undefined)?.text;

describe(`through a child: request, hooks, setModel, approval (${RUNTIME})`, () => {
  test("every request field reaches the child; hooks and providerOptions callbacks and the logger are called back; run env is added", async () => {
    const plan = await prepare(ECHO);
    const calls: string[] = [];
    const deps = testDeps();
    deps.logger = { ...deps.logger, info: (m) => { calls.push("log:" + m); } };
    const plugin = createManagedPlugin(plan, manifest, { parentEnv: { PATH: process.env.PATH, HOME: "/home/x", CLAUDECODE: "1" }, deps });
    const req = REQ({
      env: { REQ_VAR: "v1" }, instructions: "be brief", outputSchema: { type: "object", properties: { a: { type: "string" } } },
      mcpServers: [{ name: "s1", type: "stdio", command: "x", args: ["a"], env: { K: "V" } }, { name: "s2", type: "http", url: "http://h/x", headers: { A: "b" } }],
      resumeRef: "r1", newSessionId: "n1", timeoutMs: 5000, closeGraceMs: 111, sendTimeoutMs: 222, permissionPolicy: { mode: "plan", allowedTools: ["A"], disallowedTools: ["B"], sandbox: true },
      providerOptions: { claude: { extraArgs: ["--x"] }, codex: { writableRoots: ["/w"], onResumed: (t, id) => { calls.push(`resumed:${JSON.stringify(t)}:${id}`); } } },
      hooks: { onSpawn: (p) => calls.push(`spawn:${p.pid}`), onExit: (pid) => calls.push(`exit:${pid}`), onRawLine: (l) => calls.push(`raw:${l}`) },
    });
    const h = plugin.create(deps).start(req, new AbortController().signal);
    const it = h.events[Symbol.asyncIterator]();
    const evs = await until(it, (e) => e.kind === "notice" && e.code === "env");
    const got = JSON.parse(text(evs, "req")!);
    assert.deepEqual(got.mcpServers, req.mcpServers);
    assert.deepEqual(got.outputSchema, req.outputSchema);
    assert.deepEqual(got.permissionPolicy, req.permissionPolicy);
    for (const k of ["instructions", "resumeRef", "newSessionId", "timeoutMs", "closeGraceMs", "sendTimeoutMs", "profileRef", "modelValue", "cwd", "mode"] as const) assert.deepEqual(got[k], req[k], k);
    assert.deepEqual(got.hookKeys.sort(), ["onExit", "onRawLine", "onSpawn"]);
    assert.deepEqual(got.poKeys.sort(), ["onResumed", "writableRoots"]);
    const env = JSON.parse(text(evs, "env")!);
    assert.equal(env.REQ_VAR, "v1");
    assert.equal(env.HOME, "/home/x");
    assert.equal(env.CLAUDECODE, undefined);
    await h.send({ text: "sync" });
    await until(it, (e) => e.kind === "notice" && e.code === "echo");
    assert.deepEqual(calls, ["spawn:11", "raw:raw-line", "exit:11", 'resumed:{"t":1}:thr-1', "log:hello-log"]);
    assert.equal(h.capabilities.setModel, "now");
    await h.close();
  });

  test("setModel, setPermissionMode and interrupt reach the child; its typed errors come back", async () => {
    const plan = await prepare(ECHO);
    const h = createManagedInstance(plan, { capabilities: { ...dummyCapabilities, setModel: "now", setPermissionMode: "now" } }).start(REQ(), new AbortController().signal);
    const it = h.events[Symbol.asyncIterator]();
    await until(it, (e) => e.kind === "notice" && e.code === "env");
    await h.setModel("m2");
    assert.equal(text(await until(it, (e) => e.kind === "notice" && e.code === "model"), "model"), "m2");
    await h.setPermissionMode("acceptEdits");
    assert.equal(text(await until(it, (e) => e.kind === "notice" && e.code === "mode"), "mode"), "acceptEdits");
    await h.interrupt();
    await until(it, (e) => e.kind === "notice" && e.code === "interrupted");
    await assert.rejects(() => h.setModel("bad"), (e: { code?: string }) => e.code === "invalid_request");
    await h.close();
  });

  test("approval round trip: child asks → the host handler → the answer reaches the child; the signal aborts when the run closes", async () => {
    const plan = await prepare(ECHO);
    const seen: Array<{ askId: string; toolName: string; input: unknown; mode: string; suggestions?: unknown }> = [];
    let sig: AbortSignal | undefined;
    const deps: AgentDeps = { ...testDeps(), approval: async (r) => { seen.push(r); sig = r.signal; return { decision: "allow", remember: true, updatedInput: { c: 2 } }; } };
    const h = createManagedInstance(plan, { deps }).start(REQ(), new AbortController().signal);
    const it = h.events[Symbol.asyncIterator]();
    await until(it, (e) => e.kind === "notice" && e.code === "env");
    await h.send({ text: "ask" });
    const evs = await until(it, (e) => e.kind === "notice" && e.code === "answer");
    assert.deepEqual(JSON.parse(text(evs, "answer")!), { decision: "allow", remember: true, updatedInput: { c: 2 } });
    assert.equal(seen[0]!.askId, "a1");
    assert.equal(seen[0]!.toolName, "Bash");
    assert.deepEqual(seen[0]!.input, { c: 1 });
    assert.equal(seen[0]!.mode, "interactive");
    assert.deepEqual(seen[0]!.suggestions, [1]);
    await h.send({ text: "creds" });
    assert.equal(text(await until(it, (e) => e.kind === "notice" && e.code === "creds"), "creds"), "null");
    await h.close();
    assert.ok(sig);
  });

  test("a pending approval is cancelled with run_ended when the child dies", async () => {
    const plan = await prepare(ECHO);
    let reason: unknown, settled = false;
    const deps: AgentDeps = { ...testDeps(), approval: (r) => new Promise((res) => { r.signal.addEventListener("abort", () => { reason = r.signal.reason; settled = true; res({ decision: "deny" }); }); }) };
    const h = createManagedInstance(plan, { deps, closeGraceMs: 200 }).start(REQ(), new AbortController().signal);
    const it = h.events[Symbol.asyncIterator]();
    await until(it, (e) => e.kind === "notice" && e.code === "env");
    await h.send({ text: "ask" });
    for (let i = 0; i < 100 && !settled && i < 20; i++) await new Promise((r) => setTimeout(r, 5));
    await h.close();
    for (let i = 0; i < 100 && !settled; i++) await new Promise((r) => setTimeout(r, 5));
    assert.ok(settled);
    assert.equal(reason, "run_ended");
  });

  test("probe passes the host env (non-credential) and platform", async () => {
    const plan = await prepare(ECHO);
    const r = await createManagedInstance(plan).probe({ platform: "linux", env: { X: "yy", Y: undefined } });
    assert.deepEqual(r, { available: true, version: "echo-linux-yy" });
  });
});

describe(`through a child: env policy (${RUNTIME})`, () => {
  const plan = { pluginId: "demo", version: "1.0.0", execution: { modes: ["worker"], startupTimeoutMs: 1000, settingsSchemaVersion: 1, settings: {} } } as unknown as LaunchPlan;
  test("existing env (HOME, PATH, XDG_*, provider keys) passes; Claude parent markers and package credentials do not", () => {
    const cfg = join(ROOT, "package-read.json");
    writeFileSync(cfg, JSON.stringify({ version: 1, hosts: { "registry.example": { token: "sekret-token-value" } } }));
    const parent = {
      PATH: "/bin", HOME: "/home/x", LANG: "C", XDG_CONFIG_HOME: "/home/x/.config", ANTHROPIC_API_KEY: "k", HTTPS_PROXY: "http://p",
      CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "s",
      NPM_TOKEN: "a", NODE_AUTH_TOKEN: "b", npm_config_registry_authToken: "c", "npm_config_//r.example/:_authToken": "d", "//r.example/:_authToken": "e", NPM_CONFIG__AUTH: "f", BANTOU_PACKAGE_READ_TOKEN: "g", COPIED: "x-sekret-token-value-y",
    };
    const env = buildChildEnv(plan, parent, { REQ: "1", NPM_TOKEN: "z" }, {}, cfg);
    for (const k of ["PATH", "HOME", "LANG", "XDG_CONFIG_HOME", "ANTHROPIC_API_KEY", "HTTPS_PROXY", "REQ"]) assert.ok(k in env, k);
    for (const k of ["CLAUDECODE", "CLAUDE_CODE_SESSION_ID", "NPM_TOKEN", "NODE_AUTH_TOKEN", "npm_config_registry_authToken", "npm_config_//r.example/:_authToken", "//r.example/:_authToken", "NPM_CONFIG__AUTH", "BANTOU_PACKAGE_READ_TOKEN", "COPIED"]) assert.ok(!(k in env), k);
    assert.equal(env.BANTOU_PLUGIN_ID, "demo");
  });

  test("credentials never reach a real child (process env and request env)", async () => {
    const p = await prepare(ECHO);
    const parentEnv = { PATH: process.env.PATH, NPM_TOKEN: "t1", NODE_AUTH_TOKEN: "t2", BANTOU_PACKAGE_READ: "t3", npm_config_x_authToken: "t4", HOME: "/home/x" };
    const h = createManagedInstance(p, { parentEnv }).start(REQ({ env: { NODE_AUTH_TOKEN: "t5", REQ_VAR: "ok" } }), new AbortController().signal);
    const evs = await until(h.events[Symbol.asyncIterator](), (e) => e.kind === "notice" && e.code === "env");
    const env = JSON.parse(text(evs, "env")!);
    assert.deepEqual(Object.keys(env).sort(), ["HOME", "REQ_VAR"]);
    await h.close();
  });
});
