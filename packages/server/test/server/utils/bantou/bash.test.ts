import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { link, lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { toNodeListener, createApp, defineEventHandler, toWebRequest } from "h3";
import { runBash, setBashWorkspace, type BashCaller, type BashResult } from "../../../../server/utils/bantou/bash";
import { handleMcpRequest, startMcpListener } from "../../../../server/utils/bantou/mcp";
import { stateStore } from "../../../../server/utils/bantou/state";

// 一時 dir は test 専用（cwd 配下。本物の workspace には触れない）
let base: string;
let ws: string;
let outside: string;

const exists = (p: string): Promise<boolean> => lstat(p).then(() => true, () => false);
const put = async (p: string, body = "x"): Promise<void> => {
  await mkdir(join(p, ".."), { recursive: true });
  await writeFile(p, body);
};

/** dir の file system が名前の大文字小文字を区別するか（Linux の ext4 などは区別する。macOS の既定の APFS は区別しない）。 */
async function caseSensitive(dir: string): Promise<boolean> {
  const name = `.case-probe-${Math.random().toString(36).slice(2)}`;
  await writeFile(join(dir, name), "x");
  try {
    return !(await exists(join(dir, name.toUpperCase())));
  } finally {
    await rm(join(dir, name), { force: true });
  }
}

const w1: BashCaller = { workerId: "w1" };
const w2: BashCaller = { workerId: "w2" };

const rmPaths = (c: BashCaller, paths: string[], recursive?: boolean): Promise<BashResult> =>
  runBash(ws, c, { action: "rm", paths, recursive });

before(async () => {
  base = await mkdtemp(join(process.cwd(), ".bash-test-"));
  outside = join(base, "outside");
  await mkdir(outside, { recursive: true });
  await writeFile(join(outside, "secret.txt"), "secret");
});
after(async () => {
  setBashWorkspace(undefined);
  await rm(base, { recursive: true, force: true });
});

/** worker を 1 つ作る（dir・worktree の .git（file）・logs/ と、cap の state.json の記録）。 */
async function addWorker(cap: string, id: string): Promise<void> {
  const d = join(ws, cap, id);
  await mkdir(join(d, "logs"), { recursive: true });
  await writeFile(join(d, ".git"), `gitdir: ${join(ws, cap, "origin", ".git", "worktrees", id)}\n`);
  await writeFile(join(d, "logs", "mcp.json"), "{}");
  await writeFile(join(d, "logs", "owner.json"), "{}");
  await stateStore(ws).put({ worker_id: id, session_id: `s-${id}`, parent_id: cap, ws: "ws://c/ws", last_started_at: null, last_finished_at: null });
}

/** 各 test で作り直す workspace: cap-a/w1 cap-a/w2 cap-b/w3（記録は cap-a/state.json・cap-b/state.json） */
async function fresh(): Promise<void> {
  ws = join(base, `ws-${Math.random().toString(36).slice(2)}`);
  await addWorker("cap-a", "w1");
  await addWorker("cap-a", "w2");
  await addWorker("cap-b", "w3");
}

const w1dir = (): string => join(ws, "cap-a", "w1");
const reasons = (r: BashResult): string[] => r.skipped.map((s) => s.reason);

test("rm: 自分の dir 配下の file を消す", async () => {
  await fresh();
  await put(join(w1dir(), "a.txt"));
  await put(join(w1dir(), "sub", "b.txt"));
  const r = await rmPaths(w1, ["a.txt", "sub/b.txt"]);
  assert.deepEqual(r, { removed: ["a.txt", "sub/b.txt"], skipped: [] });
  assert.ok(!(await exists(join(w1dir(), "a.txt"))));
  assert.ok(await exists(join(w1dir(), "sub")));
});

test("rm: 存在しない path は skipped", async () => {
  await fresh();
  const r = await rmPaths(w1, ["nope", "no/such/dir/x"]);
  assert.deepEqual(r.removed, []);
  assert.deepEqual(reasons(r), ["存在しない", "存在しない"]);
});

test("rm: 絶対パス・.. ・空文字・自分の dir そのもの・~ は拒否", async () => {
  await fresh();
  await put(join(ws, "cap-a", "w2", "other.txt"));
  const abs = join(outside, "secret.txt");
  const r = await rmPaths(w1, [abs, "../w2/other.txt", "a/../../w2/other.txt", "", ".", "./", "./.", "sub/..", "~/x", "C:/x", "a\\b"]);
  assert.deepEqual(r.removed, []);
  assert.equal(r.skipped.length, 11);
  assert.ok(await exists(abs));
  assert.ok(await exists(join(ws, "cap-a", "w2", "other.txt")));
  assert.ok(await exists(w1dir()));
  assert.match(r.skipped[0]!.reason, /絶対パス/);
  assert.match(r.skipped[4]!.reason, /dir そのもの/);
});

test("rm: .git は回避形（./ ・ 末尾 / ・ .git/../ ・ 大文字小文字 ・ 配下）でも拒否", async () => {
  await fresh();
  const paths = [".git", "./.git", ".git/", ".GIT", ".Git/", ".git/x", ".git/../.git", "x/../.git", ".git/./", "./.git/config"];
  const r = await rmPaths(w1, paths, true);
  assert.deepEqual(r.removed, []);
  assert.equal(r.skipped.length, paths.length);
  assert.ok(await exists(join(w1dir(), ".git")));
});

test("rm: logs/ はもう守る対象でない（KEEP_ENTRIES は .git だけ）。下の階層の .git は消せる", async () => {
  await fresh();
  await put(join(w1dir(), "sub", ".git"), "x");
  const r = await rmPaths(w1, ["logs", "sub/.git"], true);
  assert.deepEqual(r, { removed: ["logs", "sub/.git"], skipped: [] });
  assert.ok(await exists(join(w1dir(), ".git")));
});

test("rm: dir は recursive: true の時だけ消す", async () => {
  await fresh();
  await put(join(w1dir(), "d", "deep", "f.txt"));
  const no = await rmPaths(w1, ["d"]);
  assert.deepEqual(no.removed, []);
  assert.match(no.skipped[0]!.reason, /recursive: true/);
  assert.ok(await exists(join(w1dir(), "d", "deep", "f.txt")));
  const noFalse = await rmPaths(w1, ["d"], false);
  assert.equal(noFalse.removed.length, 0);
  const yes = await rmPaths(w1, ["d/"], true);
  assert.deepEqual(yes.removed, ["d/"]);
  assert.ok(!(await exists(join(w1dir(), "d"))));
});

test("rm: symlink は辿らず link 自体を消す（file / dir 向き、recursive 無しでも）", async () => {
  await fresh();
  await symlink(join(outside, "secret.txt"), join(w1dir(), "lnk-file"));
  await symlink(outside, join(w1dir(), "lnk-dir"));
  const r = await rmPaths(w1, ["lnk-file", "lnk-dir"]);
  assert.deepEqual(r.removed, ["lnk-file", "lnk-dir"]);
  assert.ok(!(await exists(join(w1dir(), "lnk-file"))));
  assert.ok(!(await exists(join(w1dir(), "lnk-dir"))));
  assert.equal(await readFile(join(outside, "secret.txt"), "utf8"), "secret");
});

test("rm: 親 dir が範囲外を指す symlink 経由は拒否（脱出防止）", async () => {
  await fresh();
  await symlink(outside, join(w1dir(), "esc"));
  const r = await rmPaths(w1, ["esc/secret.txt", "esc/nope"], true);
  assert.deepEqual(r.removed, []);
  assert.equal(r.skipped.length, 2);
  assert.match(r.skipped[0]!.reason, /範囲外/);
  assert.equal(await readFile(join(outside, "secret.txt"), "utf8"), "secret");
  // 他の worker の dir を指す symlink も同じ
  await put(join(ws, "cap-a", "w2", "keep.txt"));
  await symlink(join(ws, "cap-a", "w2"), join(w1dir(), "to-w2"));
  const r2 = await rmPaths(w1, ["to-w2/keep.txt"]);
  assert.deepEqual(r2.removed, []);
  assert.ok(await exists(join(ws, "cap-a", "w2", "keep.txt")));
});

test("rm: 自分の dir 内の別名 symlink 経由で .git を消そうとしても拒否", async () => {
  await fresh();
  await symlink(w1dir(), join(w1dir(), "self"));
  const r = await rmPaths(w1, ["self/.git", "self/./.git"], true);
  assert.deepEqual(r.removed, []);
  assert.match(r.skipped[0]!.reason, /\.git/);
  assert.ok(await exists(join(w1dir(), ".git")));
  // link 自体は消せる
  await symlink(join(w1dir(), ".git"), join(w1dir(), "alias"));
  const r2 = await rmPaths(w1, ["alias"]);
  assert.deepEqual(r2.removed, ["alias"]);
  assert.ok(await exists(join(w1dir(), ".git")));
});

test("rm: recursive 削除は dir 内の symlink を辿らない（link だけ消え、指す先は残る）", async () => {
  await fresh();
  await put(join(w1dir(), "tree", "f.txt"));
  await symlink(outside, join(w1dir(), "tree", "out-link"));
  await symlink(join(outside, "secret.txt"), join(w1dir(), "tree", "file-link"));
  const r = await rmPaths(w1, ["tree"], true);
  assert.deepEqual(r.removed, ["tree"]);
  assert.ok(!(await exists(join(w1dir(), "tree"))));
  assert.equal(await readFile(join(outside, "secret.txt"), "utf8"), "secret");
});

test("rm: worker は他の worker の path を消せない（相対でも worker: 接頭辞でも）", async () => {
  await fresh();
  await put(join(ws, "cap-a", "w2", "f.txt"));
  const r = await rmPaths(w1, ["../w2/f.txt", "worker:w2/f.txt", "workers/w2/f.txt"]);
  assert.deepEqual(r.removed, []);
  assert.ok(await exists(join(ws, "cap-a", "w2", "f.txt")));
  // 逆向きも同じ
  await put(join(w1dir(), "g.txt"));
  const r2 = await rmPaths(w2, ["../w1/g.txt"]);
  assert.deepEqual(r2.removed, []);
  assert.ok(await exists(join(w1dir(), "g.txt")));
});

test("rm: 検査と削除の間に親が symlink に差し替わっても外は消えない（削除直前の再検査）", async () => {
  await fresh();
  await put(join(w1dir(), "p", "victim.txt"));
  await put(join(outside, "p-victim.txt"));
  // 実際の競合は再現できないので、差し替え後の状態（p が外を指す symlink）で拒否されることを確かめる
  await rm(join(w1dir(), "p"), { recursive: true });
  await symlink(outside, join(w1dir(), "p"));
  const r = await rmPaths(w1, ["p/p-victim.txt"]);
  assert.deepEqual(r.removed, []);
  assert.ok(await exists(join(outside, "p-victim.txt")));
});

test("rm: 全部拒否でも throw せず skipped に理由、重複 path は 2 つ目が存在しない", async () => {
  await fresh();
  await put(join(w1dir(), "d.txt"));
  const r = await rmPaths(w1, ["d.txt", "d.txt", "../x"]);
  assert.deepEqual(r.removed, ["d.txt"]);
  assert.equal(r.skipped.length, 2);
});

test("bash: 未知 action は throw（handler 表に無い、prototype 名も不可）", async () => {
  await fresh();
  await assert.rejects(runBash(ws, w1, { action: "mv", paths: ["a"] }), /未知の action/);
  await assert.rejects(runBash(ws, w1, { action: "constructor", paths: ["a"] }), /未知の action/);
  await assert.rejects(runBash(ws, w1, { action: "toString", paths: ["a"] }), /未知の action/);
});

// -- MCP 経由 ---------------------------------------------------------------------

function rpc(url: string, body: object, headers: Record<string, string>): Promise<Response> {
  return fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
    body: JSON.stringify(body),
  });
}
const callBash = (args: unknown) => ({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "bash", arguments: args } });
type ToolReply = { result?: { content: Array<{ text: string }>; isError?: boolean }; error?: unknown };

