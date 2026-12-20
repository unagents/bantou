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
const request = (over: Partial<RunRequest> = {}): RunRequest => ({ mode: "interactive", cwd: process.cwd(), profileRef: "p", modelValue: "m1", env: {}, permissionPolicy: { mode: "default" }, input: { text: "hi" }, ...over });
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
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

describe("codex interactive", () => {
  it("新規: thread/start → 最初の発言 → 返事。close で cancelled が 1 回、子は残らない", async () => {
    const e = env();
    const h = startInteractive(deps(), request({ env: e.env }), new AbortController().signal);
    const it = h.events[Symbol.asyncIterator](); const seen: RuntimeEvent[] = [];
    await until(it, seen, text("echo:hi"));
    assert.equal(seen[0].kind, "user_message");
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
    const h = startInteractive(deps(), request({ env: e.env, resumeRef: "th-old" }), new AbortController().signal);
    const it = h.events[Symbol.asyncIterator](); const seen: RuntimeEvent[] = [];
    await until(it, seen, text("echo:hi"));
    await h.close();
    assert.ok(lines(e.log).some((l) => l.method === "thread/resume" && l.params.threadId === "th-old"));
    assert.ok(!lines(e.log).some((l) => l.method === "thread/start"));
  });

  it("続けて 2 turn: turn が終わってからの発言は新しい turn/start", async () => {
    const e = env();
    const h = startInteractive(deps(), request({ env: e.env }), new AbortController().signal);
    const it = h.events[Symbol.asyncIterator](); const seen: RuntimeEvent[] = [];
    await until(it, seen, (x) => x.kind === "turn_end");
    await h.send({ text: "two" });
    await until(it, seen, text("echo:two"));
    await h.close();
    assert.equal(lines(e.log).filter((l) => l.method === "turn/start").length, 2);
  });

  it("送信中の追加の発言は turn/steer（expectedTurnId = 今の turn）", async () => {
    const e = env({ FAKE_STARTED: "1" });
    const h = startInteractive(deps(), request({ env: e.env, input: { text: "SLOW" } }), new AbortController().signal);
    const it = h.events[Symbol.asyncIterator](); const seen: RuntimeEvent[] = [];
    await until(it, seen, (x) => x.kind === "status");
    await h.send({ text: "more" });
    for (let i = 0; i < 100 && !lines(e.log).some((l) => l.method === "turn/steer"); i++) await new Promise((r) => setTimeout(r, 20));
    const steer = lines(e.log).find((l) => l.method === "turn/steer")!;
    assert.equal(steer.params.input[0].text, "more");
    assert.ok(steer.params.expectedTurnId);
    await until(it, seen, (x) => x.kind === "user_message" && x.text === "more" && x.queued === true);
    await h.close();
  });

  it("割り込み: turn/interrupt → turn_end(interrupted)。idle の時は何もしない", async () => {
    const e = env({ FAKE_STARTED: "1" });
    const h = startInteractive(deps(), request({ env: e.env, input: { text: "SLOW" } }), new AbortController().signal);
    const it = h.events[Symbol.asyncIterator](); const seen: RuntimeEvent[] = [];
    await until(it, seen, (x) => x.kind === "status");
    await h.interrupt();
    const end = await until(it, seen, (x) => x.kind === "turn_end") as any;
    assert.equal(end.result, "interrupted");
    await h.interrupt(); // idle
    await h.close();
  });

  it("許可: allow / deny は app-server の decision に、askId・toolName・mode・signal は approval に届く", async () => {
    for (const [decision, expected] of [["allow", "accept"], ["deny", "decline"]] as const) {
      const e = env();
      let got: any;
      const h = startInteractive(deps({ approval: async (r) => { got = r; return { decision }; } }), request({ env: e.env, input: { text: "ASK" } }), new AbortController().signal);
      const it = h.events[Symbol.asyncIterator](); const seen: RuntimeEvent[] = [];
      await until(it, seen, (x) => x.kind === "assistant_block" && x.text.startsWith("ask:"));
      assert.equal(got.toolName, "Bash"); assert.equal(got.mode, "interactive"); assert.ok(got.askId); assert.ok(got.signal instanceof AbortSignal);
      assert.deepEqual(lines(e.log).find((l) => l.askAnswer)!.askAnswer, { decision: expected });
      await h.close();
    }
  });

  it("質問の answers は問いの id に引き直して返る。remember は acceptForSession", async () => {
    const e = env();
    const h = startInteractive(deps({ approval: async () => ({ decision: "allow", answers: { "Pick?": ["a"] } } as any) }), request({ env: e.env, input: { text: "ASKQ" } }), new AbortController().signal);
    const it = h.events[Symbol.asyncIterator](); const seen: RuntimeEvent[] = [];
    await until(it, seen, (x) => x.kind === "assistant_block" && x.text.startsWith("ask:"));
    assert.deepEqual(lines(e.log).find((l) => l.askAnswer)!.askAnswer, { answers: { q1: { answers: ["a"] } } });
    await h.close();
    assert.deepEqual(decisionToAskReply({ decision: "allow", remember: true }), { decision: "allow", remember: true });
  });

  it("許可の取り消し: run を閉じると approval の signal が abort され、app-server には cancel が返る", async () => {
    const e = env();
    let sig: AbortSignal | undefined;
    const h = startInteractive(deps({ approval: (r) => { sig = r.signal; return new Promise(() => {}); } }), request({ env: e.env, input: { text: "ASKHANG" } }), new AbortController().signal);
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
      const h = startInteractive(deps(), request({ env: e.env }), new AbortController().signal);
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
      assert.ok(!("model" in starts[2].params) || starts[2].params.model === "");
      assert.ok(!lines(e.log).some((l) => l.method === "turn/steer"));
    });
  }

  it("turn の text が出てから turn/completed の前の send は turn/steer になる（turn/start ではない）", async () => {
    const e = env({ FAKE_SPLIT: "300" });
    const h = startInteractive(deps(), request({ env: e.env, input: { text: "MODEL" } }), new AbortController().signal);
    const it = h.events[Symbol.asyncIterator](); const seen: RuntimeEvent[] = [];
    await until(it, seen, text("model:m1"));
    await h.send({ text: "late" });
    const um = await until(it, seen, (x) => x.kind === "user_message" && x.text === "late") as any;
    assert.equal(um.queued, true);
    await until(it, seen, (x) => x.kind === "turn_end");
    await h.close();
    assert.equal(lines(e.log).filter((l) => l.method === "turn/start").length, 1);
    assert.equal(lines(e.log).filter((l) => l.method === "turn/steer").length, 1);
  });

  it("途中の crash: 1 回だけ thread/resume で起こし直し、divider(restart) が出て続けられる。孤児は残らない", async () => {
    const e = env();
    const h = startInteractive(deps(), request({ env: e.env, input: { text: "CRASH" } }), new AbortController().signal);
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
    const h = startInteractive(deps(), request({ env: e.env, input: { text: "DIE" } }), new AbortController().signal);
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
    const h = startInteractive(deps(), request({ env: e.env }), ac.signal);
    const it = h.events[Symbol.asyncIterator](); const seen: RuntimeEvent[] = [];
    await until(it, seen, text("echo:hi"));
    ac.abort();
    const end = await until(it, seen, (x) => x.kind === "run_end") as any;
    assert.equal(end.result.outcome, "cancelled");
  });
});
