// OS 別の公開（#276。scripts/release/）: linux と mac のどちらが先でも、もう片方を待たず・壊さずに出せる事を、偽の GitHub と手元の npm registry で確かめる。
// 本物の GitHub・npm へは通信しない（gh は関数で差し替え、npm は 127.0.0.1 の registry だけを見る）。鍵は実行時に作る使い捨て。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
// @ts-expect-error 型の無い script
import { applyRelease, assetNames, checkArtifacts, planRelease } from "../../../scripts/release/center-assets.mjs";
// @ts-expect-error 型の無い script
import { publishNpm } from "../../../scripts/release/publish-center-npm.mjs";
import { createFetchUpdate, LINUX_DOWNLOAD_PREFIX, LINUX_LATEST_URL } from "../src/update-fetch.js";

type Os = "linux" | "mac";
const hex = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const OLD = "0.2.0";
const NEW = "0.2.1";
const SHA: Record<string, string> = { "0.1.9": "9".repeat(40), [OLD]: "a".repeat(40), [NEW]: "b".repeat(40) };
const quiet = { log: () => {}, retryMs: 1 };

/** Tauri updater の署名を作る使い捨ての鍵（update-fetch.test.ts と同じ作り方）。 */
function makeKey() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  const id = randomBytes(8);
  const wrap = (lines: string[]) => Buffer.from(lines.join("\n") + "\n").toString("base64");
  return {
    pubkey: wrap(["untrusted comment: test key", Buffer.concat([Buffer.from("Ed"), id, raw]).toString("base64")]),
    sign(data: Uint8Array) {
      const sig = sign(null, createHash("blake2b512").update(data).digest(), privateKey);
      const trusted = "timestamp:0\tfile:x";
      return wrap([
        "untrusted comment: test signature",
        Buffer.concat([Buffer.from("ED"), id, sig]).toString("base64"),
        `trusted comment: ${trusted}`,
        sign(null, Buffer.concat([sig, Buffer.from(trusted)]), privateKey).toString("base64"),
      ]);
    },
  };
}

interface Asset { name: string; digest: string; state: string; body: Buffer }
interface Release { tag_name: string; draft: boolean; prerelease: boolean; assets: Asset[] }

/** 偽の GitHub。知らない command は test を落とす。 */
class FakeGitHub {
  tags = new Map<string, string>();
  releases: Release[] = [];
  latest: string | null = null;
  writes: string[] = [];
  /** この名前の asset の upload を 1 度だけ落とす。 */
  failUpload: string | null = null;
  /** 読み取りを HTTP 500 にする path の一部。 */
  breakRead: string | null = null;

  find = (tag: string) => this.releases.find((r) => r.tag_name === tag);

