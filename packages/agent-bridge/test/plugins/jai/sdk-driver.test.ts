import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { startJaiSdkChild, type JaiSdkDriverOptions } from "../../../src/plugins/jai/sdk-driver.ts";

const fixture = fileURLToPath(new URL("./fixtures/fake-jai-session.mjs", import.meta.url));
const options = { agent: "test-agent", cwd: process.cwd(), builtinTools: true };
const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
async function until(predicate: () => boolean): Promise<void> {
  const end = Date.now() + 3000;
  while (!predicate()) {
    assert.ok(Date.now() < end, "event timeout");
    await delay(10);
  }
}
function create(extra: Partial<JaiSdkDriverOptions> = {}, mode = "normal") {
  return startJaiSdkChild({
    command: process.execPath, args: [fixture], cwd: process.cwd(),
    env: { ...process.env, FAKE_MODE: mode }, closeGraceMs: 50, killGraceMs: 100,
    ...extra,
  });
}

test("SDK driver: query.ready を待ち、二重 start を送らない", async (t) => {
  const d = create(); t.after(() => d.stop());
  assert.deepEqual(await d.start(options), { ok: true, sessionId: "jc-1" });
  assert.equal(typeof d.pid, "number");
  assert.equal(d.writable, true);
  assert.deepEqual(await d.start(options), { ok: false, kind: "not_sent" });
});

test("SDK driver: resume と発言を渡し、SDK event を受け取る", async (t) => {
  const events: any[] = [];
  const d = create({ onEvent: (e) => events.push(e) }); t.after(() => d.stop());
  assert.deepEqual(await d.start({ ...options, resume: "saved-session" }), { ok: true, sessionId: "saved-session" });
  assert.equal(d.input("input-1", "hello"), true);
  await until(() => events.some((e) => e.type === "run.completed"));
  assert.deepEqual(events.find((e) => e.type === "run.started").inputIds, ["input-1"]);
  assert.equal(events.find((e) => e.type === "run.completed").text, "echo hello");
});

test("SDK driver: 許可の入れ子の input を保ち、allow に updatedInput を足さない", async (t) => {
  const events: any[] = [];
  const asks: any[] = [];
  const d = create({ onEvent: (e) => events.push(e), onPermission: (p) => { asks.push(p); d.permit(p.id, { behavior: "allow" }); } }, "core-approval");
  t.after(() => d.stop());
  assert.equal((await d.start(options)).ok, true);
  d.input("input-1", "ask-nested");
  await until(() => events.some((e) => e.type === "run.completed"));
  assert.equal(asks.length, 1);
  assert.deepEqual(asks[0].input, { command: "rm x", options: { a: 1, b: [true, null, { x: "y", z: 2 }] } });
  assert.equal(asks[0].toolUseID, "c-1");
  assert.equal(events.find((e) => e.type === "run.completed").text, "allowed");
  assert.equal(events.filter((e) => e.type === "tool.started").length, 1);
});

test("SDK driver: 許可の受け手が無ければ拒否する", async (t) => {
  const events: any[] = [];
  const d = create({ onEvent: (e) => events.push(e) }); t.after(() => d.stop());
  await d.start(options); d.input("input-1", "ask");
  await until(() => events.some((e) => e.type === "run.completed"));
  assert.equal(events.find((e) => e.type === "run.completed").text, "denied no handler");
  assert.equal(events.some((e) => e.type === "tool.started"), false);
});

test("SDK driver: interrupt の答えと許可の取り消しを受け取る", async (t) => {
  const asks: string[] = []; const cancelled: string[] = [];
  const d = create({ onPermission: (p) => asks.push(p.id), onCancel: (id) => cancelled.push(id) });
  t.after(() => d.stop());
  await d.start(options); d.input("input-1", "ask");
  await until(() => asks.length === 1);
  assert.deepEqual(await d.interrupt(), { ok: true });
  assert.deepEqual(cancelled, asks);
});

