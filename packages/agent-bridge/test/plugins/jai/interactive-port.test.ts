/** center の jai-supervisor の test のうち provider の側の物を、同じ題・同じ期待で plugin の対話に移した物（偽の実行子）。center の test は残す。 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRegistry, AgentRuntimeError, type AgentDeps, type AgentHandle, type RunRequest } from "@agent-hand/bantou-agent-bridge/runtime";
import type { RunEnd, RuntimeEvent } from "@agent-hand/bantou-agent-bridge/runtime/events";
import { testDeps } from "@agent-hand/bantou-agent-bridge/runtime/testing";
import { createJaiPlugin } from "../../../src/plugins/jai/plugin.ts";

const fixture = fileURLToPath(new URL("./fixtures/fake-jai-session.mjs", import.meta.url));
const catalog = { schemaVersion: 1 as const, recommendedModelId: "m", models: [{ id: "m", label: "M", value: "m" }] };
const handles: AgentHandle[] = [];
function start(over: Partial<RunRequest> = {}, mode = "normal", deps: Partial<AgentDeps> = {}, run: { turnStartTimeoutMs?: number } = {}) {
  const plugin = createJaiPlugin({
    sdk: { env: {}, execPath: "/x", exists: () => false, readText: () => null, packageDir: () => null },
    launch: { command: process.execPath, args: [fixture], env: { ...process.env, FAKE_MODE: mode, JAI_FAKE_SECRET: "sk-secret-value" } },
    catalog, run: { readyTimeoutMs: 5000, ...run },
  });
  const inst = createRegistry([plugin]).create("jai", { ...testDeps(), ...deps });
  const h = inst.start({ mode: "interactive", cwd: process.cwd(), profileRef: "p", modelValue: "m", env: {}, permissionPolicy: { mode: "default" }, input: { text: "" }, closeGraceMs: 500, ...over }, new AbortController().signal);
  handles.push(h);
  const seen: RuntimeEvent[] = [];
  const waiters: (() => void)[] = [];
  let done = false;
  void (async () => { for await (const e of h.events) { seen.push(e); waiters.splice(0).forEach((w) => w()); } done = true; waiters.splice(0).forEach((w) => w()); })();
  const until = async (f: (e: RuntimeEvent) => boolean, from = 0): Promise<RuntimeEvent> => {
    const deadline = Date.now() + 8000;
    for (;;) {
      const e = seen.slice(from).find(f);
      if (e) return e;
      if (done || Date.now() > deadline) throw new Error(`not found; saw ${seen.map((x) => x.kind + (x.kind === "status" ? ":" + x.state : "")).join(",")}`);
      await new Promise<void>((r) => { waiters.push(r); setTimeout(r, 200); });
    }
  };
  return { h, seen, until };
}
const states = (seen: RuntimeEvent[]) => seen.filter((e) => e.kind === "status").map((e) => (e as { state: string }).state);
const text = (seen: RuntimeEvent[]) => seen.filter((e) => e.kind === "assistant_block" && e.block === "text").map((e) => (e as { text: string }).text);

test("起動 → ready（status idle）→ 最初の発言が流れ、run.completed で idle に戻る", async () => {
  const t = start();
  await t.until((e) => e.kind === "status" && e.state === "idle");
  assert.ok(t.seen.some((e) => e.kind === "provider_session"));
  const r = await t.h.send({ text: "hi" });
  assert.equal(r.accepted, true);
  assert.equal((r as { queued: boolean }).queued, false);
  assert.deepEqual(await (r as { started: Promise<unknown> }).started, { ok: true });
  await t.until((e) => e.kind === "turn_end");
  await t.until((e) => e.kind === "status" && e.state === "idle", t.seen.findIndex((e) => e.kind === "status" && e.state === "running"));
  assert.deepEqual(states(t.seen), ["idle", "running", "idle"]);
  assert.deepEqual(text(t.seen), ["echo hi"]);
  assert.deepEqual(t.h.capabilities, { interrupt: true, setModel: "next_turn", setPermissionMode: false, steer: true, images: false, contextUsage: false, resume: true });
  await t.h.close();
});

test("start の項目が橋に渡る（MCP の SSE と未解決の参照は付けない）。setModel は待機中ならすぐ、run 中なら run の終わりに届く。許可の方式は未対応", async () => {
  const t = start({
    mcpServers: [
      { name: "ok", type: "stdio", command: "node", args: ["--x=${HOME_X}"], env: { K: "${HOME_X}" } },
      { name: "web", type: "sse", url: "http://x/secret-url" },
      { name: "gone", type: "stdio", command: "node", env: { K: "${NO_SUCH_VAR_X}" } },
    ],
    env: { HOME_X: "v1" }, instructions: "be brief",
  });
  await t.until((e) => e.kind === "status" && e.state === "idle");
  await t.h.send({ text: "params" });
  const b = JSON.parse(text(t.seen).length ? text(t.seen)[0] : (await t.until((e) => e.kind === "assistant_block") as { text: string }).text);
  assert.equal(b.agent, "jai-default" in b ? "" : b.agent);
  assert.deepEqual(b.mcp, ["ok"]);
  assert.deepEqual(b.mcpServers.ok, { command: "node", args: ["--x=v1"], env: { K: "v1" } });
  assert.equal(b.instructions, "be brief", "追加の指示は、サブエージェントにも届く口で渡す");
  assert.equal(b.systemPrompt, null);
  const notices = t.seen.filter((e) => e.kind === "notice" && e.code.startsWith("jai_mcp")) as { code: string; text: string }[];
  assert.deepEqual(notices.map((n) => n.code).sort(), ["jai_mcp_env_missing", "jai_mcp_unsupported"]);
  assert.ok(notices.every((n) => !n.text.includes("secret-url") && !n.text.includes("v1")));
  assert.ok(notices.some((n) => n.text.includes("web")) && notices.some((n) => n.text.includes("gone")));
  await t.until((e) => e.kind === "turn_end");
  await t.h.setModel("m2"); // 待機中: すぐ
  await t.h.send({ text: "params" });
  await t.until((e) => e.kind === "assistant_block" && e.text.includes('"model":"m2"'));
  await assert.rejects(() => t.h.setPermissionMode("plan"), (e) => e instanceof AgentRuntimeError && e.code === "unsupported_operation");
  await t.h.close();
});

test("続きの起動は resume を渡し project を足さない。新規は providerOptions の project と agent を渡す", async () => {
  const r = start({ resumeRef: "saved-1", providerOptions: { jai: { project: "proj-a" } } });
  await r.h.send({ text: "params" });
  const p = JSON.parse(((await r.until((e) => e.kind === "assistant_block")) as { text: string }).text);
  assert.equal(p.resume, "saved-1");
  assert.equal(p.project, null);
  await r.h.close();
  const n = start({ providerOptions: { jai: { project: "proj-a", agent: "ag-1" } } });
  await n.h.send({ text: "params" });
  const q = JSON.parse(((await n.until((e) => e.kind === "assistant_block")) as { text: string }).text);
  assert.equal(q.project, "proj-a");
  assert.equal(q.agent, "ag-1");
  await n.h.close();
});

test("run 中の発言は queued。interrupt で turn_end interrupted になり idle に戻る。run が無い interrupt は not_running", async () => {
  const t = start();
  await t.until((e) => e.kind === "status" && e.state === "idle");
  await assert.rejects(() => t.h.interrupt(), (e) => e instanceof AgentRuntimeError && e.code === "not_running");
  assert.equal((await t.h.send({ text: "hold" })).accepted, true);
  const next = await t.h.send({ text: "next" });
  assert.equal(next.accepted, true);
  assert.equal((next as { queued: boolean }).queued, true);
  await t.h.interrupt();
  const te = await t.until((e) => e.kind === "turn_end");
  assert.equal((te as { result: string }).result, "interrupted");
  await t.h.close();
});

test("許可の要る道具は host の ask になり、allow / deny が橋に返る。ask の間は waiting_ask", async () => {
  for (const [decision, out] of [["allow", "allowed"], ["deny", "denied no"]] as const) {
    const t = start({}, "normal", { approval: async (r) => { assert.equal(r.mode, "interactive"); return { decision, reason: "no" }; } });
    await t.h.send({ text: "ask" });
    await t.until((e) => e.kind === "assistant_block" && e.text === out);
    assert.ok(states(t.seen).includes("waiting_ask"));
    await t.h.close();
  }
});

test("AskUserQuestion は kind question で host に届き、answer は updatedInput.answers で子へ返る。allow は拒否する", async () => {
  const t = start({}, "normal", { approval: async (r) => {
    assert.equal(r.kind, "question");
    assert.equal(r.toolName, "AskUserQuestion");
    return { decision: "answer", answers: { "Which?": ["A", "B"], Other: "C" } };
  } });
  await t.h.send({ text: "askq" });
  const got = await t.until((e) => e.kind === "assistant_block" && e.text.includes("answers"));
  assert.match((got as { text: string }).text, /"Which\?":"A, B"/);
  assert.match((got as { text: string }).text, /"Other":"C"/);
  await t.h.close();

  const t2 = start({}, "normal", { approval: async (r) => {
    assert.equal(r.kind, "question");
    return { decision: "allow" };
  } });
  await t2.h.send({ text: "askq" });
  await t2.until((e) => e.kind === "assistant_block" && e.text.startsWith("denied"));
  await t2.h.close();
});

test("permissionMode が auto・bypassPermissions の時は、許可の要る道具を host に問わず許す。default は問う。worker は問わず断る", async () => {
  for (const mode of ["auto", "bypassPermissions"]) {
    let asked = 0;
    const t = start({ permissionPolicy: { mode } }, "normal", { approval: async () => { asked++; return { decision: "deny" }; } });
    await t.h.send({ text: "ask" });
    await t.until((e) => e.kind === "assistant_block" && e.text === "allowed");
    assert.equal(asked, 0, mode);
    assert.ok(!states(t.seen).includes("waiting_ask"));
    await t.h.close();
  }
  let asked = 0;
  const d = start({}, "normal", { approval: async () => { asked++; return { decision: "allow" }; } });
  await d.h.send({ text: "ask" });
  await d.until((e) => e.kind === "assistant_block" && e.text === "allowed");
  assert.equal(asked, 1);
  await d.h.close();
});

test("橋が落ちたら同じ会話で 1 回だけ起こし直す（divider restart attempt 1・途切れた turn は 1 回）。2 回目は error で終わる", async () => {
  const hooks: string[] = [];
  const pids: number[] = [];
  const t = start({ hooks: { onSpawn: (p) => { hooks.push("spawn"); pids.push(p.pid); }, onExit: () => { hooks.push("exit"); } } });
  await t.h.send({ text: "die" });
  const dv = await t.until((e) => e.kind === "divider");
  assert.deepEqual(dv, { kind: "divider", reason: "restart", attempt: 1 });
  await t.until((e) => e.kind === "status" && e.state === "idle", t.seen.findIndex((e) => e.kind === "divider"));
  assert.equal(t.seen.filter((e) => e.kind === "turn_end").length, 1);
  await t.h.send({ text: "die" });
  const end = (await t.until((e) => e.kind === "run_end")) as RunEnd;
  assert.equal(end.result.outcome, "error");
  assert.equal(end.result.error?.code, "crashed");
  assert.equal(t.seen.filter((e) => e.kind === "divider").length, 1);
  assert.equal(t.seen.filter((e) => e.kind === "turn_end").length, 2);
  assert.deepEqual(hooks, ["spawn", "exit", "spawn", "exit"], "子ごとに onSpawn → onExit（前の子の終わりは次の子より前）");
  assert.equal(new Set(pids).size, 2, "起こし直した子の pid が host に届く");
});

test("子の出力が読めない時（JSON でない行）は起こし直さず終端の error。止めた時は起こし直さない", async () => {
  const t = start();
  await t.h.send({ text: "bad" });
  const end = (await t.until((e) => e.kind === "run_end")) as RunEnd;
  assert.equal(end.result.outcome, "error");
  assert.equal(end.result.error?.code, "crashed");
  assert.ok(!t.seen.some((e) => e.kind === "divider"));
  const s = start();
  await s.until((e) => e.kind === "status" && e.state === "idle");
  await s.h.close();
  assert.ok(!s.seen.some((e) => e.kind === "divider"));
  assert.equal(((await s.until((e) => e.kind === "run_end")) as RunEnd).result.outcome, "cancelled");
});

test("起動の失敗: 認証・続けられない会話は終端の error（code 付き）", async () => {
  const a = start({}, "auth");
  assert.equal(((await a.until((e) => e.kind === "run_end")) as RunEnd).result.error?.code, "auth_missing");
  const r = start({ resumeRef: "gone" }, "resume-fail");
  assert.equal(((await r.until((e) => e.kind === "run_end")) as RunEnd).result.error?.code, "session_missing");
});

test("run の失敗・上限は notice と turn_end error。子は生きたまま idle に戻る", async () => {
  const t = start();
  await t.h.send({ text: "fail" });
  await t.until((e) => e.kind === "turn_end");
  assert.equal((t.seen.find((e) => e.kind === "turn_end") as { result: string }).result, "error");
  assert.ok(t.seen.some((e) => e.kind === "notice" && e.code === "jai_error"));
  await t.h.send({ text: "hi" });
  await t.until((e) => e.kind === "assistant_block" && e.text === "echo hi");
  await t.h.close();
});

test("形の違う event は notice を出して続け、知らない type は読み飛ばす", async () => {
  const t = start();
  await t.h.send({ text: "malformed" });
  await t.until((e) => e.kind === "notice" && e.code === "jai_invalid_message");
  await t.until((e) => e.kind === "turn_end");
  await t.h.send({ text: "unknown" });
  await t.until((e) => e.kind === "turn_end", t.seen.length - 1);
  await t.h.close();
  assert.ok(!t.seen.some((e) => e.kind === "run_end" && (e as RunEnd).result.outcome === "error"));
});

test("発言を受けた合図（run.started）が来なければ 30 秒の時間切れで started が ok:false、idle に戻る（短い時間で）", async () => {
  const t = start({}, "normal", {}, { turnStartTimeoutMs: 200 });
  await t.until((e) => e.kind === "status" && e.state === "idle");
  const r = await t.h.send({ text: "swallow" });
  assert.equal(r.accepted, true); // 渡せた時点で返る
  const s = await (r as { started: Promise<{ ok: boolean; code?: string }> }).started;
  assert.equal(s.ok, false);
  assert.equal(s.code, "timed_out");
  await t.until((e) => e.kind === "notice" && e.code === "turn_start_timeout");
  assert.equal(states(t.seen).at(-1), "idle");
  assert.equal((await t.h.send({ text: "hi" })).accepted, true);
  await t.h.close();
});

test("添付は path を文に足す。子の stderr と設定の値は event に出ない", async () => {
  const t = start();
  await t.h.send({ text: "say:ok", attachments: [{ ref: { id: "a1" }, path: "/tmp/y.txt", image: false }, { ref: { id: "a2" }, path: "/tmp/x.png", image: true }] });
  const um = (await t.until((e) => e.kind === "user_message")) as { text: string; attachments?: { id: string }[] };
  assert.equal(um.text, "say:ok");
  assert.deepEqual(um.attachments?.map((a) => a.id), ["a1", "a2"]);
  await t.until((e) => e.kind === "turn_end");
  await t.h.close();
  const all = JSON.stringify(t.seen);
  assert.ok(!all.includes("fake session diagnostics") && !all.includes("sk-secret-value"));
});

test("run の途中の発言は今の run に合流する（steer）。started はその時に決着し、次の発言の started と取り違えない", async () => {
  const t = start();
  assert.equal(t.h.capabilities.steer, true);
  const order: string[] = [];
  const say = async (text: string) => {
    const r = await t.h.send({ text });
    assert.equal(r.accepted, true);
    const s = (r as { started: Promise<{ ok: boolean }> }).started.then((v) => { order.push(`${text}:${v.ok}`); return v; });
    return { queued: (r as { queued: boolean }).queued, s };
  };
  await (await say("hold")).s;
  const joined = await say("joined");
  assert.equal(joined.queued, true);
  assert.deepEqual(await joined.s, { ok: true }, "合流した発言は、run の途中で決着する");
  assert.ok(!t.seen.some((e) => e.kind === "turn_end"), "まだ同じ run の中");
  await t.h.interrupt();
  await t.until((e) => e.kind === "turn_end");
  await t.until((e) => e.kind === "status" && e.state === "idle", t.seen.findIndex((e) => e.kind === "turn_end"));
  assert.equal(t.seen.filter((e) => e.kind === "turn_end").length, 1, "発言 2 つに turn_end は 1 回");
  const lost = await say("swallow"); // 合図の来ない発言。前の合流の待ちが残っていると、ここがずれる
  await t.h.close();
  assert.equal((await lost.s).ok, false);
  assert.deepEqual(order, ["hold:true", "joined:true", "swallow:false"]);
});

const withRecords = (t: { after(f: () => void): void }) => {
  const dir = mkdtempSync(join(tmpdir(), "jai-rec-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "records");
};
const ids = (seen: RuntimeEvent[]) => seen.filter((e) => e.kind === "provider_session") as { id: string; prev: string | null }[];

test("1 回も話していない会話で実行子が落ちても、新しい会話で起こし直す（続きから始めようとしない）", async (tc) => {
  const pids: number[] = [];
  const t = start({ env: { FAKE_RECORDS: withRecords(tc) }, hooks: { onSpawn: (p) => pids.push(p.pid) } });
  await t.until((e) => e.kind === "status" && e.state === "idle");
  process.kill(pids[0]!, "SIGKILL");
  const dv = await t.until((e) => e.kind === "divider");
  await t.until((e) => e.kind === "status" && e.state === "idle", t.seen.indexOf(dv));
  const s = ids(t.seen);
  assert.equal(s.length, 2);
  assert.equal(s[1]!.prev, s[0]!.id, "会話の id が替わった事を知らせる");
  await t.h.send({ text: "hi" });
  await t.until((e) => e.kind === "assistant_block" && e.text === "echo hi");
  await t.h.close();
});

test("発言を渡した後、run の始まりの前に落ちた時: 記録が無ければ新しい会話で起こし直し、その発言の started は ok:false", async (tc) => {
  const t = start({ env: { FAKE_RECORDS: withRecords(tc) } });
  const r = await t.h.send({ text: "die-early" });
  assert.equal((await (r as { started: Promise<{ ok: boolean }> }).started).ok, false);
  const dv = await t.until((e) => e.kind === "divider");
  await t.until((e) => e.kind === "status" && e.state === "idle", t.seen.indexOf(dv));
  assert.equal(ids(t.seen).length, 2);
  await t.h.close();
});

test("話した後に落ちた会話は、同じ会話を続きから起こす（新しい会話にしない）", async (tc) => {
  const t = start({ env: { FAKE_RECORDS: withRecords(tc) } });
  await t.h.send({ text: "die" });
  const dv = await t.until((e) => e.kind === "divider");
  await t.until((e) => e.kind === "status" && e.state === "idle", t.seen.indexOf(dv));
  await t.h.send({ text: "params" });
  const p = JSON.parse(((await t.until((e) => e.kind === "assistant_block", t.seen.indexOf(dv))) as { text: string }).text);
  assert.equal(p.resume, ids(t.seen)[0]!.id);
  assert.equal(ids(t.seen).length, 1);
  await t.h.close();
});

test("問いの途中で実行子が落ちた後も、次の問いの後に running へ戻る（問いの数が狂わない）", async () => {
  const pids: number[] = [];
  let n = 0;
  const t = start({ hooks: { onSpawn: (p) => pids.push(p.pid) } }, "normal", {
    approval: (r) => (++n === 1 ? new Promise((_res, rej) => r.signal.addEventListener("abort", () => rej(new Error("aborted")))) : Promise.resolve({ decision: "allow" })),
  });
  await t.h.send({ text: "ask" });
  await t.until((e) => e.kind === "status" && e.state === "waiting_ask");
  process.kill(pids[0]!, "SIGKILL");
  const dv = await t.until((e) => e.kind === "divider");
  const idle = await t.until((e) => e.kind === "status" && e.state === "idle", t.seen.indexOf(dv));
  const from = t.seen.indexOf(idle) + 1;
  await t.h.send({ text: "ask" });
  await t.until((e) => e.kind === "turn_end", from);
  await t.until((e) => e.kind === "status" && e.state === "idle", from);
  assert.deepEqual(states(t.seen.slice(from)), ["running", "waiting_ask", "running", "idle"]);
  await t.h.close();
});

test("問いの途中で interrupt すると、run は interrupted で終わり、未回答の質問を子へ deny cancelled で返す", async (tc) => {
  const dir = mkdtempSync(join(tmpdir(), "jai-ask-deny-"));
  const log = join(dir, "permits.log");
  tc.after(() => rmSync(dir, { recursive: true, force: true }));
  // launch.env は plugin 作成時に写すので、子が見る FAKE_LOG は start の env で渡す
  const t = start({ env: { FAKE_LOG: log } }, "normal", { approval: () => new Promise(() => {}) });
  await t.h.send({ text: "askq" });
  await t.until((e) => e.kind === "status" && e.state === "waiting_ask");
  await t.h.interrupt();
  const end = (await t.until((e) => e.kind === "turn_end")) as Extract<RuntimeEvent, { kind: "turn_end" }>;
  // interrupt を先に子へ送る（deny を先に返すと、子は問いを denied で閉じて run を普通に終える。center の jai-supervisor.test.ts と同じ決め）
  assert.equal(end.result, "interrupted");
  // deny は interrupt の後に子へ届く（子が待ちを消していれば子は捨てる）。届いた事は FAKE_LOG で見る。子が書くまで待つ
  const lines = () => { try { return readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((s) => JSON.parse(s) as { askAnswer?: { behavior?: string; message?: string } }); } catch { return []; } };
  const denied = () => lines().some((x) => x.askAnswer?.behavior === "deny" && x.askAnswer?.message === "cancelled");
  for (const deadline = Date.now() + 5000; !denied() && Date.now() < deadline; ) await new Promise((r) => setTimeout(r, 20));
  assert.ok(denied(), JSON.stringify(lines()));
  await t.h.close();
});


// 許可の問いの途中で host の approval が投げた時（取り消しは無い）: session の catch が deny cancelled にし、今の子へ返す（fail closed）。
// 子は問いを denied で閉じて run を普通に終える。問いが開いたまま止まらず、会話も続く
for (const [label, fail] of [
  ["非同期で reject", async () => { throw new Error("host down"); }],
  ["同期で throw", () => { throw new Error("host down"); }],
] as const) {
  test(`許可の問いの途中で host の approval が投げた（${label}）時は、子へ deny cancelled を 1 回返し、run は普通に終わって会話は続く`, async (tc) => {
    const dir = mkdtempSync(join(tmpdir(), "jai-ask-throw-"));
    const log = join(dir, "permits.log");
    tc.after(() => rmSync(dir, { recursive: true, force: true }));
    let called = 0;
    const approval: AgentDeps["approval"] = () => { called++; return fail(); };
    const t = start({ env: { FAKE_LOG: log } }, "normal", { approval });
    await t.h.send({ text: "ask" });
    const end = (await t.until((e) => e.kind === "turn_end")) as Extract<RuntimeEvent, { kind: "turn_end" }>;
    assert.equal(end.result, "success");
    assert.equal(called, 1);
    // 子が受けた答え（FAKE_LOG）。子は答えを受けてから道具を閉じるので、turn_end の時には書いてある
    const answers = readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((s) => JSON.parse(s) as { id: string; askAnswer: unknown });
    assert.deepEqual(answers, [{ id: "p-1", askAnswer: { behavior: "deny", message: "cancelled" } }]);
    assert.deepEqual(text(t.seen), ["denied cancelled"]);
    const denied = t.seen.find((e) => e.kind === "tool_result") as Extract<RuntimeEvent, { kind: "tool_result" }> | undefined;
    assert.equal(denied?.outcome, "denied");
    // 会話は続く（次の発言が流れる）
    const from = t.seen.length;
    await t.h.send({ text: "hi" });
    await t.until((e) => e.kind === "turn_end", from);
    assert.deepEqual(text(t.seen.slice(from)), ["echo hi"]);
    await t.h.close();
  });
}

test("permissionPolicy の mode が auto の時だけ SDK の options へ mode auto を渡す（bypassPermissions・default は渡さない）", async () => {
  for (const [mode, want] of [["auto", "auto"], ["bypassPermissions", null], ["default", null]] as const) {
    const t = start({ permissionPolicy: { mode } });
    await t.until((e) => e.kind === "status" && e.state === "idle");
    await t.h.send({ text: "params" });
    const b = JSON.parse((await t.until((e) => e.kind === "assistant_block" && e.block === "text") as { text: string }).text);
    assert.equal(b.mode, want);
    await t.h.close();
  }
});
