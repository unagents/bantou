import { readLaunchRefusal } from "@agent-hand/bantou-protocol";
import { test } from "node:test";
import { hostWithRunner, type FakeRunner } from "../../../helpers/fake-claude";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { createInterface } from "node:readline";
import { access, chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { toNodeListener, createApp, defineEventHandler, toWebRequest } from "h3";
import type { InboundMessage } from "@unagents/messenger-client";
import { MESSENGER_PROTOCOL } from "@agent-hand/bantou-protocol";
import {
  REPLY_META,
  classifyMeta,
  createDispatcher,
  describeMessage,
  startDaemon,
  type DaemonDeps,
  type DispatchDeps,
} from "../../../../server/utils/bantou/daemon";
import { loadConfig } from "../../../../server/utils/bantou/config";
import { handleMcpRequest, startMcpListener } from "../../../../server/utils/bantou/mcp";
import { buildServerName } from "../../../../server/utils/bantou/name";
import { workerDir } from "../../../../server/utils/bantou/paths";
import { CENTERS_FILE } from "../../../../server/utils/bantou/centers";
import type { ClaudeRunOptions, ClaudeRunResult } from "../../../../server/utils/bantou/claude";
import type { Job } from "../../../../server/utils/bantou/queue";
import { APPROVE_PROMPT, REJECT_PROMPT } from "../../../../server/utils/bantou/prompts";
import { dropStateStore, stateStore, type WorkerState } from "../../../../server/utils/bantou/state";
import type { WorkerRunInput } from "../../../../server/utils/bantou/worker";

const protocolDir = fileURLToPath(new URL("../../../../../protocol/messenger", import.meta.url));
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

// -- 純粋関数 ---------------------------------------------------------------------

test("meta の分類: 無し=旧形式、bantou=処理、他 protocol=無視", () => {
  assert.equal(classifyMeta(undefined), "legacy");
  assert.equal(classifyMeta(null), "legacy");
  assert.equal(classifyMeta({ protocol: "bantou", version: "2.0.0" }), "bantou");
  assert.equal(classifyMeta({ protocol: "other", version: "1.0.0" }), "other");
});

test("返信 meta は protocol.json の name / version と一致する", async () => {
  const m = JSON.parse(await readFile(join(protocolDir, "protocol.json"), "utf8")) as { name: string; version: string };
  assert.deepEqual(REPLY_META, { protocol: m.name, version: m.version });
  assert.equal(REPLY_META.version, MESSENGER_PROTOCOL.version);
});

test("describeMessage: prompt・content は先頭 80 文字だけ", () => {
  const long = "x".repeat(200);
  const line = describeMessage({ protocol: "bantou", callType: "invoke", order: "launch", "parent-id": "cap", model: "sonnet", prompt: long, ws: "ws://h" });
  assert.ok(line.includes("parent-id=cap") && line.includes("model=sonnet") && line.includes("ws=ws://h"));
  assert.ok(line.includes(`prompt=${"x".repeat(80)}`) && !line.includes("x".repeat(81)));
  const a = describeMessage({ protocol: "bantou", callType: "reply", order: "answer", "session-id": "s", content: long });
  assert.ok(a.includes("session-id=s") && !a.includes("x".repeat(81)));
});

test("describeMessage: ws の token（?token=...）は log に出ない", () => {
  const line = describeMessage({ protocol: "bantou", callType: "invoke", order: "launch", "parent-id": "cap", model: "sonnet", prompt: "p", ws: "ws://user:pw@center.example:8080/ws?token=SECRET123#frag" });
  assert.ok(!line.includes("SECRET123") && !line.includes("pw@") && !line.includes("frag"), line);
  assert.ok(line.includes("ws=ws://***@center.example:8080/ws?***"), line);
});

test("describeMessage: launch の schema の認証の値と query は log に出ない", () => {
  const schema = { type: "http" as const, url: "http://c:1/mcp/schemas?k=QSECRET", headers: { Authorization: "Bearer HSECRET" } };
  const line = describeMessage({ protocol: "bantou", callType: "invoke", order: "launch", "parent-id": "cap", model: "sonnet", prompt: "p", ws: "ws://h", schema });
  assert.ok(!line.includes("HSECRET") && !line.includes("QSECRET") && !line.includes("Bearer"), line);
  assert.ok(line.includes("schema=http://c:1/mcp/schemas?***"), line);
});

// -- dispatcher -------------------------------------------------------------------

interface DRig {
  jobs: Array<{ input: WorkerRunInput; kind: "launch" | "reply"; settle: () => void }>;
  stops: string[];
  replies: Array<{ to: string; text: string }>;
  d: DispatchDeps;
  ws: string;
  cleanup(): Promise<void>;
}

async function drig(serverVersion = "0.7.0"): Promise<DRig> {
  const ws = await mkdtemp(join(tmpdir(), "bantou-dispatch-test-"));
  const jobs: DRig["jobs"] = [];
  const stops: string[] = [];
  const replies: DRig["replies"] = [];
  const d: DispatchDeps = {
    workspace: ws,
    serverVersion,
    queue: {
      submit: () => {},
      stop: (p) => (stops.push(p), { running: 0, queued: 0 }),
    },
    makeJob: (input, kind, onSettled) => {
      jobs.push({ input, kind, settle: onSettled });
      const job: Job = { kind, parentId: input.parentId, workerId: input.workerId, start: async () => {}, abort() {} };
      return job;
    },
    replyToSender: async (to, text) => {
      replies.push({ to, text });
    },
    log: () => {},
  };
  // queue.submit が makeJob の結果を受けた形にして、submit の回数も見えるようにする
  const submitted: Job[] = [];
  d.queue = { submit: (j) => void submitted.push(j), stop: d.queue.stop };
  return {
    jobs,
    stops,
    replies,
    d,
    ws,
    cleanup: async () => {
      dropStateStore(ws);
      await rm(ws, { recursive: true, force: true });
    },
  };
}

const msg = (body: unknown, over: Partial<Pick<InboundMessage, "meta" | "from_id" | "from_name" | "mode">> = {}) => ({
  text: typeof body === "string" ? body : JSON.stringify(body),
  meta: { protocol: "bantou", version: "2.0.0" },
  from_id: "id-center",
  from_name: "center-name",
  mode: "message" as InboundMessage["mode"],
  ...over,
});

const launchBody = { protocol: "bantou", callType: "invoke", order: "launch", "parent-id": "cap-1", model: "opus[1m]", prompt: "やる", ws: "ws://c/ws" };

test("dispatcher: launch は新しい worker（session-id を自前で作る）の job を作る。返事は無い", async () => {
  const r = await drig();
  try {
    await createDispatcher(r.d).handle(msg(launchBody));
    assert.equal(r.jobs.length, 1);
    const j = r.jobs[0]!;
    assert.equal(j.kind, "launch");
    assert.equal(j.input.mode, "new");
    assert.equal(j.input.parentId, "cap-1");
    assert.equal(j.input.model, "opus[1m]");
    assert.equal(j.input.prompt, "やる");
    assert.equal(j.input.ws, "ws://c/ws");
    assert.match(j.input.workerId, /^w-[0-9a-f]{10}$/);
    // worker の dir は <workspace>/<cap の名前（parent-id）>/<worker の id>/
    assert.equal(j.input.dir, join(r.ws, "cap-1", j.input.workerId));
    assert.match(j.input.sessionId, /^[0-9a-f-]{36}$/);
    assert.deepEqual(r.replies, []);
    // launch ごとに別の worker
    await createDispatcher(r.d).handle(msg(launchBody));
    assert.notEqual(r.jobs[1]!.input.workerId, j.input.workerId);
  } finally {
    await r.cleanup();
  }
});

test("dispatcher: launch の schema は job の input に渡る（無ければ input に schema が無い）。形が不正な schema の launch は無視", async () => {
  const r = await drig();
  try {
    const schema = { type: "http", url: "http://c:1/mcp/schemas", headers: { Authorization: "Bearer x" } };
    await createDispatcher(r.d).handle(msg({ ...launchBody, schema }));
    assert.deepEqual(r.jobs[0]!.input.schema, schema);
    await createDispatcher(r.d).handle(msg(launchBody));
    assert.equal("schema" in r.jobs[1]!.input, false);
    await createDispatcher(r.d).handle(msg({ ...launchBody, schema: { type: "http", url: "" } }));
    assert.equal(r.jobs.length, 2);
    // protocol 2.2.0: headers（Authorization）の無い schema（新しい center）も受け、そのまま input に渡す。旧い center の Authorization つきは上で受けている
    const noAuth = { type: "http", url: "http://c:1/mcp/schemas" };
    await createDispatcher(r.d).handle(msg({ ...launchBody, schema: noAuth }, { meta: { protocol: "bantou", version: "2.2.0" } }));
    assert.equal(r.jobs.length, 3);
    assert.deepEqual(r.jobs[2]!.input.schema, noAuth);
  } finally {
    await r.cleanup();
  }
});

test("dispatcher: launch の model は省略できる（job の input に model が無い = --model を付けない）", async () => {
  const r = await drig();
  try {
    const { model: _omit, ...noModel } = launchBody;
    await createDispatcher(r.d).handle(msg(noModel));
    assert.equal(r.jobs.length, 1);
    assert.equal("model" in r.jobs[0]!.input, false);
    assert.equal(r.jobs[0]!.input.model, undefined);
  } finally {
    await r.cleanup();
  }
});

test("dispatcher（protocol 2.3.0）: launch の workerArgs は job の input にそのまま渡る。無ければ input に無い。形が違う workerArgs の launch は無視", async () => {
  const r = await drig();
  try {
    const workerArgs = ["--settings", "{\"a\":1}", ""];
    await createDispatcher(r.d).handle(msg({ ...launchBody, workerArgs }, { meta: { protocol: "bantou", version: "2.3.0" } }));
    assert.deepEqual(r.jobs[0]!.input.workerArgs, workerArgs);
    await createDispatcher(r.d).handle(msg(launchBody));
    assert.equal("workerArgs" in r.jobs[1]!.input, false);
    for (const bad of ["--verbose", [1], { a: 1 }, null]) await createDispatcher(r.d).handle(msg({ ...launchBody, workerArgs: bad }));
    assert.equal(r.jobs.length, 2);
  } finally {
    await r.cleanup();
  }
});

const CENTER = { hosts: ["192.168.1.200", "100.64.0.9"], port: 7910, token: "DERIVEDSECRET" };

test("dispatcher 2.1.0: launch の center は、送り主（center の名前）の覚えを置き換え、job の input に center の名前と center が渡る。center の無い launch は覚えを消し、ws 1 個のまま。center-info は覚えを置き換えるだけ（job も返事も無い）", async () => {
  const r = await drig();
  try {
    const ops: string[] = [];
    r.d.centers = { set: (n, c) => void ops.push(`set:${n}:${c.hosts.join(",")}`), forget: (n) => void ops.push(`forget:${n}`) };
    const d = createDispatcher(r.d);
    await d.handle(msg({ ...launchBody, center: CENTER }, { meta: { protocol: "bantou", version: "2.1.0" } }));
    assert.equal(r.jobs.length, 1);
    assert.equal(r.jobs[0]!.input.centerName, "center-name");
    assert.deepEqual(r.jobs[0]!.input.center, CENTER);
    assert.equal(r.jobs[0]!.input.ws, "ws://c/ws", "ws も input に残す");
    // 旧い center（2.0.0）の launch: center が無い
    await d.handle(msg(launchBody));
    assert.equal(r.jobs.length, 2);
    assert.equal(r.jobs[1]!.input.centerName, "center-name");
    assert.equal("center" in r.jobs[1]!.input, false);
    // center-info（知らせ）
    await d.handle(msg({ protocol: "bantou", callType: "status", order: "center-info", center: { ...CENTER, hosts: ["10.0.0.5"] } }, { from_name: "center-2" }));
    assert.equal(r.jobs.length, 2);
    assert.deepEqual(r.replies, []);
    assert.deepEqual(ops, ["set:center-name:192.168.1.200,100.64.0.9", "forget:center-name", "set:center-2:10.0.0.5"]);
    // center の形が崩れた center-info は無視。server → center の向きの聞き直し（center 無し）が server に届いても、何もしない
    await d.handle(msg({ protocol: "bantou", callType: "status", order: "center-info", center: { hosts: ["a"] } }));
    await d.handle(msg({ protocol: "bantou", callType: "status", order: "center-info" }));
    assert.equal(r.jobs.length, 2);
    assert.equal(ops.length, 3);
    assert.deepEqual(r.replies, []);
  } finally {
    await r.cleanup();
  }
});

test("dispatcher 2.1.0: center の形が崩れた launch は捨てない。log を 1 行出し、center 無しの launch として ws で動かす（覚えも center の無い launch と同じく消す）", async () => {
  const r = await drig();
  try {
    const ops: string[] = [];
    const logs: string[] = [];
    r.d.centers = { set: (n) => void ops.push(`set:${n}`), forget: (n) => void ops.push(`forget:${n}`) };
    r.d.log = (m) => void logs.push(m);
    const d = createDispatcher(r.d);
    for (const bad of [{ ...CENTER, hosts: [] }, { hosts: ["a"] }, "x", null, { ...CENTER, port: "7910" }]) {
      await d.handle(msg({ ...launchBody, center: bad }, { meta: { protocol: "bantou", version: "2.1.0" } }));
    }
    assert.equal(r.jobs.length, 5, "worker は起きる");
    for (const j of r.jobs) {
      assert.equal(j.input.ws, "ws://c/ws");
      assert.equal("center" in j.input, false);
      assert.equal(j.input.centerName, "center-name");
    }
    assert.deepEqual(ops, Array(5).fill("forget:center-name"));
    ops.length = 0;
    assert.equal(logs.filter((l) => l.includes("launch の center の形が不正")).length, 5);
    assert.ok(logs.every((l) => !l.includes("DERIVEDSECRET")), "token は log に出さない");
    // 将来 center に項目が足された形（知らない key）は、今の項目が正しければそのまま使う
    await d.handle(msg({ ...launchBody, center: { ...CENTER, future: { a: 1 } } }));
    assert.deepEqual(ops, ["set:center-name"]);
    assert.deepEqual(r.jobs[5]!.input.center, { ...CENTER, future: { a: 1 } });
  } finally {
    await r.cleanup();
  }
});

test("dispatcher 2.1.0: 名前が空の送り主の center・center-info は覚えない（launch は、その launch の center・ws で動かす）", async () => {
  const r = await drig();
  try {
    const ops: string[] = [];
    r.d.centers = { set: (n) => void ops.push(`set:${n}`), forget: (n) => void ops.push(`forget:${n}`) };
    const d = createDispatcher(r.d);
    await d.handle(msg({ ...launchBody, center: CENTER }, { from_name: "" }));
    await d.handle(msg(launchBody, { from_name: "" }));
    await d.handle(msg({ protocol: "bantou", callType: "status", order: "center-info", center: CENTER }, { from_name: "" }));
    assert.deepEqual(ops, []);
    assert.equal(r.jobs.length, 2);
    assert.equal(r.jobs[0]!.input.centerName, undefined);
    assert.deepEqual(r.jobs[0]!.input.center, CENTER);
    assert.equal(r.jobs[1]!.input.centerName, undefined);
    // server-info の答えは今までどおり id へ返す
    await d.handle(msg({ protocol: "bantou", callType: "status", order: "server-info" }, { from_name: "" }));
    assert.deepEqual(r.replies.map((x) => x.to), ["id-center"]);
  } finally {
    await r.cleanup();
  }
});

test("dispatcher 2.1.0: reply の起こし直しは state の center の名前を使い、旧い state では送り主を center の名前にする", async () => {
  const r = await drig();
  try {
    await stateStore(r.ws).put({ worker_id: "w-0000000001", session_id: "s-old", parent_id: "cap-1", ws: "ws://c/ws", last_started_at: null, last_finished_at: null });
    await stateStore(r.ws).put({ worker_id: "w-0000000002", session_id: "s-new", parent_id: "cap-1", ws: "ws://c/ws", center_name: "center-at-launch", center: CENTER, last_started_at: null, last_finished_at: null });
    const d = createDispatcher(r.d);
    await d.handle(msg({ protocol: "bantou", callType: "reply", order: "approve", "session-id": "s-old" }));
    await d.handle(msg({ protocol: "bantou", callType: "reply", order: "approve", "session-id": "s-new" }));
    assert.equal(r.jobs[0]!.input.centerName, "center-name");
    assert.equal(r.jobs[0]!.input.center, undefined);
    assert.equal(r.jobs[1]!.input.centerName, "center-at-launch");
    assert.deepEqual(r.jobs[1]!.input.center, CENTER);
  } finally {
    await r.cleanup();
  }
});

test("describeMessage 2.1.0: center は host と port だけを log に出す（token は出さない）", () => {
  const l = describeMessage({ ...launchBody, callType: "invoke", order: "launch", protocol: "bantou", center: CENTER } as never);
  assert.ok(l.includes("center=hosts=[192.168.1.200, 100.64.0.9] port=7910"), l);
  const i = describeMessage({ protocol: "bantou", callType: "status", order: "center-info", center: CENTER });
  assert.equal(i, "center=hosts=[192.168.1.200, 100.64.0.9] port=7910");
  assert.ok(!l.includes("DERIVEDSECRET") && !i.includes("DERIVEDSECRET"));
  const broken = describeMessage({ ...launchBody, callType: "invoke", order: "launch", protocol: "bantou", center: { hosts: [], token: "DERIVEDSECRET" } } as never);
  assert.ok(broken.includes("center=(形が不正)") && !broken.includes("DERIVEDSECRET"), broken);
});

test("dispatcher: stop は parent-id で queue.stop。返事は無い", async () => {
  const r = await drig();
  try {
    await createDispatcher(r.d).handle(msg({ protocol: "bantou", callType: "invoke", order: "stop", "parent-id": "cap-1" }));
    assert.deepEqual(r.stops, ["cap-1"]);
    assert.deepEqual(r.replies, []);
  } finally {
    await r.cleanup();
  }
});

test("dispatcher: exec・guard に通らない物・他 protocol・ping・非 JSON は無視（何もしない）", async () => {
  const r = await drig();
  try {
    const dsp = createDispatcher(r.d);
    await dsp.handle(msg({ protocol: "bantou", callType: "exec", order: "run" }));
    await dsp.handle(msg({ protocol: "bantou", callType: "exec", order: "launch", "parent-id": "c", model: "m", prompt: "p", ws: "w" }));
    await dsp.handle(msg({ ...launchBody, model: "-bad" }));
    await dsp.handle(msg({ ...launchBody, prompt: "" }));
    await dsp.handle(msg({ ...launchBody, "parent-id": "" }));
    await dsp.handle(msg({ bantou: 1, type: "kick_cap", cap_id: "c", prompt: "p" }));
    await dsp.handle(msg({ bantou: 1, type: "status" }));
    await dsp.handle(msg("hello"));
    await dsp.handle(msg(launchBody, { meta: { protocol: "other", version: "1.0.0" } }));
    await dsp.handle(msg(launchBody, { mode: "ping" }));
    assert.deepEqual(r.jobs, []);
    assert.deepEqual(r.stops, []);
    assert.deepEqual(r.replies, []);
  } finally {
    await r.cleanup();
  }
});

async function seedWorker(ws: string, id: string, session: string): Promise<void> {
  await stateStore(ws).put({
    worker_id: id,
    session_id: session,
    parent_id: "cap-1",
    ws: "ws://c/ws",
    model: "sonnet",
    last_started_at: null,
    last_finished_at: null,
  });
}

test("dispatcher: reply（answer / approve / reject）は session-id の worker を --resume で起こし直す job。prompt は answer=content、approve / reject=固定", async () => {
  const r = await drig();
  try {
    await seedWorker(r.ws, "w-a", "sess-a");
    await seedWorker(r.ws, "w-b", "sess-b");
    await seedWorker(r.ws, "w-c", "sess-c");
    const dsp = createDispatcher(r.d);
    const reply = (order: string, sid: string, content?: string) =>
      msg({ protocol: "bantou", callType: "reply", order, "session-id": sid, ...(content !== undefined ? { content } : {}) });
    await dsp.handle(reply("answer", "sess-a", "A案で行く"));
    await dsp.handle(reply("approve", "sess-b"));
    await dsp.handle(reply("reject", "sess-c"));
    assert.deepEqual(
      r.jobs.map((j) => [j.kind, j.input.mode, j.input.workerId, j.input.sessionId, j.input.prompt, j.input.parentId, j.input.ws, j.input.model]),
      [
        ["reply", "resume", "w-a", "sess-a", "A案で行く", "cap-1", "ws://c/ws", "sonnet"],
        ["reply", "resume", "w-b", "sess-b", APPROVE_PROMPT, "cap-1", "ws://c/ws", "sonnet"],
        ["reply", "resume", "w-c", "sess-c", REJECT_PROMPT, "cap-1", "ws://c/ws", "sonnet"],
      ],
    );
    assert.equal(r.jobs[0]!.input.dir, join(r.ws, "cap-1", "w-a"));
    assert.equal(r.jobs[0]!.input.dir, workerDir(r.ws, "cap-1", "w-a"));
  } finally {
    await r.cleanup();
  }
});

test("dispatcher: reply の session-id が無ければログして無視。ある session の reply は queue に入る", async () => {
  const r = await drig();
  try {
    await seedWorker(r.ws, "w-a", "sess-a");
    const dsp = createDispatcher(r.d);
    const ans = (sid: string) => msg({ protocol: "bantou", callType: "reply", order: "answer", "session-id": sid, content: "x" });
    await dsp.handle(ans("nope"));
    assert.equal(r.jobs.length, 0);
    await dsp.handle(ans("sess-a"));
    assert.equal(r.jobs.length, 1);
  } finally {
    await r.cleanup();
  }
});

test("dispatcher: 旧い <workspace>/workers/<id>/state.json の worker への reply は「session-id の worker が無い」扱いで無視（新しい配置へ移さない）", async () => {
  const r = await drig();
  try {
    const logs: string[] = [];
    r.d.log = (m) => void logs.push(m);
    const legacy: WorkerState = { worker_id: "w-legacy", session_id: "sess-legacy", parent_id: "cap-1", ws: "ws://c/ws", last_started_at: null, last_finished_at: null };
    await mkdir(join(r.ws, "workers", "w-legacy"), { recursive: true });
    await writeFile(join(r.ws, "workers", "w-legacy", "state.json"), JSON.stringify(legacy));
    await createDispatcher(r.d).handle(msg({ protocol: "bantou", callType: "reply", order: "answer", "session-id": "sess-legacy", content: "x" }));
    assert.equal(r.jobs.length, 0);
    assert.ok(logs.some((l) => l.includes("無視(session-id の worker が無い)")));
    // 旧い workers/ は消さない・移さない
    assert.deepEqual(await readdir(join(r.ws, "workers", "w-legacy")), ["state.json"]);
  } finally {
    await r.cleanup();
  }
});

test("dispatcher: launch の parent-id が英数字・_・- だけでなければ launch として扱わない（job を作らず、center の覚えも変えない）", async () => {
  const r = await drig();
  try {
    const logs: string[] = [];
    const ops: string[] = [];
    r.d.log = (m) => void logs.push(m);
    r.d.centers = { set: (n) => void ops.push(`set:${n}`), forget: (n) => void ops.push(`forget:${n}`) };
    const d = createDispatcher(r.d);
    const bad = ["a/b", "..", "../x", "cap.1", "a b", "~cap", "キャップ", "/abs"];
    for (const p of bad) await d.handle(msg({ ...launchBody, "parent-id": p, center: CENTER }));
    assert.deepEqual(r.jobs, []);
    assert.deepEqual(ops, []);
    assert.deepEqual(r.replies, []);
    assert.equal(logs.filter((l) => l.includes("無視(parent-id が cap の名前の形でない)")).length, bad.length);
    // 形に合う物は通る
    for (const p of ["cap_1", "Master-Cap-2"]) await d.handle(msg({ ...launchBody, "parent-id": p }));
    const jobs = r.jobs as DRig["jobs"];
    assert.deepEqual(jobs.map((j) => j.input.dir), [join(r.ws, "cap_1", jobs[0]!.input.workerId), join(r.ws, "Master-Cap-2", jobs[1]!.input.workerId)]);
  } finally {
    await r.cleanup();
  }
});

test("dispatcher: max-parallel は値を確かめて set を呼び、結果を返す。範囲外・文字列は set を呼ばずに ok: false。server-info に maxParallel を入れる", async () => {
  const r = await drig("0.7.3");
  try {
    let state = { setting: null as number | null, default: 6, effective: 6 };
    const sets: (number | null)[] = [];
    r.d.maxParallel = {
      state: () => state,
      set: async (v) => {
        sets.push(v);
        state = { setting: v, default: 6, effective: v ?? 6 };
        return state;
      },
    };
    const dp = createDispatcher(r.d);
    const base = { protocol: "bantou", callType: "invoke", order: "max-parallel", requestId: "req-1" };
    await dp.handle(msg({ ...base, maxParallel: 12 }));
    assert.deepEqual(JSON.parse(r.replies[0]!.text), { ...base, ok: true, maxParallel: { setting: 12, default: 6, effective: 12 } });
    // requestId の無い・空の指示は max-parallel ではない（答えず、set も呼ばない）
    await dp.handle(msg({ protocol: "bantou", callType: "invoke", order: "max-parallel", maxParallel: 3 }));
    await dp.handle(msg({ ...base, requestId: "", maxParallel: 3 }));
    assert.equal(r.replies.length, 1);
    for (const [i, bad] of [0, 33, 2.5, "4", true].entries()) await dp.handle(msg({ ...base, requestId: `bad-${i}`, maxParallel: bad }));
    assert.deepEqual(sets, [12], "範囲外は set を呼ばない");
    for (const [i, rep] of r.replies.slice(1).entries()) {
      const b = JSON.parse(rep.text) as Record<string, unknown>;
      assert.equal(b.requestId, `bad-${i}`, "答えは指示と同じ requestId");
      assert.equal(b.ok, false);
      assert.equal(typeof b.error, "string");
      assert.deepEqual(b.maxParallel, { setting: 12, default: 6, effective: 12 });
    }
    await dp.handle(msg({ ...base, maxParallel: null }));
    assert.deepEqual(sets, [12, null]);
    await dp.handle(msg({ protocol: "bantou", callType: "status", order: "server-info" }));
    assert.deepEqual(JSON.parse(r.replies.at(-1)!.text), { protocol: "bantou", callType: "status", order: "server-info", version: "0.7.3", maxParallel: { setting: null, default: 6, effective: 6 } });
    // set が失敗したら ok: false で、状態は変わらない
    r.d.maxParallel.set = async () => {
      throw new Error("EACCES");
    };
    await createDispatcher(r.d).handle(msg({ ...base, requestId: "req-fail", maxParallel: 3 }));
    const last = JSON.parse(r.replies.at(-1)!.text) as Record<string, unknown>;
    assert.equal(last.requestId, "req-fail");
    assert.equal(last.ok, false);
    assert.match(String(last.error), /EACCES/);
  } finally {
    await r.cleanup();
  }
});

test("dispatcher: server-info は版だけを、送ってきた名前（from_name）に返す。版が x.y.z でなければ答えない", async () => {
  const r = await drig("0.7.3");
  try {
    await createDispatcher(r.d).handle(msg({ protocol: "bantou", callType: "status", order: "server-info" }));
    assert.equal(r.replies.length, 1);
    assert.equal(r.replies[0]!.to, "center-name");
    assert.deepEqual(JSON.parse(r.replies[0]!.text), { protocol: "bantou", callType: "status", order: "server-info", version: "0.7.3" });
    // 名前が無い送り手には id
    await createDispatcher(r.d).handle(msg({ protocol: "bantou", callType: "status", order: "server-info" }, { from_name: "" }));
    assert.equal(r.replies[1]!.to, "id-center");
    // server-info の答え（version 付き）は center → server の指示ではない
    await createDispatcher(r.d).handle(msg({ protocol: "bantou", callType: "status", order: "server-info", version: "1.2.3" }));
    assert.equal(r.replies.length, 2);
  } finally {
    await r.cleanup();
  }
  const u = await drig("unknown");
  try {
    await createDispatcher(u.d).handle(msg({ protocol: "bantou", callType: "status", order: "server-info" }));
    assert.deepEqual(u.replies, []);
  } finally {
    await u.cleanup();
  }
});

// -- 実 broker・実 client での通し -----------------------------------------------------

async function freePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => resolve(p));
    });
  });
}

