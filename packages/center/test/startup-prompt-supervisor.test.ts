import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { appendFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { afterEach, beforeEach, test } from "node:test";
import { parseConfig, type Config, type ProjectConfig } from "../src/config.js";
import { createCore } from "../src/core.js";
import { createInputLock } from "../src/input-lock.js";
import { createRemoteControlSupervisor, type ChildLike, type SpawnImpl } from "../src/remote-control.js";
import { createSessionTokens } from "../src/session-auth.js";
import { transcriptDir } from "../src/startup-prompt.js";

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => boolean, ms = 4000): Promise<void> {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error("until: タイムアウト");
    await sleep(10);
  }
}

class Fake extends EventEmitter implements ChildLike {
  pid = 3000 + Math.floor(Math.random() * 1000);
  stdout = new PassThrough();
  stderr = new PassThrough();
  stdin: Writable = new Writable({
    write: (chunk, _e, cb) => {
      for (const l of String(chunk).split("\n")) if (l && (JSON.parse(l) as { t?: string }).t === "stop") setImmediate(() => this.finish(143));
      cb();
    },
  });
  kill(): boolean {
    return true;
  }
  text(data: string): void {
    this.stdout.write(`${JSON.stringify({ t: "text", data })}\n`);
  }
  finish(code: number): void {
    this.stdout.write(`${JSON.stringify({ t: "exit", code, signal: null })}\n`);
    this.emit("exit", 0, null);
    this.stdout.end();
    this.stderr.end();
    setImmediate(() => this.emit("close", 0, null));
  }
}

let dir: string;
let cfg: Config;
let launches: { args: string[]; child: Fake }[];
let spawnImpl: SpawnImpl;
let tDir: string;
const project: ProjectConfig = { name: "pm1", path: "/work/pm1", spawn: "same-dir", permissionMode: "plan", autostart: false };
const SECRET = "-秘密の指示 SECRET\n二行目";

