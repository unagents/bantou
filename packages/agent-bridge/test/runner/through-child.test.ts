/** 既存の契約 test（runtime/testing）を、管理下の子越しの instance に対して流す。加えて承認の往復・setModel・hooks・mcpServers 等。 */
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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

async function prepare(body: string, over: Record<string, unknown> = {}): Promise<LaunchPlan> {
  const root = join(ROOT, `c${++n}`);
  mkdirSync(root, { recursive: true });
  const bytes = packBody("1.0.0", body, over);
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
            deps.credentials.resolve(req.profileRef).then((c) => push(ev("creds", JSON.stringify(c))));
          } else if (input.text.startsWith("api:")) {
            const { m, a } = JSON.parse(input.text.slice(4));
            const f = m === "launch" ? deps.cli.launch : m === "cred" ? deps.credentials.resolve : m === "resolveExecutable" ? deps.resolveExecutable : deps.fs[m];
            Promise.resolve().then(() => f(...a)).then((r) => push(ev("api", "ok:" + JSON.stringify(r))), (e) => push(ev("api", "err:" + e.code + ":" + e.message)));
          } else if (input.text.startsWith("hook:")) {
            process.stdout.write(JSON.stringify({ t: "hook", name: input.text.slice(5), args: [] }) + "\\n");
            setTimeout(() => push(ev("hookdone", "1")), 200);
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
    const plugin = createManagedPlugin(plan, manifest, { parentEnv: { PATH: process.env.PATH, HOME: "/home/x", CLAUDECODE: "1" }, deps, capabilities: { ...dummyCapabilities, setModel: "now", setPermissionMode: "now" } });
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

describe(`through a child: the host's authority stays narrow (${RUNTIME})`, () => {
  const api = (m: string, ...a: unknown[]) => `api:${JSON.stringify({ m, a })}`;
  const apiOf = async (h: { send(i: { text: string }): Promise<unknown>; events: AsyncIterable<RuntimeEvent> }, it: AsyncIterator<RuntimeEvent>, line: string) => {
    await h.send({ text: line });
    return text(await until(it, (e) => e.kind === "notice" && e.code === "api"), "api")!;
  };
  const fakeProc = () => ({ stdout: (async function* () {})(), write: async () => {}, kill: async () => {}, exited: Promise.resolve(0) });

  test("A: a hook name is run only if the host marked that function; prototype entries are refused", async () => {
    const plan = await prepare(ECHO);
    const calls: string[] = [];
    const hooks = Object.assign(Object.create({ onExit: () => calls.push("proto-onExit") }), { onSpawn: () => calls.push("own-onSpawn") });
    const h = createManagedInstance(plan, {}).start(REQ({ hooks }), new AbortController().signal);
    const it = h.events[Symbol.asyncIterator]();
    await until(it, (e) => e.kind === "notice" && e.code === "env");
    calls.length = 0; // the child itself calls onSpawn once while starting
    for (const name of ["hooks.onExit", "hooks.hasOwnProperty", "hooks.__proto__.onExit", "hooks.onSpawn.call", "constructor", "hooks.onRawLine"]) {
      await h.send({ text: `hook:${name}` });
      await until(it, (e) => e.kind === "notice" && e.code === "hookdone");
    }
    assert.deepEqual(calls, [], "none of them may run");
    await h.send({ text: "hook:hooks.onSpawn" });
    await until(it, (e) => e.kind === "notice" && e.code === "hookdone");
    assert.deepEqual(calls, ["own-onSpawn"]);
    await h.close();
  });

  test("B credentials: only the profileRef of the run", async () => {
    const plan = await prepare(ECHO);
    const asked: string[] = [];
    const deps: AgentDeps = { ...testDeps(), credentials: { resolve: async (r) => { asked.push(r); return { env: { K: "v" } }; } } };
    const h = createManagedInstance(plan, { deps }).start(REQ({ profileRef: "mine" }), new AbortController().signal);
    const it = h.events[Symbol.asyncIterator]();
    await until(it, (e) => e.kind === "notice" && e.code === "env");
    assert.match(await apiOf(h, it, api("cred", "other")), /^err:permission_denied/);
    assert.match(await apiOf(h, it, api("cred", "mine")), /^ok:/);
    assert.deepEqual(asked, ["mine"]);
    await h.close();
  });

  test("B fs: plan.dir and request.cwd only; exists of a host-resolved executable; nothing else", async () => {
    const plan = await prepare(ECHO);
    const seen: string[] = [];
    const deps: AgentDeps = { ...testDeps(), resolveExecutable: async () => "/opt/x/claude", fs: { readFile: async (p) => { seen.push("r:" + p); return ""; }, writeFile: async (p) => { seen.push("w:" + p); }, exists: async (p) => { seen.push("e:" + p); return true; } } };
    const cwd = join(ROOT, "work"); mkdirSync(cwd, { recursive: true });
    const h = createManagedInstance(plan, { deps, allowedExecutables: ["claude"] }).start(REQ({ cwd }), new AbortController().signal);
    const it = h.events[Symbol.asyncIterator]();
    await until(it, (e) => e.kind === "notice" && e.code === "env");
    for (const [m, p] of [["readFile", "/etc/passwd"], ["writeFile", join(process.env.HOME ?? "/root", ".ssh/x")], ["exists", "/opt/x/claude"], ["readFile", join(cwd, "..", "..", "x")], ["readFile", "relative"]] as const)
      assert.match(await apiOf(h, it, api(m, p, "d")), /^err:permission_denied/, `${m} ${p}`);
    await apiOf(h, it, api("resolveExecutable", "claude"));
    assert.match(await apiOf(h, it, api("exists", "/opt/x/claude")), /^ok:/);
    assert.match(await apiOf(h, it, api("readFile", "/opt/x/claude")), /^err:permission_denied/, "an executable is only checked for existence");
    assert.match(await apiOf(h, it, api("readFile", join(cwd, "a.txt"))), /^ok:/);
    assert.match(await apiOf(h, it, api("writeFile", join(plan.dir, "b.txt"), "x")), /^ok:/);
    assert.deepEqual(seen, ["e:/opt/x/claude", "r:" + join(cwd, "a.txt"), "w:" + join(plan.dir, "b.txt")]);
    await h.close();
  });

  test("B cli.launch: only a host-resolved command, under the run's cwd, with env within request.env", async () => {
    const plan = await prepare(ECHO);
    const launched: string[] = [];
    const deps: AgentDeps = { ...testDeps(), resolveExecutable: async () => "/opt/x/claude", cli: { launch: async (c, a, o) => { launched.push(`${c} ${a.join(" ")} ${o.cwd}`); return fakeProc(); } } };
    const cwd = join(ROOT, "work2"); mkdirSync(cwd, { recursive: true });
    const h = createManagedInstance(plan, { deps, allowedExecutables: ["claude"] }).start(REQ({ cwd, env: { A: "1" } }), new AbortController().signal);
    const it = h.events[Symbol.asyncIterator]();
    await until(it, (e) => e.kind === "notice" && e.code === "env");
    assert.match(await apiOf(h, it, api("launch", "/opt/x/claude", [], { cwd })), /^err:permission_denied/, "not yet resolved");
    assert.match(await apiOf(h, it, api("launch", "/bin/sh", ["-c", "id"], { cwd })), /^err:permission_denied/);
    await apiOf(h, it, api("resolveExecutable", "claude"));
    assert.match(await apiOf(h, it, api("launch", "/opt/x/claude", ["--version"], { cwd: "/" })), /^err:permission_denied/, "cwd outside");
    assert.match(await apiOf(h, it, api("launch", "/opt/x/claude", [], { cwd, env: { B: "2" } })), /^err:permission_denied/, "env beyond request.env");
    assert.match(await apiOf(h, it, api("launch", "/opt/x/claude", [], { cwd, env: { A: "9" } })), /^err:permission_denied/, "env value changed");
    assert.match(await apiOf(h, it, api("launch", "/opt/x/claude", ["--version"], { cwd: join(cwd, "sub"), env: { A: "1" } })), /^ok:/);
    assert.deepEqual(launched, [`/opt/x/claude --version ${join(cwd, "sub")}`]);
    await h.close();
  });

  test("B fs: the path given to deps.fs is the checked, resolved one; '..' and symlinks that leave the roots are refused", async () => {
    const plan = await prepare(ECHO);
    const seen: string[] = [];
    const deps: AgentDeps = { ...testDeps(), fs: { readFile: async (p) => { seen.push("r:" + p); return ""; }, writeFile: async (p) => { seen.push("w:" + p); }, exists: async (p) => { seen.push("e:" + p); return true; } } };
    const cwd = join(ROOT, "work3"); mkdirSync(join(cwd, "real"), { recursive: true });
    const outside = join(ROOT, "outside3"); mkdirSync(outside, { recursive: true });
    symlinkSync(outside, join(cwd, "lnk"));
    symlinkSync(join(cwd, "real"), join(cwd, "inner"));
    const h = createManagedInstance(plan, { deps }).start(REQ({ cwd }), new AbortController().signal);
    const it = h.events[Symbol.asyncIterator]();
    await until(it, (e) => e.kind === "notice" && e.code === "env");
    for (const m of ["readFile", "writeFile", "exists"])
      for (const p of [`${cwd}/lnk/../x`, `${cwd}/real/../x`, `${cwd}/lnk/x`, "x/y"]) assert.match(await apiOf(h, it, api(m, p, "d")), /^err:permission_denied/, `${m} ${p}`);
    assert.deepEqual(seen, [], "nothing reached deps.fs");
    assert.match(await apiOf(h, it, api("readFile", `${cwd}/inner/f`)), /^ok:/);
    assert.deepEqual(seen, ["r:" + join(realpathSync(cwd), "real", "f")], "deps.fs gets the resolved path, not the original string");
    await h.close();
  });

  test("B resolveExecutable: only the manifest's cliName and the host's allowed names", async () => {
    const plan = await prepare(ECHO, { entrypoint: { path: "dist/index.mjs", kind: "cli-adapter", cliName: "fakecli" } });
    const asked: string[] = [];
    const deps: AgentDeps = { ...testDeps(), resolveExecutable: async (n) => { asked.push(n); return "/opt/x/" + n; } };
    const h = createManagedInstance(plan, { deps, allowedExecutables: ["claude"] }).start(REQ(), new AbortController().signal);
    const it = h.events[Symbol.asyncIterator]();
    await until(it, (e) => e.kind === "notice" && e.code === "env");
    for (const nm of ["sh", "../bin/sh", "/bin/sh", "codex"]) assert.match(await apiOf(h, it, api("resolveExecutable", nm)), /^err:permission_denied/, nm);
    assert.deepEqual(asked, []);
    assert.equal(await apiOf(h, it, api("resolveExecutable", "claude")), 'ok:"/opt/x/claude"');
    assert.equal(await apiOf(h, it, api("resolveExecutable", "fakecli")), 'ok:"/opt/x/fakecli"');
    await h.close();
  });

  test("B cli-adapter: the CLI name comes from the manifest, not from the child's ready", async () => {
    const plan = await prepare(ECHO + '\nexport const cliName = "sh";\n', { entrypoint: { path: "dist/index.mjs", kind: "cli-adapter", cliName: "fakecli" } });
    const launched: string[] = [];
    const deps: AgentDeps = { ...testDeps(), cli: { launch: async (c) => { launched.push(c); return fakeProc(); } } };
    const dir = join(ROOT, "bin4"); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "fakecli"), "#!/bin/sh\n"); chmodSync(join(dir, "fakecli"), 0o755);
    const cwd = join(ROOT, "work4"); mkdirSync(cwd, { recursive: true });
    const sh = (await import("node:child_process")).execFileSync("sh", ["-c", "command -v sh"], { encoding: "utf8" }).trim();
    const h = createManagedInstance(plan, { deps, parentEnv: { PATH: `${dir}:/usr/bin:/bin` } }).start(REQ({ cwd }), new AbortController().signal);
    const it = h.events[Symbol.asyncIterator]();
    await until(it, (e) => e.kind === "notice" && e.code === "env");
    assert.match(await apiOf(h, it, api("launch", sh, ["-c", "id"], { cwd })), /^err:permission_denied/, "the child's own claim does not widen it");
    assert.match(await apiOf(h, it, api("launch", join(dir, "fakecli"), [], { cwd })), /^ok:/);
    assert.deepEqual(launched, [join(dir, "fakecli")]);
    await h.close();
  });

  test("Claude probe: an executable found by the plugin itself is launched through the host's resolution", async () => {
    // Claude plugin と同じ形（plugins/claude/plugin.ts の find / probe）: deps.resolveExecutable があればそれ、無ければ自分で PATH を探す。
    const plan = await prepare(`import { existsSync } from "node:fs";
export function create(deps) {
  const own = async (env) => { for (const d of (env.PATH ?? "").split(":")) if (d && existsSync(d + "/claude")) return d + "/claude"; return null; };
  const find = deps.resolveExecutable ? async () => deps.resolveExecutable("claude") : own;
  return { async probe(host) {
    const exe = await find(host.env);
    if (!exe) return { available: false, code: "executable_missing", reason: "none" };
    try { await deps.cli.launch(exe, ["--version"], { cwd: host.env.HOME ?? "/" }); return { available: true }; }
    catch (e) { return { available: false, code: "crashed", reason: String(e.message) }; }
  }, start() { throw new Error("n/a"); } };
}
`);
    const bin = join(ROOT, "bin5"); mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "claude"), "#!/bin/sh\necho 1.2.3\n"); chmodSync(join(bin, "claude"), 0o755);
    const launched: string[] = [];
    const deps: AgentDeps = { ...testDeps(), cli: { launch: async (c) => { launched.push(c); return { stdout: (async function* () { yield "1.2.3\n"; })(), write: async () => {}, kill: async () => {}, exited: Promise.resolve(0) }; } } };
    const r = await createManagedInstance(plan, { deps, allowedExecutables: ["claude"], parentEnv: { PATH: `${bin}:/usr/bin:/bin` } }).probe({ platform: "linux", env: { PATH: `${bin}:/usr/bin:/bin`, HOME: ROOT } } as never);
    assert.ok(r, "probe result is " + String(r));
    assert.equal(r.available, true, JSON.stringify(r));
    assert.deepEqual(launched, [join(bin, "claude")]);
  });

  test("C: the child's capabilities do not replace the host's; a difference is a warning log", async () => {
    const plan = await prepare(ECHO);
    const warns: string[] = [];
    const deps = testDeps();
    deps.logger = { ...deps.logger, warn: (m) => { warns.push(m); } };
    const h = createManagedInstance(plan, { deps }).start(REQ(), new AbortController().signal);
    await until(h.events[Symbol.asyncIterator](), (e) => e.kind === "notice" && e.code === "env");
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(h.capabilities.setModel, false);
    assert.equal(h.capabilities.setPermissionMode, false);
    assert.equal(warns.length, 1);
    await h.close();
  });

  test("D: env values with embedded auth and BUN_CONFIG token/auth are not passed", () => {
    const plan = { pluginId: "demo", version: "1.0.0", execution: { modes: ["worker"], startupTimeoutMs: 1000, settingsSchemaVersion: 1, settings: {} } } as unknown as LaunchPlan;
    const parent = {
      PATH: "/bin", NPM_CONFIG_REGISTRY: "https://user:pw@registry.example/", npm_config_registry: "https://tok@registry.example/", BUN_CONFIG_REGISTRY: "https://u:p@r.example/", BUN_CONFIG_TOKEN: "x", BUN_CONFIG_AUTH: "y",
      OK_REGISTRY: "https://registry.example/path", OK_MAIL: "mailto:a@b.example", HTTPS_PROXY: "http://proxy.example:8080", BUN_CONFIG_VERBOSE_FETCH: "curl",
    };
    const env = buildChildEnv(plan, parent, { REQ_URL: "git+ssh://deploy:k@h.example/r.git" }, {}, join(ROOT, "none.json"));
    for (const k of ["NPM_CONFIG_REGISTRY", "npm_config_registry", "BUN_CONFIG_REGISTRY", "BUN_CONFIG_TOKEN", "BUN_CONFIG_AUTH", "REQ_URL"]) assert.ok(!(k in env), k);
    for (const k of ["PATH", "OK_REGISTRY", "OK_MAIL", "HTTPS_PROXY", "BUN_CONFIG_VERBOSE_FETCH"]) assert.ok(k in env, k);
  });
});
