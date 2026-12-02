import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { toNodeListener, createApp, defineEventHandler, toWebRequest } from "h3";
import { setBashWorkspace } from "../../../../server/utils/bantou/bash";
import { handleMcpRequest, startMcpListener } from "../../../../server/utils/bantou/mcp";
import { stateStore } from "../../../../server/utils/bantou/state";
import { PrepareError, checkRepo, prepareWorkspace, redactCredentials, type PrepareResult } from "../../../../server/utils/bantou/workspace";

// 一時 dir は test 専用（cwd 配下。本物の workspace には触れない）。git は利用者の設定を読まない
let base: string;
let ws: string;
let src: string;
let srcHead: string;
const savedEnv: Record<string, string | undefined> = {};

/** clone の元に使う URL（insteadOf で test の local の repo に向ける。道具は local の path・file:// を受けないため）。 */
const REPO = "https://example.invalid/src.git";
const REPO2 = "https://example.invalid/other.git";

const TEST_ENV: Record<string, string> = {
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.invalid",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.invalid",
  GIT_CONFIG_COUNT: "2",
  GIT_CONFIG_KEY_1: "protocol.file.allow",
  GIT_CONFIG_VALUE_1: "always",
};

const exists = (p: string): Promise<boolean> => lstat(p).then(() => true, () => false);
const g = (args: string[]): string => execFileSync("git", args, { encoding: "utf8", env: process.env }).trim();

before(async () => {
  base = await mkdtemp(join(process.cwd(), ".workspace-test-"));
  src = join(base, "src");
  for (const [k, v] of Object.entries({ ...TEST_ENV, GIT_CONFIG_GLOBAL: join(base, "gitconfig"), GIT_CONFIG_KEY_0: `url.file://${src}.insteadOf`, GIT_CONFIG_VALUE_0: REPO })) {
    savedEnv[k] = process.env[k];
    process.env[k] = v;
  }
  await writeFile(join(base, "gitconfig"), "");
  g(["init", "-q", "-b", "main", src]);
  await writeFile(join(src, "README"), "hello\n");
  g(["-C", src, "add", "README"]);
  g(["-C", src, "commit", "-q", "-m", "one"]);
  srcHead = g(["-C", src, "rev-parse", "HEAD"]);
});
after(async () => {
  setBashWorkspace(undefined);
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  await rm(base, { recursive: true, force: true });
});

/** worker を 1 つ作る（空の dir と、cap の state.json の記録。server の launch と同じ）。 */
async function addWorker(cap: string, id: string): Promise<string> {
  const d = join(ws, cap, id);
  await mkdir(d, { recursive: true });
  await stateStore(ws).put({ worker_id: id, session_id: `s-${id}`, parent_id: cap, ws: "ws://c/ws", last_started_at: null, last_finished_at: null });
  return d;
}

async function fresh(): Promise<void> {
  ws = join(base, `ws-${Math.random().toString(36).slice(2)}`);
}

const origin = (cap: string): string => join(ws, cap, "origin");

async function failKind(p: Promise<unknown>): Promise<{ kind: string; message: string }> {
  try {
    await p;
  } catch (e) {
    assert.ok(e instanceof PrepareError, String(e));
    return { kind: e.kind, message: e.message };
  }
  assert.fail("失敗しなかった");
}

test("prepare_workspace: repo 在り・origin 無し → clone し、origin の HEAD を外し、worker の dir そのものを bantou/<id> の worktree にする（起点は origin/HEAD）", async () => {
  await fresh();
  const d = await addWorker("cap-a", "w1");
  const r = await prepareWorkspace(ws, "w1", REPO);
  assert.deepEqual(r, { path: d, branch: "bantou/w1", origin: "cloned", head: srcHead });
  assert.equal(g(["-C", origin("cap-a"), "config", "--get", "remote.origin.url"]), REPO, "元は渡された URL のまま");
  assert.equal(g(["-C", origin("cap-a"), "rev-parse", "--abbrev-ref", "HEAD"]), "HEAD", "origin は branch から外れている");
  assert.equal((await lstat(join(d, ".git"))).isFile(), true, "worker の dir の root が worktree（下に 1 段切らない）");
  assert.equal(g(["-C", d, "rev-parse", "--abbrev-ref", "HEAD"]), "bantou/w1");
  assert.equal(g(["-C", d, "rev-parse", "--show-toplevel"]), d);
  assert.ok(await exists(join(d, "README")));
});

