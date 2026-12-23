import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import { test } from "node:test";
import { createSessionTokens } from "../src/session-auth.js";
import { buildTempLaunchOf, tempArgsOf, checkTempOptions, tempSettingsOf } from "../src/temp/temp-launch.js";
import { checkTempArgs as legacyCheckTempArgs } from "./helpers/legacy-temp-oracle.js";
import { gateHookArgv, gateHookEntry, handleGate, judgeTool } from "../src/temp/tool-gate.js";
import { reapStaleTemps } from "../src/temp/temp-registry.js";
import { startHttpServer } from "../src/http.js";
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { latestClaudeSessionId } from "../src/conversation/history-import.js";
import { psInspect, psSignal } from "../src/temp/temp-ps.js";
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const d = (n: string, i: unknown = {}) => judgeTool(n, i).decision;

test("judgeTool: 道具の表", () => {
  assert.equal(d("Bash", { command: "ls" }), "allow");
  assert.equal(d("Bash", { command: "touch x" }), "deny");
  assert.equal(d("Bash", { command: 5 }), "deny");
  assert.equal(d("Bash", {}), "deny");
  for (const n of ["Edit", "Write", "NotebookEdit", "MultiEdit"]) assert.equal(d(n), "deny");
  for (const n of ["WebSearch", "Task", "Agent", "ToolSearch", "Skill", "TodoWrite", "TaskCreate", "TaskUpdate", "TaskList", "TaskGet", "ListMcpResourcesTool", "ReadMcpResourceTool"]) assert.equal(d(n), "allow");
  assert.equal(d("TaskStop"), "ask");
  for (const n of ["Read", "Grep", "Glob", "LS"]) assert.equal(d(n, { pattern: "x", file_path: "a.ts", path: "." }), "allow");
  assert.equal(d("WebFetch", { url: "https://example.com/" }), "allow");
  assert.equal(d("mcp__bantou__session_brief"), "deny");
  assert.equal(d("mcp__bantou__main_conversation"), "allow");
  assert.equal(d("mcp__bantou__remote_send"), "deny");
  assert.equal(d("mcp__bantou-coordinator__session_brief"), "allow");
  assert.equal(d("mcp__bantou-coordinator__session_create"), "deny");
  assert.equal(d("mcp__bantou-messenger__send"), "deny");
  assert.equal(d("mcp__wiki__search"), "ask");
  assert.equal(judgeTool("mcp__wiki__search", {}, { mcpReadOnly: (s, t) => s === "wiki" && t === "search" }).decision, "allow");
  assert.equal(judgeTool("mcp__wiki__put", {}, { mcpReadOnly: () => false }).decision, "ask");
  assert.equal(d("CronCreate"), "ask");
  assert.equal(d("???"), "ask");
  assert.equal(judgeTool(undefined, {}).decision, "deny");
  assert.equal(judgeTool("", {}).decision, "deny");
});

test("handleGate: 認証・body", () => {
  const tk = createSessionTokens();
  const sub = tk.issueSub("p#temp");
  const main = tk.issue("p");
  const deps = { authenticate: tk.authenticate };
  const body = JSON.stringify({ tool_name: "Bash", tool_input: { command: "touch x" } });
  const ok = handleGate(deps, { session: "p#temp", authorization: `Bearer ${sub}`, body });
  assert.deepEqual([ok.status, (ok.json as { decision: string }).decision], [200, "deny"]);
  assert.equal(handleGate(deps, { session: "p#temp", authorization: "Bearer bad", body }).status, 401);
  assert.equal(handleGate(deps, { session: "p#temp", authorization: undefined, body }).status, 401);
  assert.equal(handleGate(deps, { session: "p", authorization: `Bearer ${main}`, body }).status, 401, "main の token では通らない");
  assert.equal(handleGate(deps, { session: "p#temp", authorization: `Bearer ${sub}`, body: "{" }).status, 400);
  assert.equal(handleGate(deps, { session: "p#temp", authorization: `Bearer ${sub}`, body: "[]" }).status, 400);
  assert.equal(handleGate({ authenticate: () => { throw new Error("x"); } }, { session: "p#temp", authorization: "Bearer a", body }).status, 401);
});