  gh = (args: string[]) => {
    const ok = (v: unknown) => ({ status: 0, stdout: typeof v === "string" ? v : JSON.stringify(v), stderr: "" });
    const ng = (stderr: string) => ({ status: 1, stdout: "", stderr });
    const [a, b, c] = args as [string, string, string];
    if (a === "api") {
      const path = b.replace("repos/unagents/bantou/", "");
      if (this.breakRead && path.includes(this.breakRead)) return ng("gh: Server Error (HTTP 500)");
      let m: RegExpExecArray | null;
      if ((m = /^git\/ref\/tags\/(.+)$/.exec(path))) return this.tags.has(m[1]!) ? ok({ object: { type: "commit", sha: this.tags.get(m[1]!) } }) : ng("gh: Not Found (HTTP 404)");
      if ((m = /^contents\/packages\/desktop\/package\.json\?ref=(.+)$/.exec(path))) {
        const version = Object.keys(SHA).find((v) => SHA[v] === m![1]);
        return version ? ok({ content: Buffer.from(JSON.stringify({ version })).toString("base64") }) : ng("gh: No commit found (HTTP 404)");
      }
      if (path.startsWith("releases?")) return ok(this.releases.map((r) => JSON.stringify({ ...r, assets: r.assets.map(({ name, digest, state }) => ({ name, digest, state })) })).join("\n"));
      if (path === "releases/latest") return this.latest ? ok({ tag_name: this.latest }) : ng("gh: Not Found (HTTP 404)");
    }
    if (a === "release") {
      this.writes.push(args.join(" "));
      const files = args.slice(3).filter((x) => x.startsWith("/"));
      assert.ok(!args.includes("--clobber"), "既存の asset を上書きしない");
      if (b === "create") {
        assert.equal(this.find(c), undefined);
        const target = args.find((x) => x.startsWith("--target="))?.slice(9);
        assert.ok(target ? !this.tags.has(c) : args.includes("--verify-tag") && this.tags.has(c));
        if (files.some((f) => basename(f) === this.failUpload)) return (this.failUpload = null), ng("upload failed");
        if (target) this.tags.set(c, target);
        this.releases.push({ tag_name: c, draft: false, prerelease: false, assets: files.map(asset) });
        if (!args.includes("--latest=false")) this.latest = c; // 本物も、省くと Latest が動きうる
        return ok("");
      }
      if (b === "upload") {
        for (const f of files) {
          if (basename(f) === this.failUpload) return (this.failUpload = null), ng("upload failed");
          assert.ok(!this.find(c)!.assets.some((x) => x.name === basename(f)));
          this.find(c)!.assets.push(asset(f));
        }
        return ok("");
      }
      if (b === "edit" && args.includes("--latest")) return (this.latest = c), ok("");
    }
    throw new Error(`偽の gh が知らない command: ${args.join(" ")}`);
  };
}
function asset(path: string): Asset {
  const body = readFileSync(path);
  return { name: basename(path), digest: `sha256:${hex(body)}`, state: "uploaded", body };
}

function world(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "release-by-os-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const key = makeKey();
  const hub = new FakeGitHub();

  /** 成果物の dir を作る。salt を変えると、同じ版の build し直し（中身が違う）になる。 */
  const build = (os: Os, version: string, o: { sha?: string; salt?: string; dirty?: boolean } = {}) => {
    const dir = mkdtempSync(join(root, `${os}-`));
    const put = (name: string, body: string | Buffer) => writeFileSync(join(dir, name), body);
    const salt = o.salt ?? "";
    if (os === "linux") {
      const files = ["x64", "arm64"].map((arch) => {
        const filename = `bantou-center-${version}-linux-${arch}`;
        const body = Buffer.from(`center ${version} ${arch}${salt}`);
        put(filename, body);
        return { os: "linux", arch, filename, sha256: hex(body), size: body.length };
      });
      const manifest = Buffer.from(JSON.stringify({ version, commit: o.sha ?? SHA[version], dirty: o.dirty ?? false, files }));
      put("manifest.json", manifest);
      put("manifest.json.sig", key.sign(manifest));
      put("SHA256SUMS", files.map((f) => `${f.sha256}  ${f.filename}\n`).join(""));
    } else {
      const tar = Buffer.from(`app ${version}${salt}`);
      const signature = key.sign(tar);
      put(`bantou_${version}_aarch64.dmg`, `dmg ${version}${salt}`);
      put("bantou.app.tar.gz", tar);
      put("bantou.app.tar.gz.sig", signature);
      put("latest.json", JSON.stringify({ version, platforms: { "darwin-aarch64": { signature, url: `https://github.com/unagents/bantou/releases/download/v${version}/bantou.app.tar.gz` } } }));
    }
    return dir;
  };
  const release = async (os: Os, version: string, dir: string, sha = SHA[version]) => {
    const assets = checkArtifacts({ os, version, sha, dir, pubkey: key.pubkey });
    const plan = planRelease({ os, version, sha, assets, gh: hub.gh });
    await applyRelease({ os, version, sha, assets, plan, gh: hub.gh, ...quiet });
    return plan;
  };

  /** Desktop の updater が読む latest.json の版と、Mac の Center（update_release.rs）が探す dmg。 */
  const macSees = () => {
    const r = hub.find(hub.latest!)!;
    const json = r.assets.find((a) => a.name === "latest.json");
    assert.ok(json, "Latest の release に latest.json が在る");
    const version = JSON.parse(json.body.toString()).version as string;
    assert.equal(r.tag_name, `v${version}`);
    assert.match(r.assets.find((a) => a.name === `bantou_${version}_aarch64.dmg`)?.digest ?? "", /^sha256:[0-9a-f]{64}$/);
    return version;
  };
  /** 既存の Linux の更新（update-fetch.ts。GitHub の Latest を読む）。本物の code を偽の答えに当てる。 */
  const oldLinuxUpdater = async (currentVersion: string) => {
    const find = createFetchUpdate({
      pubkey: key.pubkey, dir: join(root, "incoming"), os: "linux", arch: "x64", currentVersion,
      fetch: async (url) => {
        if (url === LINUX_LATEST_URL) {
          const r = hub.find(hub.latest!)!;
          return new Response(JSON.stringify({ tag_name: r.tag_name, assets: r.assets.map((a) => ({ name: a.name, browser_download_url: `${LINUX_DOWNLOAD_PREFIX}${r.tag_name}/${a.name}` })) }));
        }
        const [tag, name] = url.slice(LINUX_DOWNLOAD_PREFIX.length).split("/");
        const a = hub.find(tag!)?.assets.find((x) => x.name === name);
        return a ? new Response(new Uint8Array(a.body)) : new Response("", { status: 404 });
      },
    });
    return (await find()).version;
  };
  return { root, key, hub, build, release, macSees, oldLinuxUpdater };
}