interface Got {
  from_name: string;
  text: string;
  meta: { protocol: string; version: string } | null;
  /** broker が付けた delivery（pull / push / ping）。 */
  mode: string | null;
}

interface Peer {
  got: Got[];
  send(to: string, text: string, meta?: { protocol: string; version: string }): void;
  stop(): Promise<void>;
}

/** 別 process の peer（test/fixtures/peer.mjs）。broker は 1 process につき 1 peer しか持てない。 */
async function startPeer(brokerUrl: string, name: string): Promise<Peer> {
  const script = fileURLToPath(new URL("../../../fixtures/peer.mjs", import.meta.url));
  const child = spawn(process.execPath, [script, brokerUrl, name], { stdio: ["pipe", "pipe", "inherit"], cwd: fileURLToPath(new URL("../../../..", import.meta.url)) });
  const got: Got[] = [];
  let ready!: () => void;
  const readyP = new Promise<void>((r) => (ready = r));
  createInterface({ input: child.stdout }).on("line", (line) => {
    const v = JSON.parse(line) as Got & { ready?: boolean };
    if (v.ready) ready();
    else got.push(v);
  });
  await Promise.race([readyP, new Promise<never>((_, rej) => setTimeout(() => rej(new Error(`peer が起動しない: ${name}`)), 20_000))]);
  return {
    got,
    send: (to, text, meta) => void child.stdin.write(JSON.stringify({ to, text, meta: meta ?? null }) + "\n"),
    stop: () =>
      new Promise<void>((r) => {
        child.once("exit", () => r());
        child.stdin.end();
        setTimeout(() => child.kill("SIGKILL"), 3000).unref();
      }),
  };
}

