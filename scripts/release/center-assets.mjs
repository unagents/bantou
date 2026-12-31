// Center の OS 別の公開（#276）で共有する部品。設計: docs/design/center-release-split.md、手順: docs/ops/release-by-os.md。
// 成果物の検査（手元の dir だけを見る）と、GitHub の release への追記（gh を呼ぶ）。
// 決まり: 同じ版の tag は 1 つの SHA だけを指す。既に在る asset は上書きしない。GitHub の Latest を動かすのは mac だけで、最後に動かす。
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkArtifact, parseUpdateManifest, selectUpdateFile } from "../../packages/center/src/update-manifest.ts";
import { verifyUpdaterSignature } from "../../packages/center/src/update-signature.ts";

export const REPO = "unagents/bantou";
const DOWNLOAD_PREFIX = `https://github.com/${REPO}/releases/download/`;
const repoDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

export class ReleaseError extends Error {}
export function fail(message) {
  throw new ReleaseError(message);
}

export const sha256 = (data) => createHash("sha256").update(data).digest("hex");

/** 更新の公開鍵。正本は tauri.conf.json の 1 か所だけ（docs/ops/update-contract.md 8.9）。 */
export function updaterPubkey() {
  return JSON.parse(readFileSync(join(repoDir, "packages/desktop/src-tauri/tauri.conf.json"), "utf8")).plugins.updater.pubkey;
}

/** OS ごとの正式な asset。並びは upload の順（linux の manifest.json は最後。在れば残りも揃っている、という状態にする）。 */
export function assetNames(os, version) {
  if (os === "linux") {
    return [`bantou-center-${version}-linux-x64`, `bantou-center-${version}-linux-arm64`, "SHA256SUMS", "manifest.json.sig", "manifest.json"];
  }
  if (os === "mac") return [`bantou_${version}_aarch64.dmg`, "bantou.app.tar.gz", "bantou.app.tar.gz.sig", "latest.json"];
  return fail(`os は linux か mac: ${os}`);
}