test("SDK driver: setModel の成功と失敗を返す", async (t) => {
  const good = create(); const bad = create({}, "model-fail");
  t.after(() => good.stop()); t.after(() => bad.stop());
  await good.start(options); await bad.start(options);
  assert.deepEqual(await good.setModel("model-a"), { ok: true });
  assert.deepEqual(await good.setModel(undefined), { ok: true });
  assert.deepEqual(await bad.setModel("model-a"), { ok: false, kind: "error", code: "invalidConfig", message: "bad model" });
});

for (const [text, code] of [["bad", "invalid_json"], ["badframe", "invalid_object"]] as const) {
  test(`SDK driver: ${code} では fail closed で子を止める`, async (t) => {
    const errors: string[] = [];
    const d = create({ onProtocolError: (e) => errors.push(e) }); t.after(() => d.stop());
    await d.start(options); d.input("input-1", text);
    await until(() => d.exited !== null);
    assert.deepEqual(errors, [code]);
    assert.equal(d.writable, false);
  });
}

test("SDK driver: 知らない行は読み飛ばし、後の event を受け取る", async (t) => {
  const events: any[] = [];
  const d = create({ onEvent: (e) => events.push(e) }); t.after(() => d.stop());
  await d.start(options); d.input("input-1", "unknown");
  await until(() => events.some((e) => e.type === "run.completed"));
  assert.equal(events.find((e) => e.type === "run.completed").text, "echo unknown");
  assert.equal(d.exited, null);
});

test("SDK driver: 子が stdin だけを閉じて生きている時、書けない事が writable に出て、interrupt は時間切れを待たず not_sent", async (t) => {
  /** 答えが 2 秒で来なければ "waited"（直す前は、書けた扱いで答えを 30 秒待っていた）。 */
  const quick = <T>(p: Promise<T>) => Promise.race([p, delay(2000).then(() => "waited" as const)]);
  // 最初に書く物を替えて 2 回（node は最初の 1 回だけ、bun は毎回、閉じた口への書き込みを書けた扱いにしていた）
  for (const first of ["interrupt", "input"] as const) {
    const events: any[] = [];
    const logs: string[] = [];
    const d = create({ onEvent: (e) => events.push(e), log: (m) => logs.push(m), killGraceMs: 2000 }, "stdin-closed");
    t.after(() => d.stop());
    await until(() => events.some((e) => e.type === "fake.stdinClosed"));
    let interrupted: Awaited<ReturnType<typeof d.interrupt>> | "waited";
    let sent: boolean;
    if (first === "interrupt") {
      interrupted = await quick(d.interrupt());
      sent = d.input("input-1", "hello");
    } else {
      sent = d.input("input-1", "hello");
      interrupted = await quick(d.interrupt());
    }
    assert.deepEqual(interrupted, { ok: false, kind: "not_sent" }, `${first} が先`);
    assert.equal(sent, false, `${first} が先: input`);
    assert.equal(d.writable, false, `${first} が先: writable`);
    assert.equal(d.permit("p-1", { behavior: "deny", message: "x" }), false);
    assert.deepEqual(await quick(d.setModel("model-a")), { ok: false, kind: "not_sent" });
    assert.equal(d.exited, null, "子は生きている");
    const exit = await d.stop();
    assert.equal(exit.signal, "SIGTERM", "close は届かないので SIGTERM で止まる");
    assert.equal(logs.filter((m) => m.includes("stdin が壊れた: EPIPE")).length, 1, logs.join("\n"));
  }
});

test("SDK driver: 起動の SDK error を結果で返す", async (t) => {
  const d = create({}, "auth"); t.after(() => d.stop());
  assert.deepEqual(await d.start(options), { ok: false, kind: "error", hostKind: "protocol", code: "internal", message: "資格情報がない" });
});

