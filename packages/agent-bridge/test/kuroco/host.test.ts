import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { gzipSync } from "node:zlib";
import type { Target } from "@kuroco/contract";
import { buildKurocoOptions, createKurocoPrepareHost, isAllowedSourceUrl, KUROCO_DEFAULT_LIMITS, type KurocoPrepareHost } from "../../src/kuroco/index.ts";

// 隔離 HTTPS（127.0.0.1 の ephemeral port・自己署名）に版一覧と合成パックの .tar.gz を置く。実秘密・実 API は使わない。
const WORK = join(import.meta.dirname, `host-${process.pid}.test-tmp`);
const NUL = String.fromCharCode(0);
const VERSION = "1.0.0";
const target: Target = { os: process.platform, cpu: process.arch, runtime: (globalThis as { Bun?: unknown }).Bun ? "bun" : "node" } as Target;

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

// パックのルートの中身を tar.gz にする（索引・manifest・ESM の入口）。入口は import されると globalThis に印を付ける。
const manifest = {
  schemaVersion: 1, pluginId: "synthetic-host", version: VERSION, contractVersion: 1, entrypoint: "plugins/a/index.mjs",
  capabilities: { modes: [{ id: "chat", send: false }], resume: false },
  targets: [target],
  models: [{ id: "m-small", displayName: "Small", default: true }, { id: "m-large", displayName: "Large" }],
  settings: {},
};
const packFiles = [
  { path: "index.json", data: JSON.stringify({ schemaVersion: 1, plugins: { "synthetic-host": "plugins/a/manifest.json" } }) },
  { path: "plugins/a/manifest.json", data: JSON.stringify(manifest) },
  { path: "plugins/a/index.mjs", data: "(globalThis.__bantouKurocoLoaded ??= []).push('loaded')\nexport default { create() { return {} } }\n" },
];
const archive = gzipSync(tarOf(packFiles));
const sha256 = createHash("sha256").update(archive).digest("hex");

let server: Server;
let origin = "";
let ca = "";
const hits: string[] = [];
const store = (name: string): string => join(WORK, "store", name);
const hostFor = (name: string, over: Partial<Parameters<typeof buildKurocoOptions>[0]> = {}): KurocoPrepareHost =>
  createKurocoPrepareHost({ storeDir: store(name), allowedOrigins: [origin], credentials: () => ({ ca }), ...over });
const source = (): { versionListUrl: string } => ({ versionListUrl: `${origin}/versions.json` });
const errCode = async (p: Promise<unknown>): Promise<string> => { try { await p; return "no error"; } catch (e) { const x = e as { category?: string; code?: string }; return x.category ? `${x.category}/${x.code}` : String(e); } };

