/**
 * daemon-smoke の続き（2/3）: 改名（起きている codex・claude は前の会話の続き、眠っている codex は眠ったまま）。
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { test } from "node:test";
import { createSmoke } from "./helpers/smoke-center.js";

const S = await createSmoke("rename");
const { codexRec, gateDir, guard, gql, until, sleep, freePort, projDir, rows, rowOf, idle, completes, rolloutOf, healthy, sleepAndCheck, wakeAndCheck, askResession, claudeLaunches, codexLaunch, setHandoff, argText, startWithMemory, newMemory, sleepOf, claudeStdin, PORT_SESSIONS, BAD } = S;

const renameOf = (c: Running, name: string, newName: string) => gql(c, "mutation($n:String!,$m:String!){updateSession(name:$n,newName:$m){name sleeping}}", { n: name, m: newName });
const threadOf = (f: string | undefined): string => /([0-9a-f-]{36})\.jsonl$/.exec(f ?? "")![1]!;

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
      return idle(l.find((r) => r.name === "rn-claude")) && idle(l.find((r) => r.name === "rn-codex")) && completes() >= 2;
    });
    // 起きている codex: 新しい名前でも、前の会話の id で resume する（空の新しい会話にならない）
    const thread = threadOf(rolloutOf());
    const claudeBefore = claudeLaunches().length;
    await renameOf(c, "rn-codex", "rn-codex2");
    const a = await until("改名した codex が前の会話で起きる", 20_000, () => (codexLaunch().argv[0] === "resume" ? (codexLaunch().argv as string[]) : undefined));
    assert.equal(a[1], thread, "codex: 前の会話の id");
    // 起きている claude: 前の会話の続き（--continue）
    await renameOf(c, "rn-claude", "rn-claude2");
    const ca = await until("改名した claude が --continue で起きる", 20_000, () => (claudeLaunches().length > claudeBefore ? claudeLaunches().at(-1)!.argv : undefined));
    assert.ok(ca.includes("--continue"), "claude: --continue");
    await until("改名した 2 つが待機", 40_000, async () => {
      const l = await rows(c);
      return idle(l.find((r) => r.name === "rn-claude2")) && idle(l.find((r) => r.name === "rn-codex2"));
    });
    healthy(c, "改名（起きている）");
    // 眠っている codex: 眠ったまま改名（起こさない）。center を起こし直しても眠ったまま
    const base = completes();
    await gql(c, "mutation($n:String!,$p:String,$a:String){createSession(name:$n,path:$p,agent:$a){name}}", { n: "rn-sleep", p: projDir("rn-sleep"), a: "codex" });
    await until("rn-sleep が待機", 40_000, async () => idle(await rowOf(c, "rn-sleep")) && completes() >= base + 2);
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
  const c = await startWithMemory(port);
  const hold = join(gateDir, "hold-rn-gate");
  const newRollout = (known: Set<string>): string | undefined => S.walk(S.codexHome).find((f) => f.endsWith(".jsonl") && !known.has(f)); // 前の test の記録を除く
  const known = new Set(S.walk(S.codexHome)); // 合図の file: ある間、偽の codex は会話の記録の file（完全な id）だけ出さない。題名（id の先頭）と working は先に出る
  try {
    writeFileSync(hold, "");
    await gql(c, "mutation($n:String!,$p:String,$a:String){createSession(name:$n,path:$p,agent:$a){name}}", { n: "rn-gate", p: projDir("rn-gate"), a: "codex" });
    await until("codex が起動した（記録 file はまだ無い）", 8_000, () => (codexLaunch().argv.length > 0 && existsSync(codexRec) ? codexLaunch() : undefined));
    await sleep(1500); // 題名（id の先頭）と working が出る（実物は起動の約 0.6 秒後）
    assert.equal(newRollout(known), undefined, "会話の記録はまだ無い（id が記録に入る前）");
    const before = codexLaunch().pid;
    // 改名を頼む（id はまだ無い）。頼みの結果は問わず、id が出た後の起動を確かめる
    const asked = renameOf(c, "rn-gate", "rn-gate2").then(() => undefined, (e: unknown) => String(e));
    await sleep(1000); // 改名が id を待っている間（最大 3 秒）
    rmSync(hold); // 記録 file を出す
    const thread = await until("会話の記録に id が出る", 8_000, () => { const f = newRollout(known); return f ? threadOf(f) : undefined; });
    const err = await asked;
    assert.equal(err, undefined, `改名が通る: ${err ?? ""}`);
    const a = await until("改名した codex が前の会話で起きる", 10_000, () => (codexLaunch().pid !== before && codexLaunch().argv[0] === "resume" ? (codexLaunch().argv as string[]) : undefined));
    assert.equal(a[1], thread, "codex: 前の会話の id");
    healthy(c, "改名（id の前）");
  } finally {
    c.child.kill("SIGTERM");
    await Promise.race([c.exit, sleep(4000)]);
    await memory.close();
  }
}));
