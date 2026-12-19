// center の更新（docs/design/center-update-button.md 3.4）: 偽の control socket（Unix socket）で、状態の決め方・不調への耐性・鍵の種類・購読を確かめる。
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { execute, parse, subscribe } from "graphql";
import { createCenterUpdate, decideState, NOT_RESIDENT_REASON, workingSessionsOf, type CenterUpdate } from "../src/center-update.js";
import type { GraphqlContext, GraphqlServices } from "../src/graphql/context.js";
import { mutationResolvers } from "../src/graphql/resolvers/mutation.js";
import { subscriptionResolvers } from "../src/graphql/resolvers/subscription.js";
import { buildSchema } from "../src/graphql/schema.js";

import type { RunProbe } from "../src/center-update.js";
import { appVersion, UNKNOWN_VERSION } from "../src/version.js";
/** 入れ替え役は生きていて、今は 2026-12-07T00:05Z。 */
const LIVE: RunProbe = { alive: () => true, now: () => Date.parse("2026-12-07T00:05:00Z") };

// socket の path は macOS の上限（104 byte）未満に収める。作業 dir が深いとその直下でも超えるので、/tmp の下の短い名前に置く
let dir = "";
before(async () => {
  dir = await mkdtemp("/tmp/cu-");
});
after(async () => {
  await rm(dir, { recursive: true, force: true });
});

type Handler = (req: Record<string, unknown>, sock: Socket) => string | null | "hang" | "close";
async function fakeSocket(name: string, handler: Handler) {
  const path = join(dir, `${name}.sock`);
  const reqs: Record<string, unknown>[] = [];
  const conns = new Set<Socket>();
  const server: Server = createServer((sock) => {
    conns.add(sock);
    sock.on("close", () => conns.delete(sock));
    sock.on("error", () => {});
    let buf = "";
    sock.on("data", (d) => {
      buf += d.toString();
      const nl = buf.indexOf("\n");
      if (nl < 0) return;
      const req = JSON.parse(buf.slice(0, nl)) as Record<string, unknown>;
      reqs.push(req);
      const r = handler(req, sock);
      if (r === "hang") return;
      if (r === "close") return void sock.destroy();
      if (r !== null) sock.end(r);
    });
  });
  await new Promise<void>((r) => server.listen(path, r));
  return { path, reqs, conns, close: () => new Promise<void>((r) => { conns.forEach((c) => c.destroy()); server.close(() => r()); }) };
}

const okStatus = (over: Record<string, unknown> = {}) => `${JSON.stringify({ ok: true, status: { appVersion: "0.1.77", latestVersion: null, checkedAt: null, checking: false, run: null, ...over } })}\n`;
const sess = (name: string, extra: Record<string, unknown> = {}) =>
  ({ name, state: "connected", sleeping: false, activity: "idle", remote: { running: 0, waitingReply: 0 }, ...extra }) as never;

function svc(path: string, working = () => [] as ReturnType<typeof workingSessionsOf>, extra: Record<string, unknown> = {}) {
  return createCenterUpdate({ socketPath: path, currentVersion: "0.1.77", host: "h1", working, probe: LIVE, statusTimeoutMs: 300, startTimeoutMs: 300, checkTimeoutMs: 600, pollMs: 40, ...extra });
}
const ctxOf = (centerUpdate: CenterUpdate, kind?: string) => ({ services: { centerUpdate }, launcher: false, ...(kind ? { client: { kind, id: "x" } } : {}) }) as unknown as GraphqlContext;

