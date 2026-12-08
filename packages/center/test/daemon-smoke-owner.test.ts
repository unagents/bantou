/**
 * daemon-smoke の続き（3/3）: 会話の持ち主の確認の画面で止まる場面（needs-input・スリープは断られ入力は 0 byte・続けると起動中から抜ける）。
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { test } from "node:test";
import { createSmoke } from "./helpers/smoke-center.js";

const S = await createSmoke("owner");
const { guard, gql, until, sleep, freePort, projDir, rows, rowOf, idle, completes, rolloutOf, healthy, sleepAndCheck, wakeAndCheck, askResession, claudeLaunches, codexLaunch, setHandoff, argText, startWithMemory, newMemory, sleepOf, claudeStdin, PORT_SESSIONS, BAD } = S;

test("会話の持ち主の確認の画面で止まる: needs-input・スリープは断られ入力は 0 byte・続けると起動中から抜ける", { timeout: 60_000 }, (): Promise<void> => guard(async () => {
  const memory = await newMemory();
  const c = await startWithMemory(await freePort());
  try {
    await gql(c, "mutation($n:String!,$p:String,$a:String){createSession(name:$n,path:$p,agent:$a){name}}", { n: "smoke-owner", p: projDir("smoke-owner"), a: "claude" });
    const stalled = await until("画面で止まる（needs-input）", 30_000, async () => {
      const r = await rowOf(c, "smoke-owner");
      return r && /needs.?input/i.test(r.activity ?? "") ? r : undefined;
    });
    assert.equal(stalled.state, "starting", "起動中のまま");
    const r = await sleepOf(c, "smoke-owner").catch((e: Error) => e);
    assert.ok(r instanceof Error || r.sleepSession.accepted !== true, `スリープは断られる: ${JSON.stringify(r)}`);
    await sleep(300);
    assert.equal(existsSync(claudeStdin) ? readFileSync(claudeStdin, "utf8") : "", "", "偽の claude が受け取った byte は 0");
    // 続ける方（3 つ目: 下へ 2 回 + Enter）
    await gql(c, "mutation($n:String!,$d:String!){terminalInput(session:$n,dataB64:$d)}", { n: "smoke-owner", d: Buffer.from("\x1b[B\x1b[B\r").toString("base64") });
    await until("起動中から抜ける", 25_000, async () => (await rowOf(c, "smoke-owner"))?.state === "connected");
    assert.ok(readFileSync(claudeStdin, "utf8").length > 0, "続ける入力は届く");
    healthy(c, "4");
  } finally {
    c.child.kill("SIGTERM");
    await Promise.race([c.exit, sleep(4000)]);
    await memory.close();
  }
}));
