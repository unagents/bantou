import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { type InteractiveDeps } from "../../../src/plugins/claude/interactive.ts";
import { startWith } from "./helpers/start-with.ts";
import type { RunRequest, RuntimeEvent, RunEnd } from "@agent-hand/bantou-agent-bridge/runtime";
import { testDeps } from "@agent-hand/bantou-agent-bridge/runtime/testing";

const FAKE = fileURLToPath(new URL("./fixtures/fake-claude-interactive.mjs", import.meta.url));
const mk = (over: Partial<InteractiveDeps> = {}): InteractiveDeps => ({ ...testDeps(), claudePath: process.execPath, prefixArgs: [FAKE], ...over, fs: { ...testDeps().fs, exists: async () => true } });
const req = (over: Partial<RunRequest> = {}): RunRequest => ({ mode: "interactive", cwd: process.cwd(), profileRef: "p", modelValue: null, env: { PATH: process.env.PATH ?? "" }, permissionPolicy: { mode: "default" }, input: { text: "hi" }, closeGraceMs: 500, ...over });
const texts = (e: RuntimeEvent[]) => e.flatMap((x) => (x.kind === "assistant_block" ? [x.text] : []));
async function until(h: { events: AsyncIterable<RuntimeEvent> }, pred: (e: RuntimeEvent) => boolean): Promise<RuntimeEvent[]> {
  const got: RuntimeEvent[] = [];
  for await (const e of h.events) { got.push(e); if (pred(e)) break; }
  return got;
}
const end = (e: RuntimeEvent[]) => (e.at(-1) as RunEnd).result;