beforeEach(async () => {
  await mkdir(".test-tmp", { recursive: true });
  dir = resolve(await mkdtemp(join(".test-tmp", "sps-")));
  cfg = parseConfig(
    { remoteControl: { claude: "fake-claude", restartDelayMs: 30, maxRestarts: 2, stopGraceMs: 200, env: { CLAUDE_CONFIG_DIR: join(dir, "cc") } }, logDir: join(dir, "logs") },
    join(dir, "c.json"),
  );
  tDir = transcriptDir(project.path, { CLAUDE_CONFIG_DIR: join(dir, "cc") });
  await mkdir(tDir, { recursive: true });
  launches = [];
  spawnImpl = (_c, args) => {
    const child = new Fake();
    launches.push({ args, child });
    return child;
  };
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function make() {
  const logs: string[] = [];
  const reasons: string[] = [];
  const base = createInputLock({ log: () => {}, timers: { set: () => 0, clear: () => {} } });
  const lock = { ...base, unlock: (n: string, r: Parameters<typeof base.unlock>[1]) => (base.isLocked(n) && reasons.push(r), base.unlock(n, r)) };
  const sup = createRemoteControlSupervisor({
    config: cfg,
    log: (m) => logs.push(m),
    spawnImpl,
    inputLock: lock,
    wrapper: { core: createCore(), tokens: createSessionTokens(), path: "/fake/w", mcpUrl: () => null, statusLineSelf: ["/fake/c"] },
  });
  sup.add(project, { wrapper: true });
  return { sup, lock, logs, reasons };
}
const promptOf = (args: string[]): string | undefined => {
  const d = args.flatMap((a, i) => (a === "--" ? [i] : []));
  return d.length >= 2 ? args[d[1] + 1] : undefined;
};
const sent = (text: string): string => `${JSON.stringify({ type: "user", message: { role: "user", content: text } })}\n`;

test("start に prompt を渡すと引数の最後に付き、status・log に本文が出ない", async () => {
  const { sup, logs } = make();
  const st = await sup.start("pm1", { prompt: SECRET });
  assert.equal(promptOf(launches[0].args), SECRET);
  assert.ok(!JSON.stringify(st).includes("SECRET"));
  assert.ok(!JSON.stringify(sup.list()).includes("SECRET"));
  assert.ok(logs.some((l) => l.includes("<")), "長さは出る");
  assert.ok(!logs.join("\n").includes("SECRET"));
  await sup.stop("pm1");
  await sup.shutdown();
});

test("prompt 無しの start・停止後の start・自動の再起動には付かない", async () => {
  const { sup } = make();
  await sup.start("pm1", { prompt: "最初の指示" });
  launches[0].child.finish(1); // 自動の再起動へ
  await until(() => launches.length === 2);
  assert.equal(promptOf(launches[1].args), undefined);
  await sup.stop("pm1");
  await sup.start("pm1"); // 次の手動の start
  assert.equal(promptOf(launches[2].args), undefined);
  await sup.stop("pm1");
  await sup.start("pm1", { resume: true });
  assert.equal(promptOf(launches[3].args), undefined);
  assert.ok(launches[3].args.includes("--continue"));
  await sup.shutdown();
});

test("--continue が失敗して素の起動へ切り替わる時、まだ送られていなければ同じ指示を引き継ぐ", async () => {
  const { sup, lock, logs } = make();
  await sup.start("pm1", { resume: true, prompt: SECRET });
  lock.lock("pm1");
  assert.ok(launches[0].args.includes("--continue"));
  launches[0].child.text("No conversation found to continue\n");
  launches[0].child.finish(1);
  await until(() => launches.length === 2);
  assert.ok(!launches[1].args.includes("--continue"));
  assert.equal(promptOf(launches[1].args), SECRET);
  assert.ok(!sup.status("pm1").lastError?.includes("SECRET"));
  assert.ok(!logs.join("\n").includes("SECRET"));
  await sup.shutdown();
});

test("指示が既に送られていたら、素の起動へ切り替わっても引き継がない。送られた時点で入力の停止が released で解ける", async () => {
  const { sup, lock, reasons } = make();
  await sup.start("pm1", { resume: true, prompt: SECRET });
  lock.lock("pm1");
  await appendFile(join(tDir, "a.jsonl"), sent(SECRET));
  await until(() => !lock.isLocked("pm1"));
  assert.deepEqual(reasons, ["released"]);
  launches[0].child.finish(1);
  await until(() => launches.length === 2);
  assert.equal(promptOf(launches[1].args), undefined);
  await sup.shutdown();
});

test("子が終了したら検知を止める（その後に書かれても解除しない）", async () => {
  cfg = parseConfig(
    { remoteControl: { claude: "fake-claude", restartDelayMs: 30, maxRestarts: 0, stopGraceMs: 200, env: { CLAUDE_CONFIG_DIR: join(dir, "cc") } }, logDir: join(dir, "logs") },
    join(dir, "c.json"),
  );
  const { sup, lock } = make();
  await sup.start("pm1", { prompt: "p" });
  launches[0].child.finish(1);
  await until(() => sup.status("pm1").state === "error");
  lock.lock("pm1");
  await appendFile(join(tDir, "a.jsonl"), sent("p"));
  await sleep(500);
  assert.equal(lock.isLocked("pm1"), true);
  await sup.shutdown();
});

test("信頼の確認の画面（字抜けあり）で trust として解ける。指示が送られた後の同じ文では反応しない", async () => {
  const { sup, lock, reasons } = make();
  await sup.start("pm1", { prompt: "p" });
  lock.lock("pm1");
  launches[0].child.text("❯ 1. Yes, I trust this folder\n  2. No, exit\n");
  await until(() => !lock.isLocked("pm1"));
  assert.deepEqual(reasons, ["trust"]);
  await sup.stop("pm1");

  // 字抜け
  const b = make();
  await b.sup.start("pm1", { prompt: "p" });
  b.lock.lock("pm1");
  launches[launches.length - 1].child.text("Ye,Itrst thisfolder");
  await until(() => !b.lock.isLocked("pm1"));
  await b.sup.stop("pm1");

  // 動き始めた後は反応しない
  const c = make();
  await c.sup.start("pm1", { prompt: "q" });
  c.lock.lock("pm1");
  await appendFile(join(tDir, "b.jsonl"), sent("q"));
  await until(() => !c.lock.isLocked("pm1"));
  c.lock.lock("pm1");
  launches[launches.length - 1].child.text("Yes, I trust this folder\n");
  await sleep(150);
  assert.equal(c.lock.isLocked("pm1"), true);
  await c.sup.shutdown();
});

test("信頼の文は、指示の無い起動では見ない", async () => {
  const { sup, lock } = make();
  await sup.start("pm1");
  lock.lock("pm1");
  launches[0].child.text("Yes, I trust this folder\n");
  await sleep(150);
  assert.equal(lock.isLocked("pm1"), true);
  await sup.shutdown();
});

test("引数で渡せない長さの指示は起動せず error（本文は出さない）、入力の停止は解ける", async () => {
  const { sup, lock } = make();
  lock.lock("pm1");
  await sup.start("pm1", { prompt: "あ".repeat(50_000) }).catch(() => {});
  const st = sup.status("pm1");
  assert.equal(launches.length, 0);
  assert.equal(st.state, "error");
  assert.match(st.lastError ?? "", /150000 byte/);
  assert.equal(lock.isLocked("pm1"), false);
});

test("修正1: 指示の NUL は引数にする前に取り除く。照合も取り除いた後の文で行う", async () => {
  const { sup, lock, reasons } = make();
  await sup.start("pm1", { prompt: "前\u0000半\n後\u0000半" });
  assert.equal(promptOf(launches[0].args), "前半\n後半");
  assert.ok(!launches[0].args.some((a) => a.includes("\u0000")));
  lock.lock("pm1");
  await appendFile(join(tDir, "a.jsonl"), sent("前半\n後半"));
  await until(() => !lock.isLocked("pm1"));
  assert.deepEqual(reasons, ["released"]);
  await sup.shutdown();
});

test("修正1: NUL だけの指示は、渡す文が無いので停止を残さない", async () => {
  const { sup, lock } = make();
  lock.lock("pm1");
  await sup.start("pm1", { prompt: "\u0000\u0000" });
  assert.equal(promptOf(launches[0].args), undefined);
  assert.equal(lock.isLocked("pm1"), false);
  await sup.shutdown();
});

test("修正1: spawn の失敗（throw・child の error）は、指示を渡した起動では code と byte 数だけを出す（error の本文は status にも log にも出ない）", async () => {
  const leak = "spawn fake ENOENT 秘密の指示 SECRET2";
  spawnImpl = () => {
    throw Object.assign(new Error(leak), { code: "E2BIG" });
  };
  const a = make();
  await a.sup.start("pm1", { prompt: "秘密の指示 SECRET2" });
  assert.equal(a.sup.status("pm1").state, "error");
  assert.match(a.sup.status("pm1").lastError ?? "", /E2BIG/);
  assert.match(a.sup.status("pm1").lastError ?? "", /\d+ byte/);
  assert.ok(!JSON.stringify(a.sup.status("pm1")).includes("SECRET2"));
  assert.ok(!a.logs.join("\n").includes("SECRET2"));
  // 指示の無い起動は今まで通り error の文を出す
  const b = make();
  await b.sup.start("pm1");
  assert.ok((b.sup.status("pm1").lastError ?? "").includes("ENOENT"));

  // child の error（pid が無い）
  spawnImpl = (_c, args) => {
    const child = new Fake();
    child.pid = undefined as unknown as number;
    launches.push({ args, child });
    setImmediate(() => child.emit("error", Object.assign(new Error(leak), { code: "ENOENT" })));
    return child;
  };
  const c = make();
  await c.sup.start("pm1", { prompt: "秘密の指示 SECRET2" });
  await until(() => c.sup.status("pm1").state === "error");
  assert.match(c.sup.status("pm1").lastError ?? "", /ENOENT/);
  assert.ok(!JSON.stringify(c.sup.status("pm1")).includes("SECRET2"));
  assert.ok(!c.logs.join("\n").includes("SECRET2"));
});

test("修正1: 接続前に終了した時の lastLine は、指示の各行（8 文字以上）を伏せる。短い行は伏せない", async () => {
  cfg = parseConfig(
    { remoteControl: { claude: "fake-claude", restartDelayMs: 30, maxRestarts: 0, stopGraceMs: 200, env: { CLAUDE_CONFIG_DIR: join(dir, "cc") } }, logDir: join(dir, "logs") },
    join(dir, "c.json"),
  );
  const { sup } = make();
  await sup.start("pm1", { prompt: "一行目の長い秘密の文\nshort" });
  launches[0].child.text("error: 一行目の長い秘密の文 short happened\n");
  launches[0].child.finish(1);
  await until(() => sup.status("pm1").state === "error");
  const e = sup.status("pm1").lastError ?? "";
  assert.ok(!e.includes("秘密"), e);
  assert.ok(e.includes("short"), "短い行は伏せない: " + e);
});

test("修正2: 60 秒で解けたら検知を止める（その後に書かれても反応しない）", async () => {
  const { sup, lock } = make();
  await sup.start("pm1", { prompt: "p" });
  lock.lock("pm1");
  lock.unlock("pm1", "timeout");
  await sleep(450);
  lock.lock("pm1");
  await appendFile(join(tDir, "a.jsonl"), sent("p"));
  await sleep(500);
  assert.equal(lock.isLocked("pm1"), true);
  await sup.shutdown();
});

test("修正2: 信頼の確認で解けた後も検知は続き、指示が書かれたら released。10 分で止める", async () => {
  const { sup, lock, reasons } = make();
  await sup.start("pm1", { prompt: "p" });
  lock.lock("pm1");
  launches[0].child.text("❯ 1. Yes, I trust this folder\n");
  await until(() => !lock.isLocked("pm1"));
  await sleep(450); // 検知が回っている間
  lock.lock("pm1");
  await appendFile(join(tDir, "a.jsonl"), sent("p"));
  await until(() => !lock.isLocked("pm1"));
  assert.deepEqual(reasons, ["trust", "released"]);
  await sup.stop("pm1");

  // 期限
  const b = make();
  await b.sup.start("pm1", { prompt: "q" });
  b.lock.lock("pm1");
  launches[launches.length - 1].child.text("Yes, I trust this folder\n");
  await until(() => !b.lock.isLocked("pm1"));
  await sleep(450); // 期限の起点（最初の poll）を実際の時計で付けさせる
  const real = Date.now;
  try {
    Date.now = () => real() + 11 * 60_000;
    await sleep(450);
  } finally {
    Date.now = real;
  }
  b.lock.lock("pm1");
  await appendFile(join(tDir, "b.jsonl"), sent("q"));
  await sleep(500);
  assert.equal(b.lock.isLocked("pm1"), true, "期限を過ぎたら止まっている");
  await b.sup.shutdown();
});

test("修正2: login で解けた後も検知は続く（期限つき）", async () => {
  const { sup, lock, reasons } = make();
  await sup.start("pm1", { prompt: "p" });
  lock.lock("pm1");
  launches[0].child.text("⏺ Please run /login · APIError: 401 OAuth access token has expired.\n");
  await until(() => !lock.isLocked("pm1"));
  await sleep(450);
  lock.lock("pm1");
  await appendFile(join(tDir, "a.jsonl"), sent("p"));
  await until(() => !lock.isLocked("pm1"));
  assert.deepEqual(reasons, ["login", "released"]);
  await sup.shutdown();
});