test("状態の決め方: 全部", () => {
  const s = (over: Record<string, unknown>) => ({ appVersion: "0.1.77", latestVersion: null, checkedAt: null, checking: false, run: null, ...over }) as never;
  const run = (state: string, updatedAt = "2026-12-07T00:00:00Z") => ({ state, updatedAt });
  for (const st of ["downloading", "checking", "staging", "stopping", "replacing", "starting", "verifying", "rolling_back"]) assert.equal(decideState(s({ run: run(st) }), "0.1.77", LIVE), "updating", st);
  assert.equal(decideState(s({ run: run("succeeded") }), "0.1.78", LIVE), "succeeded");
  for (const st of ["failed", "rolled_back", "rollback_failed"]) assert.equal(decideState(s({ run: run(st) }), "0.1.77", LIVE), "failed", st);
  assert.equal(decideState(s({ checking: true }), "0.1.77", LIVE), "checking");
  assert.equal(decideState(s({ latestVersion: "0.1.78" }), "0.1.77", LIVE), "available");
  assert.equal(decideState(s({ latestVersion: "0.1.77" }), "0.1.77", LIVE), "idle");
  assert.equal(decideState(s({ latestVersion: "0.1.76" }), "0.1.77", LIVE), "idle");
  assert.equal(decideState(s({ latestVersion: "0.1.10" }), "0.1.9", LIVE), "available"); // 数で比べる
  assert.equal(decideState(s({ latestVersion: "garbage" }), "0.1.77", LIVE), "idle");
  assert.equal(decideState(s({}), "0.1.77", LIVE), "idle");
  // 結果の後に新しく調べた物を優先
  assert.equal(decideState(s({ run: run("failed"), checkedAt: "2026-12-07T01:00:00Z", latestVersion: "0.1.78" }), "0.1.77", LIVE), "available");
  assert.equal(decideState(s({ run: run("succeeded"), checkedAt: "2026-12-07T01:00:00Z", latestVersion: "0.1.78" }), "0.1.78", LIVE), "idle");
  // 結果より古い調べは結果を優先
  assert.equal(decideState(s({ run: run("failed"), checkedAt: "2026-12-06T01:00:00Z", latestVersion: "0.1.78" }), "0.1.77", LIVE), "failed");
  // 途中の run は新しい調べより優先
  assert.equal(decideState(s({ run: run("replacing"), checkedAt: "2026-12-07T01:00:00Z", latestVersion: "0.1.78" }), "0.1.77", LIVE), "updating");
});

test("作業中の一覧: working / needs_input / remote / unknown。眠っている・止まっている session は入れない", () => {
  const got = workingSessionsOf([
    sess("w", { activity: "working" }),
    sess("n", { activity: "needs-input" }),
    sess("u", { activity: "unknown" }),
    sess("r", { remote: { running: 2, waitingReply: 0 } }),
    sess("wr", { activity: "working", remote: { running: 1, waitingReply: 0 } }),
    sess("i", { activity: "idle" }),
    sess("sl", { activity: "working", sleeping: true }),
    sess("st", { activity: "working", state: "stopped" }),
    sess("er", { activity: "unknown", state: "error" }),
    sess("sta", { activity: "unknown", state: "starting" }),
  ]);
  assert.deepEqual(got, [
    { name: "w", state: "working" },
    { name: "n", state: "needs_input" },
    { name: "u", state: "unknown" },
    { name: "r", state: "remote" },
    { name: "wr", state: "working" },
    { name: "sta", state: "unknown" },
  ]);
});

test("view: 偽の socket の status を写す（currentVersion は center 自身、host、step、message、作業中）", async () => {
  const f = await fakeSocket("v", () =>
    okStatus({ latestVersion: "0.1.80", checkedAt: "2026-12-07T00:00:00Z", run: { state: "replacing", message: "入れ替え中", updatedAt: "2026-12-07T00:01:00Z" } }),
  );
  try {
    const v = await svc(f.path, () => [{ name: "a", state: "working" }]).view();
    assert.deepEqual(v, {
      currentVersion: "0.1.77", appVersion: "0.1.77", latestVersion: "0.1.80", checkedAt: "2026-12-07T00:00:00Z", state: "updating", step: "replacing",
      message: "入れ替え中", canUpdate: true, canUpdateReason: null, host: "h1", workingSessions: [{ name: "a", state: "working" }],
      available: true, resultAt: null,
    });
    assert.deepEqual(f.reqs, [{ op: "status" }]);
  } finally {
    await f.close();
  }
});