test("prepare_workspace: repo 無し・origin 無し → git init と空の commit 1 個。worktree の起点は今の commit", async () => {
  await fresh();
  const d = await addWorker("cap-a", "w1");
  const r = await prepareWorkspace(ws, "w1");
  assert.equal(r.origin, "initialized");
  assert.equal(r.branch, "bantou/w1");
  assert.equal(r.path, d);
  assert.equal(g(["-C", origin("cap-a"), "rev-list", "--count", "HEAD"]), "1");
  assert.equal(g(["-C", origin("cap-a"), "rev-parse", "HEAD"]), r.head);
  assert.equal(g(["-C", origin("cap-a"), "rev-parse", "--abbrev-ref", "HEAD"]), "HEAD");
  assert.equal(g(["-C", origin("cap-a"), "diff-tree", "--no-commit-id", "-r", "--name-only", "HEAD"]), "", "空の commit");
  assert.equal(g(["-C", d, "rev-parse", "--abbrev-ref", "HEAD"]), "bantou/w1");
  assert.deepEqual(await readdir(d), [".git"]);
});

test("prepare_workspace: repo 無しの空の commit は git の identity が無い host でも作れる（author・committer は bantou <bantou@localhost>）。origin の config に user.* は書かず、worker の commit には効かない", async () => {
  await fresh();
  const d = await addWorker("cap-a", "w1");
  // identity の無い host を作る: env の名前を消し、useConfigOnly で host 名からの推測も止める
  const keys = ["GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL", "EMAIL", "GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_2", "GIT_CONFIG_VALUE_2"];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  for (const k of ["GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL", "EMAIL"]) delete process.env[k];
  Object.assign(process.env, { GIT_CONFIG_COUNT: "3", GIT_CONFIG_KEY_2: "user.useConfigOnly", GIT_CONFIG_VALUE_2: "true" });
  try {
    const r = await prepareWorkspace(ws, "w1");
    assert.equal(r.origin, "initialized");
    assert.equal(g(["-C", origin("cap-a"), "log", "-1", "--format=%an <%ae>|%cn <%ce>"]), "bantou <bantou@localhost>|bantou <bantou@localhost>");
    // origin の .git/config（worktree と共有）に user.* が無い
    assert.equal((await readFile(join(origin("cap-a"), ".git", "config"), "utf8")).includes("[user]"), false);
    assert.throws(
      () => execFileSync("git", ["-C", origin("cap-a"), "config", "--local", "--get-regexp", "^user\\."], { stdio: "pipe" }),
      (e: { status?: number }) => e.status === 1,
    );
    // worker の commit には効かない（identity の無いままなので失敗する）
    assert.throws(() => execFileSync("git", ["-C", d, "commit", "--allow-empty", "-m", "w"], { stdio: "pipe" }));
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("prepare_workspace: origin が既に在れば clone も fetch もせず worktree だけを作る（clone した origin は origin/HEAD、init した origin は今の commit）", async () => {
  await fresh();
  await addWorker("cap-a", "w1");
  const d2 = await addWorker("cap-a", "w2");
  await prepareWorkspace(ws, "w1", REPO);
  // 元に commit を足しても、既に在る origin は fetch しない
  await writeFile(join(src, "later"), "x");
  g(["-C", src, "add", "later"]);
  g(["-C", src, "commit", "-q", "-m", "later"]);
  try {
    const r = await prepareWorkspace(ws, "w2");
    assert.deepEqual(r, { path: d2, branch: "bantou/w2", origin: "existing", head: srcHead });
    // 同じ repo を渡しても同じ
    const d3 = await addWorker("cap-a", "w3");
    assert.deepEqual(await prepareWorkspace(ws, "w3", REPO), { path: d3, branch: "bantou/w3", origin: "existing", head: srcHead });
  } finally {
    g(["-C", src, "reset", "-q", "--hard", srcHead]);
  }
  // init した origin
  await addWorker("cap-b", "w4");
  const r4 = await prepareWorkspace(ws, "w4");
  await addWorker("cap-b", "w5");
  const r5 = await prepareWorkspace(ws, "w5");
  assert.equal(r5.origin, "existing");
  assert.equal(r5.head, r4.head);
});

test("prepare_workspace: origin の元と違う repo は repo_mismatch で何も変えない（init した origin に repo を渡した時も）", async () => {
  await fresh();
  await addWorker("cap-a", "w1");
  const d2 = await addWorker("cap-a", "w2");
  await prepareWorkspace(ws, "w1", REPO);
  assert.equal((await failKind(prepareWorkspace(ws, "w2", REPO2))).kind, "repo_mismatch");
  assert.deepEqual(await readdir(d2), []);
  assert.equal(g(["-C", origin("cap-a"), "branch", "--list", "bantou/w2"]), "");

  await addWorker("cap-b", "w3");
  const d4 = await addWorker("cap-b", "w4");
  await prepareWorkspace(ws, "w3");
  assert.equal((await failKind(prepareWorkspace(ws, "w4", REPO))).kind, "repo_mismatch");
  assert.deepEqual(await readdir(d4), []);
});

test("prepare_workspace: worker の dir が空でなければ not_empty で何も変えない（origin も作らない）", async () => {
  await fresh();
  const d = await addWorker("cap-a", "w1");
  await writeFile(join(d, "x.txt"), "x");
  const f = await failKind(prepareWorkspace(ws, "w1", REPO));
  assert.equal(f.kind, "not_empty");
  assert.equal(await exists(origin("cap-a")), false);
  assert.deepEqual(await readdir(d), ["x.txt"]);
  // 隠しの file だけでも空でない
  await rm(join(d, "x.txt"));
  await mkdir(join(d, ".claude"));
  assert.equal((await failKind(prepareWorkspace(ws, "w1"))).kind, "not_empty");
  assert.equal(await exists(origin("cap-a")), false);
});

test("prepare_workspace: repo の検査（invalid_repo）。URL（https・http・ssh）と <user>@<host>:<path> だけを受ける", async () => {
  for (const ok of ["https://github.com/a/b.git", "http://h/x", "ssh://git@h:22/x.git", "HTTPS://h/x", "git@github.com:a/b.git", "u@h:p"]) {
    assert.equal(checkRepo(ok), undefined, ok);
  }
  const bad = [
    "",
    "-uhttps://x",
    "--upload-pack=touch /tmp/x",
    "file:///x",
    "/abs/path",
    "./rel",
    "../rel",
    "rel",
    "ext::sh -c touch% /tmp/x",
    "git://h/x",
    "h:path",
    "https://h/a b",
    "https://h/x\n",
    "https://h/x\r",
    "https://h/x\0",
    "https://h/x\t",
    "https://",
    "@h:p",
    "u@:p",
    "u@h:",
  ];
  for (const b of bad) assert.notEqual(checkRepo(b), undefined, JSON.stringify(b));

  await fresh();
  const d = await addWorker("cap-a", "w1");
  for (const b of bad) {
    assert.equal((await failKind(prepareWorkspace(ws, "w1", b))).kind, "invalid_repo", JSON.stringify(b));
  }
  assert.equal(await exists(origin("cap-a")), false);
  assert.deepEqual(await readdir(d), []);
});

test("prepare_workspace: clone の失敗は clone_failed（git の error の文を添え、URL の認証の値は伏せる）。作りかけの origin を残さず、次の呼び出しで用意できる", async () => {
  await fresh();
  const d = await addWorker("cap-a", "w1");
  const f = await failKind(prepareWorkspace(ws, "w1", "http://user:s3cret-token@127.0.0.1:1/x.git"));
  assert.equal(f.kind, "clone_failed");
  assert.equal(f.message.includes("s3cret-token"), false, f.message);
  assert.equal(f.message.includes("\n"), false);
  assert.match(f.message, /git clone/);
  assert.equal(await exists(origin("cap-a")), false);
  assert.deepEqual(await readdir(d), []);
  assert.equal((await prepareWorkspace(ws, "w1", REPO)).origin, "cloned");
});

test("redactCredentials: scheme://user:pass@ と scheme://token@ の値を伏せる。scp 形と認証の無い URL はそのまま", () => {
  assert.equal(redactCredentials("fatal: unable to access 'https://u:p@h/x/': x"), "fatal: unable to access 'https://***@h/x/': x");
  assert.equal(redactCredentials("http://ghp_abc@h/x and ssh://git:pw@h/y"), "http://***@h/x and ssh://***@h/y");
  assert.equal(redactCredentials("git@github.com:a/b.git https://h/x"), "git@github.com:a/b.git https://h/x");
});

test("prepare_workspace: clone_failed の文に URL の query の token（?access_token=…・&token=…）と userinfo の値が残らない（git の文の '<url>/' の形を含む）", async () => {
  await fresh();
  await addWorker("cap-a", "w1");
  const cases: [string, string[]][] = [
    ["http://127.0.0.1:1/x.git?access_token=SECRETQ", ["SECRETQ"]],
    ["http://127.0.0.1:1/x.git?a=1&token=SECRETAMP", ["SECRETAMP"]],
    ["http://127.0.0.1:1/x.git#frag=SECRETFRAG", ["SECRETFRAG"]],
    ["http://USERX:SECRETPW@127.0.0.1:1/x.git", ["USERX", "SECRETPW"]],
    ["http://USERY:SECRETPW2@127.0.0.1:1/x.git?access_token=SECRETQ2&token=SECRETAMP2", ["USERY", "SECRETPW2", "SECRETQ2", "SECRETAMP2"]],
  ];
  for (const [url, secrets] of cases) {
    const f = await failKind(prepareWorkspace(ws, "w1", url));
    assert.equal(f.kind, "clone_failed", url);
    assert.match(f.message, /git clone/);
    assert.match(f.message, /127\.0\.0\.1:1/, f.message);
    for (const v of secrets) assert.equal(f.message.includes(v), false, `${url}: ${f.message}`);
  }
});

test("redactCredentials: URL の query・fragment は ?*** に伏せる（引用符で囲まれた物、末尾に / が付いた物を含む）。userinfo と両方が在る形も伏せる", () => {
  assert.equal(
    redactCredentials("fatal: unable to access 'http://127.0.0.1:1/x.git?access_token=SECRETQ/': Failed"),
    "fatal: unable to access 'http://127.0.0.1:1/x.git?***': Failed",
  );
  assert.equal(redactCredentials("https://h/x?a=1&token=T1 next"), "https://h/x?*** next");
  assert.equal(redactCredentials('"https://h/x#tok=F1"'), '"https://h/x?***"');
  assert.equal(redactCredentials("'https://u:p@h/x.git?access_token=Q&token=R/'"), "'https://***@h/x.git?***'");
  assert.equal(redactCredentials("https://u:p@ss@h/x"), "https://***@h/x");
  assert.equal(redactCredentials("https://h/a@b/c"), "https://h/a@b/c");
});

test("prepare_workspace: 2 回目の呼び出しは何も変えず、1 回目と同じ形の結果を返す（origin は existing）。違う repo は repo_mismatch", async () => {
  await fresh();
  const d = await addWorker("cap-a", "w1");
  const first = await prepareWorkspace(ws, "w1", REPO);
  // worker が作業した後（未 commit の file がある）でも not_empty にならない
  await writeFile(join(d, "work.txt"), "w");
  const again = await prepareWorkspace(ws, "w1", REPO);
  assert.deepEqual(again, { ...first, origin: "existing" });
  assert.deepEqual(await prepareWorkspace(ws, "w1"), again);
  assert.equal((await failKind(prepareWorkspace(ws, "w1", REPO2))).kind, "repo_mismatch");
  assert.equal(g(["-C", origin("cap-a"), "worktree", "list", "--porcelain"]).split("\n").filter((l) => l.startsWith("worktree ")).length, 2);
  assert.ok(await exists(join(d, "work.txt")));
});

test("prepare_workspace: 別の cap の origin の worktree や、dir の上の repo は自分の worktree と見なさない", async () => {
  await fresh();
  // cap-a の origin の worktree を、cap-b の worker の dir の名前で作っておく（.git は在るが cap-b の origin ではない）
  await addWorker("cap-a", "w1");
  await prepareWorkspace(ws, "w1", REPO);
  const d2 = join(ws, "cap-b", "w2");
  await stateStore(ws).put({ worker_id: "w2", session_id: "s-w2", parent_id: "cap-b", ws: "ws://c/ws", last_started_at: null, last_finished_at: null });
  g(["-C", origin("cap-a"), "worktree", "add", "-q", "-b", "other", d2, "HEAD"]);
  assert.equal((await failKind(prepareWorkspace(ws, "w2"))).kind, "not_empty");
  // dir の中に file があるだけ（.git 無し）なら、上の bantou の repo を拾わず not_empty
  const d3 = await addWorker("cap-c", "w3");
  await writeFile(join(d3, "a"), "a");
  await mkdir(origin("cap-c"));
  assert.equal((await failKind(prepareWorkspace(ws, "w3"))).kind, "not_empty");
});

test("prepare_workspace: 同じ cap の worker が同時に呼んでも 1 本ずつ順に行う（clone は 1 回、残りは existing）", async () => {
  await fresh();
  const ids = ["w1", "w2", "w3", "w4"];
  for (const id of ids) await addWorker("cap-a", id);
  await addWorker("cap-b", "w5");
  const rs = await Promise.all([...ids.map((id) => prepareWorkspace(ws, id, REPO)), prepareWorkspace(ws, "w5")]);
  const capA = rs.slice(0, 4) as PrepareResult[];
  assert.deepEqual(capA.map((r) => r.origin).sort(), ["cloned", "existing", "existing", "existing"]);
  assert.deepEqual(capA.map((r) => r.head), Array(4).fill(srcHead));
  assert.deepEqual(capA.map((r) => r.branch), ids.map((id) => `bantou/${id}`));
  assert.equal(rs[4]!.origin, "initialized", "別の cap は別の順番");
  // 前の呼び出しが失敗しても順番は止まらない
  await fresh();
  const da = await addWorker("cap-a", "w1");
  await writeFile(join(da, "x"), "x");
  await addWorker("cap-a", "w2");
  const [a, b] = await Promise.allSettled([prepareWorkspace(ws, "w1", REPO), prepareWorkspace(ws, "w2", REPO)]);
  assert.equal(a.status, "rejected");
  assert.equal(b.status, "fulfilled");
});

/** origin の remote origin の URL。無ければ undefined（git config --get は無い時 1 で終わる）。 */
function originUrlOf(dir: string): string | undefined {
  try {
    return g(["-C", dir, "config", "--get", "remote.origin.url"]);
  } catch {
    return undefined;
  }
}

test("prepare_workspace: 同じ cap の worker が同時に呼び、先の呼び出しの clone が失敗した時、後の呼び出しは先の rm が済んでから進み、自分で origin を作る（repo 在りは clone、repo 無しは init）", async () => {
  const BAD = "http://127.0.0.1:1/x.git";
  for (const [later, want] of [[REPO, "cloned"], [undefined, "initialized"]] as const) {
    await fresh();
    const d1 = await addWorker("cap-a", "w1");
    const d2 = await addWorker("cap-a", "w2");
    // prepareWorkspace は記録の引き（findByWorkerId）を cap の順番（serial）の外で待つので、そのままでは w2 が先に順番に入る事がある。
    // w1 が先に順番に入るよう、w2 の引きの結果を w1 の引きの後に渡す。w1 の prepareWorkspace は w2 より先に w1 の引きを await しているので、
    // w1 の引きが済むと w1 の続き（serial に入る所まで同期で進む）が w2 の続きより先に走る（promise の反応は登録の順。時間の待ちは使わない）
    const store = stateStore(ws);
    const findByWorkerId = store.findByWorkerId;
    let w1Lookup: Promise<unknown> | undefined;
    store.findByWorkerId = (id) => {
      const p = findByWorkerId(id);
      if (id === "w1") w1Lookup = p;
      if (id !== "w2") return p;
      assert.ok(w1Lookup !== undefined, "w1 の引きが w2 より先に始まっている");
      return w1Lookup.then(() => p);
    };
    let settled: [PromiseSettledResult<PrepareResult>, PromiseSettledResult<PrepareResult>];
    try {
      settled = (await Promise.allSettled([prepareWorkspace(ws, "w1", BAD), prepareWorkspace(ws, "w2", later)])) as typeof settled;
    } finally {
      store.findByWorkerId = findByWorkerId;
    }
    const [a, b] = settled;
    assert.equal(a.status, "rejected");
    assert.ok(a.reason instanceof PrepareError);
    assert.equal(a.reason.kind, "clone_failed");
    assert.equal(b.status, "fulfilled");
    // 後の呼び出しは、先の作りかけの origin を既存として使わず、自分で作り直した
    assert.equal(b.value.origin, want);
    assert.equal(b.value.path, d2);
    assert.equal(b.value.branch, "bantou/w2");
    assert.equal(await originUrlOf(origin("cap-a")), later, "origin の元は後の呼び出しの repo（先の失敗した URL ではない）");
    assert.equal(g(["-C", d2, "rev-parse", "--abbrev-ref", "HEAD"]), "bantou/w2");
    // 先の worker の dir は空のままで、origin の worktree は後の 1 つだけ
    assert.deepEqual(await readdir(d1), []);
    assert.equal(g(["-C", origin("cap-a"), "worktree", "list", "--porcelain"]).split("\n").filter((l) => l.startsWith("worktree ")).length, 2);
    // 先の worker はその後の呼び出しで、後の origin を既存として使える
    assert.equal((await prepareWorkspace(ws, "w1", later)).origin, "existing");
  }
});

test("prepare_workspace: 同じ cap の worker が同時に呼び、先の呼び出しが clone の後の段で失敗した時、先の rm は自分の作った origin だけを消し、後の呼び出しが作った origin と worktree は残る", async () => {
  // 中身の無い repo を clone させる。clone は通るが、その後の checkout --detach が「branch yet to be born」で失敗する。
  // git clone 自身の後始末（clone が失敗した時に clone 先を消す）は走らないので、作りかけの origin を消すのは prepare_workspace の catch の rm だけになる
  const EMPTY = "https://example.invalid/empty.git";
  const empty = join(base, `empty-${Math.random().toString(36).slice(2)}`);
  g(["init", "-q", "-b", "main", empty]);
  const keys = ["GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_2", "GIT_CONFIG_VALUE_2"];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  Object.assign(process.env, { GIT_CONFIG_COUNT: "3", GIT_CONFIG_KEY_2: `url.file://${empty}.insteadOf`, GIT_CONFIG_VALUE_2: EMPTY });
  try {
    for (const [later, want] of [[REPO, "cloned"], [undefined, "initialized"]] as const) {
      await fresh();
      const d1 = await addWorker("cap-a", "w1");
      const d2 = await addWorker("cap-a", "w2");
      // w1 が先に cap の順番に入るよう、w2 の記録の引きの結果を w1 の引きの後に渡す（上の test と同じ仕掛け）
      const store = stateStore(ws);
      const findByWorkerId = store.findByWorkerId;
      let w1Lookup: Promise<unknown> | undefined;
      store.findByWorkerId = (id) => {
        const p = findByWorkerId(id);
        if (id === "w1") w1Lookup = p;
        if (id !== "w2") return p;
        assert.ok(w1Lookup !== undefined, "w1 の引きが w2 より先に始まっている");
        return w1Lookup.then(() => p);
      };
      let settled: [PromiseSettledResult<PrepareResult>, PromiseSettledResult<PrepareResult>];
      try {
        settled = (await Promise.allSettled([prepareWorkspace(ws, "w1", EMPTY), prepareWorkspace(ws, "w2", later)])) as typeof settled;
      } finally {
        store.findByWorkerId = findByWorkerId;
      }
      const [a, b] = settled;
      // w1 は clone の後の段（checkout --detach）で失敗した
      assert.equal(a.status, "rejected");
      assert.ok(a.reason instanceof PrepareError);
      assert.equal(a.reason.kind, "git_failed");
      assert.match(a.reason.message, /origin の HEAD を branch から外せない/);
      // w2 は w1 の作った origin を既存として使わず、自分で origin を作った
      assert.equal(b.status, "fulfilled", b.status === "rejected" ? String(b.reason) : "");
      assert.deepEqual({ ...b.value, head: undefined }, { path: d2, branch: "bantou/w2", origin: want, head: undefined });
      assert.equal(originUrlOf(origin("cap-a")), later, "origin の元は w2 の repo（w1 の中身の無い repo ではない）");
      // w2 の origin と worktree は、w1 の rm の後も残り、使える
      assert.equal(g(["-C", origin("cap-a"), "rev-parse", "--abbrev-ref", "HEAD"]), "HEAD", "origin は branch から外れている");
      assert.equal(g(["-C", d2, "rev-parse", "--abbrev-ref", "HEAD"]), "bantou/w2");
      assert.equal(g(["-C", d2, "rev-parse", "HEAD"]), b.value.head);
      assert.equal(g(["-C", d2, "rev-parse", "--show-toplevel"]), d2);
      if (later === REPO) {
        assert.equal(b.value.head, srcHead);
        assert.equal(await readFile(join(d2, "README"), "utf8"), "hello\n");
      }
      await writeFile(join(d2, "work.txt"), "w");
      g(["-C", d2, "add", "work.txt"]);
      g(["-C", d2, "commit", "-q", "-m", "w2"]);
      assert.equal(g(["-C", origin("cap-a"), "log", "-1", "--format=%s", "bantou/w2"]), "w2", "w2 の commit が origin の branch に載る");
      // w1 の dir は空のままで、origin の worktree は w2 の 1 つだけ
      assert.deepEqual(await readdir(d1), []);
      assert.equal(g(["-C", origin("cap-a"), "worktree", "list", "--porcelain"]).split("\n").filter((l) => l.startsWith("worktree ")).length, 2);
      // w1 はその後の呼び出しで、w2 の origin を既存として使える
      assert.equal((await prepareWorkspace(ws, "w1", later)).origin, "existing");
    }
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("prepare_workspace: 同じ branch は 2 つの worktree で出せない（git の前提の確認）", async () => {
  await fresh();
  await addWorker("cap-a", "w1");
  await prepareWorkspace(ws, "w1");
  const other = join(ws, "cap-a", "dup");
  assert.throws(() => execFileSync("git", ["-C", origin("cap-a"), "worktree", "add", "-q", other, "bantou/w1"], { stdio: "pipe" }));
});

const rpc = (url: string, body: unknown, h: Record<string, string>): Promise<Response> =>
  fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...h },
    body: JSON.stringify(body),
  });
const call = (args: unknown) => ({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "prepare_workspace", arguments: args } });
type ToolReply = { result?: { content: Array<{ text: string }>; isError?: boolean }; error?: unknown };

test("mcp prepare_workspace: header の worker の dir に用意して結果を返す。失敗は isError で {error: 種類, message}", async () => {
  await fresh();
  const d = await addWorker("cap-a", "w1");
  await addWorker("cap-a", "w2");
  setBashWorkspace(ws);
  const app = createApp().use("/mcp", defineEventHandler((e) => handleMcpRequest(toWebRequest(e))));
  const l = await startMcpListener(toNodeListener(app), { port: 0, bind: "127.0.0.1" });
  try {
    const url = `http://127.0.0.1:${l.port}/mcp`;
    const ok = (await (await rpc(url, call({ repo: REPO }), { "x-bantou-worker-id": "w1" })).json()) as ToolReply;
    assert.ok(!ok.result!.isError);
    assert.deepEqual(JSON.parse(ok.result!.content[0]!.text), { path: d, branch: "bantou/w1", origin: "cloned", head: srcHead });

    const bad = (await (await rpc(url, call({ repo: "file:///etc" }), { "x-bantou-worker-id": "w2" })).json()) as ToolReply;
    assert.equal(bad.result?.isError, true);
    const body = JSON.parse(bad.result!.content[0]!.text) as { error: string; message: string };
    assert.equal(body.error, "invalid_repo");
    assert.equal(typeof body.message, "string");

    // 引数の形の不正（repo が文字列でない）は isError
    const shape = (await (await rpc(url, call({ repo: 1 }), { "x-bantou-worker-id": "w2" })).json()) as ToolReply;
    assert.ok(shape.error !== undefined || shape.result?.isError === true);

    // header 無しには載らない
    const none = (await (await rpc(url, call({}), {})).json()) as ToolReply;
    assert.ok(none.error !== undefined || none.result?.isError === true);

    // 記録の無い worker は isError（何も作らない）
    const unknown = (await (await rpc(url, call({}), { "x-bantou-worker-id": "w-none" })).json()) as ToolReply;
    assert.equal(unknown.result?.isError, true);

    // workspace 未設定（起動中・終了中）は isError
    setBashWorkspace(undefined);
    const down = (await (await rpc(url, call({}), { "x-bantou-worker-id": "w2" })).json()) as ToolReply;
    assert.equal(down.result?.isError, true);
  } finally {
    setBashWorkspace(undefined);
    await l.close();
  }
});