const FAKE_CLAUDE = `#!/usr/bin/env node
const fs = require("node:fs");
const argv = process.argv.slice(2);
const cut = argv.indexOf("--");
// worker の起動は「--」の後に prompt が付く。付かない起動（#160 のモデル一覧の取得）は worker ではないので、記録せずに終わる（取得は失敗し、固定の一覧になる）
if (cut < 0) process.exit(0);
const prompt = argv.slice(cut + 1).join(" ");
const flag = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
const sessionId = flag("--session-id") ?? flag("--resume");
fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ argv: argv.slice(0, cut), prompt, sessionId, cwd: process.cwd(), pid: process.pid, tmpdir: process.env.TMPDIR }) + "\\n");
process.stdout.write(JSON.stringify({ type: "system" }) + "\\n");
const result = (so) => process.stdout.write(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "", session_id: sessionId, structured_output: so }) + "\\n");
if (prompt.includes("SLEEP")) { setTimeout(() => {}, 60000); }
else if (prompt.includes("ASK")) result({ lastType: "message", status: "ask", content: "どちら？" });
else if (prompt.includes("BROKEN")) result({ lastType: "report", status: "ask", content: "x" });
else result({ lastType: "report", status: "success", content: "done: " + prompt });
`;

test("daemon 通し: launch → ask（message）→ answer → success（report）、server-info、stop、名前", { timeout: 120_000 }, async () => {
  const dir = await mkdtemp(join(realpathSync(tmpdir()), "bantou-daemon-e2e-"));
  const brokerPort = await freePort();
  const saved = { ...process.env };
  process.env.AGENT_MESSENGER_HOST = "127.0.0.1";
  process.env.AGENT_MESSENGER_PORT = String(brokerPort);
  process.env.AGENT_MESSENGER_DISCOVERY = "off";
  const peers: Peer[] = [];
  let daemon: Awaited<ReturnType<typeof startDaemon>> | undefined;
  try {
    const ws = join(dir, "ws");
    await mkdir(ws, { recursive: true });
    const fake = join(dir, "fake-claude");
    await writeFile(fake, FAKE_CLAUDE);
    await chmod(fake, 0o755);
    const fakeLog = join(dir, "fake.log");
    await writeFile(fakeLog, "");
    const configPath = join(dir, "config.json");
    await writeFile(
      configPath,
      JSON.stringify({
        workspace: ws,
        broker: { port: brokerPort, bind: "127.0.0.1", discovery: "off" },
        mcp: { port: 0, bind: "127.0.0.1" },
        session: { claude: fake, maxParallel: 2, env: { FAKE_LOG: fakeLog } },
      }),
    );
    const app = createApp().use("/mcp", defineEventHandler((e) => handleMcpRequest(toWebRequest(e))));
    daemon = await startDaemon(configPath, {
      protocolDir,
      serverVersion: "0.7.1",
      namePrefix: "e2e",
      machineId: () => "machine-e2e",
      cpus: () => 4,
      loadavg1: () => 0,
      startMcp: (o) => startMcpListener(toNodeListener(app), o),
    });
    const name = buildServerName("machine-e2e", "e2e");
    assert.equal(daemon.name, name);
    assert.match(name, /^e2e-bantou-server-[0-9a-f]{10}$/);
    // supervisor への合図
    assert.ok((await stat(join(ws, "server.ready"))).isFile());

    const url = `http://127.0.0.1:${brokerPort}`;
    const center = await startPeer(url, "bantou-center-e2e");
    peers.push(center);
    const cap = await startPeer(url, "cap-e2e");
    peers.push(cap);
    const capGot = cap.got;
    const centerGot = center.got;
    const waitFor = async <T>(f: () => T | undefined, what: string, ms = 20_000): Promise<T> => {
      const end = Date.now() + ms;
      for (;;) {
        const v = f();
        if (v !== undefined) return v;
        if (Date.now() > end) throw new Error(`待ちが切れた: ${what}`);
        await sleep(50);
      }
    };
    const send = (body: unknown) => center.send(name, JSON.stringify(body), { protocol: "bantou", version: MESSENGER_PROTOCOL.version });
    const base = { protocol: "bantou" };

    // 1. launch（ASK）→ cap に message（ask、session-id 付き、meta 無し）
    await send({ ...base, callType: "invoke", order: "launch", "parent-id": "cap-e2e", model: "sonnet", prompt: "ASK please", ws: "ws://127.0.0.1:9/none" });
    const ask = await waitFor(() => capGot[0], "ask");
    assert.ok(ask.meta === null || ask.meta === undefined, "cap への message に meta.protocol は付けない");
    assert.equal(ask.mode, "pull", "cap への message は pull（push は本文の長さに上限がある）");
    const askBody = JSON.parse(ask.text) as Record<string, unknown>;
    assert.deepEqual(Object.keys(askBody).sort(), ["content", "report-id", "session-id", "status", "worker-id"]);
    assert.equal(askBody.status, "ask");
    assert.equal(askBody.content, "どちら？");
    const sessionId = askBody["session-id"] as string;
    assert.match(sessionId, /^[0-9a-f-]{36}$/);
    // launch に返事は無い
    assert.equal(centerGot.length, 0);

    // 2. answer → 同じ session で --resume、cap に report（success、session-id 無し）
    await send({ ...base, callType: "reply", order: "answer", "session-id": sessionId, content: "A案で" });
    const done = await waitFor(() => capGot[1], "report");
    const doneBody = JSON.parse(done.text) as Record<string, unknown>;
    assert.deepEqual({ status: doneBody.status, content: doneBody.content }, { status: "success", content: "done: A案で" });
    assert.match(String(doneBody["report-id"]), /^r-/);
    assert.equal(done.mode, "pull", "cap への report は pull");
    const calls = (await readFile(fakeLog, "utf8")).trim().split("\n").map((l) => JSON.parse(l) as { argv: string[]; prompt: string; sessionId: string; cwd: string; tmpdir: string });
    assert.equal(calls.length, 2);
    assert.ok(calls[0]!.argv.includes("--session-id") && calls[0]!.argv.includes("--json-schema") && calls[0]!.argv.includes("--model"));
    assert.ok(calls[1]!.argv.includes("--resume") && calls[1]!.argv.includes("--json-schema"));
    assert.equal(calls[1]!.sessionId, sessionId);
    assert.equal(calls[1]!.cwd, calls[0]!.cwd, "同じ cwd で起こし直す");
    // worker の dir は <workspace>/<cap の名前>/<worker の id>/
    const workerId = calls[0]!.cwd.slice(join(ws, "cap-e2e").length + 1);
    assert.equal(calls[0]!.cwd, join(ws, "cap-e2e", workerId));
    assert.match(workerId, /^w-[0-9a-f]{10}$/);
    // TMPDIR は server が渡さない（server の env の物がそのまま通るだけ）。tmp/ も作らない
    assert.equal(calls[0]!.tmpdir, process.env.TMPDIR);
    await assert.rejects(access(join(calls[0]!.cwd, "tmp")));
    // 記録は cap の state.json（0600）、claude の出力は cap の jsonl/<worker の id>.jsonl（起こし直しでも同じ file に追記）。旧い workers/ は作らない
    assert.equal((await stat(join(ws, "cap-e2e", "state.json"))).mode & 0o777, 0o600);
    const recs = (JSON.parse(await readFile(join(ws, "cap-e2e", "state.json"), "utf8")) as { workers: WorkerState[] }).workers;
    assert.deepEqual(recs.map((w) => [w.worker_id, w.session_id, w.parent_id]), [[workerId, sessionId, "cap-e2e"]]);
    const jsonl = (await readFile(join(ws, "cap-e2e", "jsonl", `${workerId}.jsonl`), "utf8")).trim().split("\n");
    assert.equal(jsonl.filter((l) => l.includes('"type":"result"')).length, 2, "launch と起こし直しの 2 回分");
    await assert.rejects(access(join(calls[0]!.cwd, "state.json")));
    await assert.rejects(access(join(ws, "workers")));
    // 道具の許可は bash と prepare_workspace（report 道具は無い）。git clone は禁止に入る
    const from = calls[0]!.argv.indexOf("--allowedTools") + 1;
    const allowed = calls[0]!.argv.slice(from, calls[0]!.argv.findIndex((a, i) => i >= from && a.startsWith("--")));
    assert.ok(allowed.includes("mcp__bantou__bash"));
    assert.ok(allowed.includes("mcp__bantou__prepare_workspace"));
    const dfrom = calls[0]!.argv.indexOf("--disallowedTools") + 1;
    assert.ok(dfrom > 0, "--disallowedTools が付く");
    const disallowed = calls[0]!.argv.slice(dfrom, calls[0]!.argv.findIndex((a, i) => i >= dfrom && a.startsWith("--")));
    assert.ok(disallowed.includes("Bash(git clone:*)"));
    assert.ok(!allowed.some((t) => t.includes("report") || t.includes("worker_")));

    // 3. server-info → 送ってきた名前に版だけ返る（meta 付き）
    await send({ ...base, callType: "status", order: "server-info" });
    const info = await waitFor(() => center.got[0], "server-info");
    // 2.5.0: server-info に plugins が付く（それ以外は今までと同じ）
    const { workerCapabilities: infoCaps, ...infoRest } = JSON.parse(info.text) as Record<string, unknown> & { workerCapabilities?: { agents: Array<{ pluginId: string }> } };
    assert.deepEqual(infoRest, { protocol: "bantou", callType: "status", order: "server-info", version: "0.7.1", maxParallel: { setting: 2, default: 6, effective: 2 } });
    assert.deepEqual(infoCaps?.agents.map((a) => a.pluginId), ["claude"]);
    assert.equal(info.meta?.protocol, "bantou");
    assert.equal(info.from_name, name);
    assert.equal(info.mode, "pull", "center への返事は pull");

    // 3b. max-parallel → config.json の session.maxParallel を書き換え（他の key は保つ）、結果を返す。範囲外は書かずに error、null で key を外す
    const cfgBefore = JSON.parse(await readFile(configPath, "utf8")) as Record<string, unknown>;
    await send({ ...base, callType: "invoke", order: "max-parallel", requestId: "q-5", maxParallel: 5 });
    const mp1 = await waitFor(() => center.got[1], "max-parallel 5");
    assert.deepEqual(JSON.parse(mp1.text), { protocol: "bantou", callType: "invoke", order: "max-parallel", requestId: "q-5", ok: true, maxParallel: { setting: 5, default: 6, effective: 5 } });
    assert.equal(mp1.meta?.protocol, "bantou");
    const cfg1 = JSON.parse(await readFile(configPath, "utf8")) as { session: Record<string, unknown> };
    assert.deepEqual(cfg1, { ...cfgBefore, session: { ...(cfgBefore.session as object), maxParallel: 5 } });
    assert.equal((await loadConfig(configPath)).session.maxParallel, 5, "再起動の後も同じ値");
    const text1 = await readFile(configPath, "utf8");
    await send({ ...base, callType: "invoke", order: "max-parallel", requestId: "q-33", maxParallel: 33 });
    const mp2 = await waitFor(() => center.got[2], "max-parallel 33");
    const mp2Body = JSON.parse(mp2.text) as Record<string, unknown>;
    assert.equal(mp2Body.requestId, "q-33");
    assert.equal(mp2Body.ok, false);
    assert.match(String(mp2Body.error), /1〜32/);
    assert.deepEqual(mp2Body.maxParallel, { setting: 5, default: 6, effective: 5 });
    assert.equal(await readFile(configPath, "utf8"), text1, "範囲外は config.json を変えない");
    await send({ ...base, callType: "invoke", order: "max-parallel", requestId: "q-null", maxParallel: null });
    const mp3 = await waitFor(() => center.got[3], "max-parallel null");
    assert.deepEqual(JSON.parse(mp3.text), { protocol: "bantou", callType: "invoke", order: "max-parallel", requestId: "q-null", ok: true, maxParallel: { setting: null, default: 6, effective: 6 } });
    assert.ok(!("maxParallel" in (JSON.parse(await readFile(configPath, "utf8")) as { session: Record<string, unknown> }).session), "null で key を外す");
    await send({ ...base, callType: "status", order: "server-info" });
    const info2 = await waitFor(() => center.got[4], "server-info 2");
    assert.deepEqual((JSON.parse(info2.text) as Record<string, unknown>).maxParallel, { setting: null, default: 6, effective: 6 });

    // 4. exec・知らない形・別 protocol は無視（何も起きない）
    const before = capGot.length;
    await send({ ...base, callType: "exec", order: "run" });
    await send({ ...base, callType: "exec", order: "launch", "parent-id": "cap-e2e", model: "sonnet", prompt: "exec", ws: "ws://h" });
    center.send(name, JSON.stringify({ protocol: "bantou", callType: "invoke", order: "launch", "parent-id": "cap-e2e", model: "sonnet", prompt: "other", ws: "ws://h" }), { protocol: "other", version: "1.0.0" });
    await sleep(1500);
    assert.equal(capGot.length, before);
    assert.equal((await readFile(fakeLog, "utf8")).trim().split("\n").length, 2, "無視した指示では claude を起こさない");

    // 5. 最後の出力の組が不正なら server が failed を付ける
    await send({ ...base, callType: "invoke", order: "launch", "parent-id": "cap-e2e", model: "sonnet", prompt: "BROKEN", ws: "ws://127.0.0.1:9/none" });
    const broken = await waitFor(() => capGot[2], "failed");
    assert.equal((JSON.parse(broken.text) as { status: string }).status, "failed");
    assert.equal(broken.mode, "pull");

    // 6. stop: 動いている worker を止め、結果は cap へ送らない
    await send({ ...base, callType: "invoke", order: "launch", "parent-id": "cap-e2e", model: "sonnet", prompt: "SLEEP", ws: "ws://127.0.0.1:9/none" });
    const sleeper = await waitFor(() => {
      const ls = readFileSync(fakeLog, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { prompt: string; pid: number });
      return ls.find((l) => l.prompt === "SLEEP");
    }, "SLEEP worker の起動");
    await send({ ...base, callType: "invoke", order: "stop", "parent-id": "cap-e2e" });
    await waitFor(() => {
      try {
        process.kill(sleeper.pid, 0);
        return undefined;
      } catch {
        return true;
      }
    }, "SLEEP worker の停止", 15_000);
    await sleep(800);
    assert.equal(capGot.length, 3, "stop で止めた worker の結果は送らない");
  } finally {
    for (const p of peers) await p.stop();
    await daemon?.stop();
    process.env = saved;
    await rm(dir, { recursive: true, force: true });
  }
});