test("mcp bash: worker にだけ載り（道具は bash と prepare_workspace）、返り値・isError の規則に従う", async () => {
  await fresh();
  setBashWorkspace(ws);
  await put(join(w1dir(), "a.txt"));
  await put(join(w1dir(), "keep", "b.txt"));
  const app = createApp().use("/mcp", defineEventHandler((e) => handleMcpRequest(toWebRequest(e))));
  const l = await startMcpListener(toNodeListener(app), { port: 0, bind: "127.0.0.1" });
  try {
    const url = `http://127.0.0.1:${l.port}/mcp`;
    const hw = { "x-bantou-worker-id": "w1" };
    const names = async (h: Record<string, string>): Promise<string[]> =>
      ((await (await rpc(url, { jsonrpc: "2.0", id: 1, method: "tools/list" }, h)).json()) as { result: { tools: Array<{ name: string }> } }).result.tools.map((t) => t.name);
    assert.deepEqual(await names(hw), ["bash", "prepare_workspace"]);
    // header 無しには道具が載らない（tools/list 自体が成り立たない）
    await assert.rejects(names({}));

    // 一部成功・一部拒否は isError でない
    const ok = (await (await rpc(url, callBash({ action: "rm", paths: ["a.txt", "../x", "keep"] }), hw)).json()) as ToolReply;
    assert.ok(!ok.result!.isError);
    const body = JSON.parse(ok.result!.content[0]!.text) as BashResult;
    assert.deepEqual(body.removed, ["a.txt"]);
    assert.equal(body.skipped.length, 2);
    assert.ok(await exists(join(w1dir(), "keep", "b.txt")));

    // 全部拒否でも isError でない
    const all = (await (await rpc(url, callBash({ action: "rm", paths: [".git", "state.json"] }), hw)).json()) as ToolReply;
    assert.ok(!all.result!.isError);
    assert.equal((JSON.parse(all.result!.content[0]!.text) as BashResult).skipped.length, 2);

    // 未知 action は isError
    const unk = (await (await rpc(url, callBash({ action: "mv", paths: ["a"] }), hw)).json()) as ToolReply;
    assert.equal(unk.result?.isError, true);
    assert.match(unk.result!.content[0]!.text, /未知の action/);

    // 引数の形の不正は isError（SDK が検証エラーを返す）
    for (const bad of [
      { action: "rm" },
      { action: "rm", paths: [] },
      { action: "rm", paths: "a" },
      { action: "rm", paths: [1] },
      { action: "rm", paths: ["a"], recursive: "yes" },
      { action: "rm", paths: Array.from({ length: 101 }, (_, i) => `f${i}`) },
      { action: "rm", paths: ["a".repeat(1025)] },
      { paths: ["a"] },
    ]) {
      const r = (await (await rpc(url, callBash(bad), hw)).json()) as ToolReply;
      assert.ok(r.error !== undefined || r.result?.isError === true, JSON.stringify(bad).slice(0, 60));
      if (r.result) assert.equal(r.result.isError, true);
    }
    // 100 件ちょうど・1024 文字ちょうどは受理（skipped で返る）
    const edge = (await (await rpc(url, callBash({ action: "rm", paths: Array.from({ length: 100 }, (_, i) => `f${i}`) }), hw)).json()) as ToolReply;
    assert.ok(!edge.result!.isError);

    // header 無しは isError（tool 自体が載らない or 拒否）
    const none = (await (await rpc(url, callBash({ action: "rm", paths: ["a"] }), {})).json()) as ToolReply;
    assert.ok(none.error !== undefined || none.result?.isError === true);

    // workspace 未設定（起動中・終了中）は isError
    setBashWorkspace(undefined);
    const down = (await (await rpc(url, callBash({ action: "rm", paths: ["a"] }), hw)).json()) as ToolReply;
    assert.equal(down.result?.isError, true);
  } finally {
    setBashWorkspace(undefined);
    await l.close();
  }
});

