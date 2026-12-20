import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, readlink, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createReferencePlugins, referencePluginNames, type ReferencePlugins } from "../../../src/plugins/claude/reference-plugins.ts";

let dir: string;
let root: string;
let logs: string[];
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "center-refp-"));
  root = join(dir, "state", "reference-plugins");
  logs = [];
});
afterEach(async () => {
  await chmod(root, 0o700).catch(() => {});
  await rm(dir, { recursive: true, force: true });
});
const make = (): ReferencePlugins => createReferencePlugins(root, (m) => void logs.push(m));

/** 参照フォルダを作る。files は相対 path（中身は path と同じ文字）。 */
async function folder(name: string, files: string[]): Promise<string> {
  const f = join(dir, "refs", name);
  await mkdir(f, { recursive: true });
  for (const p of files) {
    await mkdir(dirname(join(f, p)), { recursive: true });
    await writeFile(join(f, p), p);
  }
  return f;
}

/** d の下の全部の path と中身（symlink はたどらず、先を書く）。 */
async function tree(d: string, base = d): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const e of await readdir(d, { withFileTypes: true })) {
    const p = join(d, e.name);
    const key = p.slice(base.length + 1);
    if (e.isSymbolicLink()) out[key] = `-> ${await readlink(p)}`;
    else if (e.isDirectory()) Object.assign(out, { [key]: "dir" }, await tree(p, base));
    else out[key] = await readFile(p, "utf8");
  }
  return out;
}

test("名前: ref-<フォルダの名前>。使えない文字は - に置き換え、空と重なりは番号を付ける", () => {
  const names = (...f: string[]): string[] => referencePluginNames(f);
  assert.deepEqual(names("/x/docs", "/x/25_Notes.v2", "/x/資料"), ["ref-docs", "ref-25_Notes.v2", "ref-資料"]);
  assert.deepEqual(names("/x/my  docs (old)", "/x/a:b@c", "/x/.hidden"), ["ref-my-docs-old", "ref-a-b-c", "ref-hidden"]);
  assert.deepEqual(names("/x/a\u200bb", "/x/c\ufe0fd", "/x/\u3164"), ["ref-a-b", "ref-c-d", "ref-1"]); // 見えない文字
  assert.deepEqual(names("/", "/x/@@", "/x/..."), ["ref-1", "ref-2", "ref-3"]);
  assert.deepEqual(names("/x/docs", "/y/docs", "/z/Docs", "/x/docs-2"), ["ref-docs", "ref-docs-2", "ref-Docs-3", "ref-docs-2-2"]);
  // macOS の分解された濁点（NFD）は、合成した形（NFC）と同じ名前
  assert.deepEqual(names("/x/ガ".normalize("NFC"), "/y/ガ".normalize("NFD")), ["ref-ガ".normalize("NFC"), "ref-ガ-2".normalize("NFC")]);
  // dir の名前にできる長さ（255 byte）に収まり、文字の途中で切れない
  const long = names(`/x/${"𠮷".repeat(63)}`, `/y/${"𠮷".repeat(63)}`);
  for (const n of long) assert.ok(Buffer.byteLength(n) <= 255 && Buffer.from(n).toString() === n, n);
  assert.notEqual(long[0], long[1]);
});

test("sync: .claude に在る skills・commands・agents だけを symlink にする。hooks と settings は渡さない。参照フォルダは変わらない", async () => {
  const a = await folder("a", [".claude/skills/s/SKILL.md", ".claude/agents/g.md", ".claude/hooks/hooks.json", ".claude/settings.json", "CLAUDE.md"]);
  const b = await folder("b", [".claude/commands/c.md"]);
  const none = await folder("none", ["x.txt"]);
  const onlySettings = await folder("only-settings", [".claude/settings.json"]);
  const before = await tree(join(dir, "refs"));
  const r = make().sync("s1", [a, none, join(dir, "missing"), onlySettings, b]);
  assert.deepEqual(r, { dir: join(root, "s1"), pluginDirs: [join(root, "s1", "ref-a"), join(root, "s1", "ref-b")] });
  assert.deepEqual(await tree(root), {
    s1: "dir",
    "s1/ref-a": "dir",
    "s1/ref-a/.claude-plugin": "dir",
    "s1/ref-a/.claude-plugin/plugin.json": '{"name":"ref-a"}\n',
    "s1/ref-a/skills": `-> ${join(a, ".claude/skills")}`,
    "s1/ref-a/agents": `-> ${join(a, ".claude/agents")}`,
    "s1/ref-b": "dir",
    "s1/ref-b/.claude-plugin": "dir",
    "s1/ref-b/.claude-plugin/plugin.json": '{"name":"ref-b"}\n',
    "s1/ref-b/commands": `-> ${join(b, ".claude/commands")}`,
  });
  assert.deepEqual(await tree(join(dir, "refs")), before);
  assert.deepEqual(logs, []);
});

