/**
 * daemon-smoke の続き（2/3）: 改名（起きている codex・claude は前の会話の続き、眠っている codex は眠ったまま）。
 */
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { test } from "node:test";
import { createSmoke } from "./helpers/smoke-center.js";

const S = await createSmoke("rename");
const { codexRec, gateDir, guard, gql, until, sleep, freePort, projDir, rows, rowOf, idle, healthy, sleepAndCheck, wakeAndCheck, askResession, claudeLaunches, codexLaunch, codexLaunches, setHandoff, argText, startWithMemory, newMemory, sleepOf, claudeStdin, PORT_SESSIONS, BAD } = S;

const renameOf = (c: Running, name: string, newName: string) => gql(c, "mutation($n:String!,$m:String!){updateSession(name:$n,newName:$m){name sleeping}}", { n: name, m: newName });
const THREAD = "th-1"; // 偽の codex の thread/start は th-1 固定

test("改名: 起きている codex と claude は前の会話の続き、眠っている codex は眠ったまま（center を起こし直しても）起こすと引継ぎを受け取る", { timeout: 120_000 }, (): Promise<void> => guard(async () => {
  const memory = await newMemory();
  const port = await freePort();
  let c = await startWithMemory(port);
  try {
    for (const [n, a] of [["rn-claude", "claude"], ["rn-codex", "codex"]] as const) {
      await gql(c, "mutation($n:String!,$p:String,$a:String){createSession(name:$n,path:$p,agent:$a){name}}", { n, p: projDir(n), a });
    }
    await until("起きている 2 つが待機", 40_000, async () => {
      const l = await rows(c);
      return idle(l.find((r) => r.name === "rn-claude")) && idle(l.find((r) => r.name === "rn-codex"));
    });
    // 起きている codex: 新しい名前でも、前の会話の id で resume する（空の新しい会話にならない）
    const thread = THREAD;
    const claudeBefore = claudeLaunches().length;
    await renameOf(c, "rn-codex", "rn-codex2");
    const a = await until("改名した codex が前の会話で起きる", 20_000, () => (codexLaunch().argv[0] === "resume" ? (codexLaunch().argv as string[]) : undefined));
    assert.equal(a[1], thread, "codex: 前の会話の id");
    // 起きている claude: 前の会話の続き（--continue）
    await renameOf(c, "rn-claude", "rn-claude2");
    const ca = await until("改名した claude が前の会話（--resume）で起きる", 20_000, () => (claudeLaunches().length > claudeBefore ? claudeLaunches().at(-1)!.argv : undefined));
    assert.equal(ca[ca.indexOf("--resume") + 1], "s1", "claude: 前の会話の id（会話の道は --continue でなく --resume <id>）");
    await until("改名した 2 つが待機", 40_000, async () => {
      const l = await rows(c);
      return idle(l.find((r) => r.name === "rn-claude2")) && idle(l.find((r) => r.name === "rn-codex2"));
    });
    healthy(c, "改名（起きている）");
    // 眠っている codex: 眠ったまま改名（起こさない）。center を起こし直しても眠ったまま
    await gql(c, "mutation($n:String!,$p:String,$a:String){createSession(name:$n,path:$p,agent:$a){name}}", { n: "rn-sleep", p: projDir("rn-sleep"), a: "codex" });
    await until("rn-sleep が待機", 40_000, async () => idle(await rowOf(c, "rn-sleep")));
    await sleepAndCheck(c, "codex", "rn-sleep", "HANDOFF-RENAME-codex-4");
    const pid = codexLaunch().pid;
    const r = await renameOf(c, "rn-sleep", "rn-sleep2");
    assert.equal(r.updateSession.sleeping, true);
    assert.equal(codexLaunch().pid, pid, "眠ったまま = 起動しない");
    c.child.kill("SIGTERM");
    assert.equal((await c.exit).code, 0);
    c = await startWithMemory(port);
    const row = await until("再起動の後、改名した眠りの session が出る", 30_000, async () => rowOf(c, "rn-sleep2"));
    assert.equal(row.sleeping, true);
    assert.equal(await rowOf(c, "rn-sleep"), undefined);
    await wakeAndCheck(c, "codex", "rn-sleep2", "HANDOFF-RENAME-codex-4");
    healthy(c, "改名（眠っている）");
  } finally {
    c.child.kill("SIGTERM");
    await Promise.race([c.exit, sleep(4000)]);
    await memory.close();
  }
}));

test("改名: codex の最初の turn が始まっても会話の id が記録に入る前に頼むと、id が出た後に前の会話の続き（resume <id>）で起きる", { timeout: 40_000 }, (): Promise<void> => guard(async () => {
  const memory = await newMemory();
  const port = await freePort();
  const hold = join(gateDir, "hold-rn-gate");
  // 偽の codex は、この file が在る間 thread/start の応答（会話の id）を遅らせる。file は restore が済んだ後に作る（前の test の session の restore を止めない）
  const c = await startWithMemory(port, { FAKE_CODEX_START_HOLD: hold });
  try {
    // 前の test の session（rn-codex2・rn-sleep2。同じ state dir）がこの center の restore で resume される。それが済んでから数える
    await until("前の test の session が restore で待機", 30_000, async () => idle(await rowOf(c, "rn-codex2")) && idle(await rowOf(c, "rn-claude2")) && idle(await rowOf(c, "rn-sleep2")));
    let n0 = -1;
    await until("codex の起動の数が落ち着く", 10_000, async () => { await sleep(1000); const n = codexLaunches().length; if (n === n0) return true; n0 = n; return undefined; });
    writeFileSync(hold, "");
    await gql(c, "mutation($n:String!,$p:String,$a:String){createSession(name:$n,path:$p,agent:$a){name}}", { n: "rn-gate", p: projDir("rn-gate"), a: "codex" });
    await until("codex が起動した（会話の id はまだ無い）", 8_000, () => (codexLaunches().length > n0 ? true : undefined));
    await sleep(500);
    assert.equal(codexLaunches().length, n0 + 1, "thread/start の応答はまだ無い（id が出る前）。起動は 1 回だけ");
    // 改名を頼む（id はまだ無い）。thread/start の応答（id）を待ってから進み、改名した session はその id で thread/resume して起きる（新しい会話にしない）
    const asked = renameOf(c, "rn-gate", "rn-gate2").then(() => undefined, (e: unknown) => String(e));
    await sleep(1000); // 改名が id を待っている間（最大 3 秒）
    assert.equal(codexLaunches().length, n0 + 1, "id が出るまで起動し直さない");
    rmSync(hold); // thread/start の応答を返す（id が出る）
    const err = await asked;
    assert.equal(err, undefined, `改名が通る: ${err ?? ""}`);
    const a = await until("改名した codex が前の会話で起きる", 15_000, () => (codexLaunch().argv[0] === "resume" && codexLaunches().length > n0 + 1 ? (codexLaunch().argv as string[]) : undefined));
    assert.equal(a[1], THREAD, "codex: 前の会話の id");
    await until("改名した codex が待機", 15_000, async () => idle(await rowOf(c, "rn-gate2")));
    assert.deepEqual(codexLaunches().slice(n0).map((r) => `${r.method}:${r.threadId}`), ["thread/start:null", `thread/resume:${THREAD}`], "起動は start 1 回・resume 1 回だけ（重複しない）");
    assert.equal(await rowOf(c, "rn-gate"), undefined);
    healthy(c, "改名（id の前）");
  } finally {
    c.child.kill("SIGTERM");
    await Promise.race([c.exit, sleep(4000)]);
    await memory.close();
  }
}));
