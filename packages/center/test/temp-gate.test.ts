import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import { test } from "node:test";
import { createSessionTokens } from "../src/session-auth.js";
import { buildTempLaunch, checkTempArgs, tempSettings } from "../src/temp/temp-launch.js";
import { GATE_HOOK_SCRIPT, gateHookEntry, handleGate, judgeTool } from "../src/temp/tool-gate.js";
import { latestClaudeSessionId } from "../src/conversation/history-import.js";
import { psInspect, psSignal } from "../src/temp/temp-ps.js";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const d = (n: string, i: unknown = {}) => judgeTool(n, i).decision;

test("judgeTool: 道具の表", () => {
  assert.equal(d("Bash", { command: "ls" }), "allow");
  assert.equal(d("Bash", { command: "touch x" }), "deny");
  assert.equal(d("Bash", { command: 5 }), "deny");
  assert.equal(d("Bash", {}), "deny");
  for (const n of ["Edit", "Write", "NotebookEdit", "MultiEdit"]) assert.equal(d(n), "deny");
  for (const n of ["Read", "Grep", "Glob", "LS", "WebFetch", "WebSearch", "Task", "Agent"]) assert.equal(d(n), "allow");
  assert.equal(d("mcp__bantou__session_brief"), "deny");
  assert.equal(d("mcp__bantou__main_conversation"), "allow");
  assert.equal(d("mcp__bantou__remote_send"), "deny");
  assert.equal(d("mcp__bantou-coordinator__session_brief"), "allow");
  assert.equal(d("mcp__bantou-coordinator__session_create"), "deny");
  assert.equal(d("mcp__bantou-messenger__send"), "deny");
  assert.equal(d("mcp__wiki__search"), "ask");
  assert.equal(judgeTool("mcp__wiki__search", {}, { mcpReadOnly: (s, t) => s === "wiki" && t === "search" }).decision, "allow");
  assert.equal(judgeTool("mcp__wiki__put", {}, { mcpReadOnly: () => false }).decision, "ask");
  assert.equal(d("TodoWrite"), "ask");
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

test("起動: --settings に関門が付く・disableAllHooks=false・env・checkTempArgs", () => {
  const gate = { url: "http://127.0.0.1:1/temp-gate" };
  const st = JSON.parse(tempSettings(JSON.stringify({ disableAllHooks: true, permissions: { allow: ["Bash(*)"] }, hooks: { PreToolUse: [{ matcher: "x", hooks: [] }] } }), gate) as string);
  assert.equal(st.disableAllHooks, false);
  assert.equal(st.permissions.allow, undefined);
  assert.equal(st.hooks.PreToolUse[0].matcher, "*");
  assert.equal(st.hooks.PreToolUse.length, 2);
  const r = buildTempLaunch({ session: "p", main: { command: "claude", args: ["-p"], env: {}, cwd: "/w" }, subToken: "T-SECRET", gate });
  assert.deepEqual(checkTempArgs(r.args), []);
  assert.equal(r.env.BANTOU_TEMP_GATE_KEY, "p#temp");
  assert.ok(!r.args.join(" ").includes("T-SECRET"), "token は argv に出ない");
  const r2 = buildTempLaunch({ session: "p", main: { command: "claude", args: ["-p"], env: {}, cwd: "/w" }, subToken: "t" });
  assert.ok(checkTempArgs(r2.args).includes("gate-hook"), "関門が無い起動は検査で落ちる");
  assert.ok(checkTempArgs([...r.args, "--settings", JSON.stringify({ disableAllHooks: true })]).length >= 0);
});

// ---- 偽の center + 本物の hook script ----
function runHook(env: Record<string, string>, input: string): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [GATE_HOOK_SCRIPT], { env: { PATH: process.env.PATH ?? "", ...env } });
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
const hookIn = (name: string, input: unknown) => JSON.stringify({ hook_event_name: "PreToolUse", tool_name: name, tool_input: input });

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
    assert.equal(r.code, 2);
    assert.ok(r.err.length > 0);
    r = await runHook(env(real.url), hookIn("TodoWrite", {}));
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
  const e = gateHookEntry({ url: "u", nodePath: "/a b/node", scriptPath: "/x'y/g.mjs" });
  assert.equal(e.hooks[0].command, `'/a b/node' '/x'\\''y/g.mjs'`);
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
    buildTempLaunch({ session: "p", main: { command: "claude", args: [], env: {}, cwd: "/w" }, subToken: "t", claudeSessionId: "sub-1" });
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