test("SDK driver: ready が来ない時は timeout を返す", async (t) => {
  const d = create({}, "silent-start"); t.after(() => d.stop());
  assert.deepEqual(await d.start(options, { timeoutMs: 100 }), { ok: false, kind: "timeout" });
});

test("SDK driver: 起動中の終了と終了後の操作は exited を返す", async (t) => {
  const d = create({}, "exit-soon"); t.after(() => d.stop());
  assert.deepEqual(await d.start(options, { timeoutMs: 2000 }), { ok: true, sessionId: "jc-1" });
  await until(() => d.exited !== null);
  assert.equal(d.exited?.code, 3);
  assert.deepEqual(await d.interrupt(), { ok: false, kind: "exited" });
  assert.deepEqual(await d.setModel("x"), { ok: false, kind: "exited" });
  assert.equal(d.input("late", "hello"), false);
  assert.equal(d.permit("late", { behavior: "allow" }), false);
});

test("SDK driver: 存在しない実行 file は例外でなく exited を返す", async (t) => {
  const d = create({ command: "/nonexistent/jai-sdk-driver-test", args: [] }); t.after(() => d.stop());
  assert.deepEqual(await d.start(options), { ok: false, kind: "exited" });
});

test("SDK driver: 起動後の致命の失敗を通知する", async (t) => {
  const failures: any[] = [];
  const d = create({ onFatal: (f) => failures.push(f) }); t.after(() => d.stop());
  await d.start(options); d.input("input-1", "fatal");
  await until(() => failures.length === 1);
  assert.deepEqual(failures, [{ kind: "exited", message: "host exited" }]);
});

test("SDK driver: 致命の失敗の発生箇所 at が子 process から届き、診断の行に本文が出ない", async (t) => {
  const { jaiFatalDiag } = await import("../../../src/plugins/jai/start-failure.js");
  const failures: any[] = [];
  const d = create({ onFatal: (f) => failures.push(f) }); t.after(() => d.stop());
  await d.start(options); d.input("input-1", "fatal-at");
  await until(() => failures.length === 1);
  assert.equal(failures[0].at, "query");
  const diag = jaiFatalDiag(failures[0]);
  assert.match(diag, / class=auth http=401 at=query message=len:\d+$/);
  assert.ok(!diag.includes("LEAKMARK") && !diag.includes("victim"), diag);
});

test("SDK driver: close と SIGTERM を無視する子は SIGKILL で止める", async (t) => {
  const d = create({}, "ignore-term"); t.after(() => d.stop());
  await d.start(options);
  const result = await d.stop();
  assert.equal(result.signal, "SIGKILL");
  assert.deepEqual(await d.stop(), result);
});

const aliveGroup = (pid: number): boolean => { try { process.kill(-pid, 0); return true; } catch { return false; } };
async function runCommand(t: { after(f: () => void): void }) {
  let text = "";
  const d = create({ onEvent: (e) => { if (e.type === "text.delta") text += e.text; } });
  t.after(() => d.stop());
  await d.start(options);
  d.input("i", "command");
  await until(() => text !== "");
  const tool = Number(text);
  t.after(() => { try { process.kill(-tool, "SIGKILL"); } catch { /* 済み */ } });
  await until(() => d.descendants().includes(tool)); // 控えが済むまで
  return { d, tool };
}
test("SDK driver: 実行子が kill されたら、別の process group で動いていた道具の command も止める", async (t) => {
  const { d, tool } = await runCommand(t);
  process.kill(d.pid!, "SIGKILL");
  await until(() => d.exited !== null);
  await until(() => !aliveGroup(tool));
});
test("SDK driver: close で自分から終わった時は、道具が残した process に手を出さない（片付けは SDK の側）", async (t) => {
  const { d, tool } = await runCommand(t);
  assert.deepEqual(await d.stop(), { code: 0, signal: null });
  await delay(100); // 止めに行く誤りが在れば、ここまでに消える
  assert.equal(aliveGroup(tool), true);
});
