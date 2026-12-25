import assert from "node:assert/strict";
import { test } from "node:test";
import { KurocoError as OfficialKurocoError } from "@kuroco/contract";
import { kuroco as officialKuroco } from "@kuroco/runtime";
import { kuroco, KurocoError, type KurocoSDK } from "../../src/kuroco/index.ts";

// 取り込みの確かめ: agent-bridge/kuroco は公式の入口をそのまま渡すだけで、Bantou 固有の API を足さない。
test("agent-bridge/kuroco は公式の kuroco と KurocoError をそのまま再 export する", () => {
  assert.equal(kuroco, officialKuroco);
  assert.equal(KurocoError, OfficialKurocoError);
  const sdk: KurocoSDK = kuroco;
  for (const k of ["listAgents", "createAgent", "loadAgent", "removeAgent", "configure"] as const) assert.equal(typeof sdk[k], "function");
});

test("agent-bridge/kuroco の export は kuroco と KurocoError だけ", async () => {
  const mod = await import("../../src/kuroco/index.ts");
  assert.deepEqual(Object.keys(mod).sort(), ["KurocoError", "kuroco"]);
});