test("daemon: 機械の ID を読めなければ起動しない（broker も立てない）", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bantou-daemon-noid-"));
  try {
    const configPath = join(dir, "config.json");
    await writeFile(configPath, JSON.stringify({ workspace: join(dir, "ws"), broker: { port: 0, bind: "127.0.0.1", discovery: "off" }, mcp: { port: 0, bind: "127.0.0.1" } }));
    await assert.rejects(
      startDaemon(configPath, {
        machineId: () => {
          throw new Error("機械の ID を読めない（テスト）");
        },
        startMcp: async () => {
          throw new Error("呼ばれない");
        },
      }),
      /機械の ID を読めない/,
    );
    await assert.rejects(stat(join(dir, "ws", "broker.json")));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

/** agent-messenger の client の差し替え。connect が connectError を投げれば、同名の登録で error が返った時の形。 */
function fakeClientFactory(opts: { connectError?: Error }): { create: NonNullable<DaemonDeps["createClient"]>; names: string[]; closed: () => boolean } {
  const names: string[] = [];
  let closed = false;
  const create = ((o: { name?: string }) => {
    names.push(o.name ?? "");
    return {
      peer: { id: "fake-id" },
      onMessage: () => {},
      connect: async () => {
        if (opts.connectError) throw opts.connectError;
      },
      setProtocol: async () => ({ name: "bantou", version: "2.0.0", hash: "h" }),
      unsetProtocol: async () => {},
      send: async () => {},
      close: async () => {
        closed = true;
      },
    };
  }) as unknown as NonNullable<DaemonDeps["createClient"]>;
  return { create, names, closed: () => closed };
}

const FAKE_CLAUDE_VERSION = fileURLToPath(new URL("../../../fixtures/fake-claude-version.sh", import.meta.url));

async function daemonConfig(dir: string, extra: Record<string, unknown> = {}): Promise<string> {
  const configPath = join(dir, "config.json");
  await writeFile(
    configPath,
    // session.claude は偽の実行 file を明示する（probe の claude --version が、本物の claude を起こさない為）
    JSON.stringify({ workspace: join(dir, "ws"), broker: { port: 0, bind: "127.0.0.1", discovery: "off" }, mcp: { port: 0, bind: "127.0.0.1" }, ...extra, session: { claude: FAKE_CLAUDE_VERSION, ...(extra.session as object | undefined) } }),
  );
  return configPath;
}

const stubMcp: DaemonDeps["startMcp"] = async () => ({ port: 1, close: async () => {} });

test("daemon: 同じ名前の登録で error が返ったら起動しない（別の名前にしない・常駐しない）", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bantou-daemon-dup-"));
  try {
    const f = fakeClientFactory({ connectError: new Error("name already registered (テスト)") });
    await assert.rejects(
      startDaemon(await daemonConfig(dir), { machineId: () => "m", startMcp: stubMcp, createClient: f.create }),
      /name already registered/,
    );
    assert.equal(f.names.length, 1, "名前を変えて作り直さない");
    assert.ok(f.closed(), "client を閉じる");
    await assert.rejects(stat(join(dir, "ws", "server.ready")), "ready の合図は書かない");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("daemon: name-prefix は起動 option（deps.namePrefix）が設定 file より優先、どちらも無ければ prefix 無し", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bantou-daemon-prefix-"));
  const key = buildServerName("m", undefined);
  try {
    const run = async (extra: Record<string, unknown>, namePrefix: string | undefined): Promise<string> => {
      const f = fakeClientFactory({});
      const d = await startDaemon(await daemonConfig(dir, extra), { machineId: () => "m", startMcp: stubMcp, createClient: f.create, ...(namePrefix !== undefined ? { namePrefix } : {}) });
      try {
        assert.deepEqual(f.names, [d.name]);
        return d.name;
      } finally {
        await d.stop();
      }
    };
    assert.equal(await run({ namePrefix: "cfg" }, "opt"), `opt-${key}`);
    assert.equal(await run({ namePrefix: "cfg" }, undefined), `cfg-${key}`);
    assert.equal(await run({}, undefined), key);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("daemon 自己更新: 新しい版を見て新しい launch を取り出さず、動いている worker の終了を待ち、queue の待ちを file に持ち、再起動後の daemon が続ける", { timeout: 60_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "bantou-daemon-selfupdate-"));
  const origLog = console.log;
  try {
    const logs: string[] = [];
    console.log = (m?: unknown) => {
      logs.push(String(m));
    };
    const handlers: Array<(m: unknown) => void> = [];
    const clientFor = ((): NonNullable<DaemonDeps["createClient"]> =>
      (() => ({
        peer: { id: "fake-id" },
        onMessage: (h: (m: unknown) => void) => {
          handlers.push(h);
        },
        connect: async () => {},
        setProtocol: async () => ({ name: "bantou", version: "2.0.0", hash: "h" }),
        unsetProtocol: async () => {},
        send: async () => {},
        close: async () => {},
      })) as unknown as NonNullable<DaemonDeps["createClient"]>)();
    const fail = { ok: false as const, sessionMissing: false, timedOut: false, detail: "x", durationMs: 1 };
    const prompts1: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const runner1 = {
      run: async (o: { prompt: string }) => {
        prompts1.push(o.prompt);
        await gate;
        return fail;
      },
    };
    const exits: string[] = [];
    const configPath = await daemonConfig(dir, { session: { maxParallel: 1 }, update: { checkIntervalMs: 1000, maxWaitMs: 60_000 } });
    const d1 = await startDaemon(configPath, {
      machineId: () => "m",
      startMcp: stubMcp,
      createClient: clientFor,
      serverVersion: "0.7.0",
      agents: hostWithRunner(runner1),
      loadavg1: () => 0,
      fetchLatest: async () => "0.8.0",
      requestExit: (r) => exits.push(r),
    });
    const send = (h: (m: unknown) => void, prompt: string): void =>
      h({
        text: JSON.stringify({ protocol: "bantou", callType: "invoke", order: "launch", "parent-id": "cap-1", prompt, ws: "ws://h:7910/ws/worker?token=SECRET" }),
        meta: { protocol: "bantou", version: "2.0.0" },
        from_id: "c1",
        from_name: "center",
      });
    send(handlers[0]!, "A");
    for (let i = 0; i < 200 && prompts1.length === 0; i++) await sleep(50);
    assert.deepEqual(prompts1, ["A"]);
    // 更新の確認は 1 間隔（1 秒）の後。待ちに入った後に来た launch は取り出されない
    while (!logs.some((l) => l.includes("待っている（worker 1）"))) await sleep(50);
    send(handlers[0]!, "B");
    await sleep(150);
    assert.deepEqual(prompts1, ["A"]);
    assert.deepEqual(exits, []);
    release();
    while (exits.length === 0) await sleep(50);
    // 入れ替えのための終了中に届いた launch も捨てず、file に持つ
    const stopping = d1.stop();
    send(handlers[0]!, "C");
    await stopping;
    console.log = origLog;

    assert.deepEqual(prompts1, ["A"]);
    assert.deepEqual(JSON.parse(await readFile(join(dir, "ws", "update.json"), "utf8")), { state: "restart", to: "0.8.0", spec: "bantou@0.8.0" });
    assert.ok(logs.some((l) => l.includes("版 0.8.0 を見つけた")));
    assert.ok(logs.some((l) => l.includes("入れ替える")));
    assert.equal(logs.some((l) => l.includes("SECRET")), false, "ws の token は log に出ない");

    // 再起動後の daemon が、file の待ちを続ける（file は消える）
    const prompts2: string[] = [];
    const runner2 = {
      run: async (o: { prompt: string }) => {
        prompts2.push(o.prompt);
        return fail;
      },
    };
    const d2 = await startDaemon(configPath, { machineId: () => "m", startMcp: stubMcp, createClient: clientFor, serverVersion: "0.8.0", agents: hostWithRunner(runner2), loadavg1: () => 0 });
    while (prompts2.length < 2) await sleep(50);
    assert.deepEqual(prompts2, ["B", "C"]);
    await assert.rejects(stat(join(dir, "ws", "pending-jobs.json")));
    await d2.stop();
  } finally {
    console.log = origLog;
    await rm(dir, { recursive: true, force: true });
  }
});

test("daemon 自己更新: 待ちの途中で更新以外の停止が来たら、worker が終わっても入れ替えに進まない（update.json を書かず、終了も頼まない）", { timeout: 60_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "bantou-daemon-selfupdate-stop-"));
  const origLog = console.log;
  try {
    const logs: string[] = [];
    console.log = (m?: unknown) => {
      logs.push(String(m));
    };
    const handlers: Array<(m: unknown) => void> = [];
    const create = (() => ({
      peer: { id: "fake-id" },
      onMessage: (h: (m: unknown) => void) => {
        handlers.push(h);
      },
      connect: async () => {},
      setProtocol: async () => ({ name: "bantou", version: "2.0.0", hash: "h" }),
      unsetProtocol: async () => {},
      send: async () => {},
      close: async () => {},
    })) as unknown as NonNullable<DaemonDeps["createClient"]>;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const runner = { run: async () => (await gate, { ok: false as const, sessionMissing: false, timedOut: false, detail: "x", durationMs: 1 }) };
    const exits: string[] = [];
    const configPath = await daemonConfig(dir, { update: { checkIntervalMs: 1000, maxWaitMs: 60_000 } });
    const d = await startDaemon(configPath, {
      machineId: () => "m",
      startMcp: stubMcp,
      createClient: create,
      serverVersion: "0.7.0",
      agents: hostWithRunner(runner),
      loadavg1: () => 0,
      fetchLatest: async () => "0.8.0",
      requestExit: (r) => exits.push(r),
    });
    handlers[0]!({
      text: JSON.stringify({ protocol: "bantou", callType: "invoke", order: "launch", "parent-id": "cap-1", prompt: "A", ws: "ws://h:7910/ws/worker" }),
      meta: { protocol: "bantou", version: "2.0.0" },
      from_id: "c1",
      from_name: "center",
    });
    while (!logs.some((l) => l.includes("待っている（worker 1）"))) await sleep(50);
    const stopping = d.stop();
    release();
    await stopping;
    await sleep(300);
    console.log = origLog;
    assert.deepEqual(exits, []);
    assert.equal(logs.some((l) => l.includes("入れ替える:")), false);
    await assert.rejects(stat(join(dir, "ws", "update.json")));
  } finally {
    console.log = origLog;
    await rm(dir, { recursive: true, force: true });
  }
});

// -- protocol 2.1.0: daemon が center の居場所を覚え、tracker が候補で繋ぎ、center へ聞き直す ------------

test("daemon 2.1.0: 起動時に覚えている center へ聞き直す。launch の center を覚えて file に持ち、届く候補で ws を開く。候補の全部に繋げない時は 1 回だけ聞き直す", { timeout: 60_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "bantou-daemon-center-"));
  // center の ws の受け口の代わり: upgrade の要求の URL を覚えて、101 を返す
  const { createHash } = await import("node:crypto");
  const { createServer: createHttp } = await import("node:http");
  const upgrades: string[] = [];
  const socks = new Set<import("node:stream").Duplex>();
  const http = createHttp();
  http.on("upgrade", (req, socket) => {
    socks.add(socket);
    upgrades.push(req.url ?? "");
    const accept = createHash("sha1").update((req.headers["sec-websocket-key"] as string) + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    socket.on("error", () => {});
  });
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  const livePort = (http.address() as import("node:net").AddressInfo).port;
  const deadPort = await freePort();
  let daemon: Awaited<ReturnType<typeof startDaemon>> | undefined;
  try {
    const configPath = await daemonConfig(dir);
    await mkdir(join(dir, "ws"), { recursive: true });
    // 前回の起動で覚えた center（address は今は届かない物）
    const stale = { hosts: ["127.0.0.1"], port: deadPort, token: "derived" };
    await writeFile(join(dir, "ws", CENTERS_FILE), JSON.stringify({ centers: { "center-1": stale } }));
    const sent: Array<{ to: string; text: string; delivery?: string; meta?: unknown }> = [];
    let handler: ((m: InboundMessage) => void) | undefined;
    const create = (() => ({
      peer: { id: "fake-id" },
      onMessage: (h: (m: InboundMessage) => void) => void (handler = h),
      connect: async () => {},
      setProtocol: async () => ({ name: "bantou", version: MESSENGER_PROTOCOL.version, hash: "h" }),
      unsetProtocol: async () => {},
      send: async (to: string, text: string, delivery?: string, meta?: unknown) => void sent.push({ to, text, delivery, meta }),
      close: async () => {},
    })) as unknown as NonNullable<DaemonDeps["createClient"]>;
    // worker は、止めるまで動き続ける（tracker が繋ぐ間を作る）
    const finish: Array<() => void> = [];
    const runs: ClaudeRunOptions[] = [];
    const runner = {
      run: (o: ClaudeRunOptions): Promise<ClaudeRunResult> => {
        runs.push(o);
        return new Promise((resolve) => finish.push(() => resolve({ ok: true, sessionId: o.sessionId, resultText: "", structuredOutput: { lastType: "report", status: "success", content: "x" } } as unknown as ClaudeRunResult)));
      },
    };
    daemon = await startDaemon(configPath, { machineId: () => "m", startMcp: stubMcp, createClient: create, agents: hostWithRunner(runner), cpus: () => 4, loadavg1: () => 0 });
    const asks = () => sent.filter((x) => x.to === "center-1" && JSON.parse(x.text).order === "center-info");
    const waitFor = async (f: () => boolean, what: string): Promise<void> => {
      const end = Date.now() + 15_000;
      while (!f()) {
        if (Date.now() > end) throw new Error(`待ちが切れた: ${what}`);
        await sleep(20);
      }
    };
    // 1. 起動時の聞き直し（center 無しの center-info、meta 付き）
    await waitFor(() => asks().length === 1, "起動時の聞き直し");
    assert.deepEqual(JSON.parse(asks()[0]!.text), { protocol: "bantou", callType: "status", order: "center-info" });
    assert.deepEqual(asks()[0]!.meta, REPLY_META);
    assert.equal(asks()[0]!.delivery, "pull", "center への聞き直しは pull");

    // 2. launch（center 入り）: 届かない候補と届く候補。届く方で ws が開く。ws 1 個（旧い形）は使わない
    const center = { hosts: ["127.0.0.1"], port: livePort, token: "derived token" };
    const inbound = (body: unknown): void => handler!({ text: JSON.stringify(body), meta: { protocol: "bantou", version: "2.1.0" }, from_id: "id-1", from_name: "center-1", mode: "message" } as unknown as InboundMessage);
    const launch = { protocol: "bantou", callType: "invoke", order: "launch", "parent-id": "cap-1", prompt: "x", ws: `ws://127.0.0.1:${deadPort}/ws/worker?token=legacy` };
    inbound({ ...launch, center });
    await waitFor(() => upgrades.length === 1, "ws の接続");
    assert.equal(upgrades[0], "/ws/worker?token=derived%20token", "path は固定、token は center の物");
    // 覚えは file に持つ（再起動をまたぐ）
    await waitFor(() => readFileSync(join(dir, "ws", CENTERS_FILE), "utf8").includes(String(livePort)), "centers.json");
    assert.deepEqual(JSON.parse(await readFile(join(dir, "ws", CENTERS_FILE), "utf8")), { centers: { "center-1": center } });
    assert.equal((await stat(join(dir, "ws", CENTERS_FILE))).mode & 0o777, 0o600);
    assert.equal(asks().length, 1, "繋がったので聞き直さない");

    // 3. center-info で覚えが届かない物に置き換わった後の launch: 候補の全部に繋げない → 1 回だけ聞き直す
    inbound({ protocol: "bantou", callType: "status", order: "center-info", center: stale });
    inbound({ ...launch, "parent-id": "cap-2", center: stale });
    await waitFor(() => asks().length === 2, "届かない時の聞き直し");
    assert.equal(upgrades.length, 1);
    assert.deepEqual(sent.filter((x) => x.delivery !== "pull"), [], "push で送らない");
    for (const f of finish) f();
  } finally {
    await daemon?.stop();
    for (const s of socks) s.destroy();
    await new Promise<void>((r) => http.close(() => r()));
    await rm(dir, { recursive: true, force: true });
  }
});

test("daemon: 起動時に孤児の回収をしない（記録の session の claude -p が生きていても止めない。旧い workers/ を作らない・消さない）", { timeout: 30_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "bantou-daemon-noreap-"));
  const sid = "44444444-4444-4444-8444-444444444444";
  const legacySid = "55555555-5555-4555-8555-555555555555";
  // argv が前の server の claude -p（--session-id / --resume）に見える、長く生きる process
  const procs = [sid, legacySid].map((s, i) =>
    spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)", "claude", "-p", i === 0 ? "--session-id" : "--resume", s, "--", "x"], { stdio: "ignore", detached: true }),
  );
  const alive = (pid: number | undefined): boolean => {
    try {
      process.kill(pid as number, 0);
      return true;
    } catch {
      return false;
    }
  };
  let d: Awaited<ReturnType<typeof startDaemon>> | undefined;
  const origLog = console.log;
  try {
    const ws = join(dir, "ws");
    await stateStore(ws).put({ worker_id: "w-0000000001", session_id: sid, parent_id: "cap-1", ws: "ws://c/ws", last_started_at: null, last_finished_at: null });
    await mkdir(join(ws, "workers", "w-legacy"), { recursive: true });
    await writeFile(join(ws, "workers", "w-legacy", "state.json"), JSON.stringify({ worker_id: "w-legacy", session_id: legacySid, parent_id: "cap-1", ws: "ws://c/ws", last_started_at: null, last_finished_at: null }));
    dropStateStore(ws);
    const logs: string[] = [];
    console.log = (m?: unknown) => void logs.push(String(m));
    const f = fakeClientFactory({});
    d = await startDaemon(await daemonConfig(dir), { machineId: () => "m", startMcp: stubMcp, createClient: f.create });
    await sleep(300);
    console.log = origLog;
    for (const p of procs) assert.ok(alive(p.pid), `pid=${p.pid} は止めない`);
    assert.equal(logs.some((l) => l.includes("孤児")), false, logs.join("\n"));
    assert.deepEqual(await readdir(join(ws, "workers", "w-legacy")), ["state.json"]);
  } finally {
    console.log = origLog;
    await d?.stop();
    for (const p of procs) {
      try {
        process.kill(-(p.pid as number), "SIGKILL");
      } catch {
        p.kill("SIGKILL");
      }
    }
    dropStateStore(join(dir, "ws"));
    await rm(dir, { recursive: true, force: true });
  }
});

