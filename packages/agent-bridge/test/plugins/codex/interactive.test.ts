/**
 * codex の対話の 1 run（startInteractive）と session の test。本物の codex は起こさない。偽の app-server（fixtures/fake-interactive-app-server.mjs）を node で起こす。
 */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, after } from "node:test";
import { fileURLToPath } from "node:url";
import { AgentRuntimeError, type AgentPlugin, type RunRequest, type RuntimeEvent } from "@agent-hand/bantou-agent-bridge/runtime";
import { dummyManifest, runContractSuite } from "@agent-hand/bantou-agent-bridge/runtime/testing";
import { startInteractive, decisionToAskReply, type CodexInteractiveDeps } from "../../../src/plugins/codex/interactive.ts";
import { startCodexWorker } from "../../../src/plugins/codex/run.ts";

const FAKE = fileURLToPath(new URL("./fixtures/fake-interactive-app-server.mjs", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "codex-interactive-"));
after(() => rmSync(dir, { recursive: true, force: true }));
let n = 0;

function env(extra: Record<string, string> = {}) {
  const base = join(dir, `r${++n}`);
  return { state: base, log: `${base}.jsonl`, env: { PATH: process.env.PATH ?? "", FAKE_LOG: `${base}.jsonl`, FAKE_STATE: dir, ...extra } };
}
const deps = (over: Partial<CodexInteractiveDeps> = {}): CodexInteractiveDeps => ({ approval: async () => ({ decision: "deny" }), codexPath: process.execPath, prefixArgs: [FAKE], ...over });
const request = (over: Partial<RunRequest> = {}): RunRequest => ({ mode: "interactive", cwd: process.cwd(), profileRef: "p", modelValue: "m1", env: {}, permissionPolicy: { mode: "default" }, input: { text: "" }, ...over });
const lines = (f: string): Array<Record<string, any>> => (existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);

/** 条件に合う event が出るまで集める */
async function until(it: AsyncIterator<RuntimeEvent>, seen: RuntimeEvent[], pred: (e: RuntimeEvent) => boolean): Promise<RuntimeEvent> {
  for (;;) {
    const r = await it.next();
    assert.ok(!r.done, "events ended before the expected event");
    seen.push(r.value);
    if (pred(r.value)) return r.value;
  }
}
const text = (t: string) => (e: RuntimeEvent) => e.kind === "assistant_block" && e.text === t;
/** begin で起こした物。落ちた test の子も、最後に必ず止める */
const begun: { close(): Promise<void> }[] = [];
after(async () => { await Promise.all(begun.map((h) => h.close())); });
/** 起動して最初の発言を送る（interactive の start は発言を受けない） */
function begin(d: CodexInteractiveDeps, r: RunRequest, first = "hi", signal = new AbortController().signal) {
  const h = startInteractive(d, r, signal);
  begun.push(h);
  const rc = h.send({ text: first });
  rc.catch(() => {});
  return { h, rc };
}
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

