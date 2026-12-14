import assert from "node:assert/strict";
import { test } from "node:test";
import { OpenspecFailure, withOpenspecSession } from "../src/openspec-session.js";
import { json, mockOpenspec } from "./helpers/openspec-mock.js";

test("call: 道具が無ければ呼ばずに not_supported（欠けた道具の名つき）", async () => {
  const mock = mockOpenspec({ list: () => json({ requirements: [] }) }, { list: ["store", "artifact"] });
  await assert.rejects(
    withOpenspecSession(mock.options, (session) => session.call("delete", { store: "s", artifact: "requirement", id: "r" })),
    (e: unknown) => e instanceof OpenspecFailure && e.kind === "not_supported" && e.missing.length === 1 && e.missing[0] === "delete",
  );
  assert.deepEqual(mock.calls, [], "呼ばれない");
});

test("call: 道具の入力が無ければ呼ばずに not_supported（入力の名つき）", async () => {
  const mock = mockOpenspec({ show: () => json({}) }, { show: ["store", "change", "artifact"] });
  await assert.rejects(
    withOpenspecSession(mock.options, (session) => session.call("show", { store: "s", id: "r", artifact: "requirement" })),
    (e: unknown) => e instanceof OpenspecFailure && e.kind === "not_supported" && e.missing[0] === "show (入力 id)",
  );
  assert.deepEqual(mock.calls, []);
});

test("call: 入力の名前を 1 つも宣言しない道具は入力を判断せず呼ぶ", async () => {
  const mock = mockOpenspec({ status: () => ({ text: "ok" }) }, { status: [] });
  assert.equal(await withOpenspecSession(mock.options, (session) => session.call("status", { store: "s", requirement: "r" })), "ok");
  assert.equal(mock.calls.length, 1);
});

test("call: 道具の一覧は 1 回の接続で 1 回だけ読む", async () => {
  const mock = mockOpenspec({ list: () => ({ text: "a" }), show: () => ({ text: "b" }) });
  await withOpenspecSession(mock.options, async (session) => {
    await session.call("list", { store: "s", artifact: "requirement" });
    await session.call("show", { store: "s", id: "r", artifact: "requirement" });
  });
  assert.equal(mock.toolsListed(), 1);
});

test("call: 失敗の種類 — OpenSpec MCP の失敗の答えは tool_failed、送った後の接続切れは lost、つなげないのは unavailable", async () => {
  const failed = mockOpenspec({ list: () => ({ text: "store is unavailable", isError: true }) });
  await assert.rejects(
    withOpenspecSession(failed.options, (session) => session.call("list", { store: "s", artifact: "requirement" })),
    (e: unknown) => e instanceof OpenspecFailure && e.kind === "tool_failed" && e.message === "store is unavailable",
  );
  const lost = mockOpenspec({ list: () => ({ drop: true }) });
  await assert.rejects(
    withOpenspecSession(lost.options, (session) => session.call("list", { store: "s", artifact: "requirement" })),
    (e: unknown) => e instanceof OpenspecFailure && e.kind === "lost",
  );
  const down = new TypeError("fetch failed");
  await assert.rejects(
    withOpenspecSession({ url: "http://openspec.example/mcp", fetch: async () => { throw down; } }, async () => "unreachable"),
    (e: unknown) => e instanceof OpenspecFailure && e.kind === "unavailable" && e.cause === down,
  );
});

test("withOpenspecSession: URL 無しは何もつながずに断る", async () => {
  await assert.rejects(withOpenspecSession({ fetch: async () => assert.fail("unexpected connection") }, async () => 1), /openspecUrl/);
});