test("view: socket が無い → canUpdate false と決まった理由。投げない・待たない", async () => {
  const t = Date.now();
  const v = await svc(join(dir, "none.sock")).view();
  assert.equal(v.canUpdate, false);
  assert.equal(v.canUpdateReason, NOT_RESIDENT_REASON);
  assert.equal(v.state, "idle");
  assert.equal(v.latestVersion, null);
  assert.ok(Date.now() - t < 250);
});

test("view: 応答しない → 上限（status は 300ms にした）で canUpdate false。壊れた JSON・途中で切れた・ok:false・形の違う応答も投げない", async () => {
  const cases: [string, Handler][] = [
    ["hang", () => "hang"],
    ["garbage", () => "{not json\n"],
    ["partial", () => '{"ok":true,"sta'],
    ["close", () => "close"],
    ["array", () => "[1]\n"],
    ["notok", () => `${JSON.stringify({ ok: false, code: "failed", message: "x" })}\n`],
    ["noStatus", () => `${JSON.stringify({ ok: true })}\n`],
    ["badRun", () => okStatus({ run: { state: 5 } })],
  ];
  for (const [name, h] of cases) {
    const f = await fakeSocket(name, h);
    try {
      const t = Date.now();
      const v = await svc(f.path).view();
      assert.equal(v.canUpdate, false, name);
      assert.ok(v.canUpdateReason, name);
      assert.ok(Date.now() - t < 1500, `${name} が長く待った`);
    } finally {
      await f.close();
    }
  }
});

test("GraphQL の centerUpdate: schema を通して全 field が返る。socket が無くても error にならない", async () => {
  const schema = buildSchema();
  const q = parse("{ centerUpdate { currentVersion appVersion latestVersion checkedAt state step message canUpdate canUpdateReason host workingSessions { name state } available resultAt } }");
  const f = await fakeSocket("q", () => okStatus({ latestVersion: "0.1.80" }));
  try {
    const cu = svc(f.path, () => [{ name: "a", state: "needs_input" }]);
    const r = await execute({ schema, document: q, contextValue: ctxOf(cu) });
    assert.equal(r.errors, undefined);
    assert.deepEqual(JSON.parse(JSON.stringify(r.data)), { centerUpdate: { currentVersion: "0.1.77", appVersion: "0.1.77", latestVersion: "0.1.80", checkedAt: null, state: "available", step: null, message: null, canUpdate: true, canUpdateReason: null, host: "h1", workingSessions: [{ name: "a", state: "needs_input" }], available: true, resultAt: null } });
    // query は status だけで、check / start を送らない
    assert.deepEqual(f.reqs.map((r) => r.op), ["status"]);
  } finally {
    await f.close();
  }
  const r2 = await execute({ schema, document: q, contextValue: ctxOf(svc(join(dir, "none.sock"))) });
  assert.equal(r2.errors, undefined);
  assert.equal((r2.data as { centerUpdate: { canUpdate: boolean } }).centerUpdate.canUpdate, false);
});

test("checkCenterUpdate: desktop の鍵だけ。op check を送り、調べた結果を返す。失敗は理由つきの error", async () => {
  const f = await fakeSocket("c", (r) => (r.op === "check" ? okStatus({ latestVersion: "0.1.90", checkedAt: "2026-12-07T02:00:00Z" }) : okStatus()));
  try {
    const cu = svc(f.path);
    const v = (await mutationResolvers.checkCenterUpdate!({}, {}, ctxOf(cu, "desktop"))) as { state: string; latestVersion: string };
    assert.equal(v.state, "available");
    assert.equal(v.latestVersion, "0.1.90");
    assert.deepEqual(f.reqs, [{ op: "check" }]);
    for (const kind of ["mcp", "session", undefined]) {
      await assert.rejects(Promise.resolve(mutationResolvers.checkCenterUpdate!({}, {}, ctxOf(cu, kind))), (e: { extensions?: { code?: string } }) => e.extensions?.code === "FORBIDDEN");
    }
    assert.equal(f.reqs.length, 1, "断られた呼び出しは socket に届かない");
  } finally {
    await f.close();
  }
  const bad = await fakeSocket("cf", () => `${JSON.stringify({ ok: false, code: "failed", message: "GitHub に届かない" })}\n`);
  try {
    await assert.rejects(Promise.resolve(mutationResolvers.checkCenterUpdate!({}, {}, ctxOf(svc(bad.path), "desktop"))), (e: Error & { extensions?: Record<string, unknown> }) => e.message === "GitHub に届かない" && e.extensions?.code === "OPERATION_FAILED");
  } finally {
    await bad.close();
  }
  // 応答しない check は上限（600ms）で error
  const hang = await fakeSocket("ch", () => "hang");
  try {
    const t = Date.now();
    await assert.rejects(Promise.resolve(mutationResolvers.checkCenterUpdate!({}, {}, ctxOf(svc(hang.path), "desktop"))), /応答が/);
    assert.ok(Date.now() - t < 2000);
  } finally {
    await hang.close();
  }
  // socket が無ければ理由つきの error
  await assert.rejects(Promise.resolve(mutationResolvers.checkCenterUpdate!({}, {}, ctxOf(svc(join(dir, "none.sock")), "desktop"))), (e: Error) => e.message === NOT_RESIDENT_REASON);
});

