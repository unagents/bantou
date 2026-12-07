// center の更新（docs/design/center-update-button.md 3.4）: 偽の control socket（Unix socket）で、状態の決め方・不調への耐性・鍵の種類・購読を確かめる。
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { execute, parse, subscribe } from "graphql";
import { createCenterUpdate, decideState, NOT_RESIDENT_REASON, workingSessionsOf, type CenterUpdate } from "../src/center-update.js";
import type { GraphqlContext, GraphqlServices } from "../src/graphql/context.js";
import { mutationResolvers } from "../src/graphql/resolvers/mutation.js";
import { subscriptionResolvers } from "../src/graphql/resolvers/subscription.js";
import { buildSchema } from "../src/graphql/schema.js";

// socket の path は 108 byte 未満に収める（作業 dir の直下の短い名前）
let dir = "";
before(async () => {
  dir = await mkdtemp(join(process.cwd(), "../../.cu-"));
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
  return createCenterUpdate({ socketPath: path, currentVersion: "0.1.77", host: "h1", working, statusTimeoutMs: 300, startTimeoutMs: 300, checkTimeoutMs: 600, pollMs: 40, ...extra });
}
const ctxOf = (centerUpdate: CenterUpdate, kind?: string) => ({ services: { centerUpdate }, launcher: false, ...(kind ? { client: { kind, id: "x" } } : {}) }) as unknown as GraphqlContext;

test("状態の決め方: 全部", () => {
  const s = (over: Record<string, unknown>) => ({ appVersion: "0.1.77", latestVersion: null, checkedAt: null, checking: false, run: null, ...over }) as never;
  const run = (state: string, updatedAt = "2026-12-07T00:00:00Z") => ({ state, updatedAt });
  for (const st of ["downloading", "checking", "staging", "stopping", "replacing", "starting", "verifying", "rolling_back"]) assert.equal(decideState(s({ run: run(st) }), "0.1.77"), "updating", st);
  assert.equal(decideState(s({ run: run("succeeded") }), "0.1.78"), "succeeded");
  for (const st of ["failed", "rolled_back", "rollback_failed"]) assert.equal(decideState(s({ run: run(st) }), "0.1.77"), "failed", st);
  assert.equal(decideState(s({ checking: true }), "0.1.77"), "checking");
  assert.equal(decideState(s({ latestVersion: "0.1.78" }), "0.1.77"), "available");
  assert.equal(decideState(s({ latestVersion: "0.1.77" }), "0.1.77"), "idle");
  assert.equal(decideState(s({ latestVersion: "0.1.76" }), "0.1.77"), "idle");
  assert.equal(decideState(s({ latestVersion: "0.1.10" }), "0.1.9"), "available"); // 数で比べる
  assert.equal(decideState(s({ latestVersion: "garbage" }), "0.1.77"), "idle");
  assert.equal(decideState(s({}), "0.1.77"), "idle");
  // 結果の後に新しく調べた物を優先
  assert.equal(decideState(s({ run: run("failed"), checkedAt: "2026-12-07T01:00:00Z", latestVersion: "0.1.78" }), "0.1.77"), "available");
  assert.equal(decideState(s({ run: run("succeeded"), checkedAt: "2026-12-07T01:00:00Z", latestVersion: "0.1.78" }), "0.1.78"), "idle");
  // 結果より古い調べは結果を優先
  assert.equal(decideState(s({ run: run("failed"), checkedAt: "2026-12-06T01:00:00Z", latestVersion: "0.1.78" }), "0.1.77"), "failed");
  // 途中の run は新しい調べより優先
  assert.equal(decideState(s({ run: run("replacing"), checkedAt: "2026-12-07T01:00:00Z", latestVersion: "0.1.78" }), "0.1.77"), "updating");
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
  const q = parse("{ centerUpdate { currentVersion appVersion latestVersion checkedAt state step message canUpdate canUpdateReason host workingSessions { name state } } }");
  const f = await fakeSocket("q", () => okStatus({ latestVersion: "0.1.80" }));
  try {
    const cu = svc(f.path, () => [{ name: "a", state: "needs_input" }]);
    const r = await execute({ schema, document: q, contextValue: ctxOf(cu) });
    assert.equal(r.errors, undefined);
    assert.deepEqual(JSON.parse(JSON.stringify(r.data)), { centerUpdate: { currentVersion: "0.1.77", appVersion: "0.1.77", latestVersion: "0.1.80", checkedAt: null, state: "available", step: null, message: null, canUpdate: true, canUpdateReason: null, host: "h1", workingSessions: [{ name: "a", state: "needs_input" }] } });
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
    assert.deepEqual(await mutationResolvers.startCenterUpdate!({}, { version: "0.1.80" }, ctxOf(cu, "desktop")), { accepted: true });
    assert.deepEqual(f.reqs, [{ op: "start", version: "0.1.80", workingSessions: ["a", "b"] }]);
    for (const kind of ["mcp", "session", undefined]) {
      await assert.rejects(Promise.resolve(mutationResolvers.startCenterUpdate!({}, { version: "0.1.80" }, ctxOf(cu, kind))), (e: { extensions?: { code?: string } }) => e.extensions?.code === "FORBIDDEN");
    }
    assert.equal(f.reqs.length, 1);
    await assert.rejects(Promise.resolve(mutationResolvers.startCenterUpdate!({}, { version: "" }, ctxOf(cu, "desktop"))), (e: { extensions?: { code?: string } }) => e.extensions?.code === "BAD_USER_INPUT");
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
        Promise.resolve(mutationResolvers.startCenterUpdate!({}, { version: "0.1.80" }, ctxOf(svc(f.path), "desktop"))),
        (e: Error & { extensions?: Record<string, unknown> }) => e.message === `理由 ${code}` && e.extensions?.updateCode === code && e.extensions?.code === (code === "bad_request" ? "BAD_USER_INPUT" : "OPERATION_FAILED"),
        code,
      );
    } finally {
      await f.close();
    }
  }
  // 不通
  await assert.rejects(Promise.resolve(mutationResolvers.startCenterUpdate!({}, { version: "0.1.80" }, ctxOf(svc(join(dir, "none.sock")), "desktop"))), (e: Error) => e.message === NOT_RESIDENT_REASON);
  const bad = await fakeSocket("rb", () => "xx\n");
  try {
    await assert.rejects(Promise.resolve(mutationResolvers.startCenterUpdate!({}, { version: "0.1.80" }, ctxOf(svc(bad.path), "desktop"))), /壊れている/);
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
    await mutationResolvers.startCenterUpdate!({}, { version: "0.1.80" }, ctxOf(cu, "desktop"));
    assert.deepEqual(JSON.parse(JSON.stringify((await r.next()).value.data.centerUpdateChanged)), { state: "updating", step: "downloading" });
    await r.return!();
  } finally {
    await f.close();
  }
});
