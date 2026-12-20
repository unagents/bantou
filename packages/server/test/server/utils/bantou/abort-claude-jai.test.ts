// AP9-6 項目 6: 中止。偽の Claude（孫つき）でも子と孫が残らない。JAI はこの branch に実行子が無いので、合成の plugin（契約の型）で launch・reply・中止・失敗・結果 1 回を見る。
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAgentHost } from "../../../../server/utils/bantou/agents";
import { DEFAULT_SESSION, DEFAULT_UPDATE, type Config } from "../../../../server/utils/bantou/config";
import { dropStateStore } from "../../../../server/utils/bantou/state";
import { createWorkerJob } from "../../../../server/utils/bantou/worker";
import { ctlDaemon, sleep } from "../../../helpers/ctl-daemon";
const sel = (pluginId: string, modelId: string) => ({ version: 1 as const, pluginId, modelId, agentOptions: {} });

const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };

test("中止（Claude・孫つき）: 動いている worker を止めると claude の子と孫が残らず、結果は cap へ送らない", { timeout: 60_000 }, async () => {
  const ws = await mkdtemp(join(tmpdir(), "bantou-abort-claude-"));
  const exe = join(ws, "fake-claude");
  // 孫（同じ process group）を起こして pid を書き、結果を出さずに居続ける偽の claude
  await writeFile(exe, `#!/usr/bin/env node
const { spawn } = require("node:child_process");
const fs = require("node:fs");
if (process.argv.includes("--version")) { console.log("2.1.0 (Claude Code)"); process.exit(0); }
const g = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
fs.writeFileSync(${JSON.stringify(join(ws, "gc.pid"))}, String(g.pid));
fs.writeFileSync(${JSON.stringify(join(ws, "head.pid"))}, String(process.pid));
process.stdout.write(JSON.stringify({ type: "system", subtype: "init", session_id: "s1" }) + "\\n");
setInterval(() => {}, 1000);
`);
  await chmod(exe, 0o755);
  const config: Config = {
    workspace: ws,
    broker: { port: 0, bind: "127.0.0.1", discovery: "off", token: "" },
    mcp: { port: 0, bind: "127.0.0.1" },
    session: { ...structuredClone(DEFAULT_SESSION), claude: exe, maxParallel: 2 },
    update: { ...DEFAULT_UPDATE },
    extraMcp: {},
    agents: { allowed: ["claude"] },
  };
  const host = createAgentHost({ config, log: () => {} });
  await host.start();
  const sent: unknown[] = [];
  try {
    const job = createWorkerJob({ config, agents: host, mcpUrl: () => "http://127.0.0.1:1/mcp", sendToCap: async (_t, b) => { sent.push(b); }, makeTracker: () => ({ touch() {}, refresh() {}, setWaiting() {}, close() {} }), log: () => {} },
      { workerId: "w-ac1", dir: join(ws, "cap-main", "w-ac1"), parentId: "cap-main", ws: "ws://127.0.0.1:1/c", mode: "new", sessionId: "11111111-1111-4111-8111-111111111111", prompt: "go" }, "launch");
    const done = job.start();
    let head = 0, gc = 0;
    for (let i = 0; i < 100 && (head === 0 || gc === 0); i++) {
      await sleep(50);
      try { head = Number(await readFile(join(ws, "head.pid"), "utf8")); gc = Number(await readFile(join(ws, "gc.pid"), "utf8")); } catch { /* まだ */ }
    }
    assert.ok(head > 0 && gc > 0 && alive(head) && alive(gc), "子と孫が動いている");
    await sleep(200);
    job.abort();
    await done;
    for (let i = 0; i < 100 && (alive(head) || alive(gc)); i++) await sleep(100);
    assert.equal(alive(head), false, "claude の子が残らない");
    assert.equal(alive(gc), false, "孫が残らない");
    assert.equal(sent.length, 0, "止めた worker の結果は送らない");
  } finally {
    host.stop();
    dropStateStore(ws);
    await rm(ws, { recursive: true, force: true });
  }
});

const withDir = async (f: (dir: string) => Promise<void>): Promise<void> => {
  const dir = await mkdtemp(join(tmpdir(), "bantou-jai-"));
  try { await f(dir); } finally { await rm(dir, { recursive: true, force: true }); }
};
const J = { agentSelection: sel("jai", "m1") };

test("合成の plugin（JAI の契約の型）: launch → ask → reply で同じ会話が続き、結果は 1 回", { timeout: 60_000 }, async () => {
  await withDir(async (dir) => {
    const d = await ctlDaemon({ dir, allowed: ["claude", "jai"] });
    try {
      d.launch("cap-j", "q1", J);
      await d.until(() => d.starts.length === 1, "起動");
      assert.equal(d.starts[0]!.id, "jai");
      d.starts[0]!.finish({ structured: { lastType: "message", status: "ask", content: "どちら" } });
      await d.until(() => d.caps.length === 1, "ask");
      const sid = d.caps[0]!.body["session-id"] as string;
      d.reply(sid, "A");
      await d.until(() => d.starts.length === 2, "reply");
      assert.equal(d.starts[1]!.id, "jai");
      assert.equal(d.starts[1]!.req.resumeRef, "jai-th-1", "保存した provider の会話の id で続く");
      d.starts[1]!.finish();
      await d.until(() => d.caps.length === 2, "結果");
      await sleep(200);
      assert.equal(d.caps.length, 2, "ask 1 回 + 結果 1 回");
      assert.deepEqual([d.caps[1]!.body.status, d.caps[1]!.body.content], ["success", "jai|A"]);
    } finally { await d.stop(); }
  });
});

test("合成の plugin: 中止（stop）で run が止まり結果は送らない。失敗は failed を 1 回", { timeout: 60_000 }, async () => {
  await withDir(async (dir) => {
    const d = await ctlDaemon({ dir, allowed: ["claude", "jai"] });
    try {
      d.launch("cap-s", "x", J);
      await d.until(() => d.starts.length === 1, "起動");
      d.inbound({ callType: "invoke", order: "stop", "parent-id": "cap-s" });
      await d.until(() => d.starts[0]!.aborted, "中止が plugin に届く");
      await sleep(300);
      assert.equal(d.caps.length, 0, "止めた worker の結果は送らない");

      d.launch("cap-f", "y", J);
      await d.until(() => d.starts.length === 2, "2 つ目");
      d.starts[1]!.finish({ error: { code: "crashed", message: "落ちた（test）" } });
      await d.until(() => d.caps.length === 1, "failed");
      await sleep(300);
      assert.equal(d.caps.length, 1, "failed は 1 回");
      assert.equal(d.caps[0]!.to, "cap-f");
      assert.equal(d.caps[0]!.body.status, "failed");
    } finally { await d.stop(); }
  });
});
