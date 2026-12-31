// Linux の更新の取得（docs/ops/update-contract.md 8.9 の選び方 1〜6）: release の答え → manifest と署名 → 版と名前 → artifact の順で確かめ、
// どれか 1 つでも満たされなければ何も置かずに投げる事を、通る場合と対照して確かめる。
// 取得先は fixture の URL、鍵は test の実行時に作る使い捨て（8.8: 本番の URL と鍵を test から使わない）。外へは通信しない。
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createFetchUpdate, type FetchLike } from "../src/update-fetch.js";
import type { LinuxUpdateCandidate } from "../src/update-linux.js";
import { MANIFEST_NAME, MANIFEST_SIGNATURE_NAME, UpdateManifestError } from "../src/update-manifest.js";

interface Key {
  pubkey: string;
  sign(data: Uint8Array): string;
}

/** Tauri updater 署名（minisign 形式を base64 で包んだもの）を作る、使い捨ての鍵。update-find.test.ts と同じ作り方。 */
function makeKey(): Key {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  const id = randomBytes(8);
  const wrap = (lines: string[]) => Buffer.from(lines.join("\n") + "\n").toString("base64");
  return {
    pubkey: wrap(["untrusted comment: test key", Buffer.concat([Buffer.from("Ed"), id, raw]).toString("base64")]),
    sign(data) {
      const sig = sign(null, createHash("blake2b512").update(data).digest(), privateKey);
      const trusted = "timestamp:0\tfile:manifest.json";
      const global = sign(null, Buffer.concat([sig, Buffer.from(trusted)]), privateKey);
      return wrap([
        "untrusted comment: test signature",
        Buffer.concat([Buffer.from("ED"), id, sig]).toString("base64"),
        `trusted comment: ${trusted}`,
        global.toString("base64"),
      ]);
    },
  };
}

const LATEST = "https://fixture.invalid/api/releases";
const PREFIX = "https://fixture.invalid/releases/download/";
const NEXT = "0.2.0";
const NAME = `bantou-center-${NEXT}-linux-x64`;
const ARTIFACT = Buffer.from("#!/bin/sh\necho bantou-center 0.2.0\n");
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

interface ManifestShape {
  version: string;
  commit: string;
  files: { os: string; arch: string; filename: string; sha256: string; size: number }[];
}

function manifestOf(change?: (m: ManifestShape) => void): Buffer {
  const m: ManifestShape = {
    version: NEXT,
    commit: "0123456789abcdef0123456789abcdef01234567",
    files: [{ os: "linux", arch: "x64", filename: NAME, sha256: sha(ARTIFACT), size: ARTIFACT.length }],
  };
  change?.(m);
  return Buffer.from(JSON.stringify(m, null, 2) + "\n");
}

/** fixture の release。 */
interface World {
  key: Key;
  /** center が持っている公開鍵。 */
  pubkey: string;
  tag: unknown;
  assets: { name: string; browser_download_url: unknown }[];
  /** URL → 答え。無い URL は 404。 */
  bodies: Map<string, { status: number; body: Buffer }>;
  /** 一覧に在る、ほかの release。 */
  others: unknown[];
  /** release の答えを丸ごと差し替える時だけ入れる。 */
  latest?: { status: number; body: Buffer };
}

const urlOf = (name: string) => `${PREFIX}v${NEXT}/${name}`;

function setAsset(w: World, name: string, body: Buffer): void {
  if (!w.assets.some((a) => a.name === name)) w.assets.push({ name, browser_download_url: urlOf(name) });
  w.bodies.set(urlOf(name), { status: 200, body });
}
/** manifest を差し替えて、同じ鍵で署名し直す。 */
function setManifest(w: World, manifest: Buffer): void {
  setAsset(w, MANIFEST_NAME, manifest);
  setAsset(w, MANIFEST_SIGNATURE_NAME, Buffer.from(w.key.sign(manifest)));
}

function good(): World {
  const key = makeKey();
  const w: World = { key, pubkey: key.pubkey, tag: `v${NEXT}`, assets: [], bodies: new Map(), others: [] };
  setManifest(w, manifestOf());
  setAsset(w, NAME, ARTIFACT);
  // 既存の release に在る、Linux の更新と関係の無い asset。
  setAsset(w, "latest.json", Buffer.from("{}"));
  return w;
}