test("sync: 参照フォルダが無い・どれにも .claude が無い時は置き場を作らない", async () => {
  const none = await folder("none", ["x.txt"]);
  for (const f of [[], [none]]) assert.deepEqual(make().sync("s1", f), { dir: null, pluginDirs: [] });
  await assert.rejects(lstat(root), /ENOENT/);
  assert.deepEqual(logs, []);
});

test("sync: 起動のたびに作り直す（外したフォルダ・足された .claude・置き場に足された symlink）。作りかけと古い物は残らず、参照フォルダは残る", async () => {
  const a = await folder("a", [".claude/skills/s/SKILL.md"]);
  const b = await folder("b", [".claude/skills/t/SKILL.md"]);
  const p = make();
  p.sync("s1", [a, b]);
  p.sync("s2", [a]);
  await folder("b", [".claude/commands/c.md"]);
  const before = await tree(join(dir, "refs"));
  await symlink(a, join(root, "s1", "ref-b", "agents")); // 置き場は claude が書ける
  assert.deepEqual(p.sync("s1", [b]).pluginDirs, [join(root, "s1", "ref-b")]);
  assert.deepEqual((await readdir(root)).sort(), ["s1", "s2"]);
  assert.deepEqual(await readdir(join(root, "s1")), ["ref-b"]);
  assert.deepEqual((await readdir(join(root, "s1", "ref-b"))).sort(), [".claude-plugin", "commands", "skills"]);
  assert.equal(p.sync("s1", []).dir, null);
  assert.deepEqual(await readdir(root), ["s2"]);
  assert.deepEqual(await tree(join(dir, "refs")), before);
  assert.deepEqual(logs, []);
});

test("session の名前の大文字と小文字だけが違っても、置き場は別", async () => {
  const a = await folder("a", [".claude/skills/s/SKILL.md"]);
  const p = make();
  const dirs = ["Ab", "ab", "aB"].map((s) => p.sync(s, [a]).dir!.toLowerCase());
  assert.equal(new Set(dirs).size, 3);
});

test("remove: その session の置き場だけを消す。symlink の先は残る。無い時は何もしない", async () => {
  const a = await folder("a", [".claude/skills/s/SKILL.md", ".claude/commands/c.md", ".claude/agents/g.md"]);
  const before = await tree(join(dir, "refs"));
  const p = make();
  p.remove("s1"); // root も無い
  p.sync("s1", [a]);
  p.sync("s2", [a]);
  p.remove("s1");
  p.remove("s1");
  assert.deepEqual(await readdir(root), ["s2"]);
  assert.deepEqual(await tree(join(dir, "refs")), before);
  assert.deepEqual(logs, []);
});

test("片付け: center が作った物でない file は消さない。置き場が symlink に差し替えられていても、先に触らない", async () => {
  const a = await folder("a", [".claude/skills/s/SKILL.md"]);
  const victim = await folder("victim", ["ref-a/.claude-plugin/plugin.json"]);
  await symlink(a, join(victim, "ref-a", "skills"));
  const before = await tree(join(dir, "refs"));
  const p = make();
  // 知らない file が在る
  p.sync("s1", [a]);
  await writeFile(join(root, "s1", "ref-a", "memo.txt"), "memo");
  assert.equal(p.sync("s1", [a]).pluginDirs.length, 1); // 新しい置き場は作れる
  assert.deepEqual((await readdir(join(root, "s1", "ref-a"))).sort(), [".claude-plugin", "skills"]);
  const kept = (await readdir(root)).filter((n) => n.startsWith(".old-"));
  assert.equal(kept.length, 1);
  assert.equal(await readFile(join(root, kept[0], "ref-a", "memo.txt"), "utf8"), "memo");
  assert.equal(logs.length, 1);
  // plugin の dir が symlink に差し替わった
  await rename(join(root, "s1", "ref-a"), join(dir, "moved"));
  await symlink(join(victim, "ref-a"), join(root, "s1", "ref-a"));
  p.sync("s1", [a]);
  // 置き場そのものが symlink に差し替わった
  await rename(join(root, "s1"), join(dir, "moved2"));
  await symlink(victim, join(root, "s1"));
  p.remove("s1");
  assert.equal(logs.length, 3);
  assert.deepEqual(await tree(join(dir, "refs")), before);
});

test("sync: 置き場に書けない時は投げず、plugin 無しを返し、log に理由が 1 行。書けるようになれば次の起動で作る", { skip: process.getuid?.() === 0 }, async () => {
  const a = await folder("a", [".claude/skills/s/SKILL.md"]);
  await mkdir(root, { recursive: true });
  await chmod(root, 0o500);
  assert.deepEqual(make().sync("s1", [a]), { dir: null, pluginDirs: [] });
  assert.equal(logs.length, 1);
  assert.match(logs[0], /作れない.*project=s1 EACCES/);
  await chmod(root, 0o700);
  assert.deepEqual(await readdir(root), []);
  assert.equal(make().sync("s1", [a]).pluginDirs.length, 1);
});