test("起動: --settings に関門が付く・disableAllHooks=false・env・checkTempOptions", () => {
  const gate = { url: "http://127.0.0.1:1/temp-gate" };
  const st = tempSettingsOf({ disableAllHooks: true, permissions: { allow: ["Bash(*)"] }, hooks: { PreToolUse: [{ matcher: "x", hooks: [] }] } }, gate) as { disableAllHooks: boolean; permissions: { allow?: string[] }; hooks: { PreToolUse: { matcher: string }[] } };
  assert.equal(st.disableAllHooks, false);
  assert.equal(st.permissions.allow, undefined);
  assert.equal(st.hooks.PreToolUse[0].matcher, "*");
  assert.equal(st.hooks.PreToolUse.length, 2);
  const r = buildTempLaunchOf({ session: "p", main: { command: "claude", options: { kind: "claude", permissionMode: "default", settings: null, mcpConfig: null }, env: {}, cwd: "/w" }, subToken: "T-SECRET", gate });
  assert.deepEqual(checkTempOptions(r.options), []);
  assert.deepEqual(legacyCheckTempArgs(tempArgsOf(r.options)), []);
  assert.equal(r.env.BANTOU_TEMP_GATE_KEY, "p#temp");
  assert.ok(!tempArgsOf(r.options).join(" ").includes("T-SECRET"), "token は argv に出ない");
  const r2 = buildTempLaunchOf({ session: "p", main: { command: "claude", options: { kind: "claude", permissionMode: "default", settings: null, mcpConfig: null }, env: {}, cwd: "/w" }, subToken: "t" });
  assert.ok(checkTempOptions(r2.options).includes("gate-hook"), "関門が無い起動は検査で落ちる");
  assert.deepEqual(checkTempOptions(r2.options), legacyCheckTempArgs(tempArgsOf(r2.options)));
  const unsafe = { ...r.options, settings: { disableAllHooks: true } };
  assert.ok(checkTempOptions(unsafe).includes("gate-hook"));
  assert.deepEqual(checkTempOptions(unsafe), legacyCheckTempArgs(tempArgsOf(unsafe)));
});

// ---- 偽の center + 本物の hook（配る形: bun build --compile した binary を副 command で起こす）----
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BIN_DIR = mkdtempSync(join(ROOT, ".tmp-gatebin-"));
const BIN = join(BIN_DIR, "bantou-center");
const BUN = join(process.env.HOME ?? "", ".bun/bin/bun");
const built = spawnSync(existsSync(BUN) ? BUN : "bun", ["build", "--compile", join(ROOT, "src", "cli.ts"), "--outfile", BIN], { cwd: ROOT, encoding: "utf8" });
const HOOK_ARGV: string[] = built.status === 0 ? [BIN, "temp-gate-hook"] : [process.execPath, "--import", "tsx", join(ROOT, "src", "cli.ts"), "temp-gate-hook"];
test("配る形: compile した binary が作れる", () => {
  assert.equal(built.status, 0, built.stderr);
  assert.ok(gateHookEntry({ url: "u", command: [BIN, "temp-gate-hook"] }).hooks[0].command.includes("temp-gate-hook"));
  assert.ok(gateHookArgv().includes("temp-gate-hook"));
});
test.after(() => rmSync(BIN_DIR, { recursive: true, force: true }));
function runHook(env: Record<string, string>, input: string): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve) => {
    const [cmd, ...rest] = HOOK_ARGV;
    const p = spawn(cmd, rest, { env: { PATH: process.env.PATH ?? "", ...env } });
    let out = "";
    let err = "";
    p.stdout.on("data", (c) => (out += c));
    p.stderr.on("data", (c) => (err += c));
    p.on("close", (code) => resolve({ code, out, err }));
    p.stdin.end(input);
  });
}
const listen = (h: Parameters<typeof createServer>[1]): Promise<{ s: Server; url: string }> =>
  new Promise((res) => {
    const s = createServer(h);
    s.listen(0, "127.0.0.1", () => res({ s, url: `http://127.0.0.1:${(s.address() as { port: number }).port}/g` }));
  });
const hookIn = (name: string, input: unknown, cwd?: string) => JSON.stringify({ hook_event_name: "PreToolUse", tool_name: name, tool_input: input, ...(cwd ? { cwd } : {}) });