/** 両 OS が揃った旧版が Latest、という今の状態から始める。 */
async function withOld(t: TestContext) {
  const w = world(t);
  await w.release("linux", OLD, w.build("linux", OLD));
  await w.release("mac", OLD, w.build("mac", OLD));
  assert.equal(w.hub.latest, `v${OLD}`);
  w.hub.writes.length = 0;
  return w;
}
const names = (w: { hub: FakeGitHub }, v: string) => w.hub.find(`v${v}`)!.assets.map((a) => a.name).sort();
const both = (v: string) => [...assetNames("linux", v), ...assetNames("mac", v)].sort();

test("linux が先: mac は旧版のまま動き、後から同じ tag へ mac を足すと新版になる", async (t) => {
  const w = await withOld(t);
  await w.release("linux", NEW, w.build("linux", NEW));
  assert.deepEqual(names(w, NEW), assetNames("linux", NEW).sort());
  assert.equal(w.hub.tags.get(`v${NEW}`), SHA[NEW]);
  assert.equal(w.hub.latest, `v${OLD}`);
  assert.equal(w.macSees(), OLD);
  // 既知の制限: 既存の Linux の更新は Latest（旧版）を読むので、mac が出るまで新版を見つけない
  await assert.rejects(w.oldLinuxUpdater(OLD), /新しくない/);

  const linux = new Map(w.hub.find(`v${NEW}`)!.assets.map((a) => [a.name, a.digest]));
  await w.release("mac", NEW, w.build("mac", NEW));
  assert.deepEqual(names(w, NEW), both(NEW));
  assert.equal(w.macSees(), NEW);
  for (const [name, digest] of linux) assert.equal(w.hub.find(`v${NEW}`)!.assets.find((a) => a.name === name)!.digest, digest);
  assert.equal(await w.oldLinuxUpdater(OLD), NEW);
  assert.deepEqual(names(w, OLD), both(OLD)); // 旧版の配布物は残る
});

test("mac が先: 新版を出せて、後から linux を足しても Latest は動かない", async (t) => {
  const w = await withOld(t);
  await w.release("mac", NEW, w.build("mac", NEW));
  assert.equal(w.macSees(), NEW);
  // 既知の制限: 既存の Linux の更新は Latest を読むので、linux が足されるまで理由つきで断る（何も入れ替えない）
  await assert.rejects(w.oldLinuxUpdater(OLD), /manifest\.json が無い/);

  w.hub.writes.length = 0;
  await w.release("linux", NEW, w.build("linux", NEW));
  assert.deepEqual(names(w, NEW), both(NEW));
  assert.ok(w.hub.writes.every((c) => c.startsWith("release upload ")));
  assert.match(w.hub.writes.at(-1)!, /\/manifest\.json /); // manifest は最後
  assert.equal(w.macSees(), NEW);
  assert.equal(await w.oldLinuxUpdater(OLD), NEW);
});