test("sync: 作った後に置き場へ入れ替えられない時も同じ。作りかけは残さず、参照フォルダは残る", async () => {
  const a = await folder("a", [".claude/skills/s/SKILL.md"]);
  const before = await tree(join(dir, "refs"));
  assert.deepEqual(make().sync("x".repeat(300), [a]), { dir: null, pluginDirs: [] }); // dir の名前にできない長さ
  assert.equal(logs.length, 1);
  assert.match(logs[0], /作れない.*ENAMETOOLONG/);
  assert.deepEqual(await readdir(root), []);
  assert.deepEqual(await tree(join(dir, "refs")), before);
});

/** 別の process を procs 個起こし、それぞれ session s1 の置き場を ms の間、作り直し続ける。process ごとの参照フォルダは sets[i % sets.length]。 */
async function hammer(sets: string[][], procs: number, ms: number): Promise<{ n: number; bad: string[] }[]> {
  const code = `
    const { createReferencePlugins } = await import(${JSON.stringify(new URL("../../../src/plugins/claude/reference-plugins.ts", import.meta.url).href)});
    const sets = JSON.parse(process.argv[1]);
    const mine = sets[Number(process.argv[2]) % sets.length];
    const bad = [];
    const p = createReferencePlugins(${JSON.stringify(root)}, (m) => bad.push(m));
    const until = Date.now() + ${ms};
    let n = 0;
    while (Date.now() < until) { n++; if (p.sync("s1", mine).pluginDirs.length !== mine.length) bad.push("no plugin"); }
    console.log(JSON.stringify({ n, bad: bad.slice(0, 3) }));`;
  const run = promisify(execFile);
  const cwd = fileURLToPath(new URL("..", import.meta.url));
  const out = await Promise.all(
    Array.from({ length: procs }, (_, i) => run(process.execPath, ["--import", "tsx", "--input-type=module", "-e", code, JSON.stringify(sets), String(i)], { cwd })),
  );
  return out.map(({ stdout }) => JSON.parse(stdout) as { n: number; bad: string[] });
}

test("同時の作り直し: 別の process が同じ session の置き場を作り直し続けても、どれも失敗せず、最後は揃った 1 つだけが残る", async () => {
  const a = await folder("a", [".claude/skills/s/SKILL.md"]);
  const b = await folder("b", [".claude/skills/s/SKILL.md"]);
  const before = await tree(join(dir, "refs"));
  for (const r of await hammer([[a, b]], 6, 700)) {
    assert.ok(r.n > 1);
    assert.deepEqual(r.bad, []);
  }
  assert.deepEqual(await readdir(root), ["s1"]);
  assert.deepEqual((await readdir(join(root, "s1"))).sort(), ["ref-a", "ref-b"]);
  assert.deepEqual(await tree(join(dir, "refs")), before);
});

test("同時の作り直し: 参照フォルダが違う process が重なっても、どれも失敗せず、最後はどちらかの揃った 1 つだけが残る", async () => {
  const a = await folder("a", [".claude/skills/s/SKILL.md"]);
  const b = await folder("b", [".claude/skills/s/SKILL.md"]);
  const before = await tree(join(dir, "refs"));
  for (const r of await hammer([[a, b], [b]], 6, 700)) {
    assert.ok(r.n > 1);
    assert.deepEqual(r.bad, []);
  }
  assert.deepEqual(await readdir(root), ["s1"]);
  const names = (await readdir(join(root, "s1"))).sort();
  assert.ok(names.join() === "ref-a,ref-b" || names.join() === "ref-b", names.join());
  for (const n of names) assert.deepEqual(await readdir(join(root, "s1", n)).then((l) => l.sort()), [".claude-plugin", "skills"]);
  assert.deepEqual(await tree(join(dir, "refs")), before);
});

test("同じ中身の置き場は、作り直さない（動いている claude の足元を入れ替えない）", async () => {
  const a = await folder("a", [".claude/skills/s/SKILL.md"]);
  const p = make();
  p.sync("s1", [a]);
  const ino = (await lstat(join(root, "s1"))).ino;
  p.sync("s1", [a]);
  assert.equal((await lstat(join(root, "s1"))).ino, ino);
  await writeFile(join(root, "s1", "ref-a", "extra"), "x");
  p.sync("s1", [a]);
  assert.deepEqual((await readdir(join(root, "s1", "ref-a"))).sort(), [".claude-plugin", "skills"]);
});
