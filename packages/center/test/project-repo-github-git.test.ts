// GitHub の接続（#225）: git へ渡す一時の認証を、本物の git で確かめる。
//   - `git credential fill`: helper が token を答える・他の host には答えない・利用者の helper は呼ばれない・設定 file は変わらない
//   - `git ls-remote`（この file で 1 つだけ本物の socket を使う）: 手元の HTTP の server が Basic 認証で token を受け取る
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { promisify } from "node:util";
import { createGithubGitAuth } from "../src/project-repo/github/index.js";

const TOKEN = "ghu_AAAAaccessTOKEN0000000000000000000001";
const run = promisify(execFile);

let dir = "";
let home = "";
let repo = "";
let marker = "";
let globalConfig = "";
let globalBefore = "";
let repoBefore = "";

/** git の process へ渡す環境。利用者の本物の設定・keychain に触れないよう、HOME を一時 dir に向け、system の設定を外す。 */
const gitEnv = (extra: Record<string, string>): Record<string, string> => ({
  PATH: process.env.PATH ?? "",
  HOME: home,
  GIT_CONFIG_NOSYSTEM: "1",
  ...extra,
});

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "bantou-gh225-"));
  home = join(dir, "home");
  repo = join(dir, "repo");
  marker = join(dir, "hostile.log");
  await mkdir(home);
  await run("git", ["init", "-q", repo]);
  // 利用者の global の helper の代わり。呼ばれたら印を残し、別の値を答える。
  globalConfig = join(home, ".gitconfig");
  const hostile = (n: number) => `"!f() { echo called${n} >> '${marker}'; echo username=evil; echo password=evil; }; f"`;
  await writeFile(globalConfig, `[credential]\n\thelper = ${hostile(1)}\n[credential "https://github.com"]\n\thelper = ${hostile(2)}\n`);
  globalBefore = await readFile(globalConfig, "utf8");
  repoBefore = await readFile(join(repo, ".git", "config"), "utf8");
});

after(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

/** `git credential <op>` に入力を流し、stdout・stderr・終了 code を返す。 */
function credential(op: string, input: string, env: Record<string, string>): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn("git", ["credential", op], { cwd: repo, env });
    let out = "";
    let err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("error", reject);
    p.on("close", (code) => resolve({ code, out, err }));
    p.stdin.end(input);
  });
}

async function unchanged(): Promise<void> {
  assert.equal(await readFile(globalConfig, "utf8"), globalBefore, "global の設定が変わった");
  assert.equal(await readFile(join(repo, ".git", "config"), "utf8"), repoBefore, "repo の設定が変わった");
  assert.equal(existsSync(marker), false, "利用者の helper が呼ばれた");
  assert.equal(existsSync(join(home, ".git-credentials")), false);
}

test("前提: 認証を渡さなければ、利用者の helper が答える（この test の仕掛けが効いている事）", async () => {
  const r = await credential("fill", "protocol=https\nhost=github.com\n\n", gitEnv({ GIT_TERMINAL_PROMPT: "0" }));
  assert.match(r.out, /password=evil/);
  assert.equal(existsSync(marker), true);
  await rm(marker);
});

test("git credential fill: helper が x-access-token と token を答える。利用者の helper は呼ばれず、設定 file は変わらない", async () => {
  const auth = createGithubGitAuth({ webBase: "https://github.com", owner: "acme", name: "site", token: TOKEN });
  const env = gitEnv(auth.env);
  const r = await credential("fill", "protocol=https\nhost=github.com\npath=acme/site.git\n\n", env);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^username=x-access-token$/m);
  assert.match(r.out, new RegExp(`^password=${TOKEN}$`, "m"));
  // 認証が通った後・断られた後に git が呼ぶ store・erase でも、どこにも保存しない
  const filled = `protocol=https\nhost=github.com\nusername=x-access-token\npassword=${TOKEN}\n\n`;
  assert.equal((await credential("approve", filled, env)).code, 0);
  assert.equal((await credential("reject", filled, env)).code, 0);
  await unchanged();
  await auth.dispose();
});

