/** jaiStdioMcp（MCP の定義 → SDK の mcpServers）の単体と、RunRequest から子の options までの経路（偽の実行子）。 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createRegistry, type AgentDeps, type AgentHandle, type RunRequest, type McpServerDef } from "@agent-hand/bantou-agent-bridge/runtime";
import type { RuntimeEvent } from "@agent-hand/bantou-agent-bridge/runtime/events";
import { testDeps } from "@agent-hand/bantou-agent-bridge/runtime/testing";
import { createJaiPlugin } from "../../../src/plugins/jai/plugin.ts";
import { jaiStdioMcp } from "../../../src/plugins/jai/common.ts";

const bad = (d: unknown) => d as unknown as McpServerDef;

test("A1: Server が worker に組む定義の形がそのまま通る", () => {
  const openspecUrl = "https://openspec.invalid/mcp?schemaSource=http%3A%2F%2F127.0.0.1%3A43123%2Fschema%3Fa%3D1%26b%3D2";
  const r = jaiStdioMcp([
    { name: "bantou", type: "http", url: "http://127.0.0.1:43123/mcp", headers: { "x-bantou-worker-id": "w-123" } },
    { name: "extra", type: "stdio", command: "node", args: ["srv.js"], env: { K: "v" } },
    { name: "openspec", type: "http", url: openspecUrl },
  ]);
  assert.deepEqual(r, {
    servers: {
      bantou: { type: "http", url: "http://127.0.0.1:43123/mcp", headers: { "x-bantou-worker-id": "w-123" } },
      extra: { command: "node", args: ["srv.js"], env: { K: "v" } },
      openspec: { type: "http", url: openspecUrl },
    },
    dropped: [],
    unresolved: [],
  });
  assert.equal("headers" in r.servers.openspec!, false);
  assert.equal("type" in r.servers.extra!, false);
});

test("A2: stdio の既存挙動（args / env 無しは command だけ、${VAR} と default の展開）", () => {
  assert.deepEqual(jaiStdioMcp([{ name: "a", type: "stdio", command: "node" }]), { servers: { a: { command: "node" } }, dropped: [], unresolved: [] });
  const r = jaiStdioMcp(
    [{ name: "a", type: "stdio", command: "node", args: ["--x=${A}", "--y=${B:-dy}"], env: { K: "${A}", L: "${C:-dc}" } }],
    { A: "va" },
  );
  assert.deepEqual(r, { servers: { a: { command: "node", args: ["--x=va", "--y=dy"], env: { K: "va", L: "dc" } } }, dropped: [], unresolved: [] });
});

test("A3: http の url・headers の環境変数展開と url の trim", () => {
  const r = jaiStdioMcp(
    [{ name: "h", type: "http", url: "${BASE}/mcp?k=${Q:-dflt}", headers: { Authorization: "Bearer ${TOKEN}" } }],
    { BASE: "https://api.example.com", TOKEN: "tk" },
  );
  assert.deepEqual(r, { servers: { h: { type: "http", url: "https://api.example.com/mcp?k=dflt", headers: { Authorization: "Bearer tk" } } }, dropped: [], unresolved: [] });
  const t = jaiStdioMcp([{ name: "t", type: "http", url: "  https://x.invalid/mcp?a=1&b=2 \n" }]);
  assert.deepEqual(t, { servers: { t: { type: "http", url: "https://x.invalid/mcp?a=1&b=2" } }, dropped: [], unresolved: [] });
});

test("A4: default の無い未定義変数は unresolved（servers に入らない）", () => {
  const r = jaiStdioMcp([
    { name: "hu", type: "http", url: "https://${NOPE}/mcp" },
    { name: "hh", type: "http", url: "https://x.invalid/mcp", headers: { A: "${NOPE}" } },
    { name: "sa", type: "stdio", command: "node", args: ["${NOPE}"] },
    { name: "se", type: "stdio", command: "node", env: { K: "${NOPE}" } },
    { name: "ok", type: "stdio", command: "node" },
  ]);
  assert.deepEqual(r, { servers: { ok: { command: "node" } }, dropped: [], unresolved: ["hu", "hh", "sa", "se"] });
});

test("A5: 不正・未対応は dropped、正しい定義は残る", () => {
  const r = jaiStdioMcp([
    { name: "sse", type: "sse", url: "http://x.invalid/sse" },
    { name: "nocmd", type: "stdio", command: "" },
    { name: "file", type: "http", url: "file:///etc/passwd" },
    { name: "empty", type: "http", url: "" },
    bad({ name: "nonstr", type: "http", url: 123 }),
    bad({ name: "nourl", type: "http" }),
    bad({ name: "badhdr", type: "http", url: "https://x.invalid/mcp", headers: { A: 1 } }),
    { name: "good", type: "http", url: "https://x.invalid/mcp" },
    { name: "goodstdio", type: "stdio", command: "node" },
  ]);
  assert.deepEqual(r, {
    servers: { good: { type: "http", url: "https://x.invalid/mcp" }, goodstdio: { command: "node" } },
    dropped: ["sse", "nocmd", "file", "empty", "nonstr", "nourl", "badhdr"],
    unresolved: [],
  });
});

test("A6: undefined と空配列", () => {
  assert.deepEqual(jaiStdioMcp(undefined), { servers: {}, dropped: [], unresolved: [] });
  assert.deepEqual(jaiStdioMcp([]), { servers: {}, dropped: [], unresolved: [] });
});

test("A8: http の空文字の環境変数は無い扱い（default が在れば default、無ければ unresolved）。stdio は空文字へ展開のまま", () => {
  const r = jaiStdioMcp([
    { name: "empty", type: "http", url: "http://h/mcp", headers: { Authorization: "Bearer ${E}" } },
    { name: "undef", type: "http", url: "http://h/mcp", headers: { Authorization: "Bearer ${U}" } },
    { name: "emptyUrl", type: "http", url: "http://h/${E}" },
    { name: "def", type: "http", url: "http://h/mcp?x=${E:-d1}", headers: { A: "${U:-d2}", B: "${E:-}" } },
    { name: "ok", type: "http", url: "http://h/${V}", headers: { Authorization: "Bearer ${V}" } },
    { name: "st", type: "stdio", command: "x", args: ["--k=${E}"], env: { K: "${E}", L: "${E:-d}" } },
  ], { E: "", V: "v" });
  assert.deepEqual(r, {
    servers: {
      def: { type: "http", url: "http://h/mcp?x=d1", headers: { A: "d2", B: "" } },
      ok: { type: "http", url: "http://h/v", headers: { Authorization: "Bearer v" } },
      st: { command: "x", args: ["--k="], env: { K: "", L: "" } },
    },
    dropped: [],
    unresolved: ["empty", "undef", "emptyUrl"],
  });
});

test("A7: dropped / unresolved は名前だけ（値を含まない）", () => {
  const r = jaiStdioMcp([
    { name: "s1", type: "sse", url: "http://secret-sse.invalid/x", headers: { A: "hv-secret" } },
    { name: "s2", type: "http", url: "file:///secret-file", headers: { A: "hv-secret2" } },
    { name: "s3", type: "http", url: "https://secret-host.invalid/${NOPE}", headers: { A: "hv-secret3" } },
    { name: "s4", type: "stdio", command: "node", args: ["secret-arg", "${NOPE}"], env: { K: "env-secret" } },
  ]);
  assert.deepEqual(r.dropped, ["s1", "s2"]);
  assert.deepEqual(r.unresolved, ["s3", "s4"]);
  assert.ok(!/secret/.test(JSON.stringify([r.dropped, r.unresolved])));
});

// ---- B: RunRequest → 子に渡った options（偽の実行子） ----
const fixture = fileURLToPath(new URL("./fixtures/fake-jai-session.mjs", import.meta.url));
const catalog = { schemaVersion: 1 as const, recommendedModelId: "m", models: [{ id: "m", label: "M", value: "m" }] };
const handles: AgentHandle[] = [];
function start(over: Partial<RunRequest> = {}, mode = "normal", deps: Partial<AgentDeps> = {}, run: { turnStartTimeoutMs?: number } = {}) {
  const plugin = createJaiPlugin({
    sdk: { env: {}, execPath: "/x", exists: () => false, readText: () => null, packageDir: () => null },
    launch: { command: process.execPath, args: [fixture], env: { ...process.env, FAKE_MODE: mode, JAI_FAKE_SECRET: "sk-secret-value" } },
    catalog, run: { readyTimeoutMs: 5000, ...run },
  });
  const inst = createRegistry([plugin]).create("jai", { ...testDeps(), ...deps });
  const h = inst.start({ mode: "interactive", cwd: process.cwd(), profileRef: "p", modelValue: "m", env: {}, permissionPolicy: { mode: "default" }, input: { text: "" }, closeGraceMs: 500, ...over }, new AbortController().signal);
  handles.push(h);
  const seen: RuntimeEvent[] = [];
  const waiters: (() => void)[] = [];
  let done = false;
  void (async () => { for await (const e of h.events) { seen.push(e); waiters.splice(0).forEach((w) => w()); } done = true; waiters.splice(0).forEach((w) => w()); })();
  const until = async (f: (e: RuntimeEvent) => boolean, from = 0): Promise<RuntimeEvent> => {
    const deadline = Date.now() + 8000;
    for (;;) {
      const e = seen.slice(from).find(f);
      if (e) return e;
      if (done || Date.now() > deadline) throw new Error(`not found; saw ${seen.map((x) => x.kind + (x.kind === "status" ? ":" + x.state : "")).join(",")}`);
      await new Promise<void>((r) => { waiters.push(r); setTimeout(r, 200); });
    }
  };
  return { h, seen, until };
}
const text = (seen: RuntimeEvent[]) => seen.filter((e) => e.kind === "assistant_block" && e.block === "text").map((e) => (e as { text: string }).text);

test("B: RunRequest の mcpServers が仕様どおり子の options に渡り、落ちた物は名前だけの notice になる", async () => {
  const t = start({
    mcpServers: [
      { name: "bantou", type: "http", url: "http://127.0.0.1:43123/mcp", headers: { "x-bantou-worker-id": "${WID}" } },
      { name: "extra", type: "stdio", command: "node", args: ["srv.js"], env: { K: "v" } },
      { name: "openspec", type: "http", url: "https://openspec.invalid/mcp?schemaSource=http%3A%2F%2F127.0.0.1%3A43123%2Fschema%3Fa%3D1%26b%3D2" },
      { name: "legacy", type: "sse", url: "http://secret-sse.invalid/sse-path" },
      { name: "gone", type: "http", url: "https://secret-host.invalid/${NO_SUCH_VAR_Z}/mcp", headers: { "x-secret-h": "hdr-secret-value" } },
    ],
    env: { WID: "w-9" },
  });
  await t.until((e) => e.kind === "status" && e.state === "idle");
  await t.h.send({ text: "params" });
  const b = JSON.parse(text(t.seen).length ? text(t.seen)[0]! : ((await t.until((e) => e.kind === "assistant_block")) as { text: string }).text);
  assert.deepEqual(b.mcp, ["bantou", "extra", "openspec"]);
  assert.deepEqual(b.mcpServers, {
    bantou: { type: "http", url: "http://127.0.0.1:43123/mcp", headers: { "x-bantou-worker-id": "w-9" } },
    extra: { command: "node", args: ["srv.js"], env: { K: "v" } },
    openspec: { type: "http", url: "https://openspec.invalid/mcp?schemaSource=http%3A%2F%2F127.0.0.1%3A43123%2Fschema%3Fa%3D1%26b%3D2" },
  });
  const notices = t.seen.filter((e) => e.kind === "notice" && e.code.startsWith("jai_mcp")) as { code: string; text: string }[];
  assert.deepEqual(notices.map((n) => n.code).sort(), ["jai_mcp_env_missing", "jai_mcp_unsupported"]);
  assert.ok(notices.find((n) => n.code === "jai_mcp_env_missing")!.text.includes("gone"));
  assert.ok(notices.find((n) => n.code === "jai_mcp_unsupported")!.text.includes("legacy"));
  for (const n of notices) {
    for (const leak of ["secret", "w-9", "127.0.0.1", "openspec.invalid", "NO_SUCH_VAR_Z", "sse-path"]) assert.ok(!n.text.includes(leak), `${n.code} leaks ${leak}: ${n.text}`);
  }
  await t.h.close();
});
