/**
 * daemon-smoke の続き: 会話の turn の途中（偽の claude が文章を出した後、result を出す前）で center を SIGTERM → 起こし直すと、
 * 会話の最後に中断の印（turn_end interrupted・reason restart）が 1 つ付き、作業状態は idle。もう一度起こし直しても増えない。
 * turn が終わった後の停止では付かない。本物の center の process を止めて起こす。
 */
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { conversationJsonlPath } from "../src/conversation/launch-gate.js";
import { test } from "node:test";
import { createSmoke } from "./helpers/smoke-center.js";

const S = await createSmoke("cut");
const { guard, gql, until, sleep, freePort, projDir, rowOf, idle, healthy, start, BAD, claudeHome } = S;
type Ev = { kind: string; data: { kind: string; result?: string; reason?: string; text?: string } };
const PAGE = "query($s:String!){conversationPage(session:$s,limit:200){events{kind data}}}";
const events = async (c: Parameters<typeof gql>[0], name: string): Promise<Ev["data"][]> => ((await gql(c, PAGE, { s: name })).conversationPage.events as Ev[]).map((e) => e.data);
const marks = (e: Ev["data"][]) => e.filter((x) => x.kind === "turn_end" && x.result === "interrupted" && x.reason === "restart");
const send = (c: Parameters<typeof gql>[0], name: string, text: string) => gql(c, "mutation($s:String!,$t:String!){sendMessage(session:$s,text:$t){result}}", { s: name, t: text });

/** 偽の claude は transcript を書かないので、止めている間に実物の claude が書く形（user・assistant）を置く（起き直しは transcript から会話を取り込む） */
const plant = (name: string, lines: object[]): void => {
  const jsonl = conversationJsonlPath(claudeHome, projDir(name), "s1");
  mkdirSync(dirname(jsonl), { recursive: true });
  writeFileSync(jsonl, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
};
const user = (text: string) => ({ type: "user", message: { role: "user", content: text } });
const assistant = (id: string, text: string) => ({ type: "assistant", message: { id, role: "assistant", content: [{ type: "text", text }] } });

async function stopAndStart(c: Awaited<ReturnType<typeof start>>, port: number, name: string, lines: object[]) {
  c.child.kill("SIGTERM");
  assert.equal((await c.exit).code, 0);
  plant(name, lines);
  assert.deepEqual(c.logs.join("").split("\n").filter((l) => BAD.test(l)), []);
  return start(port);
}

test("turn の途中で SIGTERM → 起こし直すと中断の印が 1 つ付き idle。もう一度起こし直しても増えない", { timeout: 85_000 }, (): Promise<void> => guard(async () => {
  const port = await freePort();
  let c = await start(port);
  const name = "cut-mid";
  try {
    await gql(c, "mutation($n:String!,$p:String,$a:String){createSession(name:$n,path:$p,agent:$a){name}}", { n: name, p: projDir(name), a: "claude" });
    await until("接続して待機", 40_000, async () => idle(await rowOf(c, name)));
    await send(c, name, "hello");
    await until("最初の turn の後に待機", 30_000, async () => idle(await rowOf(c, name)));
    await send(c, name, "midturn");
    await until("文章が出て作業中", 20_000, async () => {
      const e = await events(c, name);
      return e.some((x) => x.kind === "assistant_block" && JSON.stringify(x).includes("partway")) && !/^idle$/i.test((await rowOf(c, name))?.activity ?? "") ? true : undefined;
    });
    assert.equal(marks(await events(c, name)).length, 0);
    c = await stopAndStart(c, port, name, [user("hello"), assistant("m1", "reply"), user("midturn"), assistant("m2", "partway")]);
    await until("起き直して待機", 40_000, async () => idle(await rowOf(c, name)));
    const e1 = await events(c, name);
    assert.equal(marks(e1).length, 1, "中断の印が 1 つ");
    const at = e1.findIndex((x) => x.kind === "turn_end" && x.reason === "restart");
    assert.ok(at > 0 && e1[at - 1]!.kind === "assistant_block" && JSON.stringify(e1[at - 1]).includes("partway"), "印は中断した turn の直後");
    assert.ok(idle(await rowOf(c, name)), "作業状態は idle");
    c = await stopAndStart(c, port, name, [user("hello"), assistant("m1", "reply"), user("midturn"), assistant("m2", "partway")]);
    await until("もう一度起き直して待機", 40_000, async () => idle(await rowOf(c, name)));
    // 会話は memory だけで、起き直しの会話は transcript から取り込む（印は transcript に無い）。印が控えに残って 2 回目に付き直す事が無い（増えない）
    assert.ok(marks(await events(c, name)).length <= 1, "増えない");
    assert.ok(!(JSON.parse(readFileSync(join(S.stateDir, "sessions.json"), "utf8")) as { name: string; turnCut?: boolean }[]).some((r) => r.name === name && r.turnCut), "turnCut は使ったら消える");
    healthy(c, "turn の途中の停止");
  } finally {
    c.child.kill("SIGTERM");
    await Promise.race([c.exit, sleep(4000)]);
  }
}));

test("turn が終わった後の停止では中断の印が付かない", { timeout: 85_000 }, (): Promise<void> => guard(async () => {
  const port = await freePort();
  let c = await start(port);
  const name = "cut-end";
  try {
    await gql(c, "mutation($n:String!,$p:String,$a:String){createSession(name:$n,path:$p,agent:$a){name}}", { n: name, p: projDir(name), a: "claude" });
    await until("接続して待機", 40_000, async () => idle(await rowOf(c, name)));
    await send(c, name, "hello");
    await until("turn が終わって待機", 30_000, async () => {
      const e = await events(c, name);
      return idle(await rowOf(c, name)) && e.some((x) => x.kind === "turn_end" && x.result === "success") ? true : undefined;
    });
    c = await stopAndStart(c, port, name, [user("hello"), assistant("m1", "reply")]);
    await until("起き直して待機", 40_000, async () => idle(await rowOf(c, name)));
    assert.equal(marks(await events(c, name)).length, 0, "印は付かない");
    healthy(c, "turn の後の停止");
  } finally {
    c.child.kill("SIGTERM");
    await Promise.race([c.exit, sleep(4000)]);
  }
}));
