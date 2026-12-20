// 版の違う組（protocol 2.0.0 と今の版）を、実 broker・実 client でつないだ時の動き（設計 docs/design/protocol-center-endpoint.md の 3.1・3.2）。
// 「旧い server」は 2.0.0 の定義（packages/protocol/test/fixtures/v2.0.0/ の protocol.json・PROTOCOL.md）を setProtocol し、2.0.0 の時点の guard で本文を読む。
// 確かめる事: (1) 別の版の定義を同じ broker に並べられる（PROTOCOL_CONFLICT にならない）、(2) 版の違う meta で送っても、server が受ける本文に警告行が付かない（JSON のまま読める）、
// (3) server の返事に警告行が付いても center は外して読める、(4) center の一覧（protocol 絞り）には両方の版が出る。
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startBroker } from "@unagents/messenger-broker";
import { MESSENGER_PROTOCOL } from "@agent-hand/bantou-protocol";
import { createMessengerClient } from "@unagents/messenger-client";
import { MESSENGER_PROTOCOL, centerWsUrl, parseCenterInfoRequest, parseServerInfoReply, parseServerMessage } from "@agent-hand/bantou-protocol";
// 2.0.0 の時点の build（origin/develop cb09a78 の dist。型定義は無い）
import * as v200 from "../../../../../protocol/test/fixtures/v2.0.0/guards.js";

const dirNew = fileURLToPath(new URL("../../../../../protocol/messenger", import.meta.url));
const dirOld = fileURLToPath(new URL("../../../../../protocol/test/fixtures/v2.0.0", import.meta.url));
const old = v200 as { parseServerMessage(t: string): Record<string, unknown> | undefined; parseServerInfoReply(t: string): unknown };

/** center が警告行を外す処理（packages/center/src/server-link.ts の stripWarning と同じ）。 */
const stripWarning = (text: string): string => {
  let t = text;
  while (/^\[agent-messenger warning\][^\n]*\n?/.test(t)) t = t.replace(/^\[agent-messenger warning\][^\n]*\n?/, "");
  return t;
};

const center = { hosts: ["192.168.1.200", "100.64.0.9"], port: 7910, token: "derived" };
const launch200 = { protocol: "bantou", callType: "invoke", order: "launch", "parent-id": "pm1-cap", prompt: "do it", ws: centerWsUrl(center, center.hosts[0]!) };
const launch210 = { ...launch200, center };
const centerInfo = { protocol: "bantou", callType: "status", order: "center-info", center };

const peerScript = fileURLToPath(new URL("../../../fixtures/peer.mjs", import.meta.url));

type Got = { from_name: string; text: string; meta?: { protocol: string; version: string } | null };

/** 別 process の peer（broker は 1 process につき 1 peer。server 役は protocolDir を渡して setProtocol する）。 */
async function startPeer(url: string, name: string, protocolDir?: string) {
  const child = spawn(process.execPath, [peerScript, url, name, ...(protocolDir ? [protocolDir] : [])], { stdio: ["pipe", "pipe", "inherit"] });
  const got: Got[] = [];
  let ready: ((v: { protocol?: { name: string; version: string; hash: string } }) => void) | undefined;
  const readyP = new Promise<{ protocol?: { name: string; version: string; hash: string } }>((r) => (ready = r));
  createInterface({ input: child.stdout }).on("line", (line) => {
    const v = JSON.parse(line) as Got & { ready?: boolean; protocol?: { name: string; version: string; hash: string } };
    if (v.ready) ready?.(v);
    else got.push(v);
  });
  const info = await Promise.race([readyP, new Promise<never>((_, rej) => setTimeout(() => rej(new Error(`peer が起動しない: ${name}`)), 15_000))]);
  return {
    got,
    protocol: info.protocol,
    send: (to: string, text: string, meta?: { protocol: string; version: string }): void => void child.stdin.write(JSON.stringify({ to, text, meta: meta ?? null }) + "\n"),
    next: async (n: number): Promise<Got> => {
      const end = Date.now() + 10_000;
      while (got.length < n) {
        if (Date.now() > end) throw new Error(`timeout: ${name} #${n}`);
        await new Promise((r) => setTimeout(r, 20));
      }
      return got[n - 1]!;
    },
    stop: async (): Promise<void> => {
      child.stdin.end();
      await new Promise((r) => child.once("exit", r));
    },
  };
}