test("startCenterUpdate: 版と作業中の名前を送り accepted。鍵の種類で断る", async () => {
  const f = await fakeSocket("s", () => `${JSON.stringify({ ok: true })}\n`);
  try {
    const cu = svc(f.path, () => [{ name: "a", state: "working" }, { name: "b", state: "remote" }]);
    assert.deepEqual(await mutationResolvers.startCenterUpdate!({}, { version: "0.1.80", host: "h1", acknowledgedSessions: ["a", "b"] }, ctxOf(cu, "desktop")), { accepted: true });
    assert.deepEqual(f.reqs, [{ op: "start", version: "0.1.80", workingSessions: ["a", "b"] }]);
    for (const kind of ["mcp", "session", undefined]) {
      await assert.rejects(Promise.resolve(mutationResolvers.startCenterUpdate!({}, { version: "0.1.80", host: "h1", acknowledgedSessions: ["a", "b"] }, ctxOf(cu, kind))), (e: { extensions?: { code?: string } }) => e.extensions?.code === "FORBIDDEN");
    }
    assert.equal(f.reqs.length, 1);
    await assert.rejects(Promise.resolve(mutationResolvers.startCenterUpdate!({}, { version: "", host: "h1", acknowledgedSessions: [] }, ctxOf(cu, "desktop"))), (e: { extensions?: { code?: string } }) => e.extensions?.code === "BAD_USER_INPUT");
    assert.equal(f.reqs.length, 1);
  } finally {
    await f.close();
  }
});

test("startCenterUpdate: 拒否の code の全部が、理由の文と updateCode つきの error になる", async () => {
  for (const code of ["busy", "not_checked", "version_mismatch", "not_newer", "failed", "bad_request"]) {
    const f = await fakeSocket(`r-${code}`, () => `${JSON.stringify({ ok: false, code, message: `理由 ${code}` })}\n`);
    try {
      await assert.rejects(
        Promise.resolve(mutationResolvers.startCenterUpdate!({}, { version: "0.1.80", host: "h1", acknowledgedSessions: ["a", "b"] }, ctxOf(svc(f.path), "desktop"))),
        (e: Error & { extensions?: Record<string, unknown> }) => e.message === `理由 ${code}` && e.extensions?.updateCode === code && e.extensions?.code === (code === "bad_request" ? "BAD_USER_INPUT" : "OPERATION_FAILED"),
        code,
      );
    } finally {
      await f.close();
    }
  }
  // 不通
  await assert.rejects(Promise.resolve(mutationResolvers.startCenterUpdate!({}, { version: "0.1.80", host: "h1", acknowledgedSessions: ["a", "b"] }, ctxOf(svc(join(dir, "none.sock")), "desktop"))), (e: Error) => e.message === NOT_RESIDENT_REASON);
  const bad = await fakeSocket("rb", () => "xx\n");
  try {
    await assert.rejects(Promise.resolve(mutationResolvers.startCenterUpdate!({}, { version: "0.1.80", host: "h1", acknowledgedSessions: ["a", "b"] }, ctxOf(svc(bad.path), "desktop"))), /壊れている/);
  } finally {
    await bad.close();
  }
});