test("新規: echo して close で cancelled 1 回", async () => {
  const h = startWith(mk(), req(), new AbortController().signal);
  const got = await until(h, (e) => e.kind === "turn_end");
  assert.deepEqual(texts(got), ["echo:hi"]);
  await h.send({ text: "two" });
  assert.deepEqual(texts(await until(h, (e) => e.kind === "turn_end")), ["echo:two"]);
  await h.close();
  const rest: RuntimeEvent[] = [];
  for await (const e of h.events) rest.push(e);
  assert.equal(rest.filter((e) => e.kind === "run_end").length, 1);
  assert.equal(end(rest).outcome, "cancelled");
  assert.equal(end(rest).providerSessionId, "sess-new");
});
test("resume: --resume が渡り、session id が続く", async () => {
  const h = startWith(mk(), req({ resumeRef: "abc" }), new AbortController().signal);
  await until(h, (e) => e.kind === "turn_end");
  await h.close();
  const rest: RuntimeEvent[] = [];
  for await (const e of h.events) rest.push(e);
  assert.equal(end(rest).providerSessionId, "abc");
});
test("断片に割れた行も 1 つの event になる", async () => {
  const h = startWith(mk(), req({ input: { text: "chunk" } }), new AbortController().signal);
  assert.deepEqual(texts(await until(h, (e) => e.kind === "turn_end")), ["chunked"]);
  await h.close();
});
test("crash は 1 回起こし直し、2 回目は crashed、session 無しは session_missing", async () => {
  // 起こし直した process は発言を知らない。もう 1 度 fail を送ると 2 回目の終了で終端の error
  const h = startWith(mk(), req({ input: { text: "fail" } }), new AbortController().signal);
  const got: RuntimeEvent[] = [];
  const it = h.events[Symbol.asyncIterator]();
  for (;;) { const r = await it.next(); if (r.done) break; got.push(r.value); if (r.value.kind === "divider") { setTimeout(() => void h.send({ text: "fail" }).catch(() => {}), 300); } }
  assert.equal(end(got).error?.code, "crashed");
  assert.equal(got.filter((e) => e.kind === "divider").length, 1);
  const h2 = startWith(mk(), req({ resumeRef: "missing" }), new AbortController().signal);
  const got2: RuntimeEvent[] = [];
  for await (const e of h2.events) got2.push(e);
  assert.equal(end(got2).error?.code, "session_missing");
});
test("D120: 前の起動の古い stderr（model foo not found）を、後の無関係な crash に付けない", async () => {
  const h = startWith(mk(), req({ modelValue: "foo", input: { text: "failmsg:model foo not found" } }), new AbortController().signal);
  const got: RuntimeEvent[] = [];
  const it = h.events[Symbol.asyncIterator]();
  for (;;) { const r = await it.next(); if (r.done) break; got.push(r.value); if (r.value.kind === "divider") { setTimeout(() => void h.send({ text: "failmsg:Segmentation fault" }).catch(() => {}), 300); } }
  assert.equal(end(got).error?.code, "crashed");
  assert.ok(!/foo/.test(end(got).error?.message ?? ""), end(got).error?.message);
});
test("実行 file が無い: executable_missing", async () => {
  const h = startWith(mk({ claudePath: "/nonexistent/claude", prefixArgs: [], fs: { ...testDeps().fs, exists: async () => false } }), req(), new AbortController().signal);
  const got: RuntimeEvent[] = [];
  for await (const e of h.events) got.push(e);
  assert.equal(end(got).error?.code, "executable_missing");
});
test("許可: allow / deny が claude へ返る", async () => {
  for (const decision of ["allow", "deny"] as const) {
    const seen: string[] = [];
    const h = startWith(mk({ approval: async (r) => { seen.push(r.toolName); return { decision }; } }), req({ input: { text: "ask" } }), new AbortController().signal);
    const got = await until(h, (e) => e.kind === "turn_end");
    assert.ok(texts(got).includes(`got:${decision}`));
    assert.deepEqual(seen, ["Bash"]);
    await h.close();
  }
});
test("許可の取り消し: claude が取り消すと問いの signal が abort される", async () => {
  let aborted = false;
  let asked = () => {};
  const reached = new Promise<void>((r) => { asked = r; });
  const h = startWith(mk({ approval: (r) => new Promise((res) => (asked(), r.signal.addEventListener("abort", () => { aborted = true; res({ decision: "deny" }); }))) }), req({ input: { text: "ask-cancel" } }), new AbortController().signal);
  await reached; // 問いが届くまで（close は起動の途中でもすぐ止めるので、時間では待たない）
  await h.close();
  assert.equal(aborted, true);
});
test("割り込み・setModel は control で通る", async () => {
  const h = startWith(mk(), req(), new AbortController().signal);
  await until(h, (e) => e.kind === "turn_end");
  await assert.rejects(() => h.interrupt(), (e: unknown) => (e as { code?: string }).code === "not_running");
  await h.send({ text: "hold" });
  await h.interrupt();
  await h.setModel("opus");
  await h.close();
});
test("signal の abort で cancelled、子孫の process が残らない", async () => {
  const ac = new AbortController();
  const h = startWith(mk(), req({ input: { text: "grand" } }), ac.signal);
  const got = await until(h, (e) => e.kind === "turn_end");
  const pid = Number(texts(got)[0].split(":")[1]);
  process.kill(pid, 0);
  ac.abort();
  const rest: RuntimeEvent[] = [];
  for await (const e of h.events) rest.push(e);
  assert.equal(end(rest).outcome, "cancelled");
  const t0 = Date.now();
  let alive = true;
  while (alive && Date.now() - t0 < 6000) {
    try { process.kill(pid, 0); await new Promise((r) => setTimeout(r, 100)); } catch { alive = false; }
  }
  assert.equal(alive, false, "孫が残った");
});