// -- review 追補 -----------------------------------------------------------------

test("rm: prefix 兄弟 dir（w-1 と w-10）を指す symlink 経由は範囲外で拒否", async () => {
  await fresh();
  const [a, b, caller] = ["w-1", "w-10", { workerId: "w-1" }] as const;
  for (const id of [a, b]) await addWorker("cap-a", id);
  await put(join(ws, "cap-a", b, "victim.txt"));
  await symlink(join(ws, "cap-a", b), join(ws, "cap-a", a, "sib"));
  const r = await rmPaths(caller, ["sib/victim.txt"], true);
  assert.deepEqual(r.removed, []);
  assert.match(r.skipped[0]!.reason, /範囲外/);
  assert.ok(await exists(join(ws, "cap-a", b, "victim.txt")));
  // link 自体は消せる
  assert.deepEqual((await rmPaths(caller, ["sib"])).removed, ["sib"]);
});

test("rm: .GIT / .Git/x は大文字小文字違いでも保護の文言で拒否", async () => {
  await fresh();
  const r = await rmPaths(w1, [".GIT", ".Git/x"], true);
  assert.deepEqual(r.removed, []);
  assert.deepEqual(reasons(r), Array(2).fill(".git は worktree の記録（cap の origin を指す）なので消せない"));
});

