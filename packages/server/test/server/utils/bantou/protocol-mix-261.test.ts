// 2.6.0 と 2.6.1 候補の混在を、実 broker・実 client でつないで確かめる（protocol-compat.test.ts と同じ型）。
// 「旧い側」は 2.6.0 の定義（packages/protocol/test/fixtures/v2.6.0/）を setProtocol し、2.6.0 の時点の guard で本文を読む。
// 確かめる事: (1) 2 つの版の定義が同じ broker に並ぶ（PROTOCOL_CONFLICT にならない）。hash は versions.json の記録と同じ、
// (2) 一覧（protocol 絞り）は版を渡さなければ両方、版を渡せばその版だけ、(3) version 2 の選択 + requestId の launch は新旧どちら向きでも本文そのままで launch として読める、
// (4) 断りの report（failed + request-id + refusal-reason、meta 無し）は 2.6.1 の側が readLaunchRefusal で読め、欄の無い 2.6.0 の断りは読まない（ただの failed）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startBroker } from "@unagents/messenger-broker";
import { createMessengerClient } from "@unagents/messenger-client";
import { MESSENGER_PROTOCOL, centerWsUrl, parseServerMessage, readLaunchRefusal } from "@agent-hand/bantou-protocol";
// 2.6.0 の時点の build（型定義は無い）
import * as v260 from "../../../../../protocol/test/fixtures/v2.6.0/guards.js";

const dirNew = fileURLToPath(new URL("../../../../../protocol/messenger", import.meta.url));
const dirOld = fileURLToPath(new URL("../../../../../protocol/test/fixtures/v2.6.0", import.meta.url));
const old = v260 as unknown as { parseServerMessage(t: string): Record<string, unknown> | undefined; readLaunchRefusal?: unknown };
const peerScript = fileURLToPath(new URL("../../../fixtures/peer.mjs", import.meta.url));

const stripWarning = (text: string): string => {
  let t = text;
  while (/^\[agent-messenger warning\][^\n]*\n?/.test(t)) t = t.replace(/^\[agent-messenger warning\][^\n]*\n?/, "");
  return t;
};

const center = { hosts: ["192.168.1.200"], port: 7910, token: "derived" };
const sel2 = { version: 2, pluginId: "codex", modelId: "gpt-5.4", pluginVersion: "1.2.3", catalogRevision: 7 };
const launchV2 = { protocol: "bantou", callType: "invoke", order: "launch", "parent-id": "pm1-cap", prompt: "do it", ws: centerWsUrl(center, center.hosts[0]!), center, agentSelection: sel2, requestId: "req-mix-1" };

type Got = { from_name: string; text: string; meta?: { protocol: string; version: string } | null };
type Decl = { name: string; version: string; hash: string };