before(async () => {
  mkdirSync(WORK, { recursive: true });
  const key = join(WORK, "key.pem");
  const crt = join(WORK, "cert.pem");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", crt, "-days", "2", "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1,DNS:localhost"], { stdio: "ignore" });
  ca = readFileSync(crt, "utf8");
  const list = JSON.stringify({ schemaVersion: 1, versions: [{ version: VERSION, target, archive: "pack-1.0.0.tar.gz", sha256, pluginIds: ["synthetic-host"] }] });
  server = createServer({ key: readFileSync(key), cert: ca }, (req, res) => {
    hits.push(req.url ?? "");
    if (req.url === "/versions.json") { res.writeHead(200); res.end(list); } else if (req.url === "/pack-1.0.0.tar.gz") { res.writeHead(200); res.end(archive); } else { res.writeHead(404); res.end(); }
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", () => ok()));
  origin = `https://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  await new Promise<void>((ok) => { server.closeAllConnections?.(); server.close(() => ok()); });
  rmSync(WORK, { recursive: true, force: true });
});

describe("Kuroco のホスト接続（準備側）", () => {
  it("既定の limits は 4 項目とも有限の正の整数", () => {
    for (const k of ["maxVersionListBytes", "maxArchiveBytes", "maxExtractedBytes", "maxEntries"] as const) assert.ok(Number.isSafeInteger(KUROCO_DEFAULT_LIMITS[k]) && KUROCO_DEFAULT_LIMITS[k] > 0, k);
  });

  it("inspectSource → preparePlugin → listModels が通り、プラグインのコードは走らない", async () => {
    const host = hostFor("ok");
    assert.equal(existsSync(store("ok")), false, "作っただけでは store を作らない");
    const av = await host.inspectSource(source());
    assert.deepEqual(av.map((x) => x.version), [VERSION]);
    assert.equal(existsSync(store("ok")), false, "inspectSource は store に書かない");
    const p = await host.preparePlugin({ source: source(), version: VERSION, target: av[0]!.target, expectedDigest: sha256 });
    assert.equal(p.info.sha256, sha256);
    assert.deepEqual(p.info.plugins.map((x) => x.pluginId), ["synthetic-host"]);
    assert.deepEqual(JSON.parse(JSON.stringify(p.info)), p.info, "info はシリアライズできる");
    assert.deepEqual(host.listModels(p.ref, "synthetic-host").map((m) => m.id), ["m-small", "m-large"]);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal((globalThis as { __bantouKurocoLoaded?: unknown }).__bantouKurocoLoaded, undefined, "プラグインの入口は import されない");
    assert.ok(existsSync(join(store("ok"), "packs", VERSION)));
  });

  it("許していない配布元・http・userinfo を断り、通信しない", async () => {
    const before = hits.length;
    const host = hostFor("deny");
    const bad = [
      "https://127.0.0.1:1/versions.json", // 一覧の外
      `${origin.replace("https:", "http:")}/versions.json`, // http
      `${origin.replace("https://", "https://user:pw@")}/versions.json`, // userinfo
    ];
    for (const url of bad) assert.notEqual(await errCode(host.inspectSource({ versionListUrl: url })), "no error", url);
    assert.equal(hits.length, before, "断った URL へは接続しない");
    const none = hostFor("deny2", { allowedOrigins: [] });
    assert.notEqual(await errCode(none.inspectSource(source())), "no error");
    assert.equal(hits.length, before);
  });

  it("isAllowedSourceUrl と resolveSourceAccess: 資格は解決窓口からだけ・許した URL にだけ", async () => {
    assert.equal(isAllowedSourceUrl(`${origin}/a`, [origin]), true);
    assert.equal(isAllowedSourceUrl(`${origin}/a`, ["https://other.example"]), false);
    assert.equal(isAllowedSourceUrl("http://127.0.0.1/a", ["http://127.0.0.1"]), false);
    assert.throws(() => buildKurocoOptions({ storeDir: store("x"), allowedOrigins: ["http://h.example"] }));
    assert.throws(() => buildKurocoOptions({ storeDir: "relative", allowedOrigins: [] }));
    const asked: string[] = [];
    const opts = buildKurocoOptions({ storeDir: store("x"), allowedOrigins: [origin], credentials: (u) => { asked.push(u); return { headers: { authorization: "Bearer t" } }; } });
    assert.deepEqual(await opts.resolveSourceAccess("https://evil.example/x"), { allowed: false });
    assert.deepEqual(asked, [], "許していない URL では窓口を呼ばない");
    assert.deepEqual(await opts.resolveSourceAccess(`${origin}/x`), { allowed: true, headers: { authorization: "Bearer t" } });
  });

  it("limits を超えると断る（件数・アーカイブ・版一覧）", async () => {
    const entries = hostFor("lim-entries", { limits: { maxEntries: 1 } });
    assert.equal(await errCode(entries.preparePlugin({ source: source(), version: VERSION, target })), "integrity/too_many_entries");
    const arc = hostFor("lim-archive", { limits: { maxArchiveBytes: 10 } });
    assert.equal(await errCode(arc.preparePlugin({ source: source(), version: VERSION, target })), "fetch/archive_too_large");
    const list = hostFor("lim-list", { limits: { maxVersionListBytes: 10 } });
    assert.equal(await errCode(list.inspectSource(source())), "fetch/version_list_too_large");
  });

  it("資格の窓口が throw したら { allowed: false } と warn（資格を log に出さない）", async () => {
    const warns: string[] = [];
    const opts = buildKurocoOptions({ storeDir: store("x"), allowedOrigins: [origin], logger: { warn: (m) => warns.push(m) },
      credentials: () => { throw new Error("boom secret-token"); } });
    assert.deepEqual(await opts.resolveSourceAccess(`${origin}/x?token=SECRET#frag`), { allowed: false });
    const async_ = buildKurocoOptions({ storeDir: store("x"), allowedOrigins: [origin], credentials: async () => { throw new Error("rej"); } });
    assert.deepEqual(await async_.resolveSourceAccess(`${origin}/y`), { allowed: false });
    assert.equal(warns.length, 1);
    assert.ok(!warns[0]!.includes("SECRET") && !warns[0]!.includes("secret-token") && !warns[0]!.includes("frag"), warns[0]);
  });

  it("limits の不正な値は既定値で上書きせず投げる", () => {
    for (const bad of [undefined, 0, -1, 1.5, Number.NaN, Infinity, 2 ** 60, "10" as unknown as number]) {
      assert.throws(() => buildKurocoOptions({ storeDir: store("x"), allowedOrigins: [], limits: { maxEntries: bad as number } }), /limits\.maxEntries/, String(bad));
    }
    assert.throws(() => buildKurocoOptions({ storeDir: store("x"), allowedOrigins: [], limits: { bogus: 1 } as never }), /bogus/);
    // prototype 上の名前（in では通ってしまう）も未知として弾く。__proto__ は own key にするため JSON.parse で作る
    for (const name of ["toString", "constructor", "hasOwnProperty"]) {
      assert.throws(() => buildKurocoOptions({ storeDir: store("x"), allowedOrigins: [], limits: { [name]: 5 } as never }), new RegExp(`limits\\.${name} は未知`), name);
    }
    assert.throws(() => buildKurocoOptions({ storeDir: store("x"), allowedOrigins: [], limits: JSON.parse('{"__proto__":5}') }), /limits\.__proto__ は未知/);
    assert.equal(buildKurocoOptions({ storeDir: store("x"), allowedOrigins: [], limits: { maxEntries: 7 } }).store.limits.maxEntries, 7);
  });

  it("log は Bantou の logger へ渡る", () => {
    const got: string[] = [];
    const opts = buildKurocoOptions({ storeDir: store("x"), allowedOrigins: [], logger: { warn: (m) => got.push(`w:${m}`), info: (m) => got.push(`i:${m}`) } });
    opts.log({ level: "warn", message: "a" });
    opts.log({ level: "error", message: "b" }); // logger が持たない level は捨てる
    opts.log({ level: "info", message: "c" });
    assert.deepEqual(got, ["w:a", "i:c"]);
  });
});
