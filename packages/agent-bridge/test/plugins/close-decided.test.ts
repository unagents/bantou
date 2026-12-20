/**
 * 失敗の回答が「中断」にならない（Issue #8 の 2 段目）。終わる理由が決まってから run_end を出すまでの間に close が来ても、
 * 決めた理由（失敗）を残す。間は deferred で決める（固定の時間待ちを使わない）。決まりの本文は docs/design/agent-plugins.md「閉じる時」。
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startInteractive } from "../../src/plugins/claude/interactive.ts";
import { startClaudeStream } from "../../src/plugins/claude/stream-driver.ts";
import { guardHandle, type AgentHandle, type RunEnd, type RuntimeEvent } from "../../src/runtime/index.ts";
import { testDeps } from "@agent-hand/bantou-agent-bridge/runtime/testing";

const SUP = fileURLToPath(new URL("./claude/fixtures/fake-claude-supervisor.mjs", import.meta.url));
const TMP = mkdtempSync(join(tmpdir(), "close-decided-"));
const HANG = join(TMP, "hang.mjs");
writeFileSync(HANG, "setInterval(() => {}, 1000);\n");
after(() => rmSync(TMP, { recursive: true, force: true }));

const until = async (f: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!f()) { if (Date.now() > end) throw new Error("timeout"); await new Promise((r) => setTimeout(r, 5)); }
};
function deferred() { let go!: () => void; const p = new Promise<void>((r) => { go = r; }); return { p, go }; }
const runEnd = (seen: RuntimeEvent[]) => seen.filter((e): e is RunEnd => e.kind === "run_end");

/** driver.stop の返りを gate で止める。止めている間は stop が呼ばれた事（stopCalled）を知らせる。 */
function gatedFactory(gate: Promise<void>, onStop: () => void): typeof startClaudeStream {
  return ((o: Parameters<typeof startClaudeStream>[0]) => {
    const d = startClaudeStream(o);
    const stop = d.stop.bind(d);
    return Object.assign(Object.create(Object.getPrototypeOf(d)), d, { get pid() { return d.pid; }, get exited() { return d.exited; }, send: d.send.bind(d), stop: () => { onStop(); return gate.then(() => stop()); } });
  }) as typeof startClaudeStream;
}

for (const via of ["raw", "guard"] as const) {
  test(`Claude 対話: 起動の失敗（initialize）の後の driver.stop の間に close が来ても、error のまま（${via}）`, async () => {
    const gate = deferred();
    let stopCalled = false;
    const ctl = new AbortController();
    const inner: AgentHandle = startInteractive(
      { ...testDeps(), claudePath: process.execPath, prefixArgs: [HANG], fs: { ...testDeps().fs, exists: async () => true }, initializeTimeoutMs: 50, driverFactory: gatedFactory(gate.p, () => { stopCalled = true; }) },
      { mode: "interactive", cwd: process.cwd(), profileRef: "p", modelValue: null, env: { PATH: process.env.PATH ?? "" }, permissionPolicy: { mode: "default" }, input: { text: "" }, closeGraceMs: 300 },
      ctl.signal,
    );
    const h = via === "guard" ? guardHandle(inner, ctl.signal, { closeGraceMs: 3000 }) : inner;
    const seen: RuntimeEvent[] = [];
    const reading = (async () => { for await (const e of h.events) seen.push(e); })();
    await until(() => stopCalled); // 失敗の理由は決まり、driver.stop の返りを待っている
    const closing = h.close(); // この間に close
    gate.go();
    await closing;
    await reading;
    assert.equal(runEnd(seen).length, 1);
    assert.equal(runEnd(seen)[0].result.outcome, "error", "失敗が中断に替わらない");
    assert.equal(runEnd(seen)[0].result.error?.code, "crashed");
  });
}

