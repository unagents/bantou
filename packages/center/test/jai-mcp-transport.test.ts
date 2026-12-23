/**
 * JAI の MCP の渡し方（src/agents/jai/supervisor.ts の jaiMcpServers と plan の notice）の差分 test。
 * stdio と Streamable HTTP の振り分け・`${VAR}` の展開・不正な物の除外・秘密の非露出と、cap の組込み bantou（HTTP）が起動の組み立てから偽の子の start まで届く経路を見る。
 * 起こすのは偽の子（agent-bridge の fixtures/fake-jai-session.mjs）だけ。一時の dir は test の dir の中に作り、最後に消す。
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createBufferBudget } from "../src/conversation/buffer-budget.js";
import { createConversationHub } from "../src/conversation/conversation-hub.js";
import { createProcessGuard, lockFileIn } from "../src/conversation/process-guard.js";
import { createJaiConversationSupervisor, jaiMcpServers, type JaiConversationSupervisorOptions } from "../src/agents/jai/supervisor.js";
import { buildJaiLaunch } from "../src/agents/jai/launch.js";
import type { LaunchInput } from "../src/agents/types.js";

const ROOT = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-jai-mcp-transport-"));
const FAKE = fileURLToPath(new URL("../../agent-bridge/test/plugins/jai/fixtures/fake-jai-session.mjs", import.meta.url));
const sups: { stop(): Promise<void> }[] = [];
after(async () => {
  for (const s of sups) await s.stop();
  rmSync(ROOT, { recursive: true, force: true });
});

const until = async (f: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 10));
  }
};

const childEnv = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => ({ ...process.env, FAKE_MODE: "normal", ...extra });

let n = 0;
function setup(extra: Partial<JaiConversationSupervisorOptions> = {}) {
  const base = join(ROOT, `g${++n}`);
  const guard = createProcessGuard({ lockPath: (s) => lockFileIn(join(base, s)) });
  const budget = createBufferBudget({ epoch: "ep1" });
  const hub = createConversationHub({ budget });
  const s = createJaiConversationSupervisor({
    session: "sess",
    guard,
    hub,
    budget,
    command: process.execPath,
    args: [FAKE],
    cwd: process.cwd(),
    env: childEnv(),
    start: { agent: "ag-1" },
    ...extra,
  });
  sups.push(s);
  const events = () => hub.page("sess", { latest: true }, 200).events;
  const texts = () => events().flatMap((e) => (e.kind === "assistant_block" && e.block === "text" ? [e.text] : []));
  const notices = () => events().flatMap((e) => (e.kind === "notice" ? [e] : []));
  const params = () => texts().filter((x) => x.startsWith("{")).map((x) => JSON.parse(x) as Record<string, unknown>);
  return { s, notices, params };
}

const input = (extra: Partial<LaunchInput> = {}): LaunchInput => ({
  session: "sess",
  cwd: ROOT,
  mode: { kind: "new" },
  mcp: {},
  secretEnv: {},
  home: { id: "default", env: {}, dir: ROOT },
  cols: 80,
  rows: 24,
  host: { hookUrl: () => null, log: () => {} },
  ...extra,
});

test("jaiMcpServers: stdio は command・args・env を保ち、http は url の query と header を保つ。type の別名と type 無しも http。command と url が両方在れば stdio", () => {
  const r = jaiMcpServers(
    {
      s1: { command: "x", args: ["--k=${A}"], env: { K: "${A}" } },
      s2: { type: "stdio", command: "y" },
      s3: { type: "  ", command: "z", args: ["a"] },
      both: { command: "c", url: "http://u/mcp" },
      h0: { url: "  http://127.0.0.1:1/mcp?session=abc&x=1  ", headers: { Authorization: "Bearer ${TOK}", "X-Bantou-Session": "sess", "x-Custom": "v-${Z:-zz}" } },
      h1: { type: "http", url: "http://h/1" },
      h2: { type: "streamable-http", url: "https://h/2", headers: { A: "b" } },
      h3: { type: "streamableHttp", url: "http://h/3" },
      h4: { type: "   ", url: "http://h/4" },
    },
    { A: "1", TOK: "tok" },
  );
  assert.deepEqual(r, {
    servers: {
      s1: { command: "x", args: ["--k=1"], env: { K: "1" } },
      s2: { command: "y" },
      s3: { command: "z", args: ["a"] },
      both: { command: "c" },
      h0: { type: "http", url: "http://127.0.0.1:1/mcp?session=abc&x=1", headers: { Authorization: "Bearer tok", "X-Bantou-Session": "sess", "x-Custom": "v-zz" } },
      h1: { type: "http", url: "http://h/1" },
      h2: { type: "http", url: "https://h/2", headers: { A: "b" } },
      h3: { type: "http", url: "http://h/3" },
      h4: { type: "http", url: "http://h/4" },
    },
    dropped: [],
    unresolved: [],
  });
});

test("jaiMcpServers: sse・未知の type・文字列でない type・command も url も無い・形が不正な物は dropped（名前だけ）", () => {
  const defs: Record<string, unknown> = {
    sse: { type: "sse", url: "http://x/sse" },
    ws: { type: "ws", url: "http://x" },
    numType: { type: 1, command: "x" },
    none: {},
    blank: { command: "  " },
    stdioBlank: { type: "stdio", command: "" },
    stdioNoCmd: { type: "stdio", url: "http://x" },
    urlBlank: { url: "  " },
    hdrNum: { url: "http://x", headers: { Authorization: 123 } },
    hdrArr: { url: "http://x", headers: ["a"] },
    hdrStr: { url: "http://x", headers: "a" },
    file: { url: "file:///etc/passwd" },
    ftp: { url: "ftp://x" },
    str: "bad",
    arr: [],
    nul: null,
  };
  const r = jaiMcpServers(defs, {});
  assert.deepEqual(r, { servers: {}, dropped: Object.keys(defs), unresolved: [] });
});

test("jaiMcpServers: 参照先が無い server は unresolved。http は空文字も「無い」扱い（default が在ればそれ）、stdio は空文字が在る扱い", () => {
  const r = jaiMcpServers(
    {
      sMiss: { command: "x", args: ["${NONE}"] },
      sEmpty: { command: "x", env: { K: "${E}", L: "a${E}b" } },
      hMissUrl: { url: "http://h/${NONE}" },
      hMissHdr: { url: "http://h", headers: { Authorization: "Bearer ${NONE}" } },
      hEmptyNoDef: { url: "http://h", headers: { Authorization: "Bearer ${E}" } },
      hUndef: { url: "http://h", headers: { X: "${P}" } },
      hDef: { url: "http://h/${E:-mcp}", headers: { A: "${E:-dflt}", B: "${NONE:-nb}", C: "${A}" } },
    },
    { A: "1", E: "", P: undefined },
  );
  assert.deepEqual(r, {
    servers: {
      sEmpty: { command: "x", env: { K: "", L: "ab" } },
      hDef: { type: "http", url: "http://h/mcp", headers: { A: "dflt", B: "nb", C: "1" } },
    },
    dropped: [],
    unresolved: ["sMiss", "hMissUrl", "hMissHdr", "hEmptyNoDef", "hUndef"],
  });
});

const SECRET = "s3cr3t-token-value";
const LITERALS = ["literal-secret-111", "literal-secret-222", "literal-secret-333", "literal-secret-444", "literal-secret-555"];
const secretMcp = (): Record<string, unknown> => ({
  okStdio: { command: "x", env: { K: "${TOK}" } },
  okHttp: { url: "http://h/mcp", headers: { Authorization: "Bearer ${TOK}" } },
  missHttp: { url: "http://h/${NONE}", headers: { Authorization: `Bearer ${LITERALS[0]}` } },
  missStdio: { command: "z", env: { K: "${NONE}", L: LITERALS[1]! } },
  badUrl: { url: "file:///x", headers: { Authorization: `Bearer ${LITERALS[2]}` } },
  badHdr: { url: "http://x", headers: { Authorization: `Bearer ${LITERALS[3]}`, n: 1 } },
  legacy: { type: "sse", url: `http://x/sse?token=${LITERALS[4]}` },
});

test("秘密の非露出（関数）: 展開した値は servers にだけ在り、dropped・unresolved には名前だけが入る", () => {
  const { servers, dropped, unresolved } = jaiMcpServers(secretMcp(), { TOK: SECRET });
  assert.deepEqual(servers, {
    okStdio: { command: "x", env: { K: SECRET } },
    okHttp: { type: "http", url: "http://h/mcp", headers: { Authorization: `Bearer ${SECRET}` } },
  });
  assert.deepEqual(unresolved, ["missHttp", "missStdio"]);
  assert.deepEqual(dropped, ["badUrl", "badHdr", "legacy"]);
  const shown = JSON.stringify({ dropped, unresolved });
  for (const v of [SECRET, ...LITERALS]) assert.ok(!shown.includes(v), v);
});

test("秘密の非露出（supervisor）: 全 notice の文に秘密も直書きの値も出ず、子へ渡す start にだけ展開した値が在る", async () => {
  const t = setup({ start: { agent: "ag-1", mcp: secretMcp() }, env: childEnv({ TOK: SECRET }) });
  assert.deepEqual(await t.s.start(), { ok: true });
  const all = t.notices().map((e) => e.text);
  assert.ok(all.length >= 2);
  for (const v of [SECRET, ...LITERALS]) assert.ok(!all.join("\n").includes(v), v);
  t.s.send("params");
  await until(() => t.params().length === 1);
  assert.deepEqual(t.params()[0]!.mcpServers, {
    okStdio: { command: "x", env: { K: SECRET } },
    okHttp: { type: "http", url: "http://h/mcp", headers: { Authorization: `Bearer ${SECRET}` } },
  });
});

test("経路: cap の組込み bantou（HTTP）・追加の stdio・追加の HTTP が起動の組み立てから子の start へ届く。messenger は付かず、display に値が出ない", async () => {
  // bantou の形は remote-control.ts の組込みを写す（type http・url は daemon.ts の sessionMcpUrl = http://host:port/mcp/session で query 無し・Authorization は env の参照・X-Bantou-Session は session 名）
  const BANTOU_URL = "http://127.0.0.1:43210/mcp/session";
  const TOKEN = "tok-bantou-s3cr3t-value";
  const KEY = "extra-key-s3cr3t-value";
  const mcp = {
    bantou: { type: "http", url: BANTOU_URL, headers: { Authorization: "Bearer ${BANTOU_SESSION_TOKEN}", "X-Bantou-Session": "sess" } },
    "extra-stdio": { command: "node", args: ["srv.js", "--k=${EXTRA_KEY}"], env: { API_KEY: "${EXTRA_KEY}" } },
    "extra-http": { type: "http", url: "https://mcp.example/${PATH_PART:-mcp}", headers: { "X-Api-Key": "${EXTRA_KEY}" } },
    "bantou-messenger": { type: "http", url: "http://127.0.0.1:1/m" },
  } as unknown as LaunchInput["mcp"];
  const plan = buildJaiLaunch(input({ mcp, configEnv: {}, secretEnv: { BANTOU_SESSION_TOKEN: TOKEN, EXTRA_KEY: KEY } }), { path: "/x/jai-tui" }, {});
  // start の中身は argv でなく型付きの option に載る（Issue #126）
  assert.deepEqual(plan.args, []);
  assert.equal(plan.options?.kind, "jai");
  const start = plan.options?.kind === "jai" ? plan.options.start : {};
  assert.deepEqual(Object.keys(start.mcp ?? {}), ["bantou", "extra-stdio", "extra-http"]);
  const shown = plan.display.join(" ");
  for (const v of [TOKEN, KEY, BANTOU_URL, "127.0.0.1:43210", "Bearer", "X-Bantou-Session", "X-Api-Key"]) assert.ok(!shown.includes(v), v);

  const t = setup({ start, env: childEnv(plan.env as Record<string, string>) });
  assert.deepEqual(await t.s.start(), { ok: true });
  t.s.send("params");
  await until(() => t.params().length === 1);
  const p = t.params()[0]!;
  assert.deepEqual(p.mcp, ["bantou", "extra-stdio", "extra-http"]);
  assert.deepEqual(p.mcpServers, {
    bantou: { type: "http", url: BANTOU_URL, headers: { Authorization: `Bearer ${TOKEN}`, "X-Bantou-Session": "sess" } },
    "extra-stdio": { command: "node", args: ["srv.js", `--k=${KEY}`], env: { API_KEY: KEY } },
    "extra-http": { type: "http", url: "https://mcp.example/mcp", headers: { "X-Api-Key": KEY } },
  });
  assert.deepEqual(t.notices(), []);
});

test("notice: 未解決と不正が混ざる start では jai_mcp_env_missing と jai_mcp_unsupported の両方が warn で出て、文に名前が載る", async () => {
  const t = setup({
    start: {
      agent: "ag-1",
      mcp: {
        ok: { command: "x" },
        miss: { command: "y", env: { K: "${NONE_JAI_MCP}" } },
        missHttp: { url: "http://${NONE_JAI_MCP}/m" },
        legacy: { type: "sse", url: "http://x" },
        badHdr: { url: "http://x", headers: { A: 1 } },
      },
    },
  });
  assert.deepEqual(await t.s.start(), { ok: true });
  const ns = t.notices();
  const miss = ns.find((e) => e.code === "jai_mcp_env_missing");
  const bad = ns.find((e) => e.code === "jai_mcp_unsupported");
  assert.ok(miss && bad);
  assert.equal(miss.level, "warn");
  assert.equal(bad.level, "warn");
  assert.ok(miss.text.endsWith(": miss, missHttp"), miss.text);
  assert.ok(bad.text.endsWith(": legacy, badHdr"), bad.text);
});
