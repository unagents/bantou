import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { gzipSync } from "node:zlib";
import { hostTarget } from "../../../../server/utils/bantou/catalog-prepare";
import { CATALOG_FILE } from "../../../../server/utils/bantou/catalog-store";
import { CENTERS_FILE } from "../../../../server/utils/bantou/centers";
import { startDaemon, type DaemonDeps } from "../../../../server/utils/bantou/daemon";

// daemon の実経路（#82）: 手元のカタログのコピー → 本物の準備（隔離 HTTPS・自己署名）→ ready → SDK の台帳への配置の呼び出し。
// 配置（placeKurocoAgents）は記録用に差し替える。本物の SDK の挙動は agent-bridge の sdk-real-update.test.ts が確かめる。
const ROOT = mkdtempSync(join(tmpdir(), "bantou-daemon-kuroco-place-"));
const FAKE_CLAUDE_VERSION = fileURLToPath(new URL("../../../fixtures/fake-claude-version.sh", import.meta.url));
const NUL = String.fromCharCode(0);
const VERSION = "1.0.0";
const ARCHIVE = "pack-1.0.0.tar.gz";
const target = hostTarget();

function tarOf(entries: { path: string; data: string }[]): Buffer {
  const blocks: Buffer[] = [];
  for (const e of entries) {
    const data = Buffer.from(e.data);
    const h = Buffer.alloc(512);
    h.write(e.path, 0, 100, "utf8");
    h.write(`0000644${NUL}0000000${NUL}0000000${NUL}`, 100);
    h.write(data.length.toString(8).padStart(11, "0") + NUL, 124);
    h.write(`00000000000${NUL}`, 136);
    h.fill(" ", 148, 156);
    h.write("0", 156);
    h.write(`ustar${NUL}00`, 257);
    let sum = 0;
    for (const b of h) sum += b;
    h.write(`${sum.toString(8).padStart(6, "0")}${NUL} `, 148);
    blocks.push(h, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}

const manifest = {
  schemaVersion: 1, pluginId: "synthetic-host", version: VERSION, contractVersion: 1, entrypoint: "plugins/a/index.mjs",
  capabilities: { modes: [{ id: "chat", send: false }], resume: false },
  targets: [target],
  models: [{ id: "m-small", displayName: "Small", default: true }],
  settings: {},
};
const archive = gzipSync(tarOf([
  { path: "index.json", data: JSON.stringify({ schemaVersion: 1, plugins: { "synthetic-host": "plugins/a/manifest.json" } }) },
  { path: "plugins/a/manifest.json", data: JSON.stringify(manifest) },
  { path: "plugins/a/index.mjs", data: "export default { create() { return {} } }\n" },
]));
const sha256 = createHash("sha256").update(archive).digest("hex");

let server: Server;
let origin = "";
let ca = "";
const wait = async (f: () => boolean): Promise<void> => { for (let i = 0; i < 400 && !f(); i++) await new Promise((r) => setTimeout(r, 25)); };

before(async () => {
  const key = join(ROOT, "key.pem");
  const crt = join(ROOT, "cert.pem");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", crt, "-days", "2", "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1,DNS:localhost"], { stdio: "ignore" });
  ca = readFileSync(crt, "utf8");
  const list = JSON.stringify({ schemaVersion: 1, versions: [{ version: VERSION, target, archive: ARCHIVE, sha256, pluginIds: ["synthetic-host"] }] });
  server = createServer({ key: readFileSync(key), cert: ca }, (req, res) => {
    if (req.url === "/dist/versions.json") { res.writeHead(200); res.end(list); }
    else if (req.url === `/dist/${ARCHIVE}`) { res.writeHead(200); res.end(archive); }
    else { res.writeHead(404); res.end(); }
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", () => ok()));
  origin = `https://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  await new Promise<void>((ok) => { server.closeAllConnections?.(); server.close(() => ok()); });
  rmSync(ROOT, { recursive: true, force: true });
});

const stubMcp: DaemonDeps["startMcp"] = async () => ({ port: 1, close: async () => {} });
const fakeClient = ((): NonNullable<DaemonDeps["createClient"]> => (() => ({
  peer: { id: "fake-id" },
  onMessage: () => {},
  connect: async () => {},
  setProtocol: async () => ({ name: "bantou", version: "2.0.0", hash: "h" }),
  unsetProtocol: async () => {},
  send: async () => {},
  close: async () => {},
})) as unknown as NonNullable<DaemonDeps["createClient"]>)();

/** workspace に、登録済みの Center と、その Center のカタログのコピー（enabled の 1 件）を置く。 */
function workspaceOf(name: string): string {
  const dir = join(ROOT, name);
  const ws = join(dir, "ws");
  mkdirSync(ws, { recursive: true });
  writeFileSync(join(ws, CENTERS_FILE), JSON.stringify({ centers: { center: { hosts: ["127.0.0.1"], port: 1, token: "t" } } }));
  writeFileSync(join(ws, CATALOG_FILE), JSON.stringify({
    catalogId: "c", revision: 1, center: "center",
    body: { plugins: [{
      pluginId: "synthetic-host", enabled: true, source: { type: "https", url: `${origin}/dist/versions.json` }, pluginVersion: VERSION,
      artifacts: [{ target, artifactId: ARCHIVE, sha256 }], contractVersion: "1.0.0",
      execution: { modes: ["worker"], startupTimeoutMs: 5000, settingsSchemaVersion: 1 },
    }] },
  }));
  const configPath = join(dir, "config.json");
  writeFileSync(configPath, JSON.stringify({ workspace: ws, broker: { port: 0, bind: "127.0.0.1", discovery: "off" }, mcp: { port: 0, bind: "127.0.0.1" }, session: { claude: FAKE_CLAUDE_VERSION } }));
  return configPath;
}

test("daemon: 手元のカタログの採用版が ready になると、版一覧の URL を source に、採用版のリリース記述・アセット名・sha256 で SDK への配置を 1 回呼ぶ", async () => {
  const calls: { pluginId: string; source: string; releaseUrl: string; asset: string; sha256: string }[] = [];
  const d = await startDaemon(workspaceOf("ok"), {
    machineId: () => "m", startMcp: stubMcp, createClient: fakeClient,
    configureKuroco: () => {},
    catalogCredentials: () => ({ ca }),
    placeKurocoAgents: async (req) => { calls.push({ ...req }); return { agents: ["synthetic"], skipped: false }; },
  });
  try {
    await wait(() => calls.length > 0);
    assert.deepEqual(calls, [{ pluginId: "synthetic-host", source: `${origin}/dist/versions.json`, releaseUrl: `${origin}/dist/releases/${VERSION}.json`, asset: ARCHIVE, sha256 }]);
  } finally {
    await d.stop();
  }
});

test("daemon: SDK への配置が失敗しても（同名が別の URL から登録済み）daemon は止まらず、配置をやり直さない", async () => {
  let n = 0;
  const d = await startDaemon(workspaceOf("taken"), {
    machineId: () => "m", startMcp: stubMcp, createClient: fakeClient,
    configureKuroco: () => {},
    catalogCredentials: () => ({ ca }),
    placeKurocoAgents: async () => { n++; throw Object.assign(new Error("taken"), { code: "agent_name_taken" }); },
  });
  try {
    await wait(() => n > 0);
    assert.equal(n, 1);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(n, 1);
  } finally {
    await d.stop();
  }
});