test("Claude 対話: 起動が済む前（理由が決まる前）の close は cancelled のまま", async () => {
  const ctl = new AbortController();
  const h = guardHandle(startInteractive(
    { ...testDeps(), claudePath: process.execPath, prefixArgs: [HANG], fs: { ...testDeps().fs, exists: async () => true }, initializeTimeoutMs: 5000 },
    { mode: "interactive", cwd: process.cwd(), profileRef: "p", modelValue: null, env: { PATH: process.env.PATH ?? "" }, permissionPolicy: { mode: "default" }, input: { text: "" }, closeGraceMs: 300 },
    ctl.signal,
  ), ctl.signal, { closeGraceMs: 3000 });
  const seen: RuntimeEvent[] = [];
  const reading = (async () => { for await (const e of h.events) seen.push(e); })();
  await h.close();
  await reading;
  assert.equal(runEnd(seen).length, 1);
  assert.equal(runEnd(seen)[0].result.outcome, "cancelled");
});

test("Claude 対話: 失敗の turn の直後・その次の turn の途中で落ちても 1 回起こし直す。失敗の理由は、もう起こし直せない時の終端にだけ、最後の turn の物が付く", async () => {
  const ctl = new AbortController();
  const h = startInteractive(
    { ...testDeps(), claudePath: process.execPath, prefixArgs: [SUP], fs: { ...testDeps().fs, exists: async () => true }, initializeTimeoutMs: 3000 },
    { mode: "interactive", cwd: process.cwd(), profileRef: "p", modelValue: null, env: { PATH: process.env.PATH ?? "" }, permissionPolicy: { mode: "default" }, input: { text: "" }, closeGraceMs: 500 },
    ctl.signal,
  );
  const seen: RuntimeEvent[] = [];
  const reading = (async () => { for await (const e of h.events) seen.push(e); })();
  const idles = () => seen.filter((e) => e.kind === "status" && e.state === "idle").length;
  await until(() => idles() === 1);
  await h.send({ text: "usage-limit" }); // 失敗の turn（is_error の result）
  await until(() => idles() === 2);
  await h.send({ text: "crash" }); // 次の turn の途中で落ちる
  await until(() => idles() === 3); // 起こし直した
  assert.equal(seen.filter((e) => e.kind === "divider").length, 1);
  await h.send({ text: "crash" }); // 2 回目は起こし直せない
  await reading;
  assert.equal(runEnd(seen)[0].result.error?.code, "crashed", "前の turn の失敗（上限）を理由にしない");
});

test("Claude 対話: 失敗の turn の後に次の turn が成功すれば、その後の process の落ちは古い理由で終わらず、起こし直す", async () => {
  const ctl = new AbortController();
  const h = startInteractive(
    { ...testDeps(), claudePath: process.execPath, prefixArgs: [SUP], fs: { ...testDeps().fs, exists: async () => true }, initializeTimeoutMs: 3000 },
    { mode: "interactive", cwd: process.cwd(), profileRef: "p", modelValue: null, env: { PATH: process.env.PATH ?? "" }, permissionPolicy: { mode: "default" }, input: { text: "" }, closeGraceMs: 500 },
    ctl.signal,
  );
  const seen: RuntimeEvent[] = [];
  void (async () => { for await (const e of h.events) seen.push(e); })();
  const turnEnds = () => seen.filter((e) => e.kind === "turn_end").length;
  await until(() => seen.some((e) => e.kind === "status" && e.state === "idle"));
  await h.send({ text: "usage-limit" }); // 失敗の turn（is_error の result）
  await until(() => turnEnds() >= 1);
  await h.send({ text: "hello" }); // 次の turn は成功
  await until(() => turnEnds() >= 2);
  await h.send({ text: "crash" }); // process が落ちる
  await until(() => seen.some((e) => e.kind === "divider") || seen.some((e) => e.kind === "run_end"));
  assert.ok(seen.some((e) => e.kind === "divider"), `起こし直す（古い失敗で終わらない）。出た終端: ${JSON.stringify(runEnd(seen))}`);
  assert.equal(runEnd(seen).length, 0);
  await h.close();
});

// 起こし直しの失敗（restart_failed）: 起動は通り、--resume の子が initialize を断る・答えない形で居座る（driver は生きている = stop を待つ間が在る）。
// 子が先に落ちる形（FAKE_EXIT_ON_RESUME）では driver.exited が真なので stop を待たず、理由を決めてから終端までの間が無い。
const RESUME_REFUSED = join(TMP, "resume-refused.mjs");
writeFileSync(RESUME_REFUSED, `if (!process.argv.includes("--resume")) await import(${JSON.stringify(SUP)});
else {
  setInterval(() => {}, 1000);
  process.stdin.on("data", (d) => { const id = /"request_id":"([^"]+)"/.exec(String(d))?.[1]; if (id) process.stdout.write(JSON.stringify({ type: "control_response", response: { subtype: "error", request_id: id, error: "refused" } }) + "\\n"); });
}
`);