test("is_error / 非 success subtype の result は provider_error（文は元のまま）、認証切れは auth_missing", async () => {
  for (const [text, code] of [["iserr:Prompt is too long", "provider_error"], ["errsub", "provider_error"], ["iserr:Please run /login", "auth_missing"], ["iserr:Claude usage limit reached", "provider_error"]] as const) {
    // 偽の CLI は result の後に自分で終わる。もう起こし直せない時の終端に、最後の turn の失敗の理由が残る
    const h = startWith(mk({ maxRestarts: 0 }), req({ input: { text } }), new AbortController().signal);
    const evs: RuntimeEvent[] = [];
    for await (const e of h.events) evs.push(e);
    await h.close();
    const r = end(evs);
    assert.equal(r.outcome, "error", text);
    assert.equal(r.error?.code, code, text);
    if (text.startsWith("iserr:")) assert.equal(r.error?.message, text.slice(6));
  }
});

test("D130: モデルの断りの result の後に終わる時、notice・run_end に提供元の文を出さず、決まった文を 1 回だけ出す", async () => {
  const provider = "There's an issue with the selected model (m-x). It may not exist or you may not have access to it. PROVIDERWORD";
  for (const modelValue of ["m-x", null] as const) {
    const h = startWith(mk({ maxRestarts: 0 }), req({ modelValue, input: { text: `iserr:${provider}` } }), new AbortController().signal);
    const evs: RuntimeEvent[] = [];
    for await (const e of h.events) evs.push(e);
    await h.close();
    const r = end(evs);
    assert.equal(r.outcome, "error");
    const notices = evs.flatMap((e) => (e.kind === "notice" && e.code === "process_exited" ? [e.text] : []));
    assert.equal(notices.length, 1);
    const all = JSON.stringify([notices, r.error]);
    assert.ok(!/PROVIDERWORD|selected model|may not exist/.test(all), all);
    const fixed = modelValue ? "claude がモデル「m-x」を使えないと答えた（見つからない）。session の設定でモデルを選び直す" : "claude がモデルを使えないと答えた。session の設定でモデルを選び直す";
    assert.equal(r.error?.message, fixed);
    assert.equal(notices[0], `claude の process が止まりました（${fixed}）`);
    assert.equal(notices[0]!.split(fixed).length - 1, 1);
  }
});

test("D132-1: モデルの断りの result は、run_end の finalText に提供元の文を残さない", async () => {
  const provider = "There's an issue with the selected model (m-x). It may not exist or you may not have access to it. PROVIDERWORD";
  for (const modelValue of ["m-x", null] as const) {
    const h = startWith(mk({ maxRestarts: 0 }), req({ modelValue, input: { text: `iserr:${provider}` } }), new AbortController().signal);
    const evs: RuntimeEvent[] = [];
    for await (const e of h.events) evs.push(e);
    await h.close();
    const r = end(evs);
    assert.equal(r.outcome, "error");
    assert.equal(r.finalText, undefined);
    assert.ok(!/PROVIDERWORD|selected model|may not exist/.test(JSON.stringify(evs.at(-1))));
  }
});

test("D132-2: モデルの断りの時、auth の判定は決まった文でなく result の元の文で行う（起動の値に login の語があっても auth_missing にしない）", async () => {
  const provider = "There's an issue with the selected model (m-x). It may not exist or you may not have access to it.";
  const h = startWith(mk({ maxRestarts: 0 }), req({ modelValue: "m-x please run /login", input: { text: `iserr:${provider}` } }), new AbortController().signal);
  const evs: RuntimeEvent[] = [];
  for await (const e of h.events) evs.push(e);
  await h.close();
  const r = end(evs);
  assert.equal(r.outcome, "error");
  assert.equal(r.error?.code, "provider_error");
  assert.match(r.error?.message ?? "", /を使えないと答えた/);
  // 元の文がログインの切れなら auth_missing のまま
  const h2 = startWith(mk({ maxRestarts: 0 }), req({ modelValue: "m-x", input: { text: "iserr:Not logged in · Please run /login" } }), new AbortController().signal);
  const evs2: RuntimeEvent[] = [];
  for await (const e of h2.events) evs2.push(e);
  await h2.close();
  assert.equal(end(evs2).error?.code, "auth_missing");
});