test("rm: .git は名前でなく実体で守る。file system が同じ物とみなす別の名前（大文字小文字・HFS+ が無視する文字・hard link・自分の dir への symlink 経由）でも消えない", async () => {
  await fresh();
  const PROTECTED = ".git は worktree の記録（cap の origin を指す）なので消せない";
  const git = join(w1dir(), ".git");
  const orig = await lstat(git);
  const body = await readFile(git, "utf8");
  // hard link はどの file system でも同じ実体を別の名前で指す（名前の比べでは .git と分からない）
  await link(git, join(w1dir(), "hard"));
  await symlink(w1dir(), join(w1dir(), "self"));
  // HFS+ は U+200C・U+200D・U+200E・U+FEFF などを名前の比べで無視する（.g\u200cit が .git と同じ file）。APFS・ext4 では存在しない名前
  const paths = [".GIT", ".Git", "self/.GIT", "SELF/.git", ".g\u200cit", "\ufeff.git", ".git\u200e", "self/.g\u200dit", "hard", "self/hard", "HARD"];
  // この file system で .git と同じ実体を指す名前（hard・self/hard は常に。大文字小文字を区別しなければ .GIT・SELF/.git・HARD も）
  const same = await Promise.all(paths.map((p) => lstat(join(w1dir(), p)).then((s) => s.dev === orig.dev && s.ino === orig.ino, () => false)));
  assert.ok(same[paths.indexOf("hard")] && same[paths.indexOf("self/hard")]);
  const r = await rmPaths(w1, paths, true);
  assert.deepEqual(r.removed, []);
  assert.deepEqual(r.skipped.map((s) => s.path), paths);
  paths.forEach((p, i) => {
    const reason = r.skipped[i]!.reason;
    if (same[i]) assert.equal(reason, PROTECTED, p);
    else assert.ok(reason === PROTECTED || reason === "存在しない", `${p}: ${reason}`);
  });
  const now = await lstat(git);
  assert.equal(now.ino, orig.ino);
  assert.equal(await readFile(git, "utf8"), body);
  assert.ok(await exists(join(w1dir(), "hard")));
  // .git と別の実体（.git を指す symlink）は今まで通り消せる
  await symlink(git, join(w1dir(), "alias"));
  assert.deepEqual((await rmPaths(w1, ["alias"])).removed, ["alias"]);
});