const RESUME_HANG = join(TMP, "resume-hang.mjs");
writeFileSync(RESUME_HANG, `if (process.argv.includes("--resume")) setInterval(() => {}, 1000); else await import(${JSON.stringify(SUP)});\n`);

// 答えない形は準備の上限（1.5 秒。最初の起動が通る長さ）まで待つ
for (const [how, script, limit] of [["断る", RESUME_REFUSED, undefined], ["答えない（時間切れ）", RESUME_HANG, 1500]] as const) for (const via of ["raw", "guard"] as const) {
  test(`Claude 対話: 起こし直しの失敗（子が ${how}）の後の driver.stop の間に close が来ても、error のまま（${via}）`, async () => {
    const gate = deferred();
    let stopCalled = false;
    let launches = 0;
    const ctl = new AbortController();
    const inner: AgentHandle = startInteractive(
      {
        ...testDeps(), claudePath: process.execPath, prefixArgs: [script], fs: { ...testDeps().fs, exists: async () => true }, ...(limit ? { initializeTimeoutMs: limit } : {}),
        // 2 回目の起動（起こし直し）の driver だけ、stop の返りを止める
        driverFactory: ((o: Parameters<typeof startClaudeStream>[0]) => (++launches === 2 ? gatedFactory(gate.p, () => { stopCalled = true; })(o) : startClaudeStream(o))) as typeof startClaudeStream,
      },
      { mode: "interactive", cwd: process.cwd(), profileRef: "p", modelValue: null, env: { PATH: process.env.PATH ?? "" }, permissionPolicy: { mode: "default" }, input: { text: "" }, closeGraceMs: 300 },
      ctl.signal,
    );
    const h = via === "guard" ? guardHandle(inner, ctl.signal, { closeGraceMs: 3000 }) : inner;
    const seen: RuntimeEvent[] = [];
    const reading = (async () => { for await (const e of h.events) seen.push(e); })();
    await until(() => seen.some((e) => e.kind === "status" && e.state === "idle"));
    await h.send({ text: "crash" }); // 落ちる → 起こし直し → --resume の子が断る・答えない
    await until(() => stopCalled); // 失敗の理由は決まり、driver.stop の返りを待っている
    const closing = h.close(); // この間に close
    gate.go();
    await closing;
    await reading;
    assert.equal(runEnd(seen).length, 1);
    assert.equal(runEnd(seen)[0].result.outcome, "error", "失敗が中断に替わらない");
  });
}

test("Claude 対話: 失敗の turn の直後に落ち、起こし直しの最中にも落ちたら、終端の理由は起こし直しの落ち（前の turn の失敗ではない）", async () => {
  const h = startInteractive(
    { ...testDeps(), claudePath: process.execPath, prefixArgs: [SUP], fs: { ...testDeps().fs, exists: async () => true }, initializeTimeoutMs: 10_000 },
    { mode: "interactive", cwd: process.cwd(), profileRef: "p", modelValue: null, env: { PATH: process.env.PATH ?? "", FAKE_LIMIT_THEN_CRASH: "1", FAKE_EXIT_ON_RESUME: "1" }, permissionPolicy: { mode: "default" }, input: { text: "" }, closeGraceMs: 500 },
    new AbortController().signal,
  );
  const seen: RuntimeEvent[] = [];
  const reading = (async () => { for await (const e of h.events) seen.push(e); })();
  await until(() => seen.some((e) => e.kind === "status" && e.state === "idle"));
  await h.send({ text: "usage-limit" }); // 失敗の result を返して、そのまま落ちる
  await reading;
  assert.equal(seen.filter((e) => e.kind === "divider").length, 1, "起こし直した");
  const end = runEnd(seen)[0].result;
  assert.equal(end.error?.code, "crashed");
  assert.match(end.error?.message ?? "", /code=3/);
  assert.doesNotMatch(end.error?.message ?? "", /usage/);
});
