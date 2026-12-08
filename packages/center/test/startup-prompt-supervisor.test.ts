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
import { transcriptDir } from "../src/agents/claude/transcript.js";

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
  const outcomes: string[] = [];
  const base = createInputLock({ log: () => {}, timers: { set: () => 0, clear: () => {} } });
  const lock = { ...base, unlock: (n: string, r: Parameters<typeof base.unlock>[1]) => (base.isLocked(n) && reasons.push(r), base.unlock(n, r)) };
  const sup = createRemoteControlSupervisor({
    config: cfg,
    log: (m) => logs.push(m),
    spawnImpl,
    inputLock: lock,
    onPromptOutcome: (n, o) => outcomes.push(`${n}:${o}`),
    wrapper: { core: createCore(), tokens: createSessionTokens(), path: "/fake/w", mcpUrl: () => null, statusLineSelf: ["/fake/c"] },
  });
  sup.add(project, { wrapper: true });
  return { sup, lock, logs, reasons, outcomes };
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

test("prompt 無しの start・停止後の start・指示が書かれた後の自動の再起動には付かない", async () => {
  const { sup, outcomes } = make();
  await sup.start("pm1", { prompt: "最初の指示" });
  await appendFile(join(tDir, "a.jsonl"), sent("最初の指示"));
  await until(() => outcomes.length === 1);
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

test("add-startup-waiting-status 1.1: 続きの会話の持ち主の確認（account・organization）でも、入力の停止をすぐ trust で解き、指示は未配達のまま残す", async () => {
  for (const title of ["This session belongs to another account", "This session belongs to anot er organization"]) {
    const { sup, lock, reasons, outcomes } = make();
    await sup.start("pm1", { prompt: "p" });
    lock.lock("pm1");
    launches[launches.length - 1].child.text(`  ${title}\n\n  Started as    another\n  Logged in as  user@example.com\n  ❯ Exit Claude Code\n    Change login\n    Copy to user@example.com and continue\n\n  Enter to confirm · Esc to exit\n`);
    await until(() => !lock.isLocked("pm1"));
    assert.deepEqual(reasons, ["trust"]);
    assert.deepEqual(outcomes, [], "まだ渡った事にしない");
    assert.equal(sup.status("pm1").startupStall !== undefined, true);
    await sup.stop("pm1");
    await sup.shutdown();
  }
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
  await sup.start("pm1", { prompt: "あ".repeat(300_000) }).catch(() => {});
  const st = sup.status("pm1");
  assert.equal(launches.length, 0);
  assert.equal(st.state, "error");
  assert.match(st.lastError ?? "", /900000 byte/);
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

// ---- 参照フォルダ（--add-dir）の確認の画面・未配達の指示の引き継ぎ ----

/** 参照フォルダの確認の画面（path は例）。指示つきの起動では既定が「No, exit」。 */
const ADD_DIR_SCREEN = [
  "Adding a new directory:", "/work/shared-notes", "This session hasn't worked here before. Is this a directory you created or one you trust?",
  "Claude Code'll be able to read, edit, and execute files here.", "❯ No, exit", "  Yes, add it", "Enter to confirm · Esc to exit", "",
].join("\n");
/** Date.now を進めた中で fn を待つ（検知の期限の確かめ）。 */
async function later(ms: number, fn: () => Promise<void>): Promise<void> {
  const real = Date.now;
  Date.now = () => real() + ms;
  try {
    await fn();
  } finally {
    Date.now = real;
  }
}
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

test("参照フォルダの確認の画面で、入力の停止をすぐ trust で解く（字抜け・折り返し・chunk の分割があっても）。まだ渡った事にせず、書かれたら released が 1 回", async () => {
  for (const chunks of [[ADD_DIR_SCREEN], ["Isthis a diretoryyou\n  creatd or on", "eyou trst?"]]) {
    launches.length = 0;
    const { sup, lock, reasons, outcomes } = make();
    await sup.start("pm1", { resume: true, prompt: "p" });
    lock.lock("pm1");
    for (const c of chunks) launches[0].child.text(c);
    await until(() => !lock.isLocked("pm1"));
    assert.deepEqual(reasons, ["trust"]);
    await wait(300);
    assert.deepEqual(outcomes, [], "画面で止まっている間は、渡ったとも渡らなかったとも決めない");
    await appendFile(join(tDir, "a.jsonl"), sent("p"));
    await until(() => outcomes.length > 0);
    await wait(250);
    assert.deepEqual(outcomes, ["pm1:released"]);
    await sup.stop("pm1");
    assert.deepEqual(outcomes, ["pm1:released"], "止めても二度は知らせない");
  }
});

test("会話の中の同じ文では反応しない: 指示が書かれた後・接続した後の参照フォルダの確認の文", async () => {
  const a = make();
  await a.sup.start("pm1", { prompt: "p" });
  a.lock.lock("pm1");
  await appendFile(join(tDir, "a.jsonl"), sent("p"));
  await until(() => !a.lock.isLocked("pm1"));
  a.lock.lock("pm1");
  launches[0].child.text(ADD_DIR_SCREEN);
  await wait(100);
  assert.equal(a.lock.isLocked("pm1"), true);
  await a.sup.stop("pm1");

  const b = make();
  await b.sup.start("pm1", { prompt: "q" });
  b.lock.lock("pm1");
  launches[1].child.text("/remote-control is active · foo\n");
  await until(() => b.sup.status("pm1").state === "connected");
  launches[1].child.text(ADD_DIR_SCREEN);
  await wait(100);
  assert.equal(b.lock.isLocked("pm1"), true);
  await b.sup.shutdown();
});

test("確認の画面で claude が終わった（No, exit・Enter）: 同じ指示・同じ会話の指定で起こし直し、止め直す。素の起動には切り替えない。書かれた後の起こし直しには付けない", async () => {
  for (const resume of [true, false]) {
    launches.length = 0;
    const { sup, lock, reasons, outcomes } = make();
    lock.lock("pm1");
    await sup.start("pm1", { resume, prompt: SECRET });
    launches[0].child.text(ADD_DIR_SCREEN);
    await until(() => !lock.isLocked("pm1"));
    launches[0].child.finish(1);
    await until(() => launches.length === 2);
    assert.equal(promptOf(launches[1].args), SECRET);
    assert.equal(launches[1].args.includes("--continue"), resume, "app 再起動の確認は元の会話、引継ぎは新しい会話のまま");
    assert.equal(lock.isLocked("pm1"), true, "指示を渡し直す間は止める");
    assert.equal(sup.status("pm1").restarts, 1, "再起動の回数に数える");
    assert.deepEqual(outcomes, []);
    launches[1].child.text(ADD_DIR_SCREEN);
    await until(() => !lock.isLocked("pm1"));
    await appendFile(join(tDir, `r-${resume}.jsonl`), sent(SECRET));
    await until(() => outcomes.length === 1);
    launches[1].child.finish(1);
    await until(() => launches.length === 3);
    assert.equal(promptOf(launches[2].args), undefined, "同じ指示を 2 回送らない");
    assert.deepEqual(outcomes, ["pm1:released"]);
    assert.deepEqual(reasons, ["trust", "trust"]);
    await sup.shutdown();
  }
});

test("同じ画面で終わる事を繰り返したら、再起動の上限で止まり、failed を 1 回だけ知らせる。入力の停止は残らない", async () => {
  const { sup, lock, outcomes, logs } = make();
  lock.lock("pm1");
  await sup.start("pm1", { prompt: SECRET });
  for (let i = 0; i < 3; i++) {
    await until(() => launches.length === i + 1);
    launches[i].child.text(ADD_DIR_SCREEN);
    await until(() => !lock.isLocked("pm1"));
    assert.deepEqual(outcomes, []);
    launches[i].child.finish(1);
  }
  await until(() => sup.status("pm1").state === "error");
  await wait(100);
  assert.equal(launches.length, 3, "maxRestarts=2 まで");
  assert.ok(launches.every((l) => promptOf(l.args) === SECRET));
  assert.deepEqual(outcomes, ["pm1:failed"]);
  assert.equal(lock.isLocked("pm1"), false);
  assert.ok(!logs.join("\n").includes("SECRET") && !JSON.stringify(sup.status("pm1")).includes("SECRET"));
  await sup.start("pm1", { resume: true });
  assert.equal(promptOf(launches[3].args), undefined, "次の手動の start には持ち越さない");
  await sup.shutdown();
});

test("claude が終わる時に書き出された分も見る（poll の間に合わなくても、起こし直しに同じ指示を付けない）", async () => {
  const { sup, lock, reasons, outcomes } = make();
  lock.lock("pm1");
  await sup.start("pm1", { prompt: "p" });
  await appendFile(join(tDir, "a.jsonl"), sent("p"));
  launches[0].child.finish(1);
  await until(() => launches.length === 2);
  assert.equal(promptOf(launches[1].args), undefined);
  assert.deepEqual(outcomes, ["pm1:released"]);
  assert.deepEqual(reasons, ["released"]);
  await sup.shutdown();
});

test("60 秒で解けた後も記録を見続け、遅れて書かれたら released。書かれないまま終わったら未配達として同じ指示を付ける", async () => {
  const a = make();
  a.lock.lock("pm1");
  await a.sup.start("pm1", { prompt: "p" });
  a.lock.unlock("pm1", "timeout");
  await wait(450);
  await later(9 * 60_000, () => wait(450));
  assert.deepEqual(a.outcomes, [], "10 分までは決めない");
  await appendFile(join(tDir, "a.jsonl"), sent("p"));
  await until(() => a.outcomes.length === 1);
  assert.deepEqual(a.outcomes, ["pm1:released"]);
  await a.sup.stop("pm1");

  launches.length = 0;
  const b = make();
  b.lock.lock("pm1");
  await b.sup.start("pm1", { prompt: "q" });
  b.lock.unlock("pm1", "timeout");
  launches[0].child.finish(1);
  await until(() => launches.length === 2);
  assert.equal(promptOf(launches[1].args), "q");
  assert.deepEqual(b.outcomes, []);
  await b.sup.shutdown();
});

test("60 秒で解けた後、claude が動き続けていて 10 分書かれなければ unknown。その後は検知も、起こし直しに付ける事もしない", async () => {
  const { sup, lock, outcomes } = make();
  lock.lock("pm1");
  await sup.start("pm1", { prompt: "p" });
  lock.unlock("pm1", "timeout");
  await wait(450); // 期限の起点（最初の poll）を実際の時計で付けさせる
  await later(11 * 60_000, () => until(() => outcomes.length === 1));
  assert.deepEqual(outcomes, ["pm1:unknown"]);
  await appendFile(join(tDir, "a.jsonl"), sent("p"));
  await wait(300);
  launches[0].child.finish(1);
  await until(() => launches.length === 2);
  assert.equal(promptOf(launches[1].args), undefined);
  assert.deepEqual(outcomes, ["pm1:unknown"]);
  await sup.shutdown();
});

test("確認の画面で止まっている間は 10 分を数えない（何時間止まっていても未配達のまま）。返事の後に書かれたら released", async () => {
  for (const screen of [ADD_DIR_SCREEN, "❯ 1. Yes, I trust this folder\n"]) {
    launches.length = 0;
    const { sup, lock, outcomes } = make();
    lock.lock("pm1");
    await sup.start("pm1", { prompt: "p" });
    launches[0].child.text(screen);
    await until(() => !lock.isLocked("pm1"));
    await wait(450);
    await later(3 * 60 * 60_000, () => wait(450));
    assert.deepEqual(outcomes, []);
    await appendFile(join(tDir, "a.jsonl"), sent("p"));
    await until(() => outcomes.length === 1);
    assert.deepEqual(outcomes, ["pm1:released"]);
    await sup.stop("pm1");
  }
});

test("確認の画面の後に接続したら 10 分を数える（書かれなければ unknown）", async () => {
  const { sup, lock, outcomes } = make();
  lock.lock("pm1");
  await sup.start("pm1", { prompt: "p" });
  launches[0].child.text(ADD_DIR_SCREEN);
  await until(() => !lock.isLocked("pm1"));
  launches[0].child.text("/remote-control is active · foo\n");
  await until(() => sup.status("pm1").state === "connected");
  await wait(450);
  await later(11 * 60_000, () => until(() => outcomes.length === 1));
  assert.deepEqual(outcomes, ["pm1:unknown"]);
  await sup.shutdown();
});

test("止めた時: 書かれていれば released、書かれていなければ failed。center の終了（shutdown）では failed を知らせない。起こし直しを待つ間に止めても failed", async () => {
  const a = make();
  await a.sup.start("pm1", { prompt: "p" });
  await appendFile(join(tDir, "a.jsonl"), sent("p"));
  await a.sup.stop("pm1");
  assert.deepEqual(a.outcomes, ["pm1:released"]);

  const b = make();
  await b.sup.start("pm1", { prompt: "q" });
  await b.sup.stop("pm1");
  assert.deepEqual(b.outcomes, ["pm1:failed"]);

  const c = make();
  await c.sup.start("pm1", { prompt: "r" });
  await c.sup.shutdown();
  assert.deepEqual(c.outcomes, [], "次の center が、保存した記録から続ける");

  launches.length = 0;
  const d = make();
  await d.sup.start("pm1", { prompt: "s" });
  launches[0].child.finish(1);
  await until(() => d.sup.status("pm1").restarts === 1);
  await d.sup.stop("pm1");
  await wait(80);
  assert.equal(launches.length, 1);
  assert.deepEqual(d.outcomes, ["pm1:failed"]);
});

test("login で解けた後も検知は続き、書かれたら released", async () => {
  const { sup, lock, reasons, outcomes } = make();
  await sup.start("pm1", { prompt: "p" });
  lock.lock("pm1");
  launches[0].child.text("⏺ Please run /login · APIError: 401 OAuth access token has expired.\n");
  await until(() => !lock.isLocked("pm1"));
  await wait(450);
  assert.deepEqual(outcomes, []);
  await appendFile(join(tDir, "a.jsonl"), sent("p"));
  await until(() => outcomes.length === 1);
  assert.deepEqual(reasons, ["login"]);
  assert.deepEqual(outcomes, ["pm1:released"]);
  await sup.shutdown();
});

test("接続の表示が字抜けで描かれても connected になる（URL の 1 文字と空白が欠けた実際の形）。似た別の文では connected にしない", async () => {
  const { sup } = make();
  await sup.start("pm1");
  launches[0].child.text("/rc connecting… /remote-control disconnected · type /remote-control to retry\n");
  await wait(60);
  assert.equal(sup.status("pm1").state, "starting");
  launches[0].child.text("/emote-controlisactive·Continuehere,onyourphone,orat https://claud.ai/code/session_01AAAA✽ F");
  await until(() => sup.status("pm1").state === "connected");
  await sup.shutdown();
});
