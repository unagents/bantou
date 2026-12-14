/**
 * B18: 会話の session の承認の知らせ直しは、pty への貼り付けでなく supervisor の発言（from は center）で入れる。
 * 偽の claude だけを起こす。一時の dir は test の dir の中に作り、最後に消す。
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createAgentEventHub } from "../src/agents/events-hub.js";
import { createApprovalNotifier } from "../src/approval-notify.js";
import { createApprovals, type Approvals } from "../src/approvals.js";
import { createConversationAgentEvents } from "../src/conversation/agent-events.js";
import { createBufferBudget } from "../src/conversation/buffer-budget.js";
import { createConversationHub } from "../src/conversation/conversation-hub.js";
import { createProcessGuard, lockFileIn } from "../src/conversation/process-guard.js";
import { createConversationSupervisor, type ConversationSupervisor } from "../src/conversation/conversation-supervisor.js";

const ROOT = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-b18-"));
const FAKE = fileURLToPath(new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url));
const sups: ConversationSupervisor[] = [];
after(async () => {
  for (const s of sups) await s.stop();
  rmSync(ROOT, { recursive: true, force: true });
});
const until = async (f: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 10));
  }
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const REQ = { question: "main へ merge してよいか", options: ["merge する", "しない"], operation: "merge", target: { repo: "unagents/bantou", branch: "feat/x", commit: "abc123" } };
const DESKTOP = { kind: "desktop" as const, id: "token" };

let n = 0;
async function setup(opts: { resumed: boolean; acked: boolean }) {
  const base = join(ROOT, `g${++n}`);
  const approvals: Approvals = await createApprovals(join(base, "approvals.jsonl"), () => {});
  const r = await approvals.request("conv", REQ as never);
  await approvals.resolve(r.id, "merge する", DESKTOP as never);
  if (opts.acked) await approvals.ack("conv", r.id, { ack: "acted" });
  const userOut = join(base, "user.jsonl");
  const budget = createBufferBudget({ epoch: "ep1" });
  const conv = createConversationHub({ budget });
  const agentHub = createAgentEventHub();
  const bridge = createConversationAgentEvents({ publish: (evs) => agentHub.publish("conv", evs), resumed: opts.resumed });
  const ptyWrites: string[] = [];
  let sup: ConversationSupervisor | undefined;
  const notifier = createApprovalNotifier({
    approvals,
    notify: async () => ({ ok: true }),
    exists: () => true,
    core: { input: (_s, d) => (ptyWrites.push(d.toString()), true) },
    conversationOf: (s) => (s === "conv" ? sup : undefined),
    log: () => {},
    submitDelayMs: 1,
  });
  agentHub.subscribe((name, evs) => notifier.onEvents(name, evs, false));
  sup = createConversationSupervisor({
    session: "conv",
    guard: createProcessGuard({ lockPath: (s) => lockFileIn(join(base, s)) }),
    hub: conv,
    budget,
    claudePath: process.execPath,
    prefixArgs: [FAKE],
    cwd: process.cwd(),
    env: { ...process.env, FAKE_USER_OUT: userOut },
    onStateChange: (st, prev) => bridge.onStateChange(st, prev),
    ...(opts.resumed ? { resumeSessionId: "s0" } : {}),
  });
  sups.push(sup);
  const users = (): { message: { content: unknown } }[] => (existsSync(userOut) ? readFileSync(userOut, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
  const textOf = (u: { message: { content: unknown } }): string => (typeof u.message.content === "string" ? u.message.content : JSON.stringify(u.message.content));
  const userEvents = () => conv.page("conv", { latest: true }, 200).events.filter((e) => e.kind === "user_message");
  return { id: r.id, sup, users, textOf, userEvents, ptyWrites, notifier };
}

for (const resumed of [false, true]) {
  test(`B18: 起こし直した会話の session（origin=${resumed ? "resume" : "startup"}）に、ack の無い承認の知らせが発言で 1 回入る（pty へは貼らない）`, async () => {
    const t = await setup({ resumed, acked: false });
    assert.deepEqual(await t.sup.start(), { ok: true });
    await until(() => t.users().length >= 1);
    await sleep(100);
    const u = t.users();
    assert.equal(u.length, 1);
    assert.match(t.textOf(u[0]!), new RegExp(`承認の台帳に動きがある（id=${t.id}）`));
    const ev = t.userEvents();
    assert.equal(ev.length, 1);
    assert.deepEqual((ev[0] as { from?: unknown }).from, { kind: "center" });
    assert.deepEqual(t.ptyWrites, []);
    t.notifier.close();
    await t.sup.stop();
  });
}

test("B18: ack 済みの承認は会話の session に入れない", async () => {
  const t = await setup({ resumed: true, acked: true });
  assert.deepEqual(await t.sup.start(), { ok: true });
  await sleep(200);
  assert.equal(t.users().length, 0);
  assert.deepEqual(t.ptyWrites, []);
  t.notifier.close();
  await t.sup.stop();
});

test("B18: 会話の session は supervisor が発言を受けられない状態（starting など）なら入れず、pty へも貼らない", async () => {
  const base = join(ROOT, `g${++n}`);
  const approvals = await createApprovals(join(base, "approvals.jsonl"), () => {});
  const r = await approvals.request("conv", REQ as never);
  await approvals.resolve(r.id, "merge する", DESKTOP as never);
  const ptyWrites: string[] = [];
  const sent: string[] = [];
  const fake = { state: "starting", send: (text: string) => (sent.push(text), true) };
  const notifier = createApprovalNotifier({ approvals, notify: async () => ({ ok: true }), exists: () => true, core: { input: (_s, d) => (ptyWrites.push(d.toString()), true) }, conversationOf: () => fake, log: () => {}, submitDelayMs: 1 });
  notifier.onEvents("conv", [{ type: "ready", at: 1, origin: "startup" }], false);
  await sleep(30);
  assert.deepEqual(sent, []);
  assert.deepEqual(ptyWrites, []);
  fake.state = "ready";
  notifier.onEvents("conv", [{ type: "ready", at: 2, origin: "resume" }], false);
  assert.equal(sent.length, 1);
  notifier.close();
});

test("B18: TUI の session は今のまま submitFirstInput（pty へ貼る）", async () => {
  const base = join(ROOT, `g${++n}`);
  const approvals = await createApprovals(join(base, "approvals.jsonl"), () => {});
  const r = await approvals.request("tui", REQ as never);
  await approvals.resolve(r.id, "merge する", DESKTOP as never);
  const ptyWrites: string[] = [];
  const notifier = createApprovalNotifier({ approvals, notify: async () => ({ ok: true }), exists: () => true, core: { input: (_s, d) => (ptyWrites.push(d.toString()), true) }, conversationOf: () => undefined, log: () => {}, submitDelayMs: 1 });
  notifier.onEvents("tui", [{ type: "ready", at: 1, origin: "startup" }], false);
  await until(() => ptyWrites.length >= 2);
  assert.match(ptyWrites.join(""), new RegExp(`id=${r.id}`));
  notifier.close();
});