test("rm: worker の dir の外の server の記録（cap の state.json・plugin-state.json・jsonl/、workspace の直下）は、名前や symlink の先の大文字小文字を替えても届かない", async () => {
  await fresh();
  const cap = join(ws, "cap-a");
  await put(join(cap, "jsonl", "w1.jsonl"), "{}");
  await put(join(cap, "plugin-state.json"), "{}");
  await put(join(ws, "centers.json"), "{}");
  await symlink(cap, join(w1dir(), "up"));
  await symlink(ws, join(w1dir(), "top"));
  // 先の大文字小文字を替えた symlink（区別しない file system では cap-a・w1 と同じ dir、区別すれば存在しない）
  await symlink(join(ws, "CAP-A"), join(w1dir(), "upc"));
  await symlink(join(ws, "CAP-A", "W1"), join(w1dir(), "selfc"));
  const paths = [
    "../STATE.JSON", "../State.Json", "UP/STATE.JSON", "up/State.Json", "up/STATE.JSON/", "Up/./state.json", "up/\u017Ftate.json",
    "up/PLUGIN-STATE.JSON", "UP/JSONL", "up/jsonl/W1.JSONL", "upc/state.json", "upc/STATE.JSON", "upc/jsonl",
    "top/CENTERS.JSON", "TOP/CAP-A/STATE.JSON", "selfc/.git", "selfc/.GIT", "SELFC/../state.json",
  ];
  const r = await rmPaths(w1, paths, true);
  assert.deepEqual(r.removed, []);
  assert.equal(r.skipped.length, paths.length);
  for (const p of [join(cap, "state.json"), join(cap, "plugin-state.json"), join(cap, "jsonl", "w1.jsonl"), join(ws, "centers.json"), join(w1dir(), ".git")]) {
    assert.ok(await exists(p), p);
  }
});