test("hook script: allow / deny(exit 2) / ask と、fail closed（500・壊れた JSON・形違い・時間切れ・居ない・env 無し・入力壊れ）", async () => {
  const tk = createSessionTokens();
  const tok = tk.issueSub("p#temp");
  const mk = (mode: string) =>
    listen((rq, rs) => {
      let b = "";
      rq.on("data", (c) => (b += c));
      rq.on("end", () => {
        if (mode === "real") {
          const r = handleGate({ authenticate: tk.authenticate }, { session: rq.headers["x-bantou-session"] as string, authorization: rq.headers.authorization, body: b });
          rs.writeHead(r.status).end(JSON.stringify(r.json));
        } else if (mode === "500") rs.writeHead(500).end("x");
        else if (mode === "badjson") rs.writeHead(200).end("{not json");
        else if (mode === "shape") rs.writeHead(200).end(JSON.stringify({ decision: "maybe" }));
        else if (mode === "empty") rs.writeHead(200).end("{}");
        else if (mode === "hang") return; // 返さない
      });
    });
  const real = await mk("real");
  const env = (url: string, token = tok) => ({ BANTOU_TEMP_GATE_URL: url, BANTOU_TEMP_GATE_KEY: "p#temp", BANTOU_SESSION_TOKEN: token });
  try {
    let r = await runHook(env(real.url), hookIn("Bash", { command: "ls" }));
    assert.equal(r.code, 0);
    assert.equal(JSON.parse(r.out).hookSpecificOutput.permissionDecision, "allow");
    r = await runHook(env(real.url), hookIn("Bash", { command: "touch x" }));
    assert.equal(r.code, 0, "center がはっきり deny と答えた時は JSON で返し exit 0");
    const dn = JSON.parse(r.out).hookSpecificOutput;
    assert.deepEqual([dn.hookEventName, dn.permissionDecision], ["PreToolUse", "deny"]);
    assert.ok(dn.permissionDecisionReason.length > 0);
    assert.equal(r.err, "", "長い前置きの付く stderr を出さない");
    r = await runHook(env(real.url), hookIn("CronCreate", {}));
    assert.equal(r.code, 0);
    assert.equal(JSON.parse(r.out).hookSpecificOutput.permissionDecision, "ask");
    r = await runHook(env(real.url, "wrong-token-123"), hookIn("Bash", { command: "ls" }));
    assert.equal(r.code, 2, "token 違いは止まる");
    assert.ok(!r.err.includes("wrong-token-123") && !r.out.includes("wrong-token-123"));
    for (const m of ["500", "badjson", "shape", "empty"]) {
      const f = await mk(m);
      try {
        r = await runHook(env(f.url), hookIn("Bash", { command: "ls" }));
        assert.equal(r.code, 2, m);
        assert.equal(r.out, "", m);
      } finally {
        f.s.close();
      }
    }
    r = await runHook(env("http://127.0.0.1:1/g"), hookIn("Bash", { command: "ls" }));
    assert.equal(r.code, 2, "center が居ない");
    r = await runHook({}, hookIn("Bash", { command: "ls" }));
    assert.equal(r.code, 2, "env 無し");
    r = await runHook(env(real.url), "{broken");
    assert.equal(r.code, 2, "入力壊れ");
    r = await runHook(env(real.url), "");
    assert.equal(r.code, 2, "入力空");
  } finally {
    real.s.close();
  }
});

test("hook script: 時間切れ（返さない center）で止まる", { timeout: 30000 }, async () => {
  const f = await listen(() => undefined);
  try {
    const t0 = Date.now();
    const r = await runHook({ BANTOU_TEMP_GATE_URL: f.url, BANTOU_TEMP_GATE_KEY: "p#temp", BANTOU_SESSION_TOKEN: "t" }, hookIn("Bash", { command: "ls" }));
    assert.equal(r.code, 2);
    assert.ok(Date.now() - t0 < 20000);
  } finally {
    f.s.closeAllConnections();
    f.s.close();
  }
});

test("gateHookEntry: 引用符で path を守る", () => {
  const e = gateHookEntry({ url: "u", command: ["/a b/center", "x'y", "temp-gate-hook"] });
  assert.equal(e.hooks[0].command, `'/a b/center' 'x'\\''y' 'temp-gate-hook'`);
});