describe("codex interactive", () => {
  it("新規: thread/start → 最初の発言 → 返事。close で cancelled が 1 回、子は残らない", async () => {
    const e = env();
    const { h } = begin(deps(), request({ env: e.env }));
    const it = h.events[Symbol.asyncIterator](); const seen: RuntimeEvent[] = [];
    await until(it, seen, text("echo:hi"));
    assert.deepEqual(seen.slice(0, 2).map((x) => x.kind), ["provider_session", "status"]); // user_message は Center が作る
    await h.close(); await h.close();
    const rest = await until(it, seen, (x) => x.kind === "run_end") as Extract<RuntimeEvent, { kind: "run_end" }>;
    assert.equal(rest.result.outcome, "cancelled");
    assert.equal(rest.result.providerSessionId, "th-1");
    assert.equal((await it.next()).done, true);
    const ls = lines(e.log);
    assert.ok(ls.some((l) => l.method === "thread/start" && l.params.model === "m1" && l.params.approvalPolicy));
    const pid = ls.find((l) => l.spawn)!.spawn;
    assert.equal(alive(pid), false);
  });

  it("resume: resumeRef は thread/resume の threadId になる", async () => {
    const e = env();
    const { h } = begin(deps(), request({ env: e.env, resumeRef: "th-old" }));
    const it = h.events[Symbol.asyncIterator](); const seen: RuntimeEvent[] = [];
    await until(it, seen, text("echo:hi"));
    await h.close();
    assert.ok(lines(e.log).some((l) => l.method === "thread/resume" && l.params.threadId === "th-old"));
    assert.ok(!lines(e.log).some((l) => l.method === "thread/start"));
  });

  it("続けて 2 turn: turn が終わってからの発言は新しい turn/start", async () => {
    const e = env();
    const { h } = begin(deps(), request({ env: e.env }));
    const it = h.events[Symbol.asyncIterator](); const seen: RuntimeEvent[] = [];
    await until(it, seen, (x) => x.kind === "turn_end");
    await h.send({ text: "two" });
    await until(it, seen, text("echo:two"));
    await h.close();
    assert.equal(lines(e.log).filter((l) => l.method === "turn/start").length, 2);
  });

  it("送信中の追加の発言は turn/steer（expectedTurnId = 今の turn）。受け取りは queued:true と ref.thread", async () => {
    const e = env({ FAKE_STARTED: "1" });
    const { h, rc } = begin(deps(), request({ env: e.env }), "SLOW");
    const it = h.events[Symbol.asyncIterator](); const seen: RuntimeEvent[] = [];
    const r1 = await rc;
    assert.ok(r1.accepted);
    assert.deepEqual({ ...r1, started: undefined }, { accepted: true, queued: false, ref: { thread: "th-1" }, started: undefined });
    assert.deepEqual(await r1.started, { ok: true });
    await until(it, seen, (x) => x.kind === "status" && x.state === "running");
    const r2 = await h.send({ text: "more" });
    assert.ok(r2.accepted);
    assert.deepEqual({ ...r2, started: undefined }, { accepted: true, queued: true, ref: { thread: "th-1" }, started: undefined });
    assert.deepEqual(await r2.started, { ok: true });
    const steer = lines(e.log).find((l) => l.method === "turn/steer")!;
    assert.equal(steer.params.input[0].text, "more");
    assert.ok(steer.params.expectedTurnId);
    await h.close();
  });

  describe("turn/steer を断られた時（turn が終わった直後の追加の発言）", () => {
    const starts = (f: string) => lines(f).filter((l) => l.method === "turn/start").map((l) => l.params.input[0].text);
    const steers = (f: string) => lines(f).filter((l) => l.method === "turn/steer").map((l) => l.params.input[0].text);
    async function busy(extra: Record<string, string> = {}, d: Partial<CodexInteractiveDeps> = {}) {
      const e = env({ FAKE_STARTED: "1", ...extra });
      const { h, rc } = begin(deps(d), request({ env: e.env }), "SLOW");
      const it = h.events[Symbol.asyncIterator](); const seen: RuntimeEvent[] = [];
      const r1 = await rc;
      assert.ok(r1.accepted);
      await r1.started;
      await until(it, seen, (x) => x.kind === "status" && x.state === "running");
      /** turn の終わりの知らせが届くまで待つ */
      const idle = () => until(it, seen, (x) => x.kind === "status" && x.state === "idle");
      return { e, h, it, idle };
    }

    it("はっきり断られたら、turn/start で 1 回だけ送り直す。受け取り・started は 1 回で ok", async () => {
      const { e, h } = await busy();
      const r = await h.send({ text: "REFUSE" });
      assert.ok(r.accepted && r.started);
      assert.deepEqual(await r.started, { ok: true });
      assert.deepEqual(steers(e.log), ["REFUSE"]);
      assert.deepEqual(starts(e.log), ["SLOW", "REFUSE"]);
      await h.close();
    });

    it("断りの直後に新しい turn が始まっていても、送り直しは 1 回。続く発言は送り直しの後に出る（順を守る）", async () => {
      const { e, h } = await busy();
      const r = await h.send({ text: "REFUSE_NEW" });
      const r2 = await h.send({ text: "next" });
      assert.ok(r.accepted && r2.accepted);
      assert.deepEqual(await r.started, { ok: true });
      assert.deepEqual(await r2.started, { ok: true });
      assert.deepEqual(starts(e.log).filter((t) => t === "REFUSE_NEW"), ["REFUSE_NEW"]);
      // 続く発言は前の返事を待たずに出る（同じ turn への追加なので一緒に断られる）。届く順 = 受け付けられた最後の出し方の順
      const order = lines(e.log).filter((l) => l.method === "turn/steer" || l.method === "turn/start").map((l) => `${l.method}:${l.params.input[0].text}`);
      assert.ok(order.indexOf("turn/start:REFUSE_NEW") < order.lastIndexOf("turn/start:next"), order.join(","));
      assert.equal(order.filter((x) => x === "turn/start:next").length, 1, "送り直しは 1 回");
      await h.close();
    });

    it("3 つ続けて送った追加の発言が、終わった turn への追加として全部断られたら、頼んだ順に 1 回ずつ送り直す", async () => {
      const { e, h } = await busy();
      const rs = await Promise.all(["REFUSE", "b", "c"].map((text) => h.send({ text })));
      for (const r of rs) { assert.ok(r.accepted && r.started); assert.deepEqual(await r.started, { ok: true }); }
      assert.deepEqual(starts(e.log), ["SLOW", "REFUSE", "b", "c"]);
      await h.close();
    });

    for (const count of [1, 2, 3]) it(`3 つの追加の発言のうち、最初の ${count} つだけ断られたら、断られた物だけを頼んだ順に 1 回ずつ送り直す。どの発言も、届くのは 1 回`, async () => {
      const { e, h } = await busy({ FAKE_REFUSE_COUNT: String(count) });
      const names = ["a", "b", "c"];
      const rs = await Promise.all(names.map((text) => h.send({ text })));
      for (const r of rs) { assert.ok(r.accepted && r.started); assert.deepEqual(await r.started, { ok: true }); }
      assert.deepEqual(steers(e.log), names);
      assert.deepEqual(starts(e.log), ["SLOW", ...names.slice(0, count)]);
      await h.close();
    });

    it("追加の発言に答えないまま turn が終わったら、次の発言は、返事を 2 秒だけ待ってから出る。答えの無い発言は送り直さない", async () => {
      const { e, h, idle } = await busy({}, { rpcTimeoutMs: 10_000 }); // 返事を待ち続ければ、下の上限を越える長さ
      const silent = ["SILENT", "SILENT", "SILENT_END"].map((text) => h.send({ text }));
      for (const r of await Promise.all(silent)) assert.ok(r.accepted);
      await idle();
      const t0 = Date.now();
      const r = await h.send({ text: "next" });
      const ms = Date.now() - t0;
      assert.ok(r.accepted && r.started);
      assert.deepEqual(await r.started, { ok: true });
      assert.ok(ms >= 1_500 && ms < 8_000, `${ms}ms`);
      assert.deepEqual(steers(e.log), ["SILENT", "SILENT", "SILENT_END"]);
      assert.deepEqual(starts(e.log), ["SLOW", "next"]);
      await h.close();
    });

    it("追加の発言のすぐ後に中断したら、その発言が断られても、新しい turn で送り直さない", async () => {
      const { e, h } = await busy();
      const sent = h.send({ text: "REFUSE" });
      const stopped = h.interrupt();
      const r = await sent;
      await stopped;
      assert.ok(r.accepted && r.started);
      assert.equal((await r.started as { ok: boolean }).ok, false);
      assert.deepEqual(starts(e.log), ["SLOW"]);
      await h.close();
    });

    it("次の発言が前の返事を待つ間（走る turn は無い）に中断したら、待っていた発言は出さず、断りとして返す。中断の後の発言は待たずに出る", async () => {
      const { e, h, it, idle } = await busy({}, { rpcTimeoutMs: 600_000 });
      assert.ok((await h.send({ text: "SILENT_END" })).accepted);
      await idle();
      const waiting = ["next", "next2"].map((text) => h.send({ text }));
      await until(it, [], (x) => x.kind === "send_wait" && x.waiting); // 返事を待ち始めた
      await assert.rejects(h.interrupt(), (err: unknown) => err instanceof AgentRuntimeError && err.code === "not_running");
      for (const r of await Promise.all(waiting)) assert.equal(r.accepted, false);
      const r = await h.send({ text: "after" });
      assert.ok(r.accepted && r.started);
      assert.deepEqual(await r.started, { ok: true });
      assert.deepEqual(starts(e.log), ["SLOW", "after"]);
      await h.close();
    });

    it("別の code の断りは送り直さず、契約の失敗（started ok:false）", async () => {
      const { e, h } = await busy();
      const r = await h.send({ text: "REFUSE_OTHER" });
      assert.ok(r.accepted && r.started);
      const v = await r.started as any;
      assert.equal(v.ok, false);
      assert.equal(v.code, "provider_error");
      assert.deepEqual(starts(e.log), ["SLOW"]);
      await h.close();
    });

    it("答えない（時間切れ）時は、届いたか分からないので送り直さない", async () => {
      const { e, h } = await busy({}, { rpcTimeoutMs: 300 });
      const r = await h.send({ text: "SILENT" });
      assert.ok(r.accepted && r.started);
      const v = await r.started as any;
      assert.equal(v.ok, false);
      assert.deepEqual(steers(e.log), ["SILENT"]);
      assert.deepEqual(starts(e.log), ["SLOW"]);
      await h.close();
    });
  });

  it("相手が追加の発言に答えない間も、続く追加の発言・中断・モデルの変更は、頼んだ順にすぐ届く（返事を待たない）", async () => {
    const e = env({ FAKE_STARTED: "1" });
    const { h, rc } = begin(deps({ rpcTimeoutMs: 600_000 }), request({ env: e.env }), "SLOW"); // 答えを待てば test の時間切れになる長さ
    const first = await rc;
    assert.ok(first.accepted);
    await first.started; // turn の id が決まった
    const sends = [h.send({ text: "SILENT" }), h.send({ text: "b" }), h.send({ text: "c" })];
    await h.setModel("m2");
    await h.interrupt();
    for (const r of await Promise.all(sends)) assert.ok(r.accepted);
    const order = lines(e.log).filter((l) => /^turn\//.test(l.method ?? "")).map((l) => (l.method === "turn/interrupt" ? l.method : `${l.method}:${l.params.input[0].text}`));
    assert.deepEqual(order, ["turn/start:SLOW", "turn/steer:SILENT", "turn/steer:b", "turn/steer:c", "turn/interrupt"]);
    await h.close();
  });

  it("turn/start に答えが来なくても、turn/started で turn が分かれば、追加の発言を待たずに出す。画面の文も出る", async () => {
    const e = env();
    const { h, rc } = begin(deps({ rpcTimeoutMs: 5_000 }), request({ env: e.env }), "STARTED_ONLY"); // 答えを待てば、turn/start の時間切れの後の別の turn になる
    const it = h.events[Symbol.asyncIterator](); const seen: RuntimeEvent[] = [];
    assert.ok((await rc).accepted);
    const more = h.send({ text: "more" });
    await until(it, seen, text("途中の文"));
    const r = await more;
    assert.ok(r.accepted && r.started);
    assert.deepEqual(await r.started, { ok: true }); // 相手が受けた
    const order = lines(e.log).filter((l) => /^turn\//.test(l.method ?? "")).map((l) => `${l.method}:${l.params.input[0].text}`);
    assert.deepEqual(order, ["turn/start:STARTED_ONLY", "turn/steer:more"]);
    await h.close();
  });

  it("send は turn/start を出した所で受け取りを返し、失敗は started が ok:false・turn_start_failed と status idle は受け取りの後", async () => {
    const e = env();
    const h = startInteractive(deps(), request({ env: e.env }), new AbortController().signal);
    const it = h.events[Symbol.asyncIterator](); const seen: RuntimeEvent[] = [];
    await until(it, seen, (x) => x.kind === "status" && x.state === "idle");
    const r = await h.send({ text: "FAIL" });
    assert.ok(r.accepted && r.started, "渡せた = accepted。成否は started");
    assert.deepEqual(await r.started, { ok: false, code: "provider_error", reason: "boom" });
    const n = await until(it, seen, (x) => x.kind === "notice" && x.code === "turn_start_failed");
    assert.equal((n as any).level, "error");
    await until(it, seen, (x) => x.kind === "status" && x.state === "idle" && seen.filter((y) => y.kind === "status" && y.state === "idle").length >= 2);
    await h.close();
  });

  it("止めた時、決着していない started は ok:false で決着する（時間切れを待たない）", async () => {
    const e = env();
    const h = startInteractive(deps(), request({ env: e.env }), new AbortController().signal);
    const r = await h.send({ text: "NOREPLY" });
    assert.ok(r.accepted && r.started);
    let settled = false;
    void r.started.then(() => { settled = true; });
    await new Promise((res) => setTimeout(res, 100));
    assert.equal(settled, false, "turn/start の答えが無い間は決着しない（受け取りは先に返っている）");
    await h.close();
    const v = await Promise.race([r.started, new Promise((res) => setTimeout(() => res("hang"), 3000))]) as any;
    assert.equal(v.ok, false);
  });

  it("割り込み: turn/interrupt → turn_end(interrupted)。idle の時は何もしない", async () => {
    const e = env({ FAKE_STARTED: "1" });
    const { h, rc } = begin(deps(), request({ env: e.env }), "SLOW");
    const it = h.events[Symbol.asyncIterator](); const seen: RuntimeEvent[] = [];
    const rcv = await rc; // 渡せた = すぐ返る。turn/start の成功（started）= turn の id が分かる
    assert.ok(rcv.accepted && rcv.started);
    await rcv.started;
    await h.interrupt();
    const end = await until(it, seen, (x) => x.kind === "turn_end") as any;
    assert.equal(end.result, "interrupted");
    await until(it, seen, (x) => x.kind === "status" && x.state === "idle" && seen.filter((y) => y.kind === "status").length > 2);
    await assert.rejects(h.interrupt(), (err: unknown) => err instanceof AgentRuntimeError && err.code === "not_running"); // turn が無い
    await h.close();
  });

  it("許可: allow / deny は app-server の decision に、askId・toolName・mode・signal は approval に届く", async () => {
    for (const [decision, expected] of [["allow", "accept"], ["deny", "decline"]] as const) {
      const e = env();
      let got: any;
      const { h } = begin(deps({ approval: async (r) => { got = r; return { decision }; } }), request({ env: e.env }), "ASK");
      const it = h.events[Symbol.asyncIterator](); const seen: RuntimeEvent[] = [];
      await until(it, seen, (x) => x.kind === "assistant_block" && x.text.startsWith("ask:"));
      assert.equal(got.toolName, "Bash"); assert.equal(got.mode, "interactive"); assert.ok(got.askId); assert.ok(got.signal instanceof AbortSignal);
      assert.deepEqual(lines(e.log).find((l) => l.askAnswer)!.askAnswer, { decision: expected });
      await h.close();
    }
  });

  it("質問の answers は問いの id に引き直して返る。remember は acceptForSession", async () => {
    const e = env();
    const { h } = begin(deps({ approval: async () => ({ decision: "allow", answers: { "Pick?": ["a"] } } as any) }), request({ env: e.env }), "ASKQ");
    const it = h.events[Symbol.asyncIterator](); const seen: RuntimeEvent[] = [];
    await until(it, seen, (x) => x.kind === "assistant_block" && x.text.startsWith("ask:"));
    assert.deepEqual(lines(e.log).find((l) => l.askAnswer)!.askAnswer, { answers: { q1: { answers: ["a"] } } });
    await h.close();
    assert.deepEqual(decisionToAskReply({ decision: "allow", remember: true }), { decision: "allow", remember: true });
  });

  it("許可の取り消し: run を閉じると approval の signal が abort され、app-server には cancel が返る", async () => {
    const e = env();
    let sig: AbortSignal | undefined;
    const { h } = begin(deps({ approval: (r) => { sig = r.signal; return new Promise(() => {}); } }), request({ env: e.env }), "ASKHANG");
    const it = h.events[Symbol.asyncIterator](); const seen: RuntimeEvent[] = [];
    while (!sig) await new Promise((r) => setTimeout(r, 10));
    assert.equal(sig.aborted, false);
    await h.close();
    assert.equal(sig.aborted, true);
    await until(it, seen, (x) => x.kind === "run_end");
  });

  // 発言の text（item/completed）は turn/completed より先に届き得る。その間の send は turn/steer（busy）。
  // 次の turn/start を期待する test は、前の turn の turn_end を待ってから send する。FAKE_SPLIT はその順（text → 間 → turn/completed）を必ず作る。
  for (const split of ["0", "150"]) {
    it(`model の変更は次の turn/start に載る。null は載せない（agent message と turn/completed の間 ${split}ms）`, async () => {
      const e = env({ FAKE_SPLIT: split });
      const { h } = begin(deps(), request({ env: e.env }));
      const it = h.events[Symbol.asyncIterator](); const seen: RuntimeEvent[] = [];
      await until(it, seen, (x) => x.kind === "turn_end");
      await h.setModel("m2");
      await h.send({ text: "MODEL" });
      await until(it, seen, text("model:m2"));
      await until(it, seen, (x) => x.kind === "turn_end");
      await h.setModel(null);
      await h.send({ text: "MODEL" });
      await until(it, seen, text("model:"));
      await until(it, seen, (x) => x.kind === "turn_end");
      await h.close();
      const starts = lines(e.log).filter((l) => l.method === "turn/start");
      assert.equal(starts.length, 3);
      assert.equal(starts[1].params.model, "m2");
      assert.ok(!("model" in starts[2].params), "null の時は model の項目ごと載せない（空文字も不可）");
      assert.ok(!lines(e.log).some((l) => l.method === "turn/steer"));
    });
  }

  it("turn の text が出てから turn/completed の前の send は turn/steer になる（turn/start ではない）", async () => {
    const e = env({ FAKE_SPLIT: "300" });
    const { h } = begin(deps(), request({ env: e.env }), "MODEL");
    const it = h.events[Symbol.asyncIterator](); const seen: RuntimeEvent[] = [];
    await until(it, seen, text("model:m1"));
    const r = await h.send({ text: "late" });
    assert.ok(r.accepted);
    assert.equal(r.queued, true);
    await until(it, seen, (x) => x.kind === "turn_end");
    await h.close();
    assert.equal(lines(e.log).filter((l) => l.method === "turn/start").length, 1);
    assert.equal(lines(e.log).filter((l) => l.method === "turn/steer").length, 1);
  });

  it("途中の crash: 1 回だけ thread/resume で起こし直し、divider(restart) が出て続けられる。孤児は残らない", async () => {
    const e = env();
    const { h } = begin(deps(), request({ env: e.env }), "CRASH");
    const it = h.events[Symbol.asyncIterator](); const seen: RuntimeEvent[] = [];
    await until(it, seen, (x) => x.kind === "divider");
    await h.send({ text: "again" });
    await until(it, seen, text("echo:again"));
    await h.close();
    const ls = lines(e.log);
    assert.ok(ls.some((l) => l.method === "thread/resume" && l.params.threadId === "th-1"));
    for (const s of ls.filter((l) => l.spawn)) assert.equal(alive(s.spawn), false);
    rmSync(join(dir, "crashed"), { force: true });
  });

  it("2 回目の crash は run_end(error, crashed)", async () => {
    const e = env();
    const { h } = begin(deps(), request({ env: e.env }), "DIE");
    const it = h.events[Symbol.asyncIterator](); const seen: RuntimeEvent[] = [];
    await until(it, seen, (x) => x.kind === "divider");
    await h.send({ text: "DIE" }); // 起こし直した app-server も落ちる
    const end = await until(it, seen, (x) => x.kind === "run_end") as any;
    assert.equal(end.result.outcome, "error");
    assert.equal(end.result.error.code, "crashed");
    assert.equal(seen.filter((x) => x.kind === "divider").length, 1);
    await assert.rejects(h.send({ text: "x" }), (err: unknown) => err instanceof AgentRuntimeError && err.code === "run_closed");
    for (const s of lines(e.log).filter((l) => l.spawn)) assert.equal(alive(s.spawn), false);
  });

  it("起動できない: executable_missing", async () => {
    const h = startInteractive(deps({ codexPath: join(dir, "nope") }), request(), new AbortController().signal);
    const evs: RuntimeEvent[] = [];
    for await (const x of h.events) evs.push(x);
    assert.equal((evs.at(-1) as any).result.error.code, "executable_missing");
  });

  it("abort signal で停止: cancelled が 1 回", async () => {
    const e = env();
    const ac = new AbortController();
    const { h } = begin(deps(), request({ env: e.env }), "hi", ac.signal);
    const it = h.events[Symbol.asyncIterator](); const seen: RuntimeEvent[] = [];
    await until(it, seen, text("echo:hi"));
    ac.abort();
    const end = await until(it, seen, (x) => x.kind === "run_end") as any;
    assert.equal(end.result.outcome, "cancelled");
  });

  it("status: idle → running → idle（発言が起こした turn に cause は付かない）。capabilities は steer・images・model と権限は next_turn", async () => {
    const e = env({ FAKE_STARTED: "1" });
    const { h } = begin(deps(), request({ env: e.env }));
    assert.deepEqual(h.capabilities, { interrupt: true, setModel: "next_turn", setPermissionMode: "next_turn", steer: true, images: true, contextUsage: true, resume: true });
    const it = h.events[Symbol.asyncIterator](); const seen: RuntimeEvent[] = [];
    await until(it, seen, (x) => x.kind === "turn_end");
    await until(it, seen, (x) => x.kind === "status" && x.state === "idle" && seen.filter((y) => y.kind === "status").length === 3);
    assert.deepEqual(seen.filter((x) => x.kind === "status"), [{ kind: "status", state: "idle" }, { kind: "status", state: "running" }, { kind: "status", state: "idle" }]);
    assert.ok(seen.findIndex((x) => x.kind === "turn_end") < seen.map((x) => x.kind).lastIndexOf("status"), "turn_end は idle より前");
    await h.close();
  });

  it("status: 発言が無いのに相手が始めた turn は cause: output", async () => {
    const e = env({ FAKE_STARTED: "1", FAKE_AUTO: "1" });
    const h = startInteractive(deps(), request({ env: e.env }), new AbortController().signal);
    const it = h.events[Symbol.asyncIterator](); const seen: RuntimeEvent[] = [];
    await until(it, seen, (x) => x.kind === "status" && x.state === "running");
    assert.deepEqual(seen.at(-1), { kind: "status", state: "running", cause: "output" });
    await h.close();
  });

  it("status: 許可の問いの間は waiting_ask、答えた後は running。ask の kind・description が approval に届く", async () => {
    const e = env();
    let release!: () => void; let got: any;
    const h = startInteractive(deps({ approval: async (r) => { got = r; await new Promise<void>((res) => (release = res)); return { decision: "allow" }; } }), request({ env: e.env }), new AbortController().signal);
    const it = h.events[Symbol.asyncIterator](); const seen: RuntimeEvent[] = [];
    await h.send({ text: "ASK" });
    await until(it, seen, (x) => x.kind === "status" && x.state === "waiting_ask");
    assert.equal(got.kind, "permission"); assert.match(got.askId, /^codex-\d+-a1$/);
    release();
    await until(it, seen, (x) => x.kind === "status" && x.state === "running" && seen.some((y) => y.kind === "status" && y.state === "waiting_ask"));
    await h.close();
  });

  it("質問は kind: question。answers は配列のまま codex へ（answer の decision）", async () => {
    const e = env();
    let got: any;
    const h = startInteractive(deps({ approval: async (r) => { got = r; return { decision: "answer", answers: { "Pick?": ["a", "b"] } }; } }), request({ env: e.env }), new AbortController().signal);
    const it = h.events[Symbol.asyncIterator](); const seen: RuntimeEvent[] = [];
    await h.send({ text: "ASKQ" });
    await until(it, seen, (x) => x.kind === "assistant_block" && x.text.startsWith("ask:"));
    assert.equal(got.kind, "question");
    assert.deepEqual(lines(e.log).find((l) => l.askAnswer)!.askAnswer, { answers: { q1: { answers: ["a", "b"] } } });
    await h.close();
  });

  it("添付: 画像は localImage、ほかは path を文に足す", async () => {
    const e = env();
    const h = startInteractive(deps(), request({ env: e.env }), new AbortController().signal);
    const r = await h.send({ text: "see", attachments: [{ ref: { id: "1" }, path: "/t/x.png", image: true }, { ref: { id: "2" }, path: "/t/y.txt", image: false }] });
    if (r.accepted) await r.started;
    const ts = lines(e.log).find((l) => l.method === "turn/start")!;
    assert.deepEqual(ts.params.input, [{ type: "localImage", path: "/t/x.png" }, { type: "text", text: "see /t/y.txt ", text_elements: [] }]);
    await h.close();
  });

  it("権限 mode と writableRoots: thread/start の config に載り、次の turn/start の sandboxPolicy に載る", async () => {
    const e = env();
    const h = startInteractive(deps(), request({ env: e.env, permissionPolicy: { mode: "acceptEdits" }, providerOptions: { codex: { writableRoots: ["/ref"], workspaceWriteNetworkAccess: true } } }), new AbortController().signal);
    await h.setPermissionMode("acceptEdits");
    await assert.rejects(h.setPermissionMode("nope"), (err: unknown) => err instanceof AgentRuntimeError && err.code === "invalid_request");
    const r = await h.send({ text: "hi" });
    if (r.accepted) await r.started;
    const ls = lines(e.log);
    assert.deepEqual(ls.find((l) => l.method === "thread/start")!.params.config.sandbox_workspace_write.writable_roots, ["/ref"]);
    const sp = ls.find((l) => l.method === "turn/start")!.params.sandboxPolicy;
    assert.deepEqual([sp.type, sp.writableRoots, sp.networkAccess], ["workspaceWrite", ["/ref"], true]);
    await h.close();
  });

  it("resume: onResumed の後に、答えより前に来た知らせを流す", async () => {
    const e = env({ FAKE_PRE_RESUME: "1" });
    const order: string[] = [];
    const h = startInteractive(deps(), request({ env: e.env, resumeRef: "th-old", providerOptions: { codex: { onResumed: (_t: unknown, id: string) => { order.push(`resumed:${id}`); } } } }), new AbortController().signal);
    const it = h.events[Symbol.asyncIterator](); const seen: RuntimeEvent[] = [];
    await until(it, seen, text("pre-resume"));
    order.push("pre-resume event");
    assert.deepEqual(order, ["resumed:th-old", "pre-resume event"]);
    await h.close();
  });

  it("hooks: onSpawn・onExit（終端の前に 1 回）・onRawLine（対話でも呼ぶ）", async () => {
    const e = env();
    const calls: string[] = []; const raws: string[] = [];
    const h = startInteractive(deps(), request({ env: e.env, hooks: { onSpawn: (p) => calls.push(`spawn:${typeof p.pid}`), onExit: () => calls.push("exit"), onRawLine: (l) => raws.push(l) } }), new AbortController().signal);
    const it = h.events[Symbol.asyncIterator](); const seen: RuntimeEvent[] = [];
    await h.send({ text: "hi" });
    await until(it, seen, text("echo:hi"));
    await h.close();
    await until(it, seen, (x) => x.kind === "run_end");
    assert.deepEqual(calls, ["spawn:number", "exit"]);
    assert.ok(raws.some((l) => l.includes("turn/completed")));
  });

  it("起こし直し: divider{restart, attempt:1}、途切れた turn に interrupted を 1 回、終わりの来ない tool_call を閉じる。止めた時は起こし直さない", async () => {
    const e = env();
    const h = startInteractive(deps(), request({ env: e.env }), new AbortController().signal);
    const it = h.events[Symbol.asyncIterator](); const seen: RuntimeEvent[] = [];
    void h.send({ text: "TOOLCRASH" });
    await until(it, seen, (x) => x.kind === "divider");
    const k = seen.map((x) => x.kind);
    assert.deepEqual(seen.at(-1), { kind: "divider", reason: "restart", attempt: 1 });
    assert.equal(seen.filter((x) => x.kind === "turn_end" && x.result === "interrupted").length, 1);
    const tr = seen.find((x) => x.kind === "tool_result") as any;
    assert.equal(tr.toolUseId, "c1"); assert.equal(tr.outcome, "interrupted");
    assert.ok(k.indexOf("tool_call") < k.indexOf("tool_result") && k.indexOf("tool_result") < k.indexOf("divider"));
    await h.close();
    const n = lines(e.log).filter((l) => l.spawn).length;
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(lines(e.log).filter((l) => l.spawn).length, n, "close の後に起こし直さない");
    rmSync(join(dir, "crashed-tool"), { force: true });
  });

  it("起こし直しのたびに onSpawn を新しい pid で呼ぶ（plugin の段。包みを通さない）", async () => {
    const e = env();
    const pids: number[] = [];
    const h = startInteractive(deps(), request({ env: e.env, hooks: { onSpawn: (p) => pids.push(p.pid) } }), new AbortController().signal);
    const it = h.events[Symbol.asyncIterator](); const seen: RuntimeEvent[] = [];
    void h.send({ text: "TOOLCRASH" });
    await until(it, seen, (x) => x.kind === "divider");
    assert.equal(pids.length, 2, "最初の子と起こし直しの子");
    assert.notEqual(pids[0], pids[1]);
    assert.ok(pids.every((p) => Number.isInteger(p) && p > 0));
    await h.close();
    rmSync(join(dir, "crashed-tool"), { force: true });
  });

  it("start の直後の abort: app-server を起こさず、onSpawn も届かない（cancelled が 1 回）", async () => {
    const e = env();
    const ac = new AbortController(); const spawns: number[] = [];
    const h = startInteractive(deps(), request({ env: e.env, hooks: { onSpawn: (p) => spawns.push(p.pid) } }), ac.signal);
    ac.abort();
    const evs: RuntimeEvent[] = [];
    for await (const x of h.events) evs.push(x);
    assert.equal((evs.at(-1) as any).result.outcome, "cancelled");
    await new Promise((r) => setTimeout(r, 100));
    assert.deepEqual(spawns, []);
    assert.equal(lines(e.log).filter((l) => l.spawn).length, 0);
  });
});