test("centerUpdateChanged: 最初に 1 回、変化で 1 回、同じなら出さない。切断（return）で見直しを止める。socket が無くても落ちない", async () => {
  let latest: string | null = null;
  const f = await fakeSocket("sub", () => okStatus({ latestVersion: latest }));
  try {
    const cu = svc(f.path);
    const it = (await subscriptionResolvers.centerUpdateChanged!.subscribe({}, {}, ctxOf(cu))) as AsyncIterableIterator<{ state: string }>;
    assert.equal((await it.next()).value.state, "idle");
    // 変化が無い間は出ない
    const pending = it.next();
    const nothing = await Promise.race([pending.then(() => "got"), new Promise((r) => setTimeout(() => r("none"), 200))]);
    assert.equal(nothing, "none");
    latest = "0.1.80";
    const second = await pending;
    assert.equal(second.value.state, "available");
    await it.return!();
    const n = f.reqs.length;
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(f.reqs.length, n, "return の後は socket を見に行かない");
    await cu.check(); // 外した購読は通知にも反応しない（check の 1 回だけ増える）
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(f.reqs.length, n + 1);
  } finally {
    await f.close();
  }
  const it2 = (await subscriptionResolvers.centerUpdateChanged!.subscribe({}, {}, ctxOf(svc(join(dir, "none.sock"))))) as AsyncIterableIterator<{ canUpdate: boolean }>;
  assert.equal((await it2.next()).value.canUpdate, false);
  await it2.return!();
});

test("centerUpdateChanged: schema の subscribe を通る。startCenterUpdate の受理で即座に見直す", async () => {
  let run: unknown = null;
  const f = await fakeSocket("sub2", (r) => (r.op === "start" ? (run = { state: "downloading" }, `${JSON.stringify({ ok: true })}\n`) : okStatus({ run })));
  try {
    const cu = svc(f.path, undefined, { pollMs: 60_000 }); // 周期では変化が拾えない長さ。通知で拾う
    const r = (await subscribe({ schema: buildSchema(), document: parse("subscription { centerUpdateChanged { state step } }"), contextValue: ctxOf(cu) })) as AsyncIterableIterator<{ data: { centerUpdateChanged: { state: string; step: string | null } } }>;
    assert.equal((await r.next()).value.data.centerUpdateChanged.state, "idle");
    await mutationResolvers.startCenterUpdate!({}, { version: "0.1.80", host: "h1", acknowledgedSessions: ["a", "b"] }, ctxOf(cu, "desktop"));
    assert.deepEqual(JSON.parse(JSON.stringify((await r.next()).value.data.centerUpdateChanged)), { state: "updating", step: "downloading" });
    await r.return!();
  } finally {
    await f.close();
  }
});

const S = (over: Record<string, unknown>) => ({ appVersion: "0.1.77", latestVersion: null, checkedAt: null, checking: false, run: null, ...over }) as never;