test("daemon: 新しい workspace には旧い workers/ を作らない", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bantou-daemon-noworkers-"));
  try {
    const d = await startDaemon(await daemonConfig(dir), { machineId: () => "m", startMcp: stubMcp, createClient: fakeClientFactory({}).create });
    await d.stop();
    assert.ok((await stat(join(dir, "ws"))).isDirectory());
    await assert.rejects(access(join(dir, "ws", "workers")));
  } finally {
    dropStateStore(join(dir, "ws"));
    await rm(dir, { recursive: true, force: true });
  }
});

test("daemon: SIGKILL で終わった後の起こし直しで、待っていた launch が起き、動いていた worker の cap へ失敗が 1 回だけ届く", { timeout: 60_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "bantou-daemon-crash-"));
  const origLog = console.log;
  try {
    const configPath = await daemonConfig(dir, { session: { maxParallel: 1 } });
    const script = fileURLToPath(new URL("../../../fixtures/crash-daemon.ts", import.meta.url));
    const child = spawn(process.execPath, ["--import", "tsx", script, configPath], { stdio: ["ignore", "pipe", "ignore"], cwd: fileURLToPath(new URL("../../../..", import.meta.url)) });
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("crash-daemon が ready にならない")), 30_000);
      createInterface({ input: child.stdout! }).on("line", (l) => {
        if (l === "ready") {
          clearTimeout(t);
          resolve();
        }
      });
    });
    const exited = new Promise<void>((r) => child.once("exit", () => r()));
    child.kill("SIGKILL");
    await exited;

    const logs: string[] = [];
    console.log = (m?: unknown) => void logs.push(String(m));
    const sent: Array<{ to: string; text: string }> = [];
    const createClient = (() => ({
      peer: { id: "fake-id" },
      onMessage: () => {},
      connect: async () => {},
      setProtocol: async () => ({ name: "bantou", version: "2.0.0", hash: "h" }),
      unsetProtocol: async () => {},
      send: async (to: string, text: string) => void sent.push({ to, text }),
      close: async () => {},
    })) as unknown as NonNullable<DaemonDeps["createClient"]>;
    const prompts: string[] = [];
    const runner = {
      run: async (o: { prompt: string }) => {
        prompts.push(o.prompt);
        return { ok: false as const, sessionMissing: false, timedOut: false, detail: "x", durationMs: 1 };
      },
    } as unknown as FakeRunner;
    const deps = { machineId: () => "m", startMcp: stubMcp, createClient, agents: hostWithRunner(runner), loadavg1: () => 0 };
    const d2 = await startDaemon(configPath, deps);
    for (let i = 0; i < 200 && prompts.length === 0; i++) await sleep(25);
    assert.deepEqual(prompts, ["B"], "待っていた launch が起きる（動いていた A は起こし直さない）");
    const crashed = (): Array<{ to: string; text: string }> => sent.filter((s) => s.text.includes("server が想定外に終わり"));
    assert.equal(crashed().length, 1);
    assert.equal(crashed()[0]?.to, "cap-1");
    assert.equal((JSON.parse(crashed()[0]!.text) as { status: string }).status, "failed");
    assert.ok(logs.some((l) => l.includes("列から戻した launch: parent_id=cap-1")));
    assert.ok(logs.some((l) => l.includes("server が想定外に終わり、worker が止まったので失敗にした: parent_id=cap-1")));
    for (let i = 0; i < 200 && sent.length < 2; i++) await sleep(25);
    await d2.stop();
    await assert.rejects(stat(join(dir, "ws", "pending-jobs.json")), "起きた launch は file に残らない");

    // もう 1 回起こし直しても、失敗の知らせは重ならず、launch も二重に起きない
    const d3 = await startDaemon(configPath, deps);
    await sleep(300);
    await d3.stop();
    assert.equal(crashed().length, 1);
    assert.deepEqual(prompts, ["B"]);
  } finally {
    console.log = origLog;
    await rm(dir, { recursive: true, force: true });
  }
});

