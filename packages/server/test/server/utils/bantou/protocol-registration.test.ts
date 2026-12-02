import { test } from "node:test";
import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startBroker } from "@unagents/messenger-broker";
import { createMessengerClient } from "@unagents/messenger-client";
import { MESSENGER_PROTOCOL } from "@agent-hand/bantou-protocol";

const peerScript = fileURLToPath(new URL("../../../fixtures/peer.mjs", import.meta.url));
const protocolDir = fileURLToPath(new URL("../../../../../protocol/messenger", import.meta.url));

test("setProtocol で登録でき、listPeers(protocol) で発見され、meta 付きで届く", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bantou-protocol-test-"));
  const broker = await startBroker({
    port: 0,
    bind: "127.0.0.1",
    token: "",
    discovery: false,
    stateFile: join(dir, "broker.json"),
  });
  const url = `http://127.0.0.1:${broker.port}`;
  // broker は 1 process につき 1 peer しか持てない（同じ pid・hostname の register は前の peer を消す）。center 役は別 process（test/fixtures/peer.mjs）
  const server = createMessengerClient({
    env: { AGENT_MESSENGER_DISCOVERY: "off" },
    name: "bantou-server",
    brokers: [url],
    autoStartBroker: false,
  });
  // 発見は登録の要らない /list-peers を直に引く（center 役の process は名前で送るだけ）
  const listByProtocol = async (): Promise<Array<{ name: string; protocols?: Array<{ version: string }> }>> => {
    const r = await fetch(`${url}/list-peers`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ scope: "all", protocol: "bantou" }) });
    return (await r.json()) as Array<{ name: string; protocols?: Array<{ version: string }> }>;
  };
  let center: ChildProcess | undefined;
  try {
    await server.connect();
    const info = await server.setProtocol(protocolDir);
    assert.equal(info.name, MESSENGER_PROTOCOL.protocol);
    assert.equal(info.version, MESSENGER_PROTOCOL.version);
    // 実 client / broker が登録した hash が、protocol の versions.json に記録した hash と一致する（記録の計算が登録と同じことの確認）
    const recorded = JSON.parse(readFileSync(join(protocolDir, "versions.json"), "utf8")) as Record<string, string>;
    assert.equal(info.hash, recorded[info.version]);

    const found = await listByProtocol();
    assert.deepEqual(found.map((p) => p.name), ["bantou-server"]);
    assert.equal(found[0].protocols?.[0]?.version, MESSENGER_PROTOCOL.version);

    const got = new Promise<{ text: string; meta?: { protocol: string; version: string } | null }>((resolve) => {
      server.onMessage((m) => resolve(m));
    });
    center = spawn(process.execPath, [peerScript, url, "bantou-center"], { stdio: ["pipe", "pipe", "inherit"] });
    const ready = new Promise<void>((resolve) => {
      createInterface({ input: center!.stdout! }).on("line", (line) => {
        if ((JSON.parse(line) as { ready?: boolean }).ready) resolve();
      });
    });
    await Promise.race([ready, new Promise<never>((_, rej) => setTimeout(() => rej(new Error("center 役の peer が起動しない")), 20_000))]);
    center.stdin!.write(JSON.stringify({ to: "bantou-server", text: "hi", meta: { protocol: "bantou", version: MESSENGER_PROTOCOL.version } }) + "\n");
    const m = await Promise.race([got, new Promise<never>((_, rej) => setTimeout(() => rej(new Error("timeout")), 10_000))]);
    assert.deepEqual(m.meta, { protocol: "bantou", version: MESSENGER_PROTOCOL.version });

    await server.unsetProtocol();
    assert.deepEqual(await listByProtocol(), []);
  } finally {
    if (center) {
      const c = center;
      await new Promise<void>((r) => {
        c.once("exit", () => r());
        c.stdin!.end();
        setTimeout(() => c.kill("SIGKILL"), 3000).unref();
      });
    }
    await server.close().catch(() => {});
    await broker.close().catch(() => {});
    await rm(dir, { recursive: true, force: true });
  }
});
