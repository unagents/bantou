/**
 * 契約の対話（#8）: start は発言を受けない・send は SendReceipt・ready まで待たせる・返事の後に event・interrupt の not_running・
 * cause: output・askId/description・hooks・起こし直しの notice・添付の断り方・stream の引数の golden（契約の入口 startInteractive から）。
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startInteractive, type InteractiveDeps } from "../../../src/plugins/claude/interactive.ts";
import type { AgentHandle, RunRequest, RuntimeEvent, ApprovalRequest } from "@agent-hand/bantou-agent-bridge/runtime";
import { testDeps } from "@agent-hand/bantou-agent-bridge/runtime/testing";
import { STREAM_CASES } from "./stream-args-cases.ts";

const SUP = fileURLToPath(new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url));
const SIMPLE = fileURLToPath(new URL("./fixtures/fake-claude-interactive.mjs", import.meta.url));
const TMP = mkdtempSync(join(tmpdir(), "claude-contract-"));
const HANG = join(TMP, "hang.mjs");
writeFileSync(HANG, "setInterval(() => {}, 1000);\n");
const handles: AgentHandle[] = [];
after(async () => { for (const h of handles) await h.close().catch(() => {}); rmSync(TMP, { recursive: true, force: true }); });

const until = async (f: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!f()) { if (Date.now() > end) throw new Error("timeout"); await new Promise((r) => setTimeout(r, 10)); }
};
function setup(o: { fake?: string; req?: Partial<RunRequest>; env?: Record<string, string>; deps?: Partial<InteractiveDeps> } = {}) {
  const events: RuntimeEvent[] = [];
  const h = startInteractive(
    { ...testDeps(), claudePath: process.execPath, prefixArgs: [o.fake ?? SUP], fs: { ...testDeps().fs, exists: async () => true }, initializeTimeoutMs: 3000, ...o.deps },
    { mode: "interactive", cwd: process.cwd(), profileRef: "p", modelValue: null, env: { PATH: process.env.PATH ?? "", ...o.env }, permissionPolicy: { mode: "default" }, input: { text: "" }, closeGraceMs: 500, ...o.req },
    new AbortController().signal,
  );
  handles.push(h);
  void (async () => { for await (const e of h.events) events.push(e); })();
  // normalizer の system/init の status（running）は最初の idle より前に出る。plugin の物は最初の idle から
  const states = () => events.flatMap((e) => (e.kind === "status" ? [e.state] : []));
  const afterIdle = () => { const i = events.findIndex((e) => e.kind === "status" && e.state === "idle"); return i < 0 ? [] : events.slice(i); };
  return { h, events, states, afterIdle };
}
const argvOf = (file: string): string[] => JSON.parse(readFileSync(file, "utf8")).argv;

test("stream の引数 golden 10 組: providerOptions.claude の値が 1 字も変わらず、契約の入口から引数になる", async () => {
  const golden = JSON.parse(readFileSync(new URL("./golden/stream-args.json", import.meta.url), "utf8")).stream as Record<string, string[]>;
  assert.equal(Object.keys(STREAM_CASES).length, 10);
  for (const [name, c] of Object.entries(STREAM_CASES)) {
    const out = join(TMP, `argv-${name}.json`);
    const claude: NonNullable<RunRequest["providerOptions"]>["claude"] = {};
    if (c.appendSystemPrompt !== undefined) claude.appendSystemPrompt = c.appendSystemPrompt as string;
    if (c.pluginDirs !== undefined) claude.pluginDirs = c.pluginDirs as string[];
    if (c.mcpConfig !== undefined) claude.mcpConfig = c.mcpConfig as string | null;
    if (c.settings !== undefined) claude.settings = c.settings as string | null;
    const t = setup({
      req: { permissionPolicy: { mode: (c.permissionMode as string | undefined) ?? "default" }, modelValue: (c.model as string | undefined) ?? null, ...(c.resume ? { resumeRef: c.resume as string } : {}), providerOptions: { claude } },
      env: { FAKE_ARGV_OUT: out },
    });
    await until(() => t.states().includes("idle"));
    // 契約の入口は permissionMode を常に渡す（PermissionPolicy.mode は必須）。case が持たない時だけ "default" が足される
    const want = c.permissionMode !== undefined ? golden[name] : [...golden[name].slice(0, 9), "--permission-mode", "default", ...golden[name].slice(9)];
    assert.deepEqual(argvOf(out), want, name);
    await t.h.close();
  }
});

test("send: accepted:true・queued・ref.uuid。ready 前の send は待たされ、返事の後に status: running が出る", async () => {
  const t = setup({ fake: SIMPLE });
  const r = await t.h.send({ text: "one" }); // initialize の前に呼ぶ（plugin が待たせる）
  assert.equal(r.accepted, true);
  assert.ok(r.accepted && r.queued === false && typeof r.ref?.uuid === "string" && r.ref.uuid.length > 0);
  assert.equal(r.accepted && r.started, undefined, "started は付けない（渡せた時に始まったと見なす）");
  // 返事を受けた時点で、その発言が原因の event（status: running）はまだ配られていない
  assert.equal(t.afterIdle().some((e) => e.kind === "status" && e.state === "running"), false);
  await until(() => t.events.some((e) => e.kind === "turn_end"));
  assert.ok(t.afterIdle().some((e) => e.kind === "status" && e.state === "running"));
});

test("send: busy 中の send は queued:true", async () => {
  const t = setup({ fake: SIMPLE });
  const a = await t.h.send({ text: "hold" });
  const b = await t.h.send({ text: "next" });
  assert.ok(a.accepted && !a.queued);
  assert.ok(b.accepted && b.queued);
});

test("send: 止めた後・起動できなかった run の send は accepted:false で決着する（待ちっぱなしにならない）", async () => {
  const t = setup({ fake: SIMPLE });
  await until(() => t.states().includes("idle"));
  await t.h.close();
  const r = await t.h.send({ text: "late" });
  assert.equal(r.accepted, false);
  const t2 = setup({ deps: { claudePath: "/nonexistent/claude", prefixArgs: [], fs: { ...testDeps().fs, exists: async () => false } } });
  const r2 = await t2.h.send({ text: "x" });
  assert.equal(r2.accepted, false);
});

test("send: ready にならない間は上限で accepted:false（timed_out）", async () => {
  const t = setup({ fake: SIMPLE, deps: { initializeTimeoutMs: 5000, sendWaitMs: 100, prefixArgs: [HANG] } });
  const r = await t.h.send({ text: "x" });
  assert.equal(r.accepted, false);
  assert.equal(!r.accepted && r.code, "timed_out");
});

test("cause: 出力だけで始まった turn にだけ cause:output。lifecycle と外から来た発言には付けない・自分の send にも付けない", async () => {
  const causes = async (env: Record<string, string>) => {
    const t = setup({ env });
    await until(() => t.afterIdle().some((e) => e.kind === "status" && e.state === "running"));
    await until(() => t.states().at(-1) === "idle");
    return t.afterIdle().flatMap((e) => (e.kind === "status" && e.state === "running" ? [e.cause ?? null] : []));
  };
  assert.deepEqual(await causes({ FAKE_SPONT: "output" }), ["output"]);
  for (const env of [{ FAKE_SPONT: "lifecycle" }, { FAKE_PEER: "1" }] as Record<string, string>[]) {
    const c = await causes(env);
    assert.ok(c.length >= 1 && c.every((x) => x === null), JSON.stringify([env, c]));
  }
  const t = setup({ fake: SIMPLE });
  await t.h.send({ text: "mine" });
  await until(() => t.events.some((e) => e.kind === "turn_end"));
  assert.deepEqual(t.afterIdle().flatMap((e) => (e.kind === "status" && e.state === "running" ? [e.cause ?? null] : [])), [null]);
});

test("発言の受け取りの合図（command_lifecycle、印は msg_lifecycle_v1）は、CLI が出す時だけ使う。知らない CLI でも発言・状態・終わりは同じ", async () => {
  const flow = async (env: Record<string, string>) => {
    const raw: string[] = [];
    const t = setup({ env, req: { hooks: { onRawLine: (l) => raw.push(l) } } });
    await until(() => t.states().at(-1) === "idle");
    const r = await t.h.send({ text: "hi" });
    assert.ok(r.accepted && !r.queued);
    await until(() => t.events.some((e) => e.kind === "turn_end") && t.states().at(-1) === "idle");
    await new Promise((res) => setTimeout(res, 30)); // 終わりの後に遅れて来る合図（completed）で、状態が戻らない事も見る
    const lines = raw.map((l) => JSON.parse(l) as { type?: string; response?: { response?: { capabilities?: string[] } } });
    return {
      advertised: lines.some((l) => l.response?.response?.capabilities?.includes("msg_lifecycle_v1")),
      signals: lines.filter((l) => l.type === "command_lifecycle").length,
      seen: t.afterIdle().flatMap((e) => (e.kind === "status" ? [`status:${e.state}${e.record ? ":record" : ""}`] : e.kind === "provider_session" || e.kind === "context" ? [] : [e.kind])),
    };
  };
  const known = await flow({ FAKE_ECHO: "1" });
  const unknown = await flow({ FAKE_CAPS: "none" });
  assert.deepEqual([known.advertised, known.signals], [true, 2]);
  assert.deepEqual([unknown.advertised, unknown.signals], [false, 0]);
  assert.deepEqual(known.seen, unknown.seen);
  assert.deepEqual(unknown.seen, ["status:idle", "status:running", "assistant_block", "turn_end", "status:idle"]);
});

test("askId は CLI の request_id を元にし、起こし直した後の子では重ならない。description を渡す", async () => {
  const seen: ApprovalRequest[] = [];
  const t = setup({ fake: SIMPLE, deps: { approval: async (r) => { seen.push(r); return { decision: "allow" }; } } });
  await t.h.send({ text: "ask" });
  await until(() => seen.length === 1);
  assert.equal(seen[0]!.askId, "r-1");
  await t.h.send({ text: "fail" });
  await until(() => t.events.some((e) => e.kind === "divider"));
  await until(() => t.states().filter((s) => s === "idle").length >= 2);
  await t.h.send({ text: "ask" });
  await until(() => seen.length === 2);
  assert.notEqual(seen[1]!.askId, seen[0]!.askId);
  assert.ok(seen[1]!.askId.startsWith("r-1"));
});

test("hooks: onSpawn（起こし直しの子も）・onExit・onRawLine が対話でも呼ばれる", async () => {
  const spawned: number[] = [];
  let exits = 0;
  const raw: string[] = [];
  const t = setup({ fake: SIMPLE, req: { hooks: { onSpawn: (p) => spawned.push(p.pid), onExit: () => { exits++; }, onRawLine: (l) => raw.push(l) } } });
  await t.h.send({ text: "echo1" });
  await until(() => t.events.some((e) => e.kind === "turn_end"));
  assert.equal(spawned.length, 1);
  assert.ok(raw.some((l) => l.includes("echo:echo1")));
  await t.h.send({ text: "fail" });
  await until(() => spawned.length === 2); // 起こし直しの子
  assert.equal(exits, 1);
  await t.h.close();
  assert.equal(exits, 2);
  assert.equal(spawned[0]! === spawned[1]!, false);
});

test("起こし直しの失敗・2 回目の終了は notice（code と文は center の今の物）の後に run_end", async () => {
  const t = setup({ fake: SIMPLE });
  await t.h.send({ text: "fail" });
  await until(() => t.events.some((e) => e.kind === "divider"));
  await until(() => t.states().filter((s) => s === "idle").length >= 2);
  await t.h.send({ text: "fail" });
  await until(() => t.events.some((e) => e.kind === "run_end"));
  const n = t.events.filter((e) => e.kind === "notice");
  assert.deepEqual(n.map((e) => e.kind === "notice" && [e.level, e.code, e.text]), [["error", "process_exited", "claude の process が止まりました"]]);
  assert.equal(t.events.at(-1)?.kind, "run_end");
  // 起こし直しの失敗
  const flag = join(TMP, "failflag");
  const t2 = setup({ env: { FAKE_CRASH_ON_RESUME: "1" } });
  await t2.h.send({ text: "crash" });
  await until(() => t2.events.some((e) => e.kind === "run_end"), 8000);
  const codes = t2.events.flatMap((e) => (e.kind === "notice" ? [e.code] : []));
  assert.ok(codes.includes("process_exited") || codes.includes("restart_failed"), codes.join(","));
  void flag; void writeFileSync;
});

test("添付: 読めない画像・大きすぎる画像は invalid_request で断り、claude へは何も書かない。sent-log 用に uuid が ref に載る", async () => {
  const out = join(TMP, "user.jsonl");
  const t = setup({ env: { FAKE_USER_OUT: out } });
  const bad = { ref: { id: "gone.png" }, path: join(TMP, "gone.png"), image: true };
  await assert.rejects(() => t.h.send({ text: "x", attachments: [bad] }), (e: unknown) => (e as { code?: string }).code === "invalid_request" && /添付に無い/.test((e as Error).message));
  const big = join(TMP, "big.png");
  writeFileSync(big, Buffer.alloc(2000));
  const t2 = setup({ env: { FAKE_USER_OUT: out }, deps: { maxImageBytes: 1000 } });
  await assert.rejects(() => t2.h.send({ text: "x", attachments: [{ ref: { id: "big.png" }, path: big, image: true }] }), (e: unknown) => (e as { code?: string }).code === "invalid_request" && /大きすぎる/.test((e as Error).message));
  const ok = await t.h.send({ text: "plain" });
  assert.ok(ok.accepted && ok.ref?.uuid);
  await until(() => { try { return readFileSync(out, "utf8").includes("plain"); } catch { return false; } });
  const lines = readFileSync(out, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(lines.length, 1);
  assert.equal(lines[0].uuid, ok.ref!.uuid);
});

test("許可: remember は suggestions を updatedPermissions に・description が届く。answer は label を \", \" でつないだ答えに組み直す", async () => {
  const o1 = join(TMP, "ask-sg.json");
  const seen: ApprovalRequest[] = [];
  const t = setup({ env: { FAKE_ASK_OUT: o1 }, deps: { approval: async (r) => { seen.push(r); return { decision: "allow", remember: true }; } } });
  await t.h.send({ text: "ask-sg" });
  await until(() => { try { return readFileSync(o1, "utf8") !== ""; } catch { return false; } });
  const resp = JSON.parse(readFileSync(o1, "utf8")).response;
  assert.equal(resp.behavior, "allow");
  assert.deepEqual(resp.updatedPermissions, seen[0]!.suggestions);
  assert.equal(seen[0]!.description, "list files");
  const o2 = join(TMP, "ask-q.json");
  const t2 = setup({ env: { FAKE_ASK_OUT: o2 }, deps: { approval: async () => ({ decision: "answer", answers: { Q1: ["a", "b"], Q2: "c" } }) } });
  await t2.h.send({ text: "ask-q" });
  await until(() => { try { return readFileSync(o2, "utf8") !== ""; } catch { return false; } });
  const r2 = JSON.parse(readFileSync(o2, "utf8")).response;
  assert.equal(r2.behavior, "allow");
  assert.deepEqual(r2.updatedInput.answers, { Q1: "a, b", Q2: "c" });
  assert.equal(r2.updatedInput.questions.length, 2);
});

test("context: 答えを待つ間に次の turn の問いが出たら、古い答えは捨てて新しい答えだけを出す", async () => {
  const t = setup({ env: { FAKE_CTX_DELAY_MS: "300" } });
  await t.h.send({ text: "a" });
  await until(() => t.events.some((e) => e.kind === "turn_end"));
  await t.h.send({ text: "b" });
  await until(() => t.events.some((e) => e.kind === "context"), 3000);
  await new Promise((r) => setTimeout(r, 700));
  const ctx = t.events.flatMap((e) => (e.kind === "context" ? [e.totalTokens] : []));
  assert.deepEqual(ctx, [2000]);
});

test("closeRunning: 終わりの知らせの来ない task は、終わる時に stopped の notification で閉じてから run_end", async () => {
  const t = setup();
  await t.h.send({ text: "task" });
  await until(() => t.events.some((e) => e.kind === "task" && e.phase === "started"));
  await t.h.close();
  await until(() => t.events.some((e) => e.kind === "run_end"));
  const i = t.events.findIndex((e) => e.kind === "task" && e.phase === "notification" && e.taskStatus === "stopped");
  assert.ok(i >= 0 && i < t.events.findIndex((e) => e.kind === "run_end"));
});
