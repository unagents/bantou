// 本物の Kuroco（@kuroco/runtime の公開 singleton）に対する test（#83）。
// 公開 singleton は取得許可・CA を差し替えられない（試験専用の instance は package の exports に無い）ので、
// 前半は公開 singleton で、通信なしで確かめられる範囲（基点・照会・取得の拒否・配置の失敗）を見る。
// 後半は自己署名 HTTPS での配置を、試験専用の別 instance（createIsolatedSdkForTest。#84 の fixture と同じ形）で確かめる。CA はその instance だけに渡す。
import { describe, it, after, before } from "node:test";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CatalogPlugin } from "@agent-hand/bantou-agent-bridge/contract";
import { createCenterKurocoPort, KurocoError, type KurocoPort } from "../src/kuroco-port.ts";
import { createCenterPluginDistribution } from "../src/plugin-catalog-distribution.ts";

const ROOT = mkdtempSync(join(process.cwd(), ".tmp-real-kuroco-"));
after(() => rmSync(ROOT, { recursive: true, force: true }));
let n = 0;
const dir = (): string => { const d = join(ROOT, `t${n++}`); mkdirSync(d); return d; };
const SHA = "a".repeat(64);

/** 管理用 manifest（<baseDir>/.kuroco/agents.json）を直接置く。 */
const putRegistry = (baseDir: string, agents: Record<string, unknown>): void => {
  mkdirSync(join(baseDir, ".kuroco"), { recursive: true });
  writeFileSync(join(baseDir, ".kuroco", "agents.json"), JSON.stringify({ schemaVersion: 1, agents }));
};

describe("本物の Kuroco（公式 SDK の公開の口）", () => {
  it("baseDir が相対パスなら口を作らない", () => {
    assert.throws(() => createCenterKurocoPort({ baseDir: "relative/dir" }), /絶対パス/);
  });

  it("agents は <baseDir>/.kuroco/agents.json を読み、models は key・value、defaultModel を返す。台帳が無ければ未登録", () => {
    const empty = dir();
    const p0 = createCenterKurocoPort({ baseDir: empty });
    assert.equal(p0.agents["demo"], undefined);

    const d = dir();
    putRegistry(d, {
      demo: {
        source: "https://example.test/demo/a.tar.gz", version: "1.0.0", sha256: SHA, entry: join(d, ".kuroco", "agents", SHA, "index.mjs"),
        models: [{ key: "small", value: "m-small" }, { key: "large", value: "m-large", contextWindow: 200000 }], defaultModel: "large",
      },
    });
    const p = createCenterKurocoPort({ baseDir: d });
    const a = p.agents["demo"]!;
    assert.deepEqual(a.models.map((m) => ({ ...m })), [{ key: "small", value: "m-small" }, { key: "large", value: "m-large", contextWindow: 200000 }]);
    assert.equal(a.defaultModel, "large");
    // 照会の結果に登録元（source・sha256）は出ない（登録名の証明に使えない: #91）。
    assert.equal((a as Record<string, unknown>)["source"], undefined);
    assert.equal((a as Record<string, unknown>)["sha256"], undefined);
    assert.equal(p.agents["other"], undefined);
  });

  it("loadAgent は https 以外の URL と、sha256 の無い archive URL を拒否する（通信しない）", async () => {
    const p = createCenterKurocoPort({ baseDir: dir() });
    await assert.rejects(p.loadAgent("http://example.test/demo/a.tar.gz", { sha256: SHA }), (e) => e instanceof KurocoError);
    await assert.rejects(p.loadAgent("https://example.test/demo/a.tar.gz"), (e) => e instanceof KurocoError);
  });

  it("取得できない時、distribution は failed と理由を出し、ready にしない", async () => {
    const d = dir();
    const dist = createCenterPluginDistribution({ kuroco: createCenterKurocoPort({ baseDir: d }) });
    // 接続できない宛先（127.0.0.1 の port 1）。
    const plugin = {
      pluginId: "demo", enabled: true, source: { type: "https", url: "https://127.0.0.1:1/demo/versions.json" }, pluginVersion: "1.0.0", contractVersion: "1.0.0",
      artifacts: [{ target: dist.target, artifactId: "1.0.0/a.tar.gz", sha256: SHA }],
      execution: { modes: ["worker"], startupTimeoutMs: 30000, settingsSchemaVersion: 1, settings: {} },
    } as never as CatalogPlugin;
    await assert.rejects(dist.prepare(plugin));
    const s = dist.status(plugin)!;
    assert.equal(s.state, "failed");
    assert.ok(s.error && s.error.length > 0);
    assert.doesNotMatch(s.error!, /登録名を証明できない/);
    assert.equal(dist.infoOf(plugin), null);
    assert.equal(createCenterKurocoPort({ baseDir: d }).agents["demo"], undefined);
  });
});