test("互換: 旧い server（2.0.0）と新しい server（今の版 2.4.0）を同じ broker に並べ、新旧の center から送る。本文に警告行は付かず、どの組も launch として読める", { timeout: 60_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "bantou-compat-test-"));
  const broker = await startBroker({ port: 0, bind: "127.0.0.1", token: "", discovery: false, stateFile: join(dir, "broker.json") });
  const url = `http://127.0.0.1:${broker.port}`;
  const peers: Array<Awaited<ReturnType<typeof startPeer>>> = [];
  // 一覧を見るための client（この process の 1 peer）
  const lister = createMessengerClient({ env: { AGENT_MESSENGER_DISCOVERY: "off" }, name: "lister", brokers: [url], autoStartBroker: false });
  try {
    const oldServer = await startPeer(url, "bantou-server-old", dirOld);
    peers.push(oldServer);
    const newServer = await startPeer(url, "bantou-server-new", dirNew);
    peers.push(newServer);
    const c = await startPeer(url, "bantou-center-x");
    peers.push(c);
    // (1) 別の版は別の定義として並ぶ（PROTOCOL_CONFLICT にならない）
    assert.equal(oldServer.protocol?.version, "2.0.0");
    assert.equal(newServer.protocol?.version, MESSENGER_PROTOCOL.version);
    assert.equal(newServer.protocol?.version, MESSENGER_PROTOCOL.version);
    assert.notEqual(oldServer.protocol?.hash, newServer.protocol?.hash);
    // (4) center の一覧（protocol 絞り）は版を見ない: 両方出る
    await lister.connect();
    const listed = await lister.listPeers("all", { protocol: "bantou" });
    assert.deepEqual(listed.map((p) => `${p.name}@${p.protocols?.[0]?.version}`).sort(), ["bantou-server-new@2.5.0", "bantou-server-old@2.0.0"]);

    const META_NEW = { protocol: "bantou", version: MESSENGER_PROTOCOL.version };
    const META_OLD = { protocol: "bantou", version: "2.0.0" };

    // 新しい center（meta 2.4.0）→ 旧い server（2.0.0）: center 入りの launch を、本文そのまま（警告行なし）で受け、ws 1 個で動く
    c.send("bantou-server-old", JSON.stringify(launch210), META_NEW);
    const m1 = await oldServer.next(1);
    assert.equal(m1.text, JSON.stringify(launch210), "server が受ける本文に警告行は付かない");
    assert.deepEqual(m1.meta, META_NEW);
    const l1 = old.parseServerMessage(m1.text);
    assert.equal(l1?.order, "launch");
    assert.equal(l1?.ws, launch200.ws);
    // center-info は旧い server には知らない形（無視する）
    c.send("bantou-server-old", JSON.stringify(centerInfo), META_NEW);
    const m2 = await oldServer.next(2);
    assert.equal(m2.text, JSON.stringify(centerInfo));
    assert.equal(old.parseServerMessage(m2.text), undefined);

    // 旧い center（meta 2.0.0）→ 新しい server（2.4.0）: center の無い launch を launch として読む（ws だけ）
    c.send("bantou-server-new", JSON.stringify(launch200), META_OLD);
    const m3 = await newServer.next(1);
    assert.equal(m3.text, JSON.stringify(launch200), "server が受ける本文に警告行は付かない");
    const l3 = parseServerMessage(m3.text);
    assert.ok(l3?.order === "launch" && l3.center === undefined && l3.ws === launch200.ws);

    // 新しい center → 新しい server
    c.send("bantou-server-new", JSON.stringify(launch210), META_NEW);
    const l4 = parseServerMessage((await newServer.next(2)).text);
    assert.ok(l4?.order === "launch");
    assert.deepEqual(l4.center, center);

    // (3) server の返事（meta は server の版）。center は警告行を外して読む（付いても付かなくても読める）
    const reply = JSON.stringify({ protocol: "bantou", callType: "status", order: "server-info", version: "0.7.0" });
    oldServer.send("bantou-center-x", reply, META_OLD);
    assert.equal(parseServerInfoReply(stripWarning((await c.next(1)).text))?.version, "0.7.0");
    newServer.send("bantou-center-x", reply, META_NEW);
    assert.equal(parseServerInfoReply(stripWarning((await c.next(2)).text))?.version, "0.7.0");
    // 新しい server の聞き直し（center-info、center 無し）も読める。旧い center（2.0.0）は server-info の答えと取り違えない
    const ask = JSON.stringify({ protocol: "bantou", callType: "status", order: "center-info" });
    newServer.send("bantou-center-x", ask, META_NEW);
    const m7 = stripWarning((await c.next(3)).text);
    assert.ok(parseCenterInfoRequest(m7));
    assert.equal(old.parseServerInfoReply(m7), undefined);
  } finally {
    await lister.close().catch(() => {});
    for (const p of peers) await p.stop().catch(() => {});
    await broker.close().catch(() => {});
    await rm(dir, { recursive: true, force: true });
  }
});