test("latestClaudeSessionId: 一時チャットの id を除く", () => {
  const dir = mkdtempSync(join(process.cwd(), ".tmp-gate-"));
  try {
    const pd = join(dir, "projects", "-w");
    mkdirSync(pd, { recursive: true });
    writeFileSync(join(pd, "main-1.jsonl"), "");
    writeFileSync(join(pd, "sub-1.jsonl"), "");
    utimesSync(join(pd, "main-1.jsonl"), new Date(1000), new Date(1000));
    utimesSync(join(pd, "sub-1.jsonl"), new Date(5000), new Date(5000));
    assert.equal(latestClaudeSessionId(dir, "/w"), "sub-1");
    assert.equal(latestClaudeSessionId(dir, "/w", ["sub-1"]), "main-1");
    buildTempLaunchOf({ session: "p", main: { command: "claude", options: { kind: "claude", permissionMode: "default", settings: null, mcpConfig: null }, env: {}, cwd: "/w" }, subToken: "t", claudeSessionId: "sub-1" });
    assert.equal(latestClaudeSessionId(dir, "/w"), "main-1", "launch した id は自動で除かれる");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("psInspect / psSignal: 本物の process を ps で見て止める", async () => {
  const p = spawn(process.execPath, ["-e", "setTimeout(()=>{},60000)", "--", "--session-id", "abc-123"], { stdio: "ignore", detached: true });
  try {
    const i = psInspect(p.pid as number);
    assert.ok(i, "見える");
    assert.ok(i.args.includes("--session-id") && i.args.includes("abc-123"));
    assert.ok(i.startTime);
    assert.equal(psInspect(999999999), undefined);
    assert.equal(psInspect(1), undefined);
  } finally {
    psSignal(p.pid as number, "SIGKILL");
  }
});

test("判定の表: 旧 tool-policy の取りこぼしが無い", () => {
  assert.equal(d("Bash", { command: "ls" }), "allow");
  assert.equal(d("Bash", { command: "rm -rf /" }), "deny");
  assert.notEqual(d("Bash", {}), "allow");
  for (const t of ["Edit", "Write", "NotebookEdit", "MultiEdit"]) assert.equal(d(t), "deny");
  for (const t of ["WebSearch", "Task"]) assert.equal(d(t), "allow");
  for (const t of ["Read", "Grep", "Glob", "LS"]) assert.equal(d(t, { pattern: "x", path: "." }), "allow");
  assert.equal(d("WebFetch", { url: "https://example.com/" }), "allow");
  assert.equal(d("mcp__bantou__send_to_main"), "allow");
  assert.equal(d("mcp__bantou__remote_start"), "deny");
  assert.equal(d("mcp__other__x"), "ask");
  assert.equal(judgeTool("mcp__other__x", {}, { mcpReadOnly: () => true }).decision, "allow");
  assert.equal(d("Unknown"), "ask");
});

test("POST /temp-gate: sub の token は通り、main の token・無し・別の鍵は 401", async () => {
  const tk = createSessionTokens();
  const sub = tk.issueSub("p#temp");
  const mainTok = tk.issue("p");
  const h = await startHttpServer({ port: 0, bind: "127.0.0.1", token: "x".repeat(40), log: () => {}, createServer: () => { throw new Error("no"); }, tempGate: (r) => handleGate({ authenticate: (n, t) => tk.authenticate(n, t) }, r) } as never);
  try {
    const post = (tok: string | undefined, key: string) =>
      fetch(`http://127.0.0.1:${h.port}/temp-gate`, { method: "POST", headers: { "content-type": "application/json", "x-bantou-session": key, ...(tok ? { authorization: `Bearer ${tok}` } : {}) }, body: JSON.stringify({ tool_name: "Read", tool_input: {} }) });
    const ok = await post(sub, "p#temp");
    assert.equal(ok.status, 200);
    assert.equal(((await ok.json()) as { decision: string }).decision, "allow");
    assert.equal((await post(mainTok, "p")).status, 401);
    assert.equal((await post(mainTok, "p#temp")).status, 401);
    assert.equal((await post(undefined, "p#temp")).status, 401);
    assert.equal((await post(sub, "q#temp")).status, 401);
  } finally {
    await h.close();
  }
});

test("reapStaleTemps: 起動時刻が合わない・記録に無い process は止めない", async () => {
  const p = spawn(process.execPath, ["-e", "setTimeout(()=>{},60000)", "--", "--session-id", "sid-1"], { stdio: "ignore", detached: true });
  const sent: number[] = [];
  const mk = (startTime: string | undefined) => ({
    trace: { load: () => [{ key: "p#temp", session: "p", claudeSessionId: "sid-1", pid: p.pid as number, ...(startTime ? { startTime } : {}) }], save() {} },
    inspect: psInspect,
    signal: (pid: number) => void sent.push(pid),
    cleanup() {},
    clock: { now: () => 0, setTimer: () => () => {} },
  });
  try {
    const st = psInspect(p.pid as number)?.startTime;
    assert.ok(st);
    assert.equal((await reapStaleTemps(mk("Mon Jan  1 00:00:00 1990"))).killed, 0, "起動時刻が違う");
    assert.equal((await reapStaleTemps(mk(undefined))).killed, 0, "起動時刻の記録が無い");
    assert.deepEqual(sent, []);
    assert.equal((await reapStaleTemps(mk(st))).killed, 1, "合えば止める");
    assert.deepEqual(sent, [p.pid]);
  } finally {
    psSignal(p.pid as number, "SIGKILL");
  }
});

test("Bash の判定に state dir と cwd が渡る（http の道・hook の道・judgeTool）", async () => {
  const SD = "/var/lib/bantou-state-x";
  const cmds = [`cat ${SD}/token`, `grep -r x ${SD}`, "cat ../bantou-state-x/token", "cat ../../bantou-state-x/a/b", "head -n1 /proc/self/environ", "git show HEAD:.env", "git log -- .env"];
  for (const c of cmds) assert.notEqual(judgeTool("Bash", { command: c }, { stateDir: SD, cwd: "/var/lib/bantou-state-x/sub" }).decision, "allow", c);
  assert.equal(judgeTool("Bash", { command: "cat ../token" }, { stateDir: SD, cwd: SD + "/sub" }).decision, "deny");
  assert.equal(judgeTool("Bash", { command: "cat ../token" }, { stateDir: SD, cwd: "/work" }).decision !== "deny", true);
  const tk = createSessionTokens();
  const tok = tk.issueSub("p#temp");
  const h = await startHttpServer({ port: 0, bind: "127.0.0.1", token: "x".repeat(40), log: () => {}, createServer: () => { throw new Error("no"); }, tempGate: (r) => handleGate({ authenticate: (n, t) => tk.authenticate(n, t), stateDir: SD }, r) } as never);
  const l = await listen((rq, rs) => {
    let b = "";
    rq.on("data", (c) => (b += c));
    rq.on("end", () => {
      const r = handleGate({ authenticate: tk.authenticate, stateDir: SD }, { session: rq.headers["x-bantou-session"] as string, authorization: rq.headers.authorization, body: b });
      rs.writeHead(r.status).end(JSON.stringify(r.json));
    });
  });
  try {
    const post = async (command: string, cwd?: string) => {
      const r = await fetch(`http://127.0.0.1:${h.port}/temp-gate`, { method: "POST", headers: { "content-type": "application/json", "x-bantou-session": "p#temp", authorization: `Bearer ${tok}` }, body: JSON.stringify({ tool_name: "Bash", tool_input: { command }, ...(cwd ? { cwd } : {}) }) });
      return ((await r.json()) as { decision: string }).decision;
    };
    assert.equal(await post(`cat ${SD}/token`), "deny");
    assert.notEqual(await post(`grep -r x ${SD}`), "allow");
    assert.equal(await post("cat ../token", SD + "/sub"), "deny", "相対 path で state dir を指す");
    assert.equal(await post("cat ./token", SD), "deny");
    assert.equal(await post("ls /var/log"), "allow");
    const env = { BANTOU_TEMP_GATE_URL: l.url, BANTOU_TEMP_GATE_KEY: "p#temp", BANTOU_SESSION_TOKEN: tok };
    let r = await runHook(env, hookIn("Bash", { command: `cat ${SD}/token` }));
    assert.equal(JSON.parse(r.out).hookSpecificOutput.permissionDecision, "deny");
    r = await runHook(env, hookIn("Bash", { command: "cat ../token" }, SD + "/sub"));
    assert.equal(JSON.parse(r.out).hookSpecificOutput.permissionDecision, "deny", "hook の cwd が渡る");
    r = await runHook(env, hookIn("Bash", { command: `grep -r x ${SD}` }));
    assert.notEqual(JSON.parse(r.out || "{}").hookSpecificOutput?.permissionDecision, "allow");
    r = await runHook(env, hookIn("Bash", { command: "ls" }, "/work"));
    assert.equal(r.code, 0);
  } finally {
    l.s.close();
    await h.close();
  }
});
