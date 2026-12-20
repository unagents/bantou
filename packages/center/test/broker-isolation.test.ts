/**
 * test の center が host の常設の broker（既定 port 7901）に切り替わらない事の確認。
 * messenger の client は config の broker に届かないと「local fallback」で既定 port の broker に切り替わる。
 * test の center には brokerEnv（既定 port を偽の broker の port にし、discovery を切る）を渡す。
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { createMessengerClient } from "@unagents/messenger-client";
import { brokerOptions } from "../src/server-link.js";
import { assertNoHostBroker, cleanEnv, startFakeBroker } from "./helpers/center-env.js";

/** 付け替え先（client の local fallback）になりうる別の空き port の「おとり」。来た接続を数える。 */
async function startDecoy(): Promise<{ port: number; hits: string[]; close(): Promise<void> }> {
  const hits: string[] = [];
  const server = createServer((req, res) => { hits.push(`${req.method} ${req.url}`); res.statusCode = 503; res.end("decoy"); });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  return { port: (server.address() as AddressInfo).port, hits, close: () => new Promise<void>((ok) => server.close(() => ok())) };
}

/** 閉じた port（brokerUrl の先）。 */
async function closedPort(): Promise<number> {
  const b = await startFakeBroker();
  const port = Number(new URL(b.url).port);
  await b.close();
  return port;
}

// 決め D133・D135: brokerUrl の broker に届かなくても、client の env の port（おとり）の broker へ付け替えない。brokerOptions を外す・host を空に戻すと、おとりに接続が来て落ちる。
for (const scheme of ["http", "https"]) {
  test(`${scheme} の brokerUrl に届かなくても、client は env の port（おとり）の broker へ付け替わらない`, async () => {
    const decoy = await startDecoy();
    try {
      const port = await closedPort();
      const url = `${scheme}://127.0.0.1:${port}`;
      const env = cleanEnv({ AGENT_MESSENGER_PORT: String(decoy.port), AGENT_MESSENGER_DISCOVERY: "off", HOME: "/nonexistent-home" });
      assert.notEqual(decoy.port, 7901);
      const logs: string[] = [];
      const client = createMessengerClient({ env, name: "isolation-test", log: (m) => logs.push(m), autoStartBroker: false, ...brokerOptions(url, env) });
      await client.connect().catch(() => {}); // 繋がらなくてよい
      await new Promise((r) => setTimeout(r, 500));
      await client.close?.();
      assert.deepEqual(decoy.hits, [], `おとりへ接続が来た: ${logs.join(" | ")}`);
      assert.doesNotMatch(logs.join("\n"), /:7901\b/);
    } finally { await decoy.close(); }
  });
}

test("assertNoHostBroker: local fallback と :7901 の log を落とす", () => {
  assert.throws(() => assertNoHostBroker("broker=http://127.0.0.1:7901 (local, via local fallback)"), /host の broker/);
  assert.throws(() => assertNoHostBroker("x via local fallback"), /host の broker/);
  assert.throws(() => assertNoHostBroker("broker=http://127.0.0.1:41000 (local, via local fallback)"), /host の broker/);
  assertNoHostBroker("broker=http://127.0.0.1:41000 (local, via config (options))");
});