// ---- 試験専用の別 instance と隔離 HTTPS（#84 の catalog-prepare-real-kuroco.test.ts の fixture と同じ形）----
interface IsolatedSdk {
  readonly agents: Record<string, { models: { key: string; value: string }[]; defaultModel: string }>;
  loadAgent(url: string, options?: { sha256?: string }): Promise<void>;
  configure(baseDir: string): void;
}
interface Isolated { sdk: IsolatedSdk; setTestOverrides(config: { resolveSourceAccess?: (url: string) => unknown; resolveReleaseUrl?: (repoUrl: string) => string } | null): void }
const NUL = String.fromCharCode(0);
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
/** 1 つの agent（alpha）を持つ合成 archive。 */
const packOf = (version: string): Buffer => gzipSync(tarOf([
  { path: "manifest.json", data: JSON.stringify({ version, agents: { alpha: { entry: "index.mjs", models: [{ key: "small", value: "m-small" }], defaultModel: "small" } } }) },
  { path: "index.mjs", data: `export const version = ${JSON.stringify(version)};\n` },
]));
const shaOf = (b: Buffer): string => createHash("sha256").update(b).digest("hex");

describe("本物の Kuroco（試験専用の別 instance・隔離 HTTPS）", () => {
  const served = new Map<string, Buffer>();
  let server: Server;
  let origin = "";
  let ca = "";
  let createIsolatedSdkForTest: () => Isolated;

  before(async () => {
    const key = join(ROOT, "key.pem"), crt = join(ROOT, "cert.pem");
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", crt, "-days", "2", "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1,DNS:localhost"], { stdio: "ignore" });
    ca = readFileSync(crt, "utf8");
    server = createServer({ key: readFileSync(key), cert: ca }, (req, res) => {
      const a = served.get(req.url ?? "");
      if (a) { res.writeHead(200); res.end(a); } else { res.writeHead(404); res.end(); }
    });
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", () => ok()));
    origin = `https://127.0.0.1:${(server.address() as AddressInfo).port}`;
    // sdk.js は package の exports に無い（試験専用の口）。file の URL で読む。
    const file = join(import.meta.dirname, "../node_modules/@kuroco/runtime/dist/src/sdk.js");
    ({ createIsolatedSdkForTest } = (await import(pathToFileURL(file).href)) as { createIsolatedSdkForTest: () => Isolated });
  });
  after(async () => {
    await new Promise<void>((ok) => { server.closeAllConnections?.(); server.close(() => ok()); });
  });

  const setup = (allowedSources?: () => readonly string[]) => {
    const d = dir();
    const iso = createIsolatedSdkForTest();
    // repo URL の「現在のリリース」の照会先は、隔離 server の /rel/<owner>/<repo> へ向ける（GitHub へは通信しない）
    iso.setTestOverrides({ resolveSourceAccess: () => ({ allowed: true, ca }), resolveReleaseUrl: (repoUrl) => `${origin}/rel${new URL(repoUrl).pathname}` });
    iso.sdk.configure(d);
    const dist = createCenterPluginDistribution({ kuroco: iso.sdk as never as KurocoPort, ...(allowedSources ? { allowedSources } : {}) });
    const registry = join(d, ".kuroco", "agents.json");
    const placed = (digest: string): boolean => existsSync(join(d, ".kuroco", "agents", digest, "index.mjs"));
    return { d, sdk: iso.sdk, dist, registry, placed };
  };
  const item = (t: ReturnType<typeof setup>, sourceUrl: string, artifactId: string, sha256: string): CatalogPlugin => ({
    pluginId: "synthetic-host", enabled: true, source: { type: "https", url: sourceUrl }, pluginVersion: "1.0.0", contractVersion: "1.0.0",
    artifacts: [{ target: t.dist.target, artifactId, sha256 }],
    execution: { modes: ["worker"], startupTimeoutMs: 30000, settingsSchemaVersion: 1, settings: {} },
  }) as never as CatalogPlugin;

  it("採用版の archive は <baseDir>/.kuroco に配置・登録され、照会に agent が出る。distribution は ready（配置・準備済み）で、登録名は結べないので infoOf は null", async () => {
    const v1 = packOf("1.0.0");
    served.set("/a/pack.tar.gz", v1);
    const t = setup();
    const p = item(t, `${origin}/versions.json`, "a/pack.tar.gz", shaOf(v1));
    await t.dist.prepare(p);
    assert.ok(t.placed(shaOf(v1)));
    assert.ok(readFileSync(t.registry, "utf8").includes(shaOf(v1)));
    assert.equal(t.sdk.agents["alpha"]?.defaultModel, "small");
    assert.deepEqual(t.sdk.agents["alpha"]?.models.map((m) => m.key), ["small"]);
    assert.equal(t.dist.status(p)?.state, "ready");
    assert.equal(t.dist.status(p)!.error, null);
    assert.equal(t.dist.infoOf(p), null);
  });

  it("カタログの sha256 と archive の中身が合わなければ failed（sha256_mismatch）で、何も登録しない", async () => {
    served.set("/d/pack.tar.gz", packOf("1.0.0"));
    const t = setup();
    const p = item(t, `${origin}/versions.json`, "d/pack.tar.gz", "0".repeat(64));
    await assert.rejects(t.dist.prepare(p), /sha256_mismatch/);
    assert.equal(t.dist.status(p)?.state, "failed");
    assert.equal(existsSync(t.registry), false);
  });

  it("許す配布元の一覧に無い origin の成果物は Kuroco に渡さず failed（何も配置しない）", async () => {
    const v1 = packOf("1.0.0");
    served.set("/e/pack.tar.gz", v1);
    const t = setup(() => ["https://example.test/versions.json"]);
    const p = item(t, `${origin}/versions.json`, "e/pack.tar.gz", shaOf(v1));
    await assert.rejects(t.dist.prepare(p), /許した配布元ではない/);
    assert.equal(t.dist.status(p)?.state, "failed");
    assert.equal(existsSync(join(t.d, ".kuroco")), false);
  });

  it("カタログの別項目の配布元の origin にある成果物は取得・配置される（#84 と同じ範囲）", async () => {
    const v1 = packOf("1.0.1");
    served.set("/f/pack.tar.gz", v1);
    const t = setup(() => ["https://example.test/demo/versions.json", `${origin}/other/versions.json`]);
    const p = item(t, "https://example.test/demo/versions.json", `${origin}/f/pack.tar.gz`, shaOf(v1));
    await t.dist.prepare(p);
    assert.ok(t.placed(shaOf(v1)));
  });

  // ---- #91 の反例: 登録の実名・版・由来を、公開の口（返り値・照会）からは得られない ----
  const packWith = (version: string, names: string[]): Buffer => gzipSync(tarOf([
    { path: "manifest.json", data: JSON.stringify({ version, agents: Object.fromEntries(names.map((name) => [name, { entry: "index.mjs", models: [{ key: "small", value: "m-small" }], defaultModel: "small" }])) }) },
    { path: "index.mjs", data: `export const version = ${JSON.stringify(version)};\n` },
  ]));
  const ledgerOf = (file: string): Record<string, { source: string; version: string; sha256: string }> =>
    (JSON.parse(readFileSync(file, "utf8")) as { agents: Record<string, { source: string; version: string; sha256: string }> }).agents;

  it("反例（#91）: 1 回の loadAgent が 2 つの agent を登録しても返り値は無く、照会は models・defaultModel・auth だけで由来・版・hash を出さない（台帳には在る）", async () => {
    const other = packWith("9.9.9", ["other"]);
    const pack = packWith("2.0.0", ["alpha", "beta"]);
    served.set("/g/other.tar.gz", other);
    served.set("/g/pack.tar.gz", pack);
    const t = setup();
    await t.sdk.loadAgent(`${origin}/g/other.tar.gz`, { sha256: shaOf(other) });
    const returned: unknown = await t.sdk.loadAgent(`${origin}/g/pack.tar.gz`, { sha256: shaOf(pack) });
    assert.equal(returned, undefined);
    assert.deepEqual(Object.keys(t.sdk.agents).sort(), ["alpha", "beta", "other"]);
    for (const name of ["alpha", "beta", "other"]) {
      const info = t.sdk.agents[name]!;
      assert.deepEqual(Object.keys(info).sort(), ["auth", "defaultModel", "models"]);
      // auth（0.1.0 で増えた口）は形だけ確かめる。由来・版・hash はここにも出ない
      const auth = info.auth as { schema?: unknown; status?: unknown; authenticate?: unknown };
      assert.ok("schema" in auth);
      assert.equal(typeof auth.status, "function");
      assert.equal(typeof auth.authenticate, "function");
    }
    // 台帳の file には名前ごとの由来・版・hash が在る（公開の口には出ない）
    const ledger = ledgerOf(t.registry);
    for (const name of ["alpha", "beta"]) {
      assert.equal(ledger[name]?.source, `${origin}/g/pack.tar.gz`);
      assert.equal(ledger[name]?.version, "2.0.0");
      assert.equal(ledger[name]?.sha256, shaOf(pack));
    }
    assert.equal(ledger["other"]?.version, "9.9.9");
  });

  it("反例（#91）: 版ごとに URL が変わる更新は、同じ agent 名が別の source として拒否され、台帳は前の版のまま", async () => {
    const v1 = packWith("1.0.0", ["alpha"]);
    const v2 = packWith("1.1.0", ["alpha"]);
    served.set("/h/v1/pack.tar.gz", v1);
    served.set("/h/v2/pack.tar.gz", v2);
    const t = setup();
    await t.sdk.loadAgent(`${origin}/h/v1/pack.tar.gz`, { sha256: shaOf(v1) });
    await assert.rejects(t.sdk.loadAgent(`${origin}/h/v2/pack.tar.gz`, { sha256: shaOf(v2) }), /already registered from another source/);
    const ledger = ledgerOf(t.registry);
    assert.equal(ledger["alpha"]?.source, `${origin}/h/v1/pack.tar.gz`);
    assert.equal(ledger["alpha"]?.version, "1.0.0");
    assert.equal(ledger["alpha"]?.sha256, shaOf(v1));
    // 拒否は台帳の更新の段で起きるので、新しい版の file は配置済みで残る
    assert.ok(t.placed(shaOf(v2)));
  });

  // ---- repo URL（現在のリリースから asset を決める）での更新・同名の拒否・digest 違い ----
  const ASSET = `pack-${process.platform}-${process.arch}.tar.gz`;
  /** 隔離 server の「現在のリリース」の応答を置き換える。digest を省くと、asset に digest の無い応答になる。 */
  const putRelease = (repoPath: string, assetPath: string, digest?: string): void => {
    served.set(`/rel${repoPath}`, Buffer.from(JSON.stringify({ assets: [{ name: ASSET, browser_download_url: `${origin}${assetPath}`, ...(digest !== undefined ? { digest: `sha256:${digest}` } : {}) }] })));
  };

  it("同じ repo URL のまま、現在のリリースの応答が新しい版へ替わると更新される（source は repo URL のまま。新しい版に無い agent は台帳から外れ、前の版の file は残る）", async () => {
    const repo = "https://github.com/acme-update/pack";
    const v1 = packWith("1.0.0", ["alpha", "beta"]);
    const v2 = packWith("1.1.0", ["alpha"]);
    served.set("/u/v1.tar.gz", v1);
    served.set("/u/v2.tar.gz", v2);
    const t = setup();
    putRelease("/acme-update/pack", "/u/v1.tar.gz", shaOf(v1));
    await t.sdk.loadAgent(repo);
    const first = ledgerOf(t.registry);
    assert.deepEqual(Object.keys(first).sort(), ["alpha", "beta"]);
    assert.equal(first["alpha"]?.source, repo);
    assert.equal(first["alpha"]?.version, "1.0.0");
    assert.equal(first["alpha"]?.sha256, shaOf(v1));

    putRelease("/acme-update/pack", "/u/v2.tar.gz", shaOf(v2));
    await t.sdk.loadAgent(repo);
    const second = ledgerOf(t.registry);
    assert.deepEqual(Object.keys(second), ["alpha"]);
    assert.equal(second["alpha"]?.source, repo);
    assert.equal(second["alpha"]?.version, "1.1.0");
    assert.equal(second["alpha"]?.sha256, shaOf(v2));
    assert.deepEqual(Object.keys(t.sdk.agents), ["alpha"]);
    assert.ok(t.placed(shaOf(v1)));
    assert.ok(t.placed(shaOf(v2)));
  });

  it("別の repo URL が同じ agent 名を持つと拒否され、台帳は先の repo の版のまま", async () => {
    const mine = "https://github.com/acme-owner/pack";
    const theirs = "https://github.com/acme-other/pack";
    const a = packWith("1.0.0", ["alpha"]);
    const b = packWith("5.0.0", ["alpha"]);
    served.set("/o/a.tar.gz", a);
    served.set("/o/b.tar.gz", b);
    const t = setup();
    putRelease("/acme-owner/pack", "/o/a.tar.gz", shaOf(a));
    putRelease("/acme-other/pack", "/o/b.tar.gz", shaOf(b));
    await t.sdk.loadAgent(mine);
    await assert.rejects(t.sdk.loadAgent(theirs), /already registered from another source/);
    const ledger = ledgerOf(t.registry);
    assert.deepEqual(Object.keys(ledger), ["alpha"]);
    assert.equal(ledger["alpha"]?.source, mine);
    assert.equal(ledger["alpha"]?.version, "1.0.0");
    assert.equal(ledger["alpha"]?.sha256, shaOf(a));
  });

  it("repo URL で digest が合わない・無い時は登録しない（fail closed）。台帳は前の版のまま、新しい版の file も置かない", async () => {
    const repo = "https://github.com/acme-digest/pack";
    const v1 = packWith("1.0.0", ["alpha"]);
    const v2 = packWith("1.1.0", ["alpha"]);
    const wrong = "b".repeat(64);
    served.set("/d/v1.tar.gz", v1);
    served.set("/d/v2.tar.gz", v2);
    const t = setup();
    putRelease("/acme-digest/pack", "/d/v1.tar.gz", shaOf(v1));
    await t.sdk.loadAgent(repo);
    const unchanged = (): void => {
      const ledger = ledgerOf(t.registry);
      assert.deepEqual(Object.keys(ledger), ["alpha"]);
      assert.equal(ledger["alpha"]?.version, "1.0.0");
      assert.equal(ledger["alpha"]?.sha256, shaOf(v1));
      assert.equal(t.placed(shaOf(v2)), false);
      assert.equal(t.placed(wrong), false);
    };

    // (1) リリースが示す digest と、実際の archive の中身が違う
    putRelease("/acme-digest/pack", "/d/v2.tar.gz", wrong);
    await assert.rejects(t.sdk.loadAgent(repo), /SHA-256 mismatch/);
    unchanged();
    // (2) 呼び出し側の sha256 と、リリースが示す digest が違う（archive は取得しない段で止まる）
    putRelease("/acme-digest/pack", "/d/v2.tar.gz", shaOf(v2));
    await assert.rejects(t.sdk.loadAgent(repo, { sha256: wrong }), /differs from the digest of the release asset/);
    unchanged();
    // (3) リリースに digest が無く、呼び出し側も sha256 を渡さない
    putRelease("/acme-digest/pack", "/d/v2.tar.gz");
    await assert.rejects(t.sdk.loadAgent(repo), /has no digest/);
    unchanged();
  });

  // ---- 既存の照会（agents）だけで「期待する名前（= pluginId）」を確かめる設計の、届く範囲と穴（#91。台帳の file は読まない）----
  const seen = (sdk: { agents: Record<string, unknown> }, name: string): unknown => { const a = sdk.agents[name]; return a === undefined ? undefined : JSON.parse(JSON.stringify(a)); };

  it("穴（#91）: 期待する名前を別の配布物が先に登録していて、今回の archive がその名前を持たない時、load は成功し、照会の結果は前後で変わらない（load の成功と名前の存在だけでは証明にならない）", async () => {
    const other = packWith("9.9.9", ["demo"]);
    const mine = packWith("1.0.0", ["renamed"]);
    served.set("/p/other.tar.gz", other);
    served.set("/p/mine.tar.gz", mine);
    const t = setup();
    await t.sdk.loadAgent(`${origin}/p/other.tar.gz`, { sha256: shaOf(other) });
    const before = seen(t.sdk, "demo");
    assert.notEqual(before, undefined);
    await t.sdk.loadAgent(`${origin}/p/mine.tar.gz`, { sha256: shaOf(mine) });
    assert.deepEqual(seen(t.sdk, "demo"), before);
    assert.deepEqual(Object.keys(t.sdk.agents).sort(), ["demo", "renamed"]);
  });

  it("届く範囲（#91）: 期待する名前が未登録である事を先に見てから load すると、その名前が照会に出る。同じ URL のまま、その名前を持たない中身へ更新すると、名前は照会から消える", async () => {
    const v1 = packWith("1.0.0", ["demo"]);
    const v2 = packWith("1.1.0", ["renamed"]);
    const t = setup();
    assert.equal(seen(t.sdk, "demo"), undefined);
    served.set("/q/pack.tar.gz", v1);
    await t.sdk.loadAgent(`${origin}/q/pack.tar.gz`, { sha256: shaOf(v1) });
    assert.notEqual(seen(t.sdk, "demo"), undefined);
    served.set("/q/pack.tar.gz", v2);
    await t.sdk.loadAgent(`${origin}/q/pack.tar.gz`, { sha256: shaOf(v2) });
    assert.equal(seen(t.sdk, "demo"), undefined);
    assert.deepEqual(Object.keys(t.sdk.agents), ["renamed"]);
  });

  // ---- 公開 singleton での成功経路（#83・#91）----
  // 公開 singleton は CA を差し替えられないので、この file の before が作った自己署名の証明書を NODE_EXTRA_CA_CERTS で渡した子 process で流す。
  // 証明書と子 script は一時 dir（ROOT）に毎回作り、commit しない。model は同梱の @kuroco/contract の defineModel で作った合成モデル（実 plugin の message の流れは見ない）。
  it("公開 singleton（子 process）: Center の prepare → ready → registeredAgents → createAgent → 合成モデルの生成。同じ基点の別 instance は同じ登録を見て、別基点では見えず createAgent は失敗する", async () => {
    const contractUrl = pathToFileURL(join(import.meta.dirname, "../node_modules/@kuroco/contract/dist/src/index.js")).href;
    const distUrl = pathToFileURL(join(import.meta.dirname, "../src/plugin-catalog-distribution.ts")).href;
    const sdkUrl = pathToFileURL(join(import.meta.dirname, "../node_modules/@kuroco/runtime/dist/src/sdk.js")).href;
    const pack = gzipSync(tarOf([
      { path: "manifest.json", data: JSON.stringify({ version: "1.0.0", agents: { alpha: { entry: "index.mjs", models: [{ key: "small", value: "m-small" }], defaultModel: "small" } } }) },
      { path: "index.mjs", data: `import { defineModel } from ${JSON.stringify(contractUrl)};\nexport const small = defineModel((options) => ({ async query(input, context) { globalThis.__bantouPublicSingleton83 = { cwd: options.cwd ?? null }; }, async abort() {} }));\n` },
    ]));
    served.set("/s/pack.tar.gz", pack);
    const dirA = dir(), dirB = dir();
    const script = join(ROOT, "public-singleton.mjs");
    writeFileSync(script, `
import { existsSync } from "node:fs";
import { join } from "node:path";
import { kuroco } from "@kuroco/runtime";
import { createCenterPluginDistribution } from ${JSON.stringify(distUrl)};
const { createIsolatedSdkForTest } = await import(${JSON.stringify(sdkUrl)});
const a = JSON.parse(process.env.BANTOU_TEST_ARGS);
const out = {};
kuroco.configure(a.dirA);
out.before = kuroco.listAgents();
const dist = createCenterPluginDistribution({ kuroco });
const p = {
  pluginId: "synthetic-host", enabled: true, source: { type: "https", url: a.origin + "/versions.json" }, pluginVersion: "1.0.0", contractVersion: "1.0.0",
  artifacts: [{ target: dist.target, artifactId: "s/pack.tar.gz", sha256: a.sha256 }],
  execution: { modes: ["worker"], startupTimeoutMs: 30000, settingsSchemaVersion: 1, settings: {} },
};
await dist.prepare(p);
out.state = dist.status(p)?.state ?? null;
out.info = dist.infoOf(p);
out.placed = existsSync(join(a.dirA, ".kuroco", "agents", a.sha256, "index.mjs"));
out.listed = kuroco.listAgents();
out.registered = dist.registeredAgents().map((r) => ({ agentName: r.agentName, models: r.models.map((m) => ({ ...m })), defaultModel: r.defaultModel }));
const ex = await kuroco.createAgent("alpha", { cwd: a.dirA });
out.modelKeys = Object.keys(ex);
const model = ex.small();
out.modelShape = [typeof model.query, typeof model.abort];
let count = 0;
for await (const _ of model.query({ prompt: "ping" })) count++;
out.messages = count;
out.pluginSaw = globalThis.__bantouPublicSingleton83 ?? null;
const iso = createIsolatedSdkForTest().sdk;
iso.configure(a.dirA);
out.isoSameBase = iso.listAgents();
iso.configure(a.dirB);
out.isoOtherBase = iso.listAgents();
kuroco.configure(a.dirB);
out.otherBaseListed = kuroco.listAgents();
out.otherBaseRegistered = dist.registeredAgents().length;
out.otherBaseCreate = await kuroco.createAgent("alpha", {}).then(() => "resolved", (e) => String(e instanceof Error ? e.message : e));
kuroco.configure(a.dirA);
out.backListed = kuroco.listAgents();
console.log(JSON.stringify(out));
`);
    const { stdout } = await promisify(execFile)(process.execPath, ["--import", "tsx", script], {
      env: { ...process.env, NODE_EXTRA_CA_CERTS: join(ROOT, "cert.pem"), BANTOU_TEST_ARGS: JSON.stringify({ origin, sha256: shaOf(pack), dirA, dirB }) },
      timeout: 50000,
    });
    const r = JSON.parse(stdout.trim().split("\n").at(-1)!) as Record<string, unknown>;
    // 1. 配置前は空。prepare で ready・配置済み。登録名は結べないので infoOf は null。
    assert.deepEqual(r["before"], []);
    assert.equal(r["state"], "ready");
    assert.equal(r["info"], null);
    assert.equal(r["placed"], true);
    // 2. 公開 singleton の照会と Center の registeredAgents。
    assert.deepEqual(r["listed"], ["alpha"]);
    assert.deepEqual(r["registered"], [{ agentName: "alpha", models: [{ key: "small", value: "m-small" }], defaultModel: "small" }]);
    // 3. createAgent → 合成モデルの生成。plugin 側には渡した cwd が届く。
    assert.deepEqual(r["modelKeys"], ["small"]);
    assert.deepEqual(r["modelShape"], ["function", "function"]);
    assert.equal(r["messages"], 0);
    assert.deepEqual(r["pluginSaw"], { cwd: dirA });
    // 4. 対照: 同じ基点の別 instance は同じ登録を見る。別基点では見えず、createAgent は失敗する。基点を戻すと再び見える。
    assert.deepEqual(r["isoSameBase"], ["alpha"]);
    assert.deepEqual(r["isoOtherBase"], []);
    assert.deepEqual(r["otherBaseListed"], []);
    assert.equal(r["otherBaseRegistered"], 0);
    assert.match(String(r["otherBaseCreate"]), /not registered/);
    assert.deepEqual(r["backListed"], ["alpha"]);
  });
});
