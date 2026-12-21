/**
 * 画面の「止める」（GraphQL stopSession）と、止めた後の「起こす」（restartSession）を本物の center の process と偽の claude で通す。
 * 止めても引継ぎ・眠りは起きず、知らせの預かりによる起こし直しも起きない。restartSession で `--continue` の続きで起きる。
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createSmoke } from "./helpers/smoke-center.js";

const S = await createSmoke("stop");
const { guard, gql, until, sleep, freePort, projDir, rows, rowOf, idle, claudeLaunches, start, healthy } = S;

test("止める → 起こし直しは起きない（眠りでない）→ restartSession で続きで起きる", { timeout: 80_000 }, (): Promise<void> => guard(async () => {
  const port = await freePort();
  const c = await start(port);
  const name = "st-claude";
  try {
    await gql(c, "mutation($n:String!,$p:String,$a:String){createSession(name:$n,path:$p,agent:$a){name}}", { n: name, p: projDir(name), a: "claude" });
    await until("接続して待機", 40_000, async () => idle((await rows(c)).find((r) => r.name === name)));
    const before = claudeLaunches().length;
    const r = await gql(c, "mutation($n:String!){stopSession(name:$n)}", { n: name });
    assert.equal(r.stopSession, true);
    await until("止まる", 20_000, async () => (await rowOf(c, name))?.state === "stopped");
    // 眠りではない・引継ぎも作らない・自分では起き直さない
    await sleep(3000);
    const row = await rowOf(c, name);
    assert.equal(row?.sleeping, false);
    assert.equal(row?.state, "stopped");
    assert.equal(claudeLaunches().length, before, "止めた後に起動し直されない");
    // 起こす = restartSession
    await gql(c, "mutation($n:String!){restartSession(name:$n)}", { n: name });
    await until("続きで起きて待機", 30_000, async () => idle(await rowOf(c, name)));
    assert.equal(claudeLaunches().length, before + 1);
    assert.ok(claudeLaunches().at(-1)!.argv.includes("--continue"), "前の会話の続きで起きる");
    healthy(c, "stop → restart");
  } finally {
    c.child.kill("SIGTERM");
    await Promise.race([c.exit, sleep(4000)]);
  }
}));