test("途中で死んだ更新: pid が居なければ failed と段階つきの message。pid が居れば updating。EPERM は生きている", () => {
  const now = Date.parse("2026-12-07T00:05:00Z");
  const dead: RunProbe = { alive: () => false, now: () => now };
  const run = { state: "stopping", pid: 4242, updatedAt: "2026-12-07T00:04:30Z" };
  assert.equal(decideState(S({ run }), "0.1.77", dead), "failed");
  assert.equal(decideState(S({ run }), "0.1.77", LIVE), "updating");
  // 既定の見方: 自分自身は居る、ありえない pid は居ない
  const real = { state: "stopping", pid: process.pid, updatedAt: new Date().toISOString() };
  assert.equal(decideState(S({ run: real }), "0.1.77"), "updating");
  assert.equal(decideState(S({ run: { ...real, pid: 2 ** 22 + 12345 } }), "0.1.77"), "failed");
  assert.equal(decideState(S({ run: { ...real, pid: 1 } }), "0.1.77"), "updating"); // init は居る（kill できなくても EPERM）
  // 使い回し: pid は生きていても updatedAt が 10 分より古ければ止まった
  assert.equal(decideState(S({ run: { ...run, updatedAt: "2026-12-06T23:54:00Z" } }), "0.1.77", LIVE), "failed");
  assert.equal(decideState(S({ run: { ...run, updatedAt: "2026-12-06T23:56:00Z" } }), "0.1.77", LIVE), "updating");
  // pid が無い・読めない → updatedAt だけ
  for (const pid of [undefined, null, "x", 0, -1, 1.5]) {
    const r = { state: "replacing", pid, updatedAt: "2026-12-07T00:04:00Z" };
    assert.equal(decideState(S({ run: r }), "0.1.77", dead), "updating", String(pid));
    assert.equal(decideState(S({ run: { ...r, updatedAt: "2026-12-06T00:00:00Z" } }), "0.1.77", dead), "failed", String(pid));
  }
  // 戻し中も同じ
  assert.equal(decideState(S({ run: { state: "rolling_back", pid: 4242, updatedAt: "2026-12-07T00:04:30Z" } }), "0.1.77", dead), "failed");
});

test("途中で死んだ更新: view の message・step・resultAt。結果の後の新しい調べは優先", async () => {
  const dead: RunProbe = { alive: () => false, now: () => Date.parse("2026-12-07T00:05:00Z") };
  const f = await fakeSocket("dead", () => okStatus({ latestVersion: "0.1.80", run: { state: "stopping", pid: 4242, updatedAt: "2026-12-07T00:04:30Z" } }));
  try {
    const v = await svc(f.path, undefined, { probe: dead }).view();
    assert.equal(v.state, "failed");
    assert.equal(v.step, "stopping");
    assert.equal(v.message, "更新が途中で止まりました（段階: stopping）");
    assert.equal(v.resultAt, "2026-12-07T00:04:30Z");
    assert.equal(v.available, true); // 失敗と新しい版が同時に分かる
    const alive = await svc(f.path).view();
    assert.equal(alive.state, "updating");
    assert.equal(alive.resultAt, null);
  } finally {
    await f.close();
  }
  assert.equal(decideState(S({ run: { state: "stopping", pid: 4242, updatedAt: "2026-12-07T00:04:00Z" }, checkedAt: "2026-12-07T00:04:40Z", latestVersion: "0.1.80" }), "0.1.77", dead), "available");
});

test("結果の時刻: updatedAt が無い失敗は、新しい調べがあっても消えない。startedAt があればそれを時刻にする", async () => {
  const r = { state: "failed", message: "x" };
  assert.equal(decideState(S({ run: r, checkedAt: "2026-12-07T01:00:00Z", latestVersion: "0.1.78" }), "0.1.77", LIVE), "failed");
  assert.equal(decideState(S({ run: { ...r, startedAt: "2026-12-07T00:00:00Z" }, checkedAt: "2026-12-07T01:00:00Z", latestVersion: "0.1.78" }), "0.1.77", LIVE), "available");
  const f = await fakeSocket("res", () => okStatus({ latestVersion: "0.1.80", run: { state: "failed", startedAt: "2026-12-07T00:01:00Z", message: "検査で落ちた" } }));
  try {
    const v = await svc(f.path).view();
    assert.equal(v.state, "failed");
    assert.equal(v.resultAt, "2026-12-07T00:01:00Z");
    assert.equal(v.available, true);
    assert.equal(v.message, "検査で落ちた");
  } finally {
    await f.close();
  }
});

test("startCenterUpdate: host が違えば断る（socket に送らない）", async () => {
  const f = await fakeSocket("h", () => `${JSON.stringify({ ok: true })}\n`);
  try {
    const cu = svc(f.path);
    await assert.rejects(
      Promise.resolve(mutationResolvers.startCenterUpdate!({}, { version: "0.1.80", host: "other", acknowledgedSessions: [] }, ctxOf(cu, "desktop"))),
      (e: Error) => e.message === "つないでいる center が替わりました。もう一度確かめてください",
    );
    assert.equal(f.reqs.length, 0);
  } finally {
    await f.close();
  }
});

