/**
 * test の center が host の常設の broker（既定 port 7901）に切り替わらない事の確認。
 * messenger の client は config の broker に届かないと「local fallback」で既定 port の broker に切り替わる。
 * test の center には brokerEnv（既定 port を偽の broker の port にし、discovery を切る）を渡す。
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createMessengerClient, loadConfig } from "@unagents/messenger-client";
import { brokerOptions } from "../src/server-link.js";
import { assertNoHostBroker, brokerEnv, cleanEnv, startFakeBroker } from "./helpers/center-env.js";

test("偽の broker を閉じても、client の fallback の先は偽の broker の port（7901 に切り替わらない）", async () => {
  const broker = await startFakeBroker();
  const env = cleanEnv({ ...brokerEnv(broker), HOME: "/nonexistent-home" });
  const port = new URL(broker.url).port;
  // 7901 に繋ぐ前に、client の既定の port が偽の物になっている事を確かめる
  assert.equal(String(loadConfig(env).port), port);
  assert.notEqual(port, "7901");
  await broker.close(); // 偽の broker を閉じる → config の broker に届かず fallback へ
  const logs: string[] = [];
  const client = createMessengerClient({ env, name: "isolation-test", log: (m) => logs.push(m), ...brokerOptions(broker.url, env) });
  await client.connect().catch(() => {}); // 繋がらなくてよい
  await client.close?.();
  const text = logs.join("\n");
  assert.match(text, /config broker not reachable/);
  assert.match(text, new RegExp(`127\\.0\\.0\\.1:${port}`));
  assert.doesNotMatch(text, /:7901\b/);
});

test("assertNoHostBroker: local fallback と :7901 の log を落とす", () => {
  assert.throws(() => assertNoHostBroker("broker=http://127.0.0.1:7901 (local, via local fallback)"), /host の broker/);
  assert.throws(() => assertNoHostBroker("x via local fallback"), /host の broker/);
  assert.throws(() => assertNoHostBroker("broker=http://127.0.0.1:41001 (local, via local fallback)", "x", "41000"), /host の broker/);
  assertNoHostBroker("broker=http://127.0.0.1:41000 (local, via local fallback)", "x", "41000"); // 偽の broker への fallback は許す
  assertNoHostBroker("broker=http://127.0.0.1:41000 (local, via config (options))");
});
