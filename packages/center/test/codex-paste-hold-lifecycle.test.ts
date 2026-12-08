/**
 * 溜めた利用者の打鍵が、session の停止・切断の後に、次に繋がった端末（次の session）へ流れない事。
 * 溜めている間の順番（2 回目の溜めは null、流す順は打った順）も見る。
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createCore } from "../src/core.js";

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function sinkOf(out: string[]) {
  return { input: (d: Buffer) => void out.push(d.toString("utf8")), resize: () => {} };
}

test("溜めている間に端末が切れ、同じ名前で次の端末が繋がっても、溜めた打鍵は次の端末へ流れない（上限の時刻）", async () => {
  const core = createCore({});
  core.register("s");
  const a: string[] = [];
  const b: string[] = [];
  core.attach("s", sinkOf(a));
  const h = core.holdUserInput!("s", 50);
  assert.ok(h);
  core.userInput("s", Buffer.from("secret\r"));
  core.detach("s");
  core.attach("s", sinkOf(b));
  await wait(80);
  assert.deepEqual(a, []);
  assert.deepEqual(b, [], "前の端末で打った物が次の端末へ流れた");
  // 次の端末では、すぐに溜め直せる
  assert.ok(core.holdUserInput!("s", 50)?.release());
});

test("溜めている間に session が消え、同じ名前で登録し直しても、release で次の端末へ流れない", () => {
  const core = createCore({});
  core.register("s");
  const b: string[] = [];
  core.attach("s", sinkOf([]));
  const h = core.holdUserInput!("s", 1000)!;
  core.userInput("s", Buffer.from("x"));
  core.remove("s");
  core.register("s");
  core.attach("s", sinkOf(b));
  h.release({ afterEnter: true });
  assert.deepEqual(b, []);
});

test("溜めている間は 2 つ目の溜めは null、流す順は打った順（2 つの viewer が交互に打っても）", () => {
  const core = createCore({});
  core.register("s");
  const out: string[] = [];
  core.attach("s", sinkOf(out));
  const h = core.holdUserInput!("s", 1000)!;
  assert.equal(core.holdUserInput!("s", 1000), null);
  for (const k of ["a", "\x1b[200~long\r\npaste\x1b[201~", "b", "c\r"]) core.userInput("s", Buffer.from(k));
  assert.deepEqual(out, []);
  h.release({ afterEnter: true });
  assert.deepEqual(out, ["a", "\x1b[200~long\r\npaste\x1b[201~", "b", "c\r"]);
  // 流した後は素通し
  core.userInput("s", Buffer.from("d"));
  assert.equal(out.at(-1), "d");
});