test("startCenterUpdate: 始める瞬間の作業中に確かめていない session が在れば、名前を理由にして断る。socket へは今の一覧のまま", async () => {
  const f = await fakeSocket("ack", () => `${JSON.stringify({ ok: true })}\n`);
  try {
    let cur = [{ name: "a", state: "working" as const }];
    const cu = svc(f.path, () => cur);
    const ask = (ack: string[]) => mutationResolvers.startCenterUpdate!({}, { version: "0.1.80", host: "h1", acknowledgedSessions: ack }, ctxOf(cu, "desktop"));
    cur = [{ name: "a", state: "working" }, { name: "new1", state: "needs_input" }, { name: "new2", state: "remote" }];
    await assert.rejects(Promise.resolve(ask(["a"])), (e: Error) => e.message.includes("new1") && e.message.includes("new2") && !e.message.includes("a,"));
    assert.equal(f.reqs.length, 0);
    // 確かめた物が減るのはよい（作業中が終わった）。確かめた一覧に余分な名前があっても、今の一覧を送る
    cur = [{ name: "a", state: "working" }];
    assert.deepEqual(await ask(["a", "gone"]), { accepted: true });
    assert.deepEqual(f.reqs, [{ op: "start", version: "0.1.80", workingSessions: ["a"] }]);
    // 作業中が無ければ空の確認でよい
    cur = [];
    await ask([]);
    assert.deepEqual(f.reqs[1], { op: "start", version: "0.1.80", workingSessions: [] });
    // 引数の欠け・型違いは schema が断る
    const r = await execute({ schema: buildSchema(), document: parse('mutation { startCenterUpdate(version: "0.1.80") { accepted } }'), contextValue: ctxOf(cu, "desktop") });
    assert.ok(r.errors && r.errors.length > 0);
  } finally {
    await f.close();
  }
});

// ---- 版 ----

test("app の版: 埋め込みの値だけを使う（無い・空・形の違う値は分からない）", () => {
  assert.equal(appVersion({ envValue: "0.1.81" }), "0.1.81");
  assert.equal(appVersion({ envValue: "0.2.0-rc.1" }), "0.2.0-rc.1");
  for (const v of [undefined, "", "v0.1.81", "0.1", "不明"]) assert.equal(appVersion({ envValue: v }), undefined, String(v));
});

test("今が 0.1.81 なら、最新 0.1.82 で available、0.1.81 では立たない。版が分からない center では、どの版でも立たない", async () => {
  let latest = "0.1.82";
  const f = await fakeSocket("ver", () => okStatus({ appVersion: "0.1.81", latestVersion: latest }));
  try {
    const at = async (currentVersion: string, v: string) => {
      latest = v;
      const r = await svc(f.path, undefined, { currentVersion }).view();
      return [r.currentVersion, r.state, r.available];
    };
    assert.deepEqual(await at("0.1.81", "0.1.82"), ["0.1.81", "available", true]);
    assert.deepEqual(await at("0.1.81", "0.1.81"), ["0.1.81", "idle", false]);
    for (const v of ["0.1.82", "0.2.1", "9.0.0"]) assert.deepEqual(await at(UNKNOWN_VERSION, v), [UNKNOWN_VERSION, "idle", false], v);
  } finally {
    await f.close();
  }
});

test("sidecar の build は、版を上げた packages/desktop の版を、version.ts が読む名前で埋め込む", async () => {
  const build = await readFile(new URL("../../desktop/scripts/build-sidecar.ts", import.meta.url), "utf8");
  const src = await readFile(new URL("../src/version.ts", import.meta.url), "utf8");
  // bun は `process.env.<名前>` のリテラルを置き換えるので、両側の名前が揃っている事を見る
  assert.match(src, /: process\.env\.BANTOU_PAIR_APP_VERSION;/);
  assert.match(build, /"--env=BANTOU_PAIR_\*"/);
  assert.match(build, /const appVersion = \(\): string => versionOf\("desktop"\);/);
  assert.match(build, /const version = appVersion\(\);[^]*BANTOU_PAIR_APP_VERSION: version \}/);
});
