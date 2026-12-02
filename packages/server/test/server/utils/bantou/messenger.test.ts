import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboundMessage } from "@unagents/messenger-client";
import { nitroPort, type MessengerApiLike } from "../../../../server/utils/bantou/messenger";
import { BROKER_HANDLE, DEFAULT_BROKER, loadBrokerModule, parseBrokerConfig, readBrokerConfig } from "../../../../bin/broker.mjs";
import { DEFAULT_BROKER as CONFIG_DEFAULT_BROKER, loadConfig } from "../../../../server/utils/bantou/config";

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const msg = (id: number, text = `t${id}`): InboundMessage => ({ id, text, from_id: "c", from_name: "center", meta: null, mode: "pull" }) as unknown as InboundMessage;

/** hook `messenger:message` と useMessenger の差し替え。 */
function fakeNitro(opts: { connectAfter?: number; pending?: InboundMessage[] } = {}) {
  const listeners: Array<(m: InboundMessage) => void> = [];
  const t0 = Date.now();
  let checks = 0;
  const api: MessengerApiLike = {
    send: async () => ({}),
    setProtocol: async () => ({ name: "bantou", version: "2.2.0", hash: "h" }),
    unsetProtocol: async () => {},
    checkMessages: async () => {
      checks++;
      return opts.pending ?? [];
    },
    getBroker: async () => {
      if (Date.now() - t0 < (opts.connectAfter ?? 0)) throw new Error("Not connected to broker yet");
      return { url: "http://127.0.0.1:1", id: "b" };
    },
  };
  return {
    api,
    listeners,
    checks: () => checks,
    listen: (h: (m: InboundMessage) => void) => {
      listeners.push(h);
      return () => {
        const i = listeners.indexOf(h);
        if (i !== -1) listeners.splice(i, 1);
      };
    },
  };
}

test("nitroPort: hook は onMessage で付け、外す関数で外す。付ける前に残っていた物は繋がった後に checkMessages で受け、同じ id は 1 回だけ渡す", async () => {
  const n = fakeNitro({ connectAfter: 50, pending: [msg(1), msg(2)] });
  const port = nitroPort({ name: "x", api: () => n.api, listen: n.listen, log: () => {}, retryMs: 10 });
  assert.equal(n.listeners.length, 0, "onMessage までは hook を付けない（module は pull のまま残す）");
  const got: number[] = [];
  const off = port.onMessage((m) => got.push(m.id));
  assert.equal(n.listeners.length, 1);
  // 繋がる前に hook から来た物（id 2）は 1 回だけ
  n.listeners[0]!(msg(2));
  for (let i = 0; i < 100 && n.checks() === 0; i++) await sleep(10);
  await sleep(10);
  assert.equal(n.checks(), 1);
  assert.deepEqual(got, [2, 1]);
  n.listeners[0]!(msg(3));
  assert.deepEqual(got, [2, 1, 3]);
  off();
  assert.equal(n.listeners.length, 0, "受信を外す");
});

test("nitroPort: waitConnected は繋がるまで聞き直し、上限を越えたら投げる", async () => {
  const ok = fakeNitro({ connectAfter: 50 });
  const p1 = nitroPort({ name: "x", api: () => ok.api, listen: ok.listen, log: () => {}, retryMs: 10 });
  assert.match(await p1.waitConnected(), /broker=http:\/\/127\.0\.0\.1:1/);
  const ng = fakeNitro({ connectAfter: 60_000 });
  const p2 = nitroPort({ name: "x", api: () => ng.api, listen: ng.listen, log: () => {}, retryMs: 10, connectTimeoutMs: 50 });
  await assert.rejects(p2.waitConnected(), /broker に繋がらない.*Not connected to broker yet/);
  // module の plugin がまだ無い（useMessenger が投げる）間も聞き直す
  let ready = false;
  const p3 = nitroPort({
    name: "x",
    api: () => {
      if (!ready) throw new Error("[messenger] not initialised");
      return ok.api;
    },
    listen: ok.listen,
    log: () => {},
    retryMs: 10,
  });
  setTimeout(() => (ready = true), 30);
  assert.match(await p3.waitConnected(), /broker=/);
});

test("bin/broker.mjs: broker の設定の検証は config.ts と同じ物（既定も同じ）", async () => {
  assert.equal(CONFIG_DEFAULT_BROKER, DEFAULT_BROKER);
  assert.deepEqual(parseBrokerConfig(undefined, "p"), { port: 7901, bind: "127.0.0.1", discovery: "on", token: "" });
  assert.throws(() => parseBrokerConfig({ port: 70000 }, "p"), /broker.port/);
  assert.throws(() => parseBrokerConfig({ discovery: "yes" }, "p"), /broker.discovery/);
  assert.equal(typeof BROKER_HANDLE, "symbol");
  const dir = await mkdtemp(join(tmpdir(), "bantou-broker-cfg-"));
  try {
    const configPath = join(dir, "config.json");
    const broker = { port: 7911, bind: "0.0.0.0", discovery: "off", token: "t" };
    await writeFile(configPath, JSON.stringify({ workspace: join(dir, "ws"), broker }));
    assert.deepEqual(readBrokerConfig(configPath), broker);
    assert.deepEqual((await loadConfig(configPath, 2)).broker, readBrokerConfig(configPath));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("bin/broker.mjs: loadBrokerModule は <server dir>/node_modules/@unagents/messenger-broker の exports の import を読む。無ければ投げる", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bantou-broker-mod-"));
  try {
    await assert.rejects(loadBrokerModule(dir), /内蔵 broker を読めない/);
    const pkg = join(dir, "node_modules", "@unagents", "messenger-broker");
    await mkdir(join(pkg, "dist"), { recursive: true });
    await writeFile(join(pkg, "package.json"), JSON.stringify({ name: "@unagents/messenger-broker", type: "module", exports: { ".": { types: "./x.d.ts", import: "./dist/index.mjs" } } }));
    await writeFile(join(pkg, "dist", "index.mjs"), "export async function startBroker() { return { port: 1, id: 'fake', close: async () => {} }; }\n");
    const mod = await loadBrokerModule(dir);
    assert.equal((await mod.startBroker({ port: 0, bind: "127.0.0.1", token: "", discovery: false, stateFile: "x" })).id, "fake");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
