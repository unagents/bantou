// 本物の Kuroco の SDK（@kuroco/runtime の kuroco）に対する隔離 fixture（#91）。
// 一時 dir の台帳と、127.0.0.1 の ephemeral port の自己署名 HTTPS だけを使う（既存の台帳・外の通信には触れない）。
// 確かめる事: 版の更新が 1 回の台帳の書き換えで通るのは source が版で変わらない時（リリース形）だけで、版ごとのアーカイブ URL は agent_name_taken になる。
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { kuroco, type SourceAccess } from "@kuroco/runtime";

const ROOT = realpathSync(mkdtempSync(join(tmpdir(), "bantou-kuroco-sdk-real-")));
const MANIFEST = join(ROOT, "sdk", "agents.json");
const NUL = String.fromCharCode(0);
const ASSET = `p-${process.platform}-${process.arch}.tar.gz`;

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
/** 配布アセット。agents は「名前 → 実モデル名」。dropEntry の名前は入口の file を入れない（壊れたアセット）。 */
function packOf(version: string, agents: Record<string, string>, dropEntry?: string): Buffer {
  const names = Object.keys(agents);
  const manifest = { version, agents: Object.fromEntries(names.map((n) => [n, { entry: `${n}/index.mjs`, models: [{ key: "m1", value: agents[n] }], defaultModel: "m1" }])) };
  return gzipSync(tarOf([
    { path: "manifest.json", data: JSON.stringify(manifest) },
    ...names.filter((n) => n !== dropEntry).map((n) => ({ path: `${n}/index.mjs`, data: `// ${n} ${version}` })),
  ]));
}
const sha = (b: Buffer): string => createHash("sha256").update(b).digest("hex");
const codeOf = (e: unknown): unknown => (e as { code?: unknown } | null)?.code;

const routes = new Map<string, Buffer>();
let server: Server;
let origin = "";
let SOURCE = "";
/** リリース形の JSON を差し替える（現在のリリースが指すアーカイブと digest）。 */
const release = (path: string, digest: string): void => {
  routes.set("/repo/p/release.json", Buffer.from(JSON.stringify({ assets: [{ name: ASSET, browser_download_url: `${origin}${path}`, digest: `sha256:${digest}` }] })));
};
const registry = (): string => readFileSync(MANIFEST, "utf8");
const valueOf = (name: string): string | undefined => kuroco.agents[name]?.models[0]?.value;

before(async () => {
  const key = join(ROOT, "key.pem");
  const cert = join(ROOT, "cert.pem");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "1", "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1"], { stdio: "ignore" });
  const ca = readFileSync(cert, "utf8");
  server = createServer({ key: readFileSync(key), cert: ca }, (req, res) => {
    const b = routes.get(req.url ?? "");
    if (!b) { res.writeHead(404).end(); return; }
    res.writeHead(200, { "content-length": b.length }).end(b);
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  origin = `https://127.0.0.1:${(server.address() as AddressInfo).port}`;
  SOURCE = `${origin}/repo/p`;
  kuroco.configure({
    manifestPath: MANIFEST,
    agentsDir: join(ROOT, "sdk", "agents"),
    resolveSourceAccess: async (url: string): Promise<SourceAccess> => (url.startsWith(`${origin}/`) ? { allowed: true, ca } : { allowed: false }),
    resolveReleaseUrl: (repoUrl: string) => `${repoUrl}/release.json`,
  });
});
after(async () => {
  await new Promise<void>((ok) => server.close(() => ok()));
  rmSync(ROOT, { recursive: true, force: true });
});

test("実 SDK: 同じ source（リリース形）から複数のエージェントを 1 回で登録する", async () => {
  const v1 = packOf("0.1.0", { codex: "codex-v1", claude: "claude-v1" });
  routes.set("/dl/v1.tar.gz", v1);
  release("/dl/v1.tar.gz", sha(v1));
  await kuroco.loadAgent(SOURCE);
  assert.deepEqual(kuroco.listAgents(), ["claude", "codex"]);
  assert.equal(valueOf("codex"), "codex-v1");
  assert.equal(valueOf("claude"), "claude-v1");
});

test("実 SDK: 同じ source の版更新は、残る名前を新しい版へ替え、無くなった名前を外し、増えた名前を足す", async () => {
  const v2 = packOf("0.2.0", { codex: "codex-v2", gemini: "gemini-v2" });
  routes.set("/dl/v2.tar.gz", v2);
  release("/dl/v2.tar.gz", sha(v2));
  await kuroco.loadAgent(SOURCE);
  assert.deepEqual(kuroco.listAgents(), ["codex", "gemini"]);
  assert.equal(valueOf("codex"), "codex-v2");
  assert.equal(valueOf("gemini"), "gemini-v2");
});

test("実 SDK: 更新の失敗（digest の不一致）では台帳が 1 byte も変わらない", async () => {
  const prev = registry();
  const v3 = packOf("0.3.0", { codex: "codex-v3" });
  routes.set("/dl/v3.tar.gz", v3);
  release("/dl/v3.tar.gz", "0".repeat(64));
  await assert.rejects(kuroco.loadAgent(SOURCE), (e) => codeOf(e) === "sha256_mismatch");
  assert.equal(registry(), prev);
  assert.equal(valueOf("codex"), "codex-v2");
});

test("実 SDK: 更新の失敗（入口の file が無いアセット）でも台帳が変わらない", async () => {
  const prev = registry();
  const broken = packOf("0.3.1", { codex: "codex-broken", gemini: "gemini-broken" }, "gemini");
  routes.set("/dl/broken.tar.gz", broken);
  release("/dl/broken.tar.gz", sha(broken));
  await assert.rejects(kuroco.loadAgent(SOURCE), (e) => codeOf(e) === "entrypoint_missing");
  assert.equal(registry(), prev);
  assert.deepEqual(kuroco.listAgents(), ["codex", "gemini"]);
});

test("実 SDK: 版ごとのアーカイブ URL（別の source）からの同名は agent_name_taken で、台帳が変わらない", async () => {
  const prev = registry();
  const v3 = packOf("0.3.0", { codex: "codex-v3" });
  routes.set("/dl/v3.tar.gz", v3);
  await assert.rejects(kuroco.loadAgent(`${origin}/dl/v3.tar.gz`, { sha256: sha(v3) }), (e) => codeOf(e) === "agent_name_taken");
  assert.equal(registry(), prev);
  assert.equal(valueOf("codex"), "codex-v2");
});

test("実 SDK: 失敗の後も、同じ source の正しい版へは更新できる", async () => {
  const v3 = packOf("0.3.0", { codex: "codex-v3" });
  release("/dl/v3.tar.gz", sha(v3));
  await kuroco.loadAgent(SOURCE);
  assert.deepEqual(kuroco.listAgents(), ["codex"]);
  assert.equal(valueOf("codex"), "codex-v3");
});