interface Outcome {
  candidate: LinuxUpdateCandidate | null;
  error: unknown;
  requested: string[];
  /** 取得の後に dir に在る名前（dir が無ければ空）。 */
  files: string[];
  dir: string;
  read(name: string): Buffer;
}

async function attempt(change?: (w: World) => void, opts: { arch?: string; current?: string } = {}, use?: (o: Outcome) => void): Promise<Outcome> {
  const root = mkdtempSync(join(tmpdir(), "update-fetch-"));
  try {
    const w = good();
    change?.(w);
    const requested: string[] = [];
    const fake: FetchLike = async (url) => {
      requested.push(url);
      const hit = url === LATEST ? (w.latest ?? { status: 200, body: Buffer.from(JSON.stringify([...w.others, { tag_name: w.tag, assets: w.assets }])) }) : w.bodies.get(url);
      if (!hit) return new Response("not found", { status: 404 });
      return new Response(new Uint8Array(hit.body), { status: hit.status });
    };
    const dir = join(root, "incoming");
    const find = createFetchUpdate({
      pubkey: w.pubkey,
      dir,
      os: "linux",
      arch: opts.arch ?? "x64",
      currentVersion: opts.current ?? "0.1.0",
      releasesUrl: LATEST,
      downloadPrefix: PREFIX,
      fetch: fake,
    });
    let candidate: LinuxUpdateCandidate | null = null;
    let error: unknown = null;
    try {
      candidate = await find();
    } catch (e) {
      error = e;
    }
    const o: Outcome = {
      candidate,
      error,
      requested,
      files: existsSync(dir) ? readdirSync(dir).sort() : [],
      dir,
      read: (name) => readFileSync(join(dir, name)),
    };
    use?.(o);
    return o;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** 投げた事、artifact を置いていない事、理由の文を確かめる。 */
function refused(o: Outcome, reason: RegExp): void {
  assert.equal(o.candidate, null);
  assert.ok(o.error instanceof UpdateManifestError, `UpdateManifestError でない: ${String(o.error)}`);
  assert.match((o.error as Error).message, reason);
  assert.deepEqual(o.files, []);
}
const askedFor = (o: Outcome, name: string) => o.requested.includes(urlOf(name));

test("通る場合: manifest・署名・artifact を置き、検証を通った候補を返す", async () => {
  await attempt(undefined, {}, (o) => {
    assert.equal(o.error, null);
    assert.deepEqual(o.candidate, { version: NEXT, binary: join(o.dir, NAME), sha256: sha(ARTIFACT) });
    assert.deepEqual(o.files, [NAME, MANIFEST_NAME, MANIFEST_SIGNATURE_NAME].sort());
    assert.deepEqual(o.read(NAME), ARTIFACT);
    assert.deepEqual(o.requested, [LATEST, urlOf(MANIFEST_NAME), urlOf(MANIFEST_SIGNATURE_NAME), urlOf(NAME)]);
  });
});

test("release の答えが 200 でない・JSON でない・一覧でない・tag が版でない時は取らない", async () => {
  refused(await attempt((w) => (w.latest = { status: 403, body: Buffer.from("{}") })), /HTTP 403/);
  refused(await attempt((w) => (w.latest = { status: 200, body: Buffer.from("<html>") })), /JSON でない/);
  refused(await attempt((w) => (w.latest = { status: 200, body: Buffer.from("{}") })), /一覧でない/);
  for (const tag of ["nightly", 3, NEXT, `center-v${NEXT}`, `v${NEXT}-rc1`]) refused(await attempt((w) => (w.tag = tag)), /公開済みの版が無い/);
});

test("Linux の manifest を持つ版のうち、最も新しい物を選ぶ。Mac だけの新版・draft・prerelease・別の形の tag は候補にしない", async () => {
  const linux = [{ name: MANIFEST_NAME, browser_download_url: "https://elsewhere.invalid/x" }];
  const o = await attempt((w) => w.others.push(
    { tag_name: "v0.9.0", assets: [{ name: "latest.json" }, { name: "bantou_0.9.0_aarch64.dmg" }] },
    { tag_name: "v0.8.0", draft: true, assets: linux },
    { tag_name: "v0.7.0", prerelease: true, assets: linux },
    { tag_name: "center-v0.6.0-x.1", assets: linux },
    { tag_name: "v0.1.99", assets: linux },
    null,
  ));
  assert.equal(o.error, null);
  assert.equal(o.candidate?.version, NEXT);
  // 並びでなく版で選ぶ。新しい Linux の版が壊れていても、古い版へは戻らない
  refused(await attempt((w) => w.others.push({ tag_name: "v0.10.0", assets: linux }, { tag_name: "v0.9.0", assets: linux })), /URL が想定と違う/);
});

test("manifest か署名の asset が無い・複数在る時は取らない", async () => {
  refused(await attempt((w) => (w.assets = w.assets.filter((a) => a.name !== MANIFEST_NAME))), /公開済みの版が無い/);
  refused(await attempt((w) => (w.assets = w.assets.filter((a) => a.name !== MANIFEST_SIGNATURE_NAME))), /manifest\.json\.sig が無い/);
  refused(await attempt((w) => w.assets.push({ name: MANIFEST_NAME, browser_download_url: urlOf(MANIFEST_NAME) })), /複数ある/);
});

test("asset の URL が取得先の prefix で始まらない・名前で終わらない時は、その URL へ通信しない", async () => {
  const elsewhere = `https://elsewhere.invalid/v${NEXT}/${MANIFEST_NAME}`;
  const a = await attempt((w) => {
    (w.assets.find((x) => x.name === MANIFEST_NAME) as World["assets"][number]).browser_download_url = elsewhere;
    w.bodies.set(elsewhere, { status: 200, body: manifestOf() });
  });
  refused(a, /URL が想定と違う/);
  assert.deepEqual(a.requested, [LATEST]);

  const b = await attempt((w) => ((w.assets.find((x) => x.name === NAME) as World["assets"][number]).browser_download_url = `${PREFIX}v${NEXT}/other`));
  refused(b, /URL が想定と違う/);
  assert.equal(askedFor(b, NAME), false);

  refused(await attempt((w) => ((w.assets.find((x) => x.name === NAME) as World["assets"][number]).browser_download_url = null)), /URL が想定と違う/);
});

test("署名が合わない時は artifact を取りに行かない", async () => {
  // manifest だけ差し替える（署名は元の manifest の物）。
  const a = await attempt((w) => w.bodies.set(urlOf(MANIFEST_NAME), { status: 200, body: manifestOf((m) => (m.commit = "f".repeat(40))) }));
  refused(a, /署名/);
  assert.equal(askedFor(a, NAME), false);

  // 別の鍵で署名した release（center が持つ公開鍵と違う）。
  const b = await attempt((w) => (w.pubkey = makeKey().pubkey));
  refused(b, /署名/);
  assert.equal(askedFor(b, NAME), false);
});

test("manifest の版が release の tag と違う時は artifact を取りに行かない", async () => {
  const o = await attempt((w) => (w.tag = "v0.3.0"));
  refused(o, /release の版（0\.3\.0）と違う/);
  assert.equal(askedFor(o, NAME), false);
});

test("版が今より新しくない時は artifact を取りに行かない", async () => {
  for (const current of [NEXT, "0.2.1", "1.0.0"]) {
    const o = await attempt(undefined, { current });
    refused(o, /より新しくない/);
    assert.equal(askedFor(o, NAME), false);
  }
  refused(await attempt(undefined, { current: "dev" }), /今の版/);
});

test("自分の arch の file が manifest に無い時は取らない", async () => {
  const o = await attempt(undefined, { arch: "arm64" });
  refused(o, /linux\/arm64 の file が無い/);
  assert.equal(askedFor(o, NAME), false);
});

test("manifest の filename が正式な名前でない時は、署名が合っていても取らない", async () => {
  const other = "bantou-center-0.2.0-linux-arm64";
  const o = await attempt((w) => {
    setManifest(w, manifestOf((m) => ((m.files[0] as ManifestShape["files"][number]).filename = other)));
    setAsset(w, other, ARTIFACT);
  });
  refused(o, /bantou-center-0\.2\.0-linux-x64 でない/);
  assert.equal(askedFor(o, other), false);
});

test("artifact の asset が無い・答えが 200 でない時は何も置かない", async () => {
  refused(await attempt((w) => (w.assets = w.assets.filter((a) => a.name !== NAME))), /bantou-center-0\.2\.0-linux-x64 が無い/);
  refused(await attempt((w) => w.bodies.delete(urlOf(NAME))), /HTTP 404/);
});

test("artifact の中身・長さが manifest と違う時は何も置かない", async () => {
  const flipped = Buffer.from(ARTIFACT);
  flipped[0] = (flipped[0] as number) ^ 1;
  refused(await attempt((w) => w.bodies.set(urlOf(NAME), { status: 200, body: flipped })), /sha256 が manifest と違う/);
  refused(await attempt((w) => w.bodies.set(urlOf(NAME), { status: 200, body: ARTIFACT.subarray(0, 5) })), /byte 数が manifest と違う/);
  refused(await attempt((w) => w.bodies.set(urlOf(NAME), { status: 200, body: Buffer.concat([ARTIFACT, Buffer.from("x")]) })), /大きすぎる/);
});

test("取得先が https でない時は通信しない", async () => {
  const root = mkdtempSync(join(tmpdir(), "update-fetch-"));
  try {
    let called = 0;
    const find = createFetchUpdate({
      pubkey: makeKey().pubkey,
      dir: join(root, "incoming"),
      os: "linux",
      arch: "x64",
      currentVersion: "0.1.0",
      releasesUrl: "http://fixture.invalid/latest",
      downloadPrefix: PREFIX,
      fetch: async () => {
        called++;
        return new Response("{}", { status: 200 });
      },
    });
    await assert.rejects(find(), (e: unknown) => e instanceof UpdateManifestError && /https でない/.test((e as Error).message));
    assert.equal(called, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

/** 決まった答えを返す fetch で 1 回試し、投げた物と、取りに行った URL を返す。 */
async function redirected(answer: (url: string) => Response): Promise<{ error: unknown; requested: string[] }> {
  const root = mkdtempSync(join(tmpdir(), "update-fetch-"));
  try {
    const requested: string[] = [];
    const find = createFetchUpdate({
      pubkey: makeKey().pubkey,
      dir: join(root, "incoming"),
      os: "linux",
      arch: "x64",
      currentVersion: "0.1.0",
      releasesUrl: LATEST,
      downloadPrefix: PREFIX,
      fetch: async (url) => {
        requested.push(url);
        return answer(url);
      },
    });
    let error: unknown = null;
    try {
      await find();
    } catch (e) {
      error = e;
    }
    return { error, requested };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("redirect 先が https でない時は、そこへ取りに行かない", async () => {
  const o = await redirected(() => new Response(null, { status: 302, headers: { location: "http://downgrade.invalid/latest" } }));
  assert.ok(o.error instanceof UpdateManifestError, `UpdateManifestError でない: ${String(o.error)}`);
  assert.match((o.error as Error).message, /redirect 先が https でない/);
  assert.deepEqual(o.requested, [LATEST]);
});

test("https への redirect は別 host でも追う", async () => {
  const moved = "https://cdn.fixture.invalid/latest";
  const o = await redirected((url) => (url === LATEST ? new Response(null, { status: 302, headers: { location: moved } }) : new Response("gone", { status: 404 })));
  assert.ok(o.error instanceof UpdateManifestError, `UpdateManifestError でない: ${String(o.error)}`);
  assert.match((o.error as Error).message, /HTTP 404/);
  assert.deepEqual(o.requested, [LATEST, moved]);
});

for (const to of ["HTTP://downgrade.invalid/latest", "file:///etc/passwd", "data:text/plain,x"]) {
  test(`redirect 先が ${to.split(":")[0]}: の時は、そこへ取りに行かない`, async () => {
    const o = await redirected(() => new Response(null, { status: 307, headers: { location: to } }));
    assert.ok(o.error instanceof UpdateManifestError, `UpdateManifestError でない: ${String(o.error)}`);
    assert.match((o.error as Error).message, /redirect 先が https でない/);
    assert.deepEqual(o.requested, [LATEST]);
  });
}

test("redirect は 5 回まで追い、6 回目の redirect で止める", async () => {
  let n = 0;
  const o = await redirected(() => new Response("moved", { status: 302, headers: { location: `https://cdn.fixture.invalid/hop${++n}` } }));
  assert.ok(o.error instanceof UpdateManifestError, `UpdateManifestError でない: ${String(o.error)}`);
  assert.match((o.error as Error).message, /redirect が多すぎる/);
  assert.equal(o.requested.length, 6);
  assert.equal(o.requested[5], "https://cdn.fixture.invalid/hop5");
});

test("location の無い 3xx は追わずに失敗する", async () => {
  const o = await redirected(() => new Response(null, { status: 302 }));
  assert.ok(o.error instanceof UpdateManifestError, `UpdateManifestError でない: ${String(o.error)}`);
  assert.match((o.error as Error).message, /HTTP 302/);
  assert.deepEqual(o.requested, [LATEST]);
});