test("再実行: 同じ成果物なら何も書かない。build し直した物は上書きせずに断る", async (t) => {
  const w = await withOld(t);
  for (const os of ["linux", "mac"] as const) {
    const dir = w.build(os, NEW);
    await w.release(os, NEW, dir);
    w.hub.writes.length = 0;
    await w.release(os, NEW, dir);
    assert.deepEqual(w.hub.writes, []);
    await assert.rejects(w.release(os, NEW, w.build(os, NEW, { salt: " again" })), /上書きしない/);
    assert.deepEqual(w.hub.writes, []);
  }
});

test("違う SHA は、どちらの順でも書き込みの前に断る", async (t) => {
  const w = await withOld(t);
  w.hub.tags.set(`v${NEW}`, "c".repeat(40));
  for (const os of ["linux", "mac"] as const) await assert.rejects(w.release(os, NEW, w.build(os, NEW)), /別の commit/);
  w.hub.tags.delete(`v${NEW}`);
  // manifest の commit が渡した SHA と違う / その commit の app の版が違う
  await assert.rejects(w.release("linux", NEW, w.build("linux", NEW, { sha: "c".repeat(40) })), /manifest の commit/);
  await assert.rejects(w.release("mac", NEW, w.build("mac", NEW), SHA[OLD]), /app の版が 0\.2\.1 でない/);
  assert.deepEqual(w.hub.writes, []);
  assert.equal(w.macSees(), OLD);
});

test("mac の upload が途中で落ちても Latest は旧版のまま。同じ成果物で続きから出せる", async (t) => {
  const w = await withOld(t);
  await w.release("linux", NEW, w.build("linux", NEW));
  for (const name of assetNames("mac", NEW)) {
    const v = structuredClone({ releases: w.hub.releases, writes: [] as string[] });
    const dir = w.build("mac", NEW);
    w.hub.failUpload = name;
    await assert.rejects(w.release("mac", NEW, dir), /release upload が失敗した/);
    assert.equal(w.macSees(), OLD);
    await w.release("mac", NEW, dir);
    assert.equal(w.macSees(), NEW);
    // 次の名前の為に、linux だけの状態へ戻す
    w.hub.releases = v.releases.map((r) => ({ ...r, assets: r.assets.map((a) => ({ ...a, body: Buffer.from(a.body) })) }));
    w.hub.latest = `v${OLD}`;
  }
});

test("linux の upload が途中で落ちても mac の更新は変わらず、続きから出せる", async (t) => {
  const w = await withOld(t);
  await w.release("mac", NEW, w.build("mac", NEW));
  const dir = w.build("linux", NEW);
  w.hub.failUpload = "SHA256SUMS";
  await assert.rejects(w.release("linux", NEW, dir), /release upload が失敗した/);
  assert.ok(!names(w, NEW).includes("manifest.json"));
  assert.equal(w.macSees(), NEW);
  await w.release("linux", NEW, dir);
  assert.deepEqual(names(w, NEW), both(NEW));
});

test("成果物の欠落・署名の不一致・dirty は、その OS だけが止まる", async (t) => {
  const w = await withOld(t);
  const other = makeKey();
  const broken: [Os, RegExp, (dir: string) => void][] = [
    ["linux", /足りない: bantou-center-0\.2\.1-linux-arm64/, (d) => rmSync(join(d, `bantou-center-${NEW}-linux-arm64`))],
    ["linux", /署名が公開鍵と合わない/, (d) => writeFileSync(join(d, "manifest.json.sig"), other.sign(readFileSync(join(d, "manifest.json"))))],
    ["linux", /と違う/, (d) => writeFileSync(join(d, `bantou-center-${NEW}-linux-x64`), "other")],
    ["linux", /SHA256SUMS/, (d) => writeFileSync(join(d, "SHA256SUMS"), "x\n")],
    ["mac", /足りない: latest\.json/, (d) => rmSync(join(d, "latest.json"))],
    ["mac", /署名が公開鍵と合わない/, (d) => writeFileSync(join(d, "bantou.app.tar.gz"), "other")],
    ["mac", /latest\.json の版/, (d) => writeFileSync(join(d, "latest.json"), JSON.stringify({ version: OLD }))],
  ];
  for (const [os, reason, change] of broken) {
    const dir = w.build(os, NEW);
    change(dir);
    await assert.rejects(w.release(os, NEW, dir), reason);
  }
  await assert.rejects(w.release("linux", NEW, w.build("linux", NEW, { dirty: true })), /dirty/);
  assert.deepEqual(w.hub.writes, []);
  await w.release("mac", NEW, w.build("mac", NEW)); // linux が壊れていても mac は出せる
  assert.equal(w.macSees(), NEW);
});