test("daemon 起動: 前の記録の生きている worker を止めて訳の文で知らせ、running と重なる戻しの job・24 時間を越えた待ちの job は起こさない。送れなかった知らせは file に残し、送り直す", { timeout: 60_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "bantou-daemon-leftover-"));
  const origLog = console.log;
  // test が自分で起こす、前の実行の worker の代わり（detached）
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
  // 記録に起動時刻が無い worker の代わり（kill されないことを見る）
  const noStart = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
  let stopD = async (): Promise<void> => {};
  try {
    const configPath = await daemonConfig(dir, { session: { maxParallel: 1 } });
    const ws = join(dir, "ws");
    await mkdir(ws, { recursive: true });
    await sleep(200);
    const { processStartTime } = await import("../../../../server/utils/bantou/running");
    const exited = new Promise<void>((r) => child.once("exit", () => r()));
    await writeFile(
      join(ws, "running-workers.json"),
      JSON.stringify({
        workers: [
          { parent_id: "cap-1", worker_id: "w-live", started_at: "2026-12-10T00:00:00.000Z", pid: child.pid, pid_started: processStartTime(child.pid!), stop_reason: "SIGTERM" },
          { parent_id: "cap-2", worker_id: "w-dead", started_at: "2026-12-10T00:00:00.000Z" },
          { parent_id: "cap-5", worker_id: "w-nostart", started_at: "2026-12-10T00:00:00.000Z", pid: noStart.pid },
        ],
      }),
    );
    const input = (parent: string, id: string, prompt: string): WorkerRunInput => ({ workerId: id, dir: workerDir(ws, parent, id), parentId: parent, ws: "ws://127.0.0.1:1/ws", sessionId: `s-${id}`, prompt, mode: "new" });
    await writeFile(
      join(ws, "pending-jobs.json"),
      JSON.stringify({
        jobs: [
          { kind: "launch", input: input("cap-2", "w-dead", "DEAD"), queuedAt: new Date().toISOString() },
          { kind: "reply", input: { ...input("cap-2", "w-dead", `\n  返答の本文の最初の行${"あ".repeat(100)}\n2 行目は入らない`), mode: "resume" }, queuedAt: new Date().toISOString() },
          { kind: "launch", input: input("cap-3", "w-old", "OLD"), queuedAt: new Date(Date.now() - 25 * 3600_000).toISOString() },
          { kind: "launch", input: input("cap-4", "w-new", "NEW"), queuedAt: new Date().toISOString() },
        ],
      }),
    );
    const logs: string[] = [];
    console.log = (m?: unknown) => void logs.push(String(m));
    let fail = true;
    const sent: Array<{ to: string; text: string }> = [];
    const createClient = (() => ({
      peer: { id: "fake-id" },
      onMessage: () => {},
      connect: async () => {},
      setProtocol: async () => ({ name: "bantou", version: "2.0.0", hash: "h" }),
      unsetProtocol: async () => {},
      send: async (to: string, text: string) => {
        if (fail) throw new Error("送れない（テスト）");
        sent.push({ to, text });
      },
      close: async () => {},
    })) as unknown as NonNullable<DaemonDeps["createClient"]>;
    const prompts: string[] = [];
    const runner = {
      run: async (o: { prompt: string }) => {
        prompts.push(o.prompt);
        return { ok: false as const, sessionMissing: false, timedOut: false, detail: "x", durationMs: 1 };
      },
    } as unknown as FakeRunner;
    const d = await startDaemon(configPath, { machineId: () => "m", startMcp: stubMcp, createClient, agents: hostWithRunner(runner), loadavg1: () => 0, outboxTickMs: 50, noticeRetryMs: 50 });
    stopD = () => d.stop();
    await exited;
    assert.ok(logs.some((l) => l.includes("前の実行の worker の process がまだ居るので止める: parent_id=cap-1 worker_id=w-live")));
    const now = await readFile(join(ws, "running-workers.json"), "utf8").then((t) => (JSON.parse(t) as { workers: Array<{ worker_id: string }> }).workers.map((w) => w.worker_id), () => [] as string[]);
    assert.ok(!now.includes("w-live") && !now.includes("w-dead"), "前の記録は片付ける");
    const keptFiles = await readdir(join(ws, "outbox"));
    const kept = await Promise.all(keptFiles.filter((f) => f.endsWith(".json")).map(async (f) => JSON.parse(await readFile(join(ws, "outbox", f), "utf8")) as { worker_id: string }));
    assert.deepEqual(kept.map((n) => n.worker_id).filter((w) => w !== "w-new").sort(), ["w-dead", "w-live", "w-nostart", "w-old"], "送れなかった知らせは送信箱の file に残る");
    fail = false;
    for (let i = 0; i < 200 && sent.filter((x) => x.to !== "cap-4").length < 4; i++) await sleep(25);
    for (let i = 0; i < 200 && prompts.length === 0; i++) await sleep(25);
    assert.deepEqual(prompts, ["NEW"], "running と重なる job と 24 時間を越えた job は起こさない");
    const by = (to: string): string => (JSON.parse(sent.find((s) => s.to === to)!.text) as { content: string }).content;
    assert.match(by("cap-1"), /server が停止・更新され、worker が止まった（SIGTERM）: worker_id=w-live/);
    assert.match(by("cap-2"), /server が想定外に終わり、worker が止まった: worker_id=w-dead/);
    assert.match(by("cap-3"), /待ちの間に server が止まり、24 時間を越えたので起こさない: worker_id=w-old/);
    assert.match(by("cap-2"), /\n待っていた返答（reply）は起こさなかった: 返答の本文の最初の行あ+…$/, "起こさなかった reply の本文の最初の 1 行（長ければ切る）");
    assert.ok(!by("cap-2").includes("2 行目"));
    assert.equal([...by("cap-2").split("起こさなかった: ")[1]!].length, 81, "80 文字で切って … を足す");
    assert.match(by("cap-5"), /server が想定外に終わり、worker が止まった: worker_id=w-nostart/);
    assert.match(by("cap-5"), /前の worker の process（pid=\d+）が残っているかもしれない/);
    assert.ok(!by("cap-1").includes("残っているかもしれない"));
    assert.ok(logs.some((l) => l.includes("起動時刻が無いので kill しない")));
    assert.equal(noStart.exitCode, null, "記録に起動時刻が無い process は kill しない");
    assert.equal(noStart.signalCode, null);
    assert.equal(sent.filter((x) => x.to !== "cap-4").length, 4, "知らせは 1 件ずつ（cap-4 は起きた NEW の報告）");
    await assert.rejects(stat(join(ws, "failed-notices.json")), "知らせは送信箱へ移るので failed-notices.json は残らない");
  } finally {
    await stopD();
    console.log = origLog;
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    if (noStart.exitCode === null && noStart.signalCode === null) noStart.kill("SIGKILL");
    await rm(dir, { recursive: true, force: true });
  }
});

test("daemon 起動: 前の worker の頭が居なくても group の残りが居れば止めて「子の process が残っていたので止めた」と知らせ、止められなければ「残っている（止められなかった）」、確かめられなければ「残っているかもしれない」と知らせる", { timeout: 60_000, skip: process.platform !== "linux" ? "group の残りを確かめられるのは Linux だけ" : false }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "bantou-daemon-orphan-"));
  const origLog = console.log;
  // test が自分で起こす、前の worker の代わり。頭は SIGTERM を無視する子を同じ group に起こしてから自分で終わる
  const childCode = "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)";
  const headCode = `const c = require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(childCode)}], { stdio: "ignore" }); c.unref(); process.stdout.write(String(c.pid) + "\\n"); setTimeout(() => process.exit(0), 300)`;
  // server が worker に付ける印を環境に持つ（子も受け継ぐ）
  const head = spawn(process.execPath, ["-e", headCode], { detached: true, stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, BANTOU_WORKER_ID: "w-orphan" } });
  const pgid = head.pid!;
  // 止められない worker の代わり（killLeftover の差し替えで stuck を返す。最後に test が止める）
  const stuckOne = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
  // 確かめられない group の代わり（killLeftover の差し替えで orphan_unverified を返す。最後に test が止める）
  const maybeOne = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
  let stopD = async (): Promise<void> => {};
  try {
    const { processStartTime, killWorkerGroup } = await import("../../../../server/utils/bantou/running");
    const headStarted = processStartTime(pgid);
    const sub = await new Promise<number>((res, rej) => {
      let buf = "";
      head.stdout!.on("data", (d: Buffer) => {
        buf += d.toString();
        if (buf.includes("\n")) res(Number(buf.trim()));
      });
      head.once("exit", () => rej(new Error("頭が子の pid を書く前に終わった")));
    });
    await new Promise((r) => head.once("exit", r));
    await sleep(100);
    const configPath = await daemonConfig(dir, { session: { maxParallel: 1 } });
    const ws = join(dir, "ws");
    await mkdir(ws, { recursive: true });
    await writeFile(
      join(ws, "running-workers.json"),
      JSON.stringify({
        workers: [
          { parent_id: "cap-1", worker_id: "w-orphan", started_at: "2026-12-10T00:00:00.000Z", pid: pgid, pid_started: headStarted },
          { parent_id: "cap-2", worker_id: "w-stuck", started_at: "2026-12-10T00:00:00.000Z", pid: stuckOne.pid, pid_started: processStartTime(stuckOne.pid!) },
          { parent_id: "cap-3", worker_id: "w-maybe", started_at: "2026-12-10T00:00:00.000Z", pid: maybeOne.pid, pid_started: processStartTime(maybeOne.pid!) },
        ],
      }),
    );
    const logs: string[] = [];
    console.log = (m?: unknown) => void logs.push(String(m));
    const sent: Array<{ to: string; text: string }> = [];
    const createClient = (() => ({
      peer: { id: "fake-id" },
      onMessage: () => {},
      connect: async () => {},
      setProtocol: async () => ({ name: "bantou", version: "2.0.0", hash: "h" }),
      unsetProtocol: async () => {},
      send: async (to: string, text: string) => void sent.push({ to, text }),
      close: async () => {},
    })) as unknown as NonNullable<DaemonDeps["createClient"]>;
    const runner = { run: async () => ({ ok: false as const, sessionMissing: false, timedOut: false, detail: "x", durationMs: 1 }) } as unknown as FakeRunner;
    const killLeftover: NonNullable<DaemonDeps["killLeftover"]> = async (pid, started, workerId) =>
      pid === stuckOne.pid ? "stuck" : pid === maybeOne.pid ? "orphan_unverified" : killWorkerGroup(pid, started, 300, () => {}, undefined, undefined, { workerId });
    const d = await startDaemon(configPath, { machineId: () => "m", startMcp: stubMcp, createClient, agents: hostWithRunner(runner), loadavg1: () => 0, noticeRetryMs: 50, killLeftover });
    stopD = () => d.stop();
    for (let i = 0; i < 200 && sent.length < 3; i++) await sleep(25);
    const by = (to: string): string => (JSON.parse(sent.find((s) => s.to === to)!.text) as { content: string }).content;
    assert.match(by("cap-1"), /server が想定外に終わり、worker が止まった: worker_id=w-orphan/);
    assert.match(by("cap-1"), /\n前の worker の子の process（group=\d+）が残っていたので止めた/);
    assert.ok(logs.some((l) => l.includes("子の process が残っていたので止めた: worker_id=w-orphan")), logs.join("\n"));
    assert.throws(() => process.kill(sub, 0), "group の残り（子）は止めた");
    assert.match(by("cap-2"), /\n前の worker の process（pid=\d+）が残っている（止められなかった）/);
    assert.ok(!by("cap-2").includes("子の process"));
    assert.ok(!by("cap-1").includes("止められなかった"));
    assert.match(by("cap-3"), /\n前の worker の子の process（group=\d+）が残っているかもしれない（確かめられないので止めていない）/);
    assert.ok(!by("cap-3").includes("止めた"));
    assert.doesNotThrow(() => process.kill(maybeOne.pid!, 0), "確かめられない group は止めていない");
  } finally {
    await stopD();
    console.log = origLog;
    try {
      process.kill(-pgid, "SIGKILL");
    } catch {
      // 既に居ない
    }
    if (stuckOne.exitCode === null && stuckOne.signalCode === null) stuckOne.kill("SIGKILL");
    if (maybeOne.exitCode === null && maybeOne.signalCode === null) maybeOne.kill("SIGKILL");
    await rm(dir, { recursive: true, force: true });
  }
});