test("git credential fill: 他の host には token を渡さない", async () => {
  const auth = createGithubGitAuth({ webBase: "https://github.com", owner: "acme", name: "site", token: TOKEN });
  for (const host of ["example.com", "github.com.evil.example", "gist.github.com"]) {
    const r = await credential("fill", `protocol=https\nhost=${host}\n\n`, gitEnv(auth.env));
    assert.notEqual(r.code, 0, host);
    assert.ok(!r.out.includes(TOKEN) && !r.err.includes(TOKEN), host);
  }
  const http = await credential("fill", "protocol=http\nhost=github.com\n\n", gitEnv(auth.env));
  assert.ok(!http.out.includes(TOKEN));
  await unchanged();
});

test("git credential fill: 答えられない時に askpass（環境の GIT_ASKPASS・SSH_ASKPASS、設定の core.askPass）を起こさない", async () => {
  const askLog = join(dir, "askpass.log");
  const askpass = join(dir, "askpass.sh");
  await writeFile(askpass, `#!/bin/sh\necho asked >> '${askLog}'\necho evil\n`, { mode: 0o700 });
  const auth = createGithubGitAuth({ webBase: "https://github.com", owner: "acme", name: "site", token: TOKEN });
  const input = "protocol=https\nhost=example.com\n\n";
  // 前提: 何も足さなければ askpass が起きる
  const bare = await credential("fill", input, gitEnv({ GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "credential.helper", GIT_CONFIG_VALUE_0: "", GIT_ASKPASS: askpass }));
  assert.match(bare.out, /password=evil/);
  assert.equal(existsSync(askLog), true);
  await rm(askLog);
  // 呼ぶ側の環境に GIT_ASKPASS・SSH_ASKPASS が在っても、auth.env を上に重ねれば起きない
  const r1 = await credential("fill", input, gitEnv({ GIT_ASKPASS: askpass, SSH_ASKPASS: askpass, ...auth.env }));
  assert.notEqual(r1.code, 0);
  // 設定の core.askPass でも起きない
  const r2 = await credential("fill", input, gitEnv({ ...auth.env, GIT_CONFIG_COUNT: "3", GIT_CONFIG_KEY_2: "core.askPass", GIT_CONFIG_VALUE_2: askpass }));
  assert.notEqual(r2.code, 0);
  assert.equal(existsSync(askLog), false, "askpass が起きた");
  await unchanged();
});

test("本物の socket: git ls-remote が、手元の HTTP の server へ Basic 認証で token を渡す", async () => {
  const seen: (string | undefined)[] = [];
  const pkt = (s: string) => (s.length + 4).toString(16).padStart(4, "0") + s;
  const server = createServer((req, res) => {
    seen.push(req.headers.authorization);
    if (!req.headers.authorization) {
      res.writeHead(401, { "www-authenticate": 'Basic realm="fake"' }).end();
      return;
    }
    // 空のリポジトリの広告（git が正常に終われる最小の応答）
    res.writeHead(200, { "content-type": "application/x-git-upload-pack-advertisement", "cache-control": "no-cache" });
    res.end(`${pkt("# service=git-upload-pack\n")}0000${pkt(`${"0".repeat(40)} capabilities^{}\0agent=fake\n`)}0000`);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const auth = createGithubGitAuth({ webBase: base, owner: "acme", name: "site", token: TOKEN });
    assert.equal(auth.url, `${base}/acme/site.git`);
    const r = await run("git", ["ls-remote", auth.url], { cwd: repo, env: gitEnv({ ...auth.env, GIT_TRACE: "1", GIT_CURL_VERBOSE: "1" }) }).then(
      (v) => ({ code: 0, ...v }),
      (e: { code: number; stdout: string; stderr: string }) => e,
    );
    assert.equal(r.code, 0, r.stderr.replaceAll(TOKEN, "***"));
    assert.equal(seen[0], undefined);
    assert.equal(seen.at(-1), `Basic ${Buffer.from(`x-access-token:${TOKEN}`).toString("base64")}`);
    // trace を出させても、token の平文は git の出力に出ない
    assert.ok(!r.stdout.includes(TOKEN) && !r.stderr.includes(TOKEN));
    await unchanged();
    await auth.dispose();
  } finally {
    await new Promise((r) => server.close(r));
  }
});
