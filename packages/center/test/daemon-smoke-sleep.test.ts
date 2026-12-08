/**
 * daemon-smoke の続き（1/3）: 外部記憶（fake-memory）をつなぎ、偽の claude・偽の codex が session_resession を実際に呼んで、
 * スリープ → 起こす・リセッション・眠ったままの再起動を本物の center の process で通す。共通の道具は helpers/smoke-center.ts。
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { test } from "node:test";
import { createSmoke } from "./helpers/smoke-center.js";

const S = await createSmoke("sleep");
const { guard, gql, until, sleep, freePort, projDir, rows, rowOf, idle, completes, rolloutOf, healthy, sleepAndCheck, wakeAndCheck, askResession, claudeLaunches, codexLaunch, setHandoff, argText, startWithMemory, newMemory, sleepOf, claudeStdin, PORT_SESSIONS, BAD } = S;

test("スリープ → 起こす・リセッション・眠ったまま再起動（claude と codex。外部記憶の引継ぎ）", { timeout: 85_000 }, (): Promise<void> => guard(async () => {
  const memory = await newMemory();
  const port = await freePort();
  let c = await startWithMemory(port);
  try {
    for (const [agent, name] of Object.entries(PORT_SESSIONS)) {
      await gql(c, "mutation($n:String!,$p:String,$a:String){createSession(name:$n,path:$p,agent:$a){name}}", { n: name, p: projDir(name), a: agent });
    }
    await until("2 つが接続して待機", 40_000, async () => {
      const l = await rows(c);
      return idle(l.find((r) => r.name === PORT_SESSIONS.claude)) && idle(l.find((r) => r.name === PORT_SESSIONS.codex)) && completes() >= 2;
    });
    healthy(c, "起動");
    // 1. スリープ → 起こす
    for (const agent of ["claude", "codex"] as const) {
      const name = PORT_SESSIONS[agent];
      const marker = `HANDOFF-SLEEP-${agent}-1`;
      await sleepAndCheck(c, agent, name, marker);
      await wakeAndCheck(c, agent, name, marker);
    }
    await until("起こした 2 つが待機", 30_000, async () => (await rows(c)).filter((r) => idle(r)).length === 2);
    // 2. リセッション
    for (const agent of ["claude", "codex"] as const) {
      const name = PORT_SESSIONS[agent];
      const marker = `HANDOFF-RESESSION-${agent}-2`;
      setHandoff(marker);
      const before = agent === "claude" ? claudeLaunches().length : codexLaunch().pid;
      await askResession(c, agent, name);
      await until(`${name} が新しい会話で起き直す`, 30_000, () => {
        const a = agent === "claude" ? (claudeLaunches().length > (before as number) ? claudeLaunches().at(-1)!.argv : undefined) : codexLaunch().pid !== before ? codexLaunch().argv : undefined;
        return a && argText(a).includes(marker) ? a : undefined;
      }).then((a) => {
        if (agent === "claude") assert.ok(!a.includes("--continue"));
        else assert.notEqual(a[0], "resume");
      });
      assert.ok(memory.recorded().some((e) => e.kind === "handoff" && String(e.body).includes(marker)), `${name}: リセッションの引継ぎが外部記憶に入る`);
      healthy(c, `resession ${name}`);
    }
    await until("リセッションの後に 2 つが待機", 40_000, async () => (await rows(c)).filter((r) => idle(r)).length === 2);
    // 3. 眠ったまま center を止めて起こし直す
    for (const agent of ["claude", "codex"] as const) await sleepAndCheck(c, agent, PORT_SESSIONS[agent], `HANDOFF-RESTART-${agent}-3`);
    const launchesBefore = claudeLaunches().length;
    const codexPid = codexLaunch().pid;
    c.child.kill("SIGTERM");
    assert.equal((await c.exit).code, 0);
    assert.deepEqual(c.logs.join("").split("\n").filter((l) => BAD.test(l)), []);
    c = await startWithMemory(port);
    const after = await until("再起動の後、2 つの session が一覧に出る", 30_000, async () => {
      const l = await rows(c);
      return l.length === 2 ? l : undefined;
    });
    for (const name of Object.values(PORT_SESSIONS)) assert.equal(after.find((r) => r.name === name)?.sleeping, true, `${name}: 眠ったまま`);
    assert.equal(claudeLaunches().length, launchesBefore, "眠ったまま = claude は起動しない");
    assert.equal(codexLaunch().pid, codexPid, "眠ったまま = codex は起動しない");
    for (const agent of ["claude", "codex"] as const) await wakeAndCheck(c, agent, PORT_SESSIONS[agent], `HANDOFF-RESTART-${agent}-3`);
    healthy(c, "3");
  } finally {
    c.child.kill("SIGTERM");
    await Promise.race([c.exit, sleep(4000)]);
    await memory.close();
  }
}));