test("daemon 起動: 前の記録の片付けは接続の前に済む（接続の間に来た launch の記録を消さない）。stop の訳を残る記録に書く", { timeout: 60_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "bantou-daemon-order-"));
  const origLog = console.log;
  let finish = async (): Promise<void> => {};
  try {
    const configPath = await daemonConfig(dir);
    const ws = join(dir, "ws");
    await mkdir(ws, { recursive: true });
    await writeFile(join(ws, "running-workers.json"), JSON.stringify({ workers: [{ parent_id: "cap-1", worker_id: "w-old1", started_at: "2026-12-10T00:00:00.000Z" }] }));
    console.log = () => {};
    let handler: ((m: unknown) => void) | undefined;
    const createClient = (() => ({
      peer: { id: "fake-id" },
      onMessage: (h: (m: unknown) => void) => void (handler = h),
      // 接続の間に launch が届く
      connect: async () => {
        handler!({
          text: JSON.stringify({ protocol: "bantou", callType: "invoke", order: "launch", "parent-id": "cap-2", prompt: "A", ws: "ws://127.0.0.1:1/ws" }),
          meta: { protocol: "bantou", version: "2.0.0" },
          from_id: "c1",
          from_name: "center",
        });
        await sleep(200);
      },
      setProtocol: async () => ({ name: "bantou", version: "2.0.0", hash: "h" }),
      unsetProtocol: async () => {},
      send: async () => {},
      close: async () => {},
    })) as unknown as NonNullable<DaemonDeps["createClient"]>;
    let release = (): void => {};
    const runner = {
      run: () => new Promise((r) => (release = () => r({ ok: false, sessionMissing: false, timedOut: false, detail: "x", durationMs: 1 }))),
    } as unknown as FakeRunner;
    const d = await startDaemon(configPath, { machineId: () => "m", startMcp: stubMcp, createClient, agents: hostWithRunner(runner), loadavg1: () => 0 });
    finish = async () => {
      release();
      await sleep(100);
    };
    let recs: Array<{ parent_id: string; stop_reason?: string }> = [];
    for (let i = 0; i < 100; i++) {
      recs = await readFile(join(ws, "running-workers.json"), "utf8").then((t) => (JSON.parse(t) as { workers: typeof recs }).workers, () => []);
      if (recs.length > 0) break;
      await sleep(25);
    }
    assert.deepEqual(recs.map((r) => r.parent_id), ["cap-2"], "接続の後の launch の記録が残る（前の記録は消える）");
    await d.stop("SIGTERM");
    recs = (JSON.parse(await readFile(join(ws, "running-workers.json"), "utf8")) as { workers: typeof recs }).workers;
    assert.deepEqual(recs.map((r) => r.stop_reason), ["SIGTERM"], "止めた訳を残る記録に書く");
  } finally {
    await finish();
    console.log = origLog;
    await rm(dir, { recursive: true, force: true });
  }
});

// -- 送信箱（cap が居ない間の report を失わない） ----------------------------------------

/** cap が居ない（send が `Peer "cap-x" not found`）間を作れる偽の client。 */
function outboxClient(state: { down: boolean; sent: Array<{ to: string; text: string }>; attempts: number; handlers: Array<(m: InboundMessage) => void> }): NonNullable<DaemonDeps["createClient"]> {
  return (() => ({
    peer: { id: "fake-id" },
    registry: { broker: { health: async () => ({ version: "0.14.2" }) } },
    onMessage: (h: (m: InboundMessage) => void) => void state.handlers.push(h),
    connect: async () => {},
    setProtocol: async () => ({ name: "bantou", version: MESSENGER_PROTOCOL.version, hash: "h" }),
    unsetProtocol: async () => {},
    listPeers: async () => [],
    send: async (to: string, text: string) => {
      state.attempts++;
      if (state.down) throw new Error(`Peer "${to}" not found`);
      state.sent.push({ to, text });
      return {};
    },
    close: async () => {},
  })) as unknown as NonNullable<DaemonDeps["createClient"]>;
}

const okRunner = { run: async () => ({ ok: true as const, sessionId: "33333333-3333-4333-8333-333333333333", resultText: "", structuredOutput: { lastType: "report", status: "success", content: "できた" }, durationMs: 1 }) } as unknown as FakeRunner;

test("daemon 送信箱 (a): cap が居ない間に終わった結果は、running の記録が消える前に file になり、名前が戻った後に report-id 付きで 1 通届き、file が消える", { timeout: 60_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "bantou-daemon-outbox-a-"));
  const origLog = console.log;
  console.log = () => {};
  const state = { down: true, sent: [] as Array<{ to: string; text: string }>, attempts: 0, handlers: [] as Array<(m: InboundMessage) => void> };
  let stopD = async (): Promise<void> => {};
  try {
    const configPath = await daemonConfig(dir, { session: { maxParallel: 1 } });
    const ws = join(dir, "ws");
    const d = await startDaemon(configPath, { machineId: () => "m", startMcp: stubMcp, createClient: outboxClient(state), agents: hostWithRunner(okRunner), loadavg1: () => 0, outboxTickMs: 50, noticeRetryMs: 50 });
    stopD = () => d.stop();
    state.handlers[0]!(msg(launchBody) as never);
    for (let i = 0; i < 200 && state.attempts < 2; i++) await sleep(25);
    assert.ok(state.attempts >= 2, "送ろうとして失敗している");
    const files = (await readdir(join(ws, "outbox"))).filter((f) => f.endsWith(".json"));
    assert.equal(files.length, 1, "結果は送信箱の file になっている");
    const running = await readFile(join(ws, "running-workers.json"), "utf8").then((t) => (JSON.parse(t) as { workers: unknown[] }).workers, () => []);
    assert.equal(running.length, 0, "running の記録は消えている（結果は file が持つ）");
    assert.equal(state.sent.length, 0);
    state.down = false;
    for (let i = 0; i < 200 && state.sent.length < 1; i++) await sleep(25);
    await sleep(300);
    assert.equal(state.sent.length, 1, "1 通だけ届く");
    const body = JSON.parse(state.sent[0]!.text) as Record<string, string>;
    assert.equal(state.sent[0]!.to, "cap-1");
    assert.equal(body.status, "success");
    assert.match(body["report-id"]!, /^r-w-/);
    assert.equal((await readdir(join(ws, "outbox"))).filter((f) => f.endsWith(".json")).length, 0, "届いたら file が消える");
  } finally {
    await stopD();
    console.log = origLog;
    await rm(dir, { recursive: true, force: true });
  }
});

test("daemon 送信箱 (b): 送れないまま daemon を起こし直しても、結果は届き、「想定外に終わった」は出ない", { timeout: 60_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "bantou-daemon-outbox-b-"));
  const origLog = console.log;
  console.log = () => {};
  const state = { down: true, sent: [] as Array<{ to: string; text: string }>, attempts: 0, handlers: [] as Array<(m: InboundMessage) => void> };
  let stopD = async (): Promise<void> => {};
  try {
    const configPath = await daemonConfig(dir, { session: { maxParallel: 1 } });
    const ws = join(dir, "ws");
    const deps = { machineId: () => "m", startMcp: stubMcp, createClient: outboxClient(state), agents: hostWithRunner(okRunner), loadavg1: () => 0, outboxTickMs: 50, noticeRetryMs: 50 };
    const d1 = await startDaemon(configPath, deps);
    state.handlers[0]!(msg(launchBody) as never);
    for (let i = 0; i < 200 && state.attempts < 1; i++) await sleep(25);
    await d1.stop();
    assert.equal((await readdir(join(ws, "outbox"))).filter((f) => f.endsWith(".json")).length, 1, "止めても送信箱の file は残る");
    state.down = false;
    const d2 = await startDaemon(configPath, deps);
    stopD = () => d2.stop();
    for (let i = 0; i < 200 && state.sent.length < 1; i++) await sleep(25);
    await sleep(300);
    assert.equal(state.sent.length, 1);
    assert.equal((JSON.parse(state.sent[0]!.text) as { status: string }).status, "success");
    assert.ok(!state.sent.some((s) => s.text.includes("想定外に終わり")), "想定外の終わりの知らせは出ない");
    assert.equal((await readdir(join(ws, "outbox"))).filter((f) => f.endsWith(".json")).length, 0);
  } finally {
    await stopD();
    console.log = origLog;
    await rm(dir, { recursive: true, force: true });
  }
});

const askRunner = { run: async () => ({ ok: true as const, sessionId: "44444444-4444-4444-8444-444444444444", resultText: "", structuredOutput: { lastType: "message", status: "ask", content: "どちら？" }, durationMs: 1 }) } as unknown as FakeRunner;

test("daemon 送信箱 (c): stop で、送信箱に残る質問は消えて届かない（cap が戻っても 1 通も来ない）", { timeout: 60_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "bantou-daemon-outbox-c-"));
  const origLog = console.log;
  console.log = () => {};
  const state = { down: true, sent: [] as Array<{ to: string; text: string }>, attempts: 0, handlers: [] as Array<(m: InboundMessage) => void> };
  let stopD = async (): Promise<void> => {};
  try {
    const configPath = await daemonConfig(dir, { session: { maxParallel: 1 } });
    const ws = join(dir, "ws");
    const d = await startDaemon(configPath, { machineId: () => "m", startMcp: stubMcp, createClient: outboxClient(state), agents: hostWithRunner(askRunner), loadavg1: () => 0, outboxTickMs: 50, noticeRetryMs: 50 });
    stopD = () => d.stop();
    state.handlers[0]!(msg(launchBody) as never);
    for (let i = 0; i < 200 && state.attempts < 2; i++) await sleep(25);
    assert.ok(state.attempts >= 2, "質問を送ろうとして失敗している");
    const outboxFiles = async () => (await readdir(join(ws, "outbox"))).filter((f) => f.endsWith(".json"));
    assert.equal((await outboxFiles()).length, 1, "質問は送信箱の file になっている");
    state.handlers[0]!(msg({ protocol: "bantou", callType: "invoke", order: "stop", "parent-id": "cap-1" }) as never);
    for (let i = 0; i < 200 && (await outboxFiles()).length > 0; i++) await sleep(25);
    assert.equal((await outboxFiles()).length, 0, "stop で質問の file が消える");
    state.down = false;
    await sleep(500);
    assert.ok(!state.sent.some((s) => s.to === "cap-1" && (JSON.parse(s.text) as { status?: string }).status === "ask"), "質問は届かない");
  } finally {
    await stopD();
    console.log = origLog;
    await rm(dir, { recursive: true, force: true });
  }
});

test("daemon 送信箱 (f): 終わった worker の結果の書き込みが遅れても、stop は書き終わるまで待つ（file が在り、running の記録は無く、起こし直すと結果が届き「想定外に終わった」は出ない）", { timeout: 60_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "bantou-daemon-outbox-c-"));
  const origLog = console.log;
  console.log = () => {};
  const state = { down: true, sent: [] as Array<{ to: string; text: string }>, attempts: 0, handlers: [] as Array<(m: InboundMessage) => void> };
  let stopD = async (): Promise<void> => {};
  try {
    const configPath = await daemonConfig(dir, { session: { maxParallel: 1 } });
    const ws = join(dir, "ws");
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slowRunner = { run: async () => (await gate, { ok: true as const, sessionId: "33333333-3333-4333-8333-333333333333", resultText: "", structuredOutput: { lastType: "report", status: "success", content: "できた" }, durationMs: 1 }) } as unknown as FakeRunner;
    const deps = { machineId: () => "m", startMcp: stubMcp, createClient: outboxClient(state), loadavg1: () => 0, outboxTickMs: 50, noticeRetryMs: 50 };
    const d1 = await startDaemon(configPath, { ...deps, agents: hostWithRunner(slowRunner), outboxWriteDelayMs: 200 });
    state.handlers[0]!(msg(launchBody) as never);
    while (!(await readFile(join(ws, "running-workers.json"), "utf8").then((t) => (JSON.parse(t) as { workers: unknown[] }).workers.length > 0, () => false))) await sleep(10);
    release();
    // worker は終わった（結果の書き込みは遅れている）
    await sleep(60);
    await d1.stop();
    await d1.stop(); // 2 回呼んでも壊れない
    assert.equal((await readdir(join(ws, "outbox"))).filter((f) => f.endsWith(".json")).length, 1, "stop が返った時に結果の file が在る");
    const running = await readFile(join(ws, "running-workers.json"), "utf8").then((t) => (JSON.parse(t) as { workers: unknown[] }).workers, () => []);
    assert.equal(running.length, 0, "running の記録は無い");
    await sleep(400);
    state.down = false;
    const d2 = await startDaemon(configPath, { ...deps, agents: hostWithRunner(okRunner) });
    stopD = () => d2.stop();
    for (let i = 0; i < 200 && state.sent.length < 1; i++) await sleep(25);
    await sleep(300);
    assert.equal(state.sent.length, 1);
    assert.equal((JSON.parse(state.sent[0]!.text) as { status: string }).status, "success");
    assert.ok(!state.sent.some((s) => s.text.includes("想定外に終わり")), "想定外の終わりの知らせは出ない");
  } finally {
    await stopD();
    console.log = origLog;
    await rm(dir, { recursive: true, force: true });
  }
});

