#!/usr/bin/env node
/**
 * dist/pack/ を根にした tar.gz を dist/ に作る。package/ 接頭辞は付けない。
 * mtime・uid/gid・所有者名・gzip ヘッダを固定し、同じ入力から同じ digest にする。
 * macOS bsdtar（--format ustar --uid --gid --uname --gname）+ gzip -n。
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, readFileSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const packDir = resolve(root, "dist/pack");
const dist = resolve(root, "dist");
const EPOCH = 1577836800;
// pack の名前は package.json の版から作る（版と名前の食い違いを作らない）
const version = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")).version;
if (typeof version !== "string" || !/^[0-9A-Za-z.+-]+$/.test(version)) {
  console.error(`pack: package.json has no usable version: ${JSON.stringify(version)}`);
  process.exit(1);
}
const name = `bantou-agent-plugin-codex-${version}.tar.gz`;

function filesIn(dir, base = "") {
  const out = [];
  for (const ent of readdirSync(dir).sort()) {
    const rel = base === "" ? ent : `${base}/${ent}`;
    const path = join(dir, ent);
    const st = lstatSync(path);
    if (st.isSymbolicLink()) throw new Error(`pack: symlink is not allowed: ${rel}`);
    if (st.isDirectory()) out.push(...filesIn(path, rel));
    else if (st.isFile()) out.push(rel);
    else throw new Error(`pack: not a regular file: ${rel}`);
  }
  return out;
}

const files = filesIn(packDir);
if (files.length === 0) {
  console.error("pack: dist/pack is empty");
  process.exit(1);
}
for (const rel of files) {
  const path = join(packDir, rel);
  chmodSync(path, 0o644);
  utimesSync(path, EPOCH, EPOCH);
}
utimesSync(packDir, EPOCH, EPOCH);

function archive() {
  const tar = execFileSync("/usr/bin/tar", [
    "--format", "ustar", "--uid", "0", "--gid", "0", "--uname", "root", "--gname", "wheel",
    "-cf", "-", "-C", packDir, ...files,
  ], {
    env: { ...process.env, COPYFILE_DISABLE: "1" },
    encoding: "buffer",
    maxBuffer: 64 * 1024 * 1024,
  });
  return execFileSync("/usr/bin/gzip", ["-n"], {
    input: tar,
    encoding: "buffer",
    maxBuffer: 64 * 1024 * 1024,
  });
}

mkdirSync(dist, { recursive: true });
const first = archive();
const second = archive();
const digest1 = createHash("sha256").update(first).digest("hex");
const digest2 = createHash("sha256").update(second).digest("hex");
if (digest1 !== digest2 || !first.equals(second)) {
  console.error(`pack: digest mismatch\n${digest1}\n${digest2}`);
  process.exit(1);
}
writeFileSync(resolve(dist, name), first);
writeFileSync(resolve(dist, "SHA256SUMS"), `${digest1}  ${name}\n`);
const listing = execFileSync("/usr/bin/tar", ["-tzf", resolve(dist, name)], { encoding: "utf8" });
console.log(JSON.stringify({
  file: name, digest: digest1, digest2, match: true, bytes: first.length,
  files: listing.trim().split("\n"),
}, null, 2));