test("draft の残り・通信の失敗・古い mac は、書き込みの前に断る", async (t) => {
  const w = await withOld(t);
  w.hub.breakRead = "git/ref/tags";
  await assert.rejects(w.release("linux", NEW, w.build("linux", NEW)), /HTTP 500/);
  w.hub.breakRead = null;
  await assert.rejects(w.release("mac", "0.1.9", w.build("mac", "0.1.9")), /古い版の mac は出さない/);
  w.hub.releases.push({ tag_name: `v${NEW}`, draft: true, prerelease: false, assets: [] });
  await assert.rejects(w.release("linux", NEW, w.build("linux", NEW)), /draft/);
  assert.deepEqual(w.hub.writes, []);
});

/** npm が publish と view に使う分だけの registry。 */
async function registry(t: TestContext) {
  const packages = new Map<string, any>();
  let failPublish: string | null = null;
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const name = decodeURIComponent(req.url!.split("?")[0]!.slice(1));
      const send = (code: number, v: unknown) => res.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(v));
      if (req.method === "GET") return packages.has(name) ? send(200, packages.get(name)) : send(404, { error: "not_found" });
      if (req.method !== "PUT") return send(405, {});
      if (name === failPublish) return (failPublish = null), send(403, { error: "refused by the test" });
      const doc = JSON.parse(Buffer.concat(chunks).toString());
      const old = packages.get(name) ?? { name, versions: {}, "dist-tags": {} };
      packages.set(name, { name, versions: { ...old.versions, ...doc.versions }, "dist-tags": { ...old["dist-tags"], ...doc["dist-tags"] } });
      send(201, { ok: true });
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}/`, port, packages, latest: () => packages.get("bantou-center")?.["dist-tags"].latest, failOnce: (n: string) => (failPublish = n) };
}

test("npm: linux だけで latest が進み、GitHub の Latest は動かない。途中で落ちても入口の latest は旧版のまま", { timeout: 60_000 }, async (t) => {
  const w = await withOld(t);
  const reg = await registry(t);
  const home = join(w.root, "home");
  mkdirSync(home);
  writeFileSync(join(home, ".npmrc"), `//127.0.0.1:${reg.port}/:_authToken=test\nfetch-retries=0\nupdate-notifier=false\n`);
  const env = { PATH: process.env.PATH, HOME: home, npm_config_userconfig: join(home, ".npmrc"), npm_config_cache: join(home, "cache") };

  // 本物の build-npm.mjs（#273）が在ればそれで作る。まだ合流していない間は、同じ形の物を手で作る（別の場所の script は BANTOU_BUILD_NPM で指す）
  const builder = process.env.BANTOU_BUILD_NPM ?? fileURLToPath(new URL("../scripts/build-npm.mjs", import.meta.url));
  t.diagnostic(existsSync(builder) ? `build-npm.mjs: ${builder}` : "build-npm.mjs が無いので、同じ形の package を手で作る");
  const packages = (version: string, dir: string) => {
    const out = mkdtempSync(join(w.root, "npm-"));
    if (existsSync(builder)) {
      execFileSync(process.execPath, [builder, "--manifest", join(dir, "manifest.json"), "--bindir", dir, "--outdir", out]);
      return out;
    }
    const put = (name: string, pkg: object, file: string, body: Buffer | string) => {
      mkdirSync(join(out, name, "bin"), { recursive: true });
      writeFileSync(join(out, name, "package.json"), JSON.stringify({ name, version, files: ["bin"], ...pkg }));
      writeFileSync(join(out, name, "bin", file), body);
    };
    for (const arch of ["x64", "arm64"]) {
      const body = readFileSync(join(dir, `bantou-center-${version}-linux-${arch}`));
      put(`bantou-center-linux-${arch}`, { os: ["linux"], cpu: [arch], bantouCenter: { sha256: hex(body), commit: SHA[version] } }, "bantou-center", body);
    }
    put("bantou-center", { optionalDependencies: { "bantou-center-linux-x64": version, "bantou-center-linux-arm64": version } }, "bantou-center.mjs", "launcher");
    return out;
  };
  // 失敗を待つ間も registry が答えられるよう、npm は別 process で流す（publishNpm の中の spawnSync は、この process の event loop を止める）
  const publish = async (version: string, dir: string, pkgs: string) => {
    const { Worker } = await import("node:worker_threads");
    const state = { tags: [...w.hub.tags], releases: w.hub.releases.map((r) => ({ ...r, assets: r.assets.map(({ name, digest, state }) => ({ name, digest, state })) })), latest: w.hub.latest };
    const input = { version, sha: SHA[version], dir, packages: pkgs, pubkey: w.key.pubkey, registry: reg.url, env, state };
    const code = `
      const { parentPort, workerData: d } = require("node:worker_threads");
      const out = (v) => ({ status: 0, stdout: typeof v === "string" ? v : JSON.stringify(v), stderr: "" });
      const gh = ([a, b]) => {
        const p = b.replace("repos/unagents/bantou/", "");
        if (a !== "api") throw new Error("npm の公開は GitHub へ書かない: " + a + " " + b);
        if (p.startsWith("git/ref/tags/")) return out({ object: { type: "commit", sha: new Map(d.state.tags).get(p.slice(13)) } });
        if (p.startsWith("contents/")) return out({ content: Buffer.from(JSON.stringify({ version: d.version })).toString("base64") });
        if (p.startsWith("releases?")) return out(d.state.releases.map((r) => JSON.stringify(r)).join("\\n"));
        if (p === "releases/latest") return out({ tag_name: d.state.latest });
        throw new Error("知らない読み取り: " + p);
      };
      import(${JSON.stringify(new URL("../../../scripts/release/publish-center-npm.mjs", import.meta.url).href)})
        .then((m) => m.publishNpm({ ...d, gh, execute: true, log: () => {}, retryMs: 1 }))
        .then(() => parentPort.postMessage(null), (e) => parentPort.postMessage(e.message));`;
    const error = await new Promise<string | null>((resolve, reject) => {
      const worker = new Worker(code, { eval: true, workerData: input });
      worker.once("message", resolve);
      worker.once("error", reject);
    });
    if (error) throw new Error(error);
  };
  assert.equal(typeof publishNpm, "function");

  const oldDir = w.build("linux", OLD);
  await publish(OLD, oldDir, packages(OLD, oldDir));
  assert.equal(reg.latest(), OLD);

  const dir = w.build("linux", NEW);
  const pkgs = packages(NEW, dir);
  await assert.rejects(publish(NEW, dir, pkgs), /release に linux の asset が揃っていない|別の commit/); // GitHub が先
  await w.release("linux", NEW, dir);
  const wrong = packages(NEW, dir);
  const file = join(wrong, "bantou-center-linux-x64", "package.json");
  writeFileSync(file, readFileSync(file, "utf8").replace(SHA[NEW]!, SHA[OLD]!));
  await assert.rejects(publish(NEW, dir, wrong), /commit が/);

  reg.failOnce("bantou-center-linux-arm64");
  await assert.rejects(publish(NEW, dir, pkgs), /npm publish bantou-center-linux-arm64 が失敗した/);
  assert.equal(reg.latest(), OLD);
  await publish(NEW, dir, pkgs); // 続きから
  assert.equal(reg.latest(), NEW);
  assert.ok(reg.packages.get("bantou-center").versions[OLD]); // 固定版は残る
  assert.equal(w.macSees(), OLD); // mac は未公開のまま
  await publish(NEW, dir, pkgs); // 再実行は何もしない
  await assert.rejects(publish(OLD, oldDir, packages(OLD, oldDir)), /古い版は出さない/);

  await w.release("mac", NEW, w.build("mac", NEW));
  assert.equal(w.macSees(), NEW);
  assert.equal(reg.latest(), NEW);
});