async function startPeer(url: string, name: string, protocolDir?: string) {
  const child = spawn(process.execPath, [peerScript, url, name, ...(protocolDir ? [protocolDir] : [])], { stdio: ["pipe", "pipe", "inherit"] });
  const got: Got[] = [];
  let ready: ((v: { protocol?: Decl }) => void) | undefined;
  const readyP = new Promise<{ protocol?: Decl }>((r) => (ready = r));
  createInterface({ input: child.stdout }).on("line", (line) => {
    const v = JSON.parse(line) as Got & { ready?: boolean; protocol?: Decl };
    if (v.ready) ready?.(v);
    else got.push(v);
  });
  const info = await Promise.race([readyP, new Promise<never>((_, rej) => setTimeout(() => rej(new Error(`peer が起動しない: ${name}`)), 15_000))]);
  return {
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

test("混在: 2.6.0 の server と 2.6.1 候補の server を同じ broker に並べる。version 2 の launch はどちら向きも読め、断りの 2 欄は 2.6.1 の側だけが読む", { timeout: 60_000 }, async () => {
  assert.equal(MESSENGER_PROTOCOL.version, "2.6.1", "この試験は今の版が 2.6.1 候補である前提");
  const dir = await mkdtemp(join(tmpdir(), "bantou-mix261-test-"));
  const broker = await startBroker({ port: 0, bind: "127.0.0.1", token: "", discovery: false, stateFile: join(dir, "broker.json") });
  const url = `http://127.0.0.1:${broker.port}`;
  const peers: Array<Awaited<ReturnType<typeof startPeer>>> = [];
  const lister = createMessengerClient({ env: { AGENT_MESSENGER_DISCOVERY: "off" }, name: "lister", brokers: [url], autoStartBroker: false });
  try {
    const oldServer = await startPeer(url, "bantou-server-260", dirOld);
    peers.push(oldServer);
    const newServer = await startPeer(url, "bantou-server-261", dirNew);
    peers.push(newServer);
    const c = await startPeer(url, "bantou-center-x");
    peers.push(c);
    const cap = await startPeer(url, "pm1-cap");
    peers.push(cap);

    // (1) 2 つの版は別の定義として並ぶ。hash は記録と同じ（2.6.0 の定義を書き換えていない）
    const recorded = JSON.parse(await readFile(join(dirNew, "versions.json"), "utf8")) as Record<string, string | string[]>;
    assert.equal(oldServer.protocol?.version, "2.6.0");
    assert.equal(newServer.protocol?.version, "2.6.1");
    assert.equal(oldServer.protocol?.hash, recorded["2.6.0"]);
    assert.equal(newServer.protocol?.hash, recorded["2.6.1"]);
    assert.notEqual(oldServer.protocol?.hash, newServer.protocol?.hash);

    // (2) 一覧: 版を渡さなければ両方、渡せばその版だけ
    await lister.connect();
    const names = async (version?: string): Promise<string[]> => (await lister.listPeers("all", { protocol: "bantou", ...(version ? { version } : {}) })).map((p) => p.name).sort();
    assert.deepEqual(await names(), ["bantou-server-260", "bantou-server-261"]);
    assert.deepEqual(await names("2.6.0"), ["bantou-server-260"]);
    assert.deepEqual(await names("2.6.1"), ["bantou-server-261"]);

    const META_NEW = { protocol: "bantou", version: "2.6.1" };
    const META_OLD = { protocol: "bantou", version: "2.6.0" };
    const body = JSON.stringify(launchV2);

    // (3) 新しい center（meta 2.6.1）→ 2.6.0 の server
    c.send("bantou-server-260", body, META_NEW);
    const m1 = await oldServer.next(1);
    assert.equal(m1.text, body, "server が受ける本文に警告行は付かない");
    assert.deepEqual(m1.meta, META_NEW);
    const l1 = old.parseServerMessage(m1.text);
    assert.equal(l1?.order, "launch");
    assert.equal(l1?.requestId, "req-mix-1");
    assert.deepEqual(l1?.agentSelection, sel2);
    // 旧い center（meta 2.6.0）→ 2.6.1 の server
    c.send("bantou-server-261", body, META_OLD);
    const m2 = await newServer.next(1);
    assert.equal(m2.text, body, "server が受ける本文に警告行は付かない");
    assert.deepEqual(m2.meta, META_OLD);
    const l2 = parseServerMessage(m2.text);
    assert.ok(l2?.order === "launch");
    assert.equal(l2.requestId, "req-mix-1");
    assert.deepEqual(l2.agentSelection, sel2);

    // (4) 断りの report（meta 無し、cap 宛て）。2.6.1 の server は 2 欄を載せ、2.6.0 の server は content だけ
    const refusal261 = { status: "failed", content: "worker を起こさなかった: revision が合わない", "request-id": "req-mix-1", "refusal-reason": "revision-unmatched" };
    newServer.send("pm1-cap", JSON.stringify(refusal261));
    const r1 = JSON.parse(stripWarning((await cap.next(1)).text)) as Record<string, unknown>;
    assert.deepEqual(r1, refusal261, "欄は broker を通っても落ちない");
    assert.deepEqual(readLaunchRefusal(r1), { requestId: "req-mix-1", reason: "revision-unmatched" });
    const refusal260 = { status: "failed", content: "worker を起こさなかった: revision が合わない" };
    oldServer.send("pm1-cap", JSON.stringify(refusal260));
    const r2 = JSON.parse(stripWarning((await cap.next(2)).text)) as Record<string, unknown>;
    assert.equal(readLaunchRefusal(r2), undefined, "欄の無い断りは、ただの failed の report");
    // 2.6.0 の受け手は欄を知らない（guard が無い）。status と content は今まで通り読める
    assert.equal(old.readLaunchRefusal, undefined);
    assert.equal(r1.status, "failed");
    assert.equal(typeof r1.content, "string");
  } finally {
    await lister.close().catch(() => {});
    for (const p of peers) await p.stop().catch(() => {});
    await broker.close().catch(() => {});
    await rm(dir, { recursive: true, force: true });
  }
});