// O8: 終わった worker の続きがまだ走らない時に stop が来ても、結果の書き込みを待つ
const SETTLE_TIMINGS = ["同じ tick（待ち無し）", "stop が先（解けるのは直後の microtask）", "解けた直後の microtask", "解けた直後の setImmediate", "解けた 1ms 後"] as const;
for (const timing of SETTLE_TIMINGS) {
  for (const delay of [0, 200]) {
    test(`daemon 送信箱 (O8): ${timing} に stop が来ても、書き込み遅れ ${delay}ms で file が在り、running は無く、後から file が増えない`, { timeout: 60_000 }, async () => {
      const dir = await mkdtemp(join(tmpdir(), "bantou-daemon-o8-"));
      const origLog = console.log;
      console.log = () => {};
      const state = { down: true, sent: [] as Array<{ to: string; text: string }>, attempts: 0, handlers: [] as Array<(m: InboundMessage) => void> };
      try {
        const configPath = await daemonConfig(dir, { session: { maxParallel: 1 } });
        const ws = join(dir, "ws");
        let resolveRun!: () => void;
        const gate = new Promise<void>((r) => (resolveRun = r));
        const runner = { run: () => gate.then(() => ({ ok: true as const, sessionId: "33333333-3333-4333-8333-333333333333", resultText: "", structuredOutput: { lastType: "report", status: "success", content: "できた" }, durationMs: 1 })) } as unknown as FakeRunner;
        const d = await startDaemon(configPath, { machineId: () => "m", startMcp: stubMcp, createClient: outboxClient(state), loadavg1: () => 0, outboxTickMs: 50, noticeRetryMs: 50, agents: hostWithRunner(runner), outboxWriteDelayMs: delay });
        state.handlers[0]!(msg(launchBody) as never);
        while (!(await readFile(join(ws, "running-workers.json"), "utf8").then((t) => (JSON.parse(t) as { workers: unknown[] }).workers.length > 0, () => false))) await sleep(10);
        let stopping: Promise<void>;
        if (timing === SETTLE_TIMINGS[0]) {
          resolveRun();
          stopping = d.stop();
        } else if (timing === SETTLE_TIMINGS[1]) {
          stopping = d.stop();
          queueMicrotask(resolveRun);
        } else {
          resolveRun();
          if (timing === SETTLE_TIMINGS[2]) await Promise.resolve();
          else if (timing === SETTLE_TIMINGS[3]) await new Promise<void>((r) => setImmediate(r));
          else await sleep(1);
          stopping = d.stop();
        }
        await stopping;
        const files = async () => (await readdir(join(ws, "outbox"))).filter((f) => f.endsWith(".json")).sort();
        const atStop = await files();
        assert.equal(atStop.length, 1, "stop が返った時に結果の file が在る");
        const running = await readFile(join(ws, "running-workers.json"), "utf8").then((t) => (JSON.parse(t) as { workers: unknown[] }).workers, () => []);
        assert.equal(running.length, 0, "running の記録は無い");
        await sleep(100);
        assert.deepEqual(await files(), atStop, "stop の後に file が増えない");
      } finally {
        console.log = origLog;
        await rm(dir, { recursive: true, force: true });
      }
    });
  }
}

test("dispatcher: agentSelection が不正な launch は、待ちに入れず、parent-id へ failed の report を 1 回送る（読めない時は log だけ）", async () => {
  const r = await drig();
  try {
    const sent: Array<{ to: string; body: unknown }> = [];
    const logs: string[] = [];
    r.d.sendToCap = async (to, body) => void sent.push({ to, body });
    r.d.log = (m) => void logs.push(m);
    const disp = createDispatcher(r.d);
    await disp.handle(msg({ ...launchBody, agentSelection: { version: 1, pluginId: 5, modelId: "m" } }));
    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.to, "cap-1");
    assert.equal((sent[0]!.body as { status: string }).status, "failed");
    assert.deepEqual(r.replies, []);
    assert.equal(r.jobs.length, 0);
    // parent-id が cap の名前でない: 送らず log
    await disp.handle(msg({ ...launchBody, "parent-id": "../x", agentSelection: { version: 1, pluginId: 5, modelId: "m" } }));
    assert.equal(sent.length, 1);
    assert.ok(logs.some((l) => l.includes("parent-id")));
  } finally {
    await r.cleanup();
  }
});

// ---- 2.5.0 agentSelection: 不正な選択・知らない id は、待ちに入れず、worker が 0 個で、親へ失敗の知らせが 1 回 ----
const CAPS = { launchSchemaVersion: 1 as const, agents: [{ pluginId: "claude", models: [{ modelId: "sonnet", label: "Sonnet" }] }, { pluginId: "codex", models: [{ modelId: "m1", label: "M1" }] }] };
const selBody = (sel: unknown, extra: Record<string, unknown> = {}) => {
  const { model: _m, ...rest } = launchBody;
  return { ...rest, agentSelection: sel, ...extra };
};
const okSel = { version: 1, pluginId: "codex", modelId: "m1" };

test("dispatcher: agentSelection が不正・知らない・版違い・併用の launch は、待ちに入れず worker 0 個、failed を 1 回だけ（Claude に替えない）", async () => {
  const r = await drig();
  try {
    const sent: Array<{ to: string; body: { status: string; content: string } }> = [];
    r.d.sendToCap = async (to, body) => void sent.push({ to, body });
    r.d.capabilities = () => CAPS;
    let submitted = 0;
    r.d.queue = { submit: () => void submitted++, stop: r.d.queue.stop };
    const disp = createDispatcher(r.d);
    const table: Array<[string, Record<string, unknown>, string]> = [
      ["形が崩れた（文字列）", selBody("codex"), "malformed"],
      ["pluginId が数", selBody({ version: 1, pluginId: 5, modelId: "m1" }), "malformed"],
      ["余計な key", selBody({ ...okSel, argv: ["x"] }), "malformed"],
      ["agentOptions が空でない", selBody({ ...okSel, agentOptions: { a: 1 } }), "malformed"],
      ["版違い", selBody({ ...okSel, version: 3 }), "unsupported-version"],
      ["model との併用", { ...selBody(okSel), model: "opus" }, "legacy-conflict"],
      ["workerArgs との併用", { ...selBody(okSel), workerArgs: ["--x"] }, "legacy-conflict"],
      ["崩れた model（数）との併用", { ...selBody(okSel), model: 5 }, "legacy-conflict"],
      ["崩れた model（先頭が -）との併用", { ...selBody(okSel), model: "-x" }, "legacy-conflict"],
      ["崩れた workerArgs との併用", { ...selBody(okSel), workerArgs: "x" }, "legacy-conflict"],
      ["null の model との併用", { ...selBody(okSel), model: null }, "legacy-conflict"],
      ["崩れた選択と崩れた model", { ...selBody("codex"), model: 5 }, "malformed"],
      ["版違いと model", { ...selBody({ ...okSel, version: 3 }), model: "opus" }, "unsupported-version"],
      ["知らない plugin", selBody({ ...okSel, pluginId: "nope" }), "unknown-plugin"],
      ["知らない model", selBody({ ...okSel, modelId: "zzz" }), "unknown-model"],
    ];
    for (const [name, body, reason] of table) {
      const before = sent.length;
      await disp.handle(msg(body));
      assert.equal(sent.length, before + 1, `${name}: 失敗の知らせは 1 回`);
      assert.equal(sent.at(-1)!.to, "cap-1");
      assert.equal(sent.at(-1)!.body.status, "failed");
      assert.match(sent.at(-1)!.body.content, new RegExp(reason), name);
    }
    assert.equal(submitted, 0, "待ちに入れない");
    assert.equal(r.jobs.length, 0, "worker を作らない");
    assert.deepEqual(r.replies, []);
    // 正しい選択は待ちに入り、入力に agentSelection（版・pluginId・modelId・空の option）が載る。model は載らない
    await disp.handle(msg(selBody(okSel)));
    assert.equal(submitted, 1);
    assert.equal(sent.length, table.length);
    assert.deepEqual(r.jobs[0]!.input.agentSelection, { version: 1, pluginId: "codex", modelId: "m1", agentOptions: {} });
    assert.equal(r.jobs[0]!.input.model, undefined);
    // 能力を持たない server: 選択つきは断る。選択なしは今まで通り
    r.d.capabilities = undefined;
    await disp.handle(msg(selBody(okSel)));
    assert.equal(sent.length, table.length + 1);
    await disp.handle(msg(launchBody));
    assert.equal(submitted, 2);
    assert.equal(r.jobs[1]!.input.agentSelection, undefined);
    assert.equal(r.jobs[1]!.input.model, "opus[1m]");
  } finally {
    await r.cleanup();
  }
});

test("dispatcher: server-info の workerCapabilities はそのまま載る（能力が無い時は載せない）", async () => {
  const r = await drig("0.7.1");
  try {
    r.d.capabilities = () => CAPS;
    await createDispatcher(r.d).handle(msg({ protocol: "bantou", callType: "status", order: "server-info" }));
    assert.deepEqual((JSON.parse(r.replies[0]!.text) as { workerCapabilities: unknown }).workerCapabilities, CAPS);
  } finally {
    await r.cleanup();
  }
});

test("daemon: 起動時に Kuroco の SDK へ、workspace の下の置き場と許す配布元の関数を設定する（資格は渡さない）", async () => {
  const dir = await mkdtemp(join(tmpdir(), "bantou-daemon-kuroco-sdk-"));
  try {
    const got: { manifestPath: string; agentsDir: string; allowedOrigins: unknown }[] = [];
    const d = await startDaemon(await daemonConfig(dir), { machineId: () => "m", startMcp: stubMcp, createClient: fakeClientFactory({}).create, configureKuroco: (p) => void got.push(p) });
    await d.stop();
    assert.equal(got.length, 1);
    const p = got[0]!;
    assert.equal(p.manifestPath, join(dir, "ws", "kuroco-sdk", "agents.json"));
    assert.equal(p.agentsDir, join(dir, "ws", "kuroco-sdk", "agents"));
    assert.deepEqual(Object.keys(p).sort(), ["agentsDir", "allowedOrigins", "logger", "manifestPath"]);
    assert.equal(typeof p.allowedOrigins, "function");
    assert.deepEqual((p.allowedOrigins as () => readonly string[])(), []);
    await assert.rejects(access(join(dir, "ws", "kuroco-sdk")));
  } finally {
    dropStateStore(join(dir, "ws"));
    await rm(dir, { recursive: true, force: true });
  }
});

// ---- 2.6.1 起動の断り: version 2 の選択の launch を断る時だけ、failed の report に request-id と refusal-reason が対で載る ----
test("dispatcher: version 2 の選択を受けない server は、断りに request-id と refusal-reason（unsupported）を載せる。version 1・requestId 無しの断りには載せない", async () => {
  const r = await drig();
  try {
    const sent: Array<{ to: string; body: Record<string, unknown> }> = [];
    r.d.sendToCap = async (to, body) => void sent.push({ to, body });
    r.d.capabilities = () => CAPS;
    const disp = createDispatcher(r.d);
    const v2 = { version: 2, pluginId: "codex", modelId: "m1", pluginVersion: "1.0.0", catalogRevision: 3 };
    // 能力に launchSchemaVersions の 2 が無い: 断りは 1 回で、欄が 2 つとも載る。content の文は今まで通り
    await disp.handle(msg(selBody(v2, { requestId: "req-v2" })));
    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.to, "cap-1");
    assert.equal(sent[0]!.body.status, "failed");
    assert.match(String(sent[0]!.body.content), /^worker を起こさなかった: agentSelection を受けられない/);
    assert.equal(sent[0]!.body["request-id"], "req-v2");
    assert.equal(sent[0]!.body["refusal-reason"], "unsupported");
    assert.deepEqual(readLaunchRefusal(sent[0]!.body), { requestId: "req-v2", reason: "unsupported" });
    // requestId の無い version 2（malformed）と、version 1 の断り（知らない plugin）には欄が載らない
    await disp.handle(msg(selBody(v2)));
    await disp.handle(msg(selBody({ ...okSel, pluginId: "nope" })));
    assert.equal(sent.length, 3);
    for (const s of sent.slice(1)) {
      assert.equal(s.body.status, "failed");
      assert.equal(Object.hasOwn(s.body, "request-id"), false);
      assert.equal(Object.hasOwn(s.body, "refusal-reason"), false);
      assert.equal(readLaunchRefusal(s.body), undefined);
    }
    assert.equal(r.jobs.length, 0, "worker を作らない");
    // 2 を載せた server: version 2 の選択は作り直さずに入力へ載り、断りは増えない
    r.d.capabilities = () => ({ ...CAPS, launchSchemaVersions: [1, 2] });
    await disp.handle(msg(selBody(v2, { requestId: "req-ok" })));
    assert.equal(sent.length, 3);
    assert.equal(r.jobs.length, 1);
    assert.deepEqual(r.jobs[0]!.input.agentSelection, v2);
    // version 2 の launch の requestId は job の入力へ渡る（断りの request-id の鍵）
    assert.equal(r.jobs[0]!.input.requestId, "req-ok");
    // version 1 の選択の launch は requestId を運ばない
    await disp.handle(msg(selBody(okSel, { requestId: "req-v1" })));
    assert.equal(r.jobs.length, 2);
    assert.equal(Object.hasOwn(r.jobs[1]!.input, "requestId"), false);
  } finally {
    await r.cleanup();
  }
});