test("rm: 範囲は <workspace>/<cap の名前>/<worker の id>/。worker の dir の state.json は server の記録ではない（作られていれば消せる）", async () => {
  await fresh();
  await put(join(w1dir(), "state.json"), "{}");
  await put(join(w1dir(), "STATE.JSON"), "{}");
  // 大文字小文字を区別しない file system（macOS の既定の APFS など）では 2 つの名前が同じ 1 つの file を指す: 1 つ目で消え、2 つ目は存在しない
  const sensitive = await caseSensitive(w1dir());
  assert.equal((await readdir(w1dir())).filter((n) => n.toLowerCase() === "state.json").length, sensitive ? 2 : 1);
  const r = await rmPaths(w1, ["state.json", "STATE.JSON"]);
  assert.deepEqual(
    r,
    sensitive
      ? { removed: ["state.json", "STATE.JSON"], skipped: [] }
      : { removed: ["state.json"], skipped: [{ path: "STATE.JSON", reason: "存在しない" }] },
  );
  assert.ok(!(await exists(join(w1dir(), "state.json"))));
  assert.ok(!(await exists(join(w1dir(), "STATE.JSON"))));
  // cap の state.json・jsonl/ は worker の dir の外（.. も symlink 経由も不可）
  await put(join(ws, "cap-a", "jsonl", "w1.jsonl"), "{}");
  await symlink(join(ws, "cap-a"), join(w1dir(), "up"));
  const r2 = await rmPaths(w1, ["../state.json", "../jsonl", "up/state.json", "up/jsonl/w1.jsonl", "up/jsonl"], true);
  assert.deepEqual(r2.removed, []);
  assert.equal(r2.skipped.length, 5);
  assert.ok(await exists(join(ws, "cap-a", "state.json")));
  assert.ok(await exists(join(ws, "cap-a", "jsonl", "w1.jsonl")));
});

test("rm: 別の cap の worker の dir には届かない。記録の無い worker（旧い workers/<id>/ の worker を含む）は全部断る", async () => {
  await fresh();
  await put(join(ws, "cap-b", "w3", "mine.txt"));
  await put(join(w1dir(), "x.txt"));
  const r = await rmPaths({ workerId: "w3" }, ["../../cap-a/w1/x.txt", "mine.txt"]);
  assert.deepEqual(r.removed, ["mine.txt"]);
  assert.ok(await exists(join(w1dir(), "x.txt")));
  // 旧い配置の worker（記録は cap の state.json に無い）
  await put(join(ws, "workers", "w-legacy", "tmp", "f.txt"));
  const legacy = await rmPaths({ workerId: "w-legacy" }, ["tmp"], true);
  assert.deepEqual(legacy.removed, []);
  assert.deepEqual(reasons(legacy), ["worker の記録が無い: w-legacy"]);
  assert.ok(await exists(join(ws, "workers", "w-legacy", "tmp", "f.txt")));
  // 不正な id も同じ
  assert.deepEqual(reasons(await rmPaths({ workerId: "../cap-a" }, ["w1/x.txt"])), ["worker の記録が無い: ../cap-a"]);
  assert.ok(await exists(join(w1dir(), "x.txt")));
});

test("rm: NUL・バックスラッシュ・~ は reason つきで拒否", async () => {
  await fresh();
  const r = await rmPaths(w1, ["a\0b", "a\\b", "~/x", "~"]);
  assert.deepEqual(r.removed, []);
  assert.deepEqual(reasons(r), ["NUL 文字は不可", "バックスラッシュは不可", "~ は不可", "~ は不可"]);
});