/** `X.Y.Z` を数で比べる。 */
export function compareVersions(a, b) {
  const [x, y] = [a, b].map((v) => v.split(".").map(Number));
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

function checkSignature(pubkey, data, signature, what) {
  let r;
  try {
    r = verifyUpdaterSignature(pubkey, data, signature);
  } catch (e) {
    fail(`${what} の署名を読めない: ${e.message}`);
  }
  if (!r.keyid_match || !r.file_signature_ok || !r.trusted_comment_ok) fail(`${what} の署名が公開鍵と合わない`);
}

/** 手元の成果物を調べ、asset の一覧を返す。その OS の物だけを見る（他の OS の有無は見ない）。 */
export function checkArtifacts({ os, version, sha, dir, pubkey }) {
  if (!/^\d+\.\d+\.\d+$/.test(version ?? "")) fail(`版が X.Y.Z でない: ${version}`);
  if (!/^[0-9a-f]{40}$/.test(sha ?? "")) fail(`SHA が 40 桁の hex でない: ${sha}`);
  const names = assetNames(os, version);
  const missing = names.filter((n) => !existsSync(join(dir, n)));
  if (missing.length) fail(`${os} の成果物が足りない: ${missing.join(", ")}`);
  const data = new Map(names.map((n) => [n, readFileSync(join(dir, n))]));
  for (const [name, body] of data) if (body.length === 0) fail(`${name} が空`);

  if (os === "linux") {
    const manifest = data.get("manifest.json");
    checkSignature(pubkey, manifest, data.get("manifest.json.sig").toString("utf8"), "manifest.json");
    let parsed;
    try {
      parsed = parseUpdateManifest(manifest);
      if (parsed.files.length !== 2) fail(`manifest の files が 2 件でない: ${parsed.files.length}`);
      for (const arch of ["x64", "arm64"]) {
        const file = selectUpdateFile(parsed, "linux", arch);
        const name = `bantou-center-${version}-linux-${arch}`;
        if (file.filename !== name) fail(`manifest の filename が ${name} でない: ${file.filename}`);
        checkArtifact(file, { size: data.get(name).length, sha256: sha256(data.get(name)) });
      }
    } catch (e) {
      fail(e.message);
    }
    if (parsed.version !== version) fail(`manifest の版が ${version} でない: ${parsed.version}`);
    if (parsed.commit !== sha) fail(`manifest の commit が ${sha} でない: ${parsed.commit}`);
    if (JSON.parse(manifest.toString("utf8")).dirty !== false) fail("manifest の dirty が false でない");
    const sums = data.get("SHA256SUMS").toString("utf8").trimEnd().split("\n").sort();
    const expected = parsed.files.map((f) => `${f.sha256}  ${f.filename}`).sort();
    if (sums.join("\n") !== expected.join("\n")) fail("SHA256SUMS が manifest と違う");
  } else {
    const signature = data.get("bantou.app.tar.gz.sig").toString("utf8");
    checkSignature(pubkey, data.get("bantou.app.tar.gz"), signature, "bantou.app.tar.gz");
    let latest;
    try {
      latest = JSON.parse(data.get("latest.json").toString("utf8"));
    } catch {
      fail("latest.json が JSON でない");
    }
    if (latest?.version !== version) fail(`latest.json の版が ${version} でない: ${latest?.version}`);
    const platform = latest.platforms?.["darwin-aarch64"];
    if (platform?.url !== `${DOWNLOAD_PREFIX}v${version}/bantou.app.tar.gz`) fail(`latest.json の url が想定と違う: ${platform?.url}`);
    if (platform.signature?.trim() !== signature.trim()) fail("latest.json の署名が bantou.app.tar.gz.sig と違う");
  }
  return names.map((name) => ({ name, path: join(dir, name), digest: `sha256:${sha256(data.get(name))}` }));
}

/** 本物の gh。test は同じ形の関数を渡す。 */
export function realGh(args) {
  const r = spawnSync("gh", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.error) fail(`gh を実行できない: ${r.error.message}`);
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

/** GitHub の読み取り。404 だけを「無い」とし、それ以外の失敗は止める（通信の失敗を「無い」と取り違えない）。 */
export function remote(gh) {
  const get = (path, extra = []) => {
    const r = gh(["api", `repos/${REPO}/${path}`, ...extra]);
    if (r.status === 0) return r.stdout;
    if (/HTTP 404/.test(r.stderr)) return null;
    return fail(`gh api ${path} が失敗した: ${r.stderr.trim()}`);
  };
  const json = (path) => {
    const text = get(path);
    return text === null ? null : JSON.parse(text);
  };
  return {
    /** tag が指す commit。annotated tag は commit まで辿る。無ければ null。 */
    tagSha(version) {
      let object = json(`git/ref/tags/v${version}`)?.object ?? null;
      while (object?.type === "tag") object = json(`git/tags/${object.sha}`)?.object ?? null;
      return object?.sha ?? null;
    },
    /** その commit の app の版（packages/desktop/package.json）。commit が無ければ null。 */
    appVersion(sha) {
      const file = json(`contents/packages/desktop/package.json?ref=${sha}`);
      return file && JSON.parse(Buffer.from(file.content, "base64").toString("utf8")).version;
    },
    /** 版の release（draft も含む）。`releases/tags/` は draft を返さないので一覧から探す。 */
    release(version) {
      const jq = ".[]|{tag_name,draft,prerelease,assets:[.assets[]|{name,digest,state}]}";
      const lines = (get("releases?per_page=100", ["--paginate", "--jq", jq]) ?? "").split("\n").filter(Boolean);
      const found = lines.map((l) => JSON.parse(l)).filter((r) => r.tag_name === `v${version}`);
      if (found.length > 1) fail(`v${version} の release が複数ある`);
      return found[0] ?? null;
    },
    latestTag: () => json("releases/latest")?.tag_name ?? null,
  };
}

/** 何をするかを決める。書き込みはしない。断る条件は全部ここで、書き込みの前に見る。 */
export function planRelease({ os, version, sha, assets, gh }) {
  const github = remote(gh);
  const tag = github.tagSha(version);
  if (tag !== null && tag !== sha) fail(`tag v${version} は別の commit を指す: ${tag}（成果物は ${sha}）`);
  const appVersion = github.appVersion(sha);
  if (appVersion !== version) fail(`commit ${sha} の app の版が ${version} でない: ${appVersion}`);

  const release = github.release(version);
  if (release?.draft) fail(`v${version} の release が draft のまま残っている。中を確かめてから手で片付ける`);
  if (release?.prerelease) fail(`v${version} の release が prerelease`);
  if (release && tag === null) fail(`v${version} の release は在るが、tag を読めない`);

  const upload = [];
  for (const a of assets) {
    const there = release?.assets.find((x) => x.name === a.name);
    if (!there) upload.push(a);
    else if (there.state !== "uploaded" || there.digest !== a.digest) {
      fail(`v${version} に中身の違う ${a.name} が既に在る（${there.state}、${there.digest}）。上書きしない`);
    }
  }

  const latest = github.latestTag();
  const latestVersion = /^v(\d+\.\d+\.\d+)$/.exec(latest ?? "")?.[1];
  if (os === "mac" && latest !== null) {
    if (!latestVersion) fail(`今の Latest が版の tag でない: ${latest}`);
    if (compareVersions(latestVersion, version) > 0) fail(`今の Latest（${latest}）の方が新しい。古い版の mac は出さない`);
  }
  return { create: release === null, tagExists: tag !== null, upload, latest, promote: os === "mac" && latest !== `v${version}` };
}

/** plan のとおりに書き込み、読み戻して確かめる。途中で失敗したら止まる（同じ成果物で流し直せば続きから進む）。 */
export async function applyRelease({ os, version, sha, assets, plan, gh, log = console.log, retryMs = 3000 }) {
  const github = remote(gh);
  const tag = `v${version}`;
  const run = (args) => {
    const r = gh(args);
    if (r.status !== 0) fail(`gh ${args.slice(0, 2).join(" ")} が失敗した: ${r.stderr.trim()}`);
  };

  if (plan.create) {
    // --latest=false: 省くと GitHub が版と日付から Latest を選び、mac の更新確認先が動く
    log(`release ${tag} を作る（Latest にしない）`);
    run(["release", "create", tag, ...plan.upload.map((a) => a.path), "-R", REPO, plan.tagExists ? "--verify-tag" : `--target=${sha}`, "--title", tag, "--notes", "", "--latest=false"]);
  } else {
    // 1 件ずつ、assetNames の順に載せる
    for (const a of plan.upload) {
      log(`${tag} に ${a.name} を足す`);
      run(["release", "upload", tag, a.path, "-R", REPO]);
    }
  }

  const now = github.tagSha(version);
  if (now !== sha) fail(`書き込みの後、tag ${tag} が ${sha} を指していない: ${now}`);
  const there = github.release(version);
  for (const a of assets) {
    const x = there?.assets.find((y) => y.name === a.name);
    if (x?.state !== "uploaded" || x.digest !== a.digest) fail(`読み戻した ${a.name} が手元と違う`);
  }
  log(`${tag} の ${os} の asset ${assets.length} 件を読み戻した`);

  if (os === "mac") {
    if (plan.promote) {
      log(`Latest を ${plan.latest} から ${tag} へ動かす`);
      run(["release", "edit", tag, "-R", REPO, "--latest"]);
    }
    await until(() => github.latestTag() === tag, retryMs, `Latest が ${tag} になっていない`);
  } else if (plan.latest !== tag && github.latestTag() === tag) {
    // 同じ版の mac が並行して出た時だけは正しい
    const names = new Set(github.release(version).assets.map((a) => a.name));
    if (!assetNames("mac", version).every((n) => names.has(n))) fail(`mac の asset が無いのに Latest が ${tag} になった。Latest を ${plan.latest} へ戻す`);
  }
}

/** 書いた直後の読み取りは遅れる事があるので、数回だけ待つ。 */
export async function until(ok, retryMs, message) {
  for (let i = 0; i < 5; i++) {
    if (ok()) return;
    await new Promise((r) => setTimeout(r, retryMs));
  }
  fail(message);
}

/** `--name value` と `--execute` だけを読む。 */
export function parseArgs(argv, names, usage) {
  const opts = { execute: false };
  for (let i = 0; i < argv.length; i++) {
    const name = argv[i].replace(/^--/, "");
    if (argv[i] === "--execute") opts.execute = true;
    else if (argv[i].startsWith("--") && names.includes(name) && argv[i + 1] !== undefined) opts[name] = argv[++i];
    else fail(usage);
  }
  if (names.some((n) => !opts[n])) fail(usage);
  return opts;
}

export async function cli(main) {
  try {
    await main();
  } catch (e) {
    if (!(e instanceof ReleaseError)) throw e;
    console.error(`error: ${e.message}`);
    process.exit(1);
  }
}
