/**
 * codex の会話の supervisor（src/conversation/codex-conversation-supervisor.ts、計画の単位 X3）の test。偽の app-server だけを起こす。
 * 一時の dir（lock）は test の dir の中に作り、最後に消す。
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createAskBroker } from "../src/conversation/ask-broker.js";
import { createBufferBudget } from "../src/conversation/buffer-budget.js";
import { startCodexAppServer, type CodexAppServerDriverOptions } from "../src/conversation/codex-app-server-driver.js";
import {
  createCodexConversationSupervisor,
  PERMISSION_MODE_TO_CODEX,
  type CodexConversationSupervisorOptions,
  type SupervisorState,
} from "../src/conversation/codex-conversation-supervisor.js";
import { createConversationHub } from "../src/conversation/conversation-hub.js";
import { createProcessGuard, lockFileIn } from "../src/conversation/process-guard.js";

const ROOT = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-codex-supervisor-"));
const FAKE = fileURLToPath(new URL("./fixtures/fake-codex-conversation.mjs", import.meta.url));
const sups: { stop(): Promise<void> }[] = [];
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

let n = 0;
function setup(extra: Partial<CodexConversationSupervisorOptions> = {}) {
  const base = join(ROOT, `g${++n}`);
  const guard = createProcessGuard({ lockPath: (s) => lockFileIn(join(base, s)) });
  const budget = createBufferBudget({ epoch: "ep1" });
  const hub = createConversationHub({ budget });
  const broker = createAskBroker({ session: "sess", hub });
  const states: SupervisorState[] = [];
  const calls: string[] = [];
  const params: { k: string; p: unknown }[] = [];
  const driverFactory = (o: CodexAppServerDriverOptions) => {
    const d = startCodexAppServer(o);
    const wrap = <K extends "turnStart" | "turnSteer" | "turnInterrupt" | "threadStart" | "threadResume">(k: K) => {
      const orig = d[k].bind(d) as (p: never) => unknown;
      (d as unknown as Record<string, unknown>)[k] = (p: never) => {
        calls.push(k);
        params.push({ k, p });
        return orig(p);
      };
    };
    (["turnStart", "turnSteer", "turnInterrupt", "threadStart", "threadResume"] as const).forEach(wrap);
    return d;
  };
  const s = createCodexConversationSupervisor({
    session: "sess",
    guard,
    hub,
    budget,
    codexPath: process.execPath,
    prefixArgs: [FAKE],
    cwd: process.cwd(),
    env: { ...process.env },
    askBroker: broker,
    onStateChange: (st) => states.push(st),
    driverFactory,
    ...extra,
  });
  sups.push(s);
  const events = () => hub.page("sess", { latest: true }, 200).events;
  const texts = () => events().flatMap((e) => (e.kind === "assistant_block" && e.block === "text" ? [e.text] : []));
  const lockPath = lockFileIn(join(base, "sess"));
  return { s, hub, broker, states, calls, params, events, texts, lockPath };
}

test("起動 → thread/start → ready → 最初の発言が turn/start で流れ、turn/completed で ready に戻る", async () => {
  const t = setup({ firstMessage: { text: "hello" } });
  const r = await t.s.start();
  assert.deepEqual(r, { ok: true });
  assert.equal(t.s.sessionId, "th-1");
  assert.ok(existsSync(t.lockPath));
  await until(() => t.texts().includes("echo hello"));
  await until(() => t.s.state === "ready");
  assert.deepEqual(t.calls, ["threadStart", "turnStart"]);
  assert.deepEqual(t.states.slice(0, 3), ["ready", "busy", "ready"]);
  assert.ok(t.events().some((e) => e.kind === "turn_end" && e.result === "success"));
  await t.s.stop();
});

test("turn 中の発言は turn/steer（expectedTurnId）になる。setModel・setPermissionMode は次の turn/start に載る", async () => {
  const t = setup();
  await t.s.start();
  assert.equal((await t.s.setModel("gpt-y")).ok, true);
  assert.equal((await t.s.setPermissionMode("plan")).ok, true);
  const bad = await t.s.setPermissionMode("nope");
  assert.equal(bad.ok, false);
  t.s.send("hold");
  await until(() => t.texts().some((x) => x.startsWith("model=")));
  assert.equal(t.texts().find((x) => x.startsWith("model=")), "model=gpt-y approval=on-request sandbox=readOnly");
  assert.equal(t.s.state, "busy");
  assert.ok(t.s.turnId);
  assert.equal(t.s.send("more"), true);
  await until(() => t.texts().includes("steer more"));
  await until(() => t.s.state === "ready");
  assert.deepEqual(t.calls, ["threadStart", "turnStart", "turnSteer"]);
  await t.s.stop();
});

test("interrupt は turn/interrupt を送り、turn_end interrupted で ready に戻る", async () => {
  const t = setup();
  await t.s.start();
  t.s.send("hold");
  await until(() => t.s.turnId !== null);
  const r = await t.s.interrupt();
  assert.equal(r.ok, true);
  await until(() => t.s.state === "ready");
  assert.ok(t.events().some((e) => e.kind === "turn_end" && e.result === "interrupted"));
  assert.ok(t.calls.includes("turnInterrupt"));
  await t.s.stop();
});

test("許可の request は broker の ask になり、答えが decision で codex に返る", async () => {
  const t = setup();
  await t.s.start();
  t.s.send("ask");
  await until(() => t.broker.pending().length === 1);
  const ask = t.broker.pending()[0]!;
  assert.equal(ask.type, "permission");
  assert.equal(ask.toolName, "Bash");
  assert.equal(ask.description, "消す");
  assert.deepEqual(t.broker.answer(ask.askId, { decision: "allow" }, { kind: "center" }), { ok: true, decision: "allow" });
  await until(() => t.texts().includes('reply {"decision":"accept"}'));
  t.s.send("ask");
  await until(() => t.broker.pending().length === 1);
  t.broker.answer(t.broker.pending()[0]!.askId, { decision: "deny" }, { kind: "center" });
  await until(() => t.texts().includes('reply {"decision":"decline"}'));
  t.s.send("ask-input");
  await until(() => t.broker.pending().length === 1);
  const q = t.broker.pending()[0]!;
  assert.equal(q.type, "question");
  t.broker.answer(q.askId, { decision: "answer", answers: { "どれ?": ["A", "B"] } }, { kind: "center" });
  await until(() => t.texts().includes('reply {"answers":{"q1":{"answers":["A","B"]}}}'));
  assert.ok(t.events().some((e) => e.kind === "ask_resolved"));
  await t.s.stop();
});

test("落ちた後は thread/resume で 1 回起こし直し divider を入れる。2 回目は failed", async () => {
  const restarts: number[] = [];
  const t = setup({ onRestart: (i) => restarts.push(i.attempt) });
  await t.s.start();
  t.s.send("die");
  await until(() => t.texts().includes("resumed th-1"));
  await until(() => t.s.state === "ready");
  assert.deepEqual(restarts, [1]);
  assert.equal(t.s.restarts, 1);
  assert.ok(t.events().some((e) => e.kind === "divider" && e.reason === "restart"));
  assert.ok(t.calls.includes("threadResume"));
  t.s.send("hi");
  await until(() => t.texts().includes("echo hi"));
  t.s.send("die");
  await until(() => t.s.state === "failed");
  assert.ok(t.events().some((e) => e.kind === "notice" && e.code === "process_exited"));
  assert.ok(!existsSync(t.lockPath));
});

test("resumeSessionId なら thread/resume で始める。stop で lock が外れ stopped", async () => {
  const t = setup({ resumeSessionId: "th-old" });
  await t.s.start();
  assert.equal(t.s.sessionId, "th-old");
  assert.deepEqual(t.calls, ["threadResume"]);
  assert.ok(existsSync(t.lockPath));
  await t.s.stop();
  assert.equal(t.s.state, "stopped");
  assert.ok(!existsSync(t.lockPath));
  assert.equal(t.s.send("x"), false);
});

test("thread/resume の答えより先に来た知らせ（codex 0.174.0 の deprecationNotice）が在っても、前の会話が取り込まれ、知らせはその後に出る", async () => {
  const turns = [{ id: "u1", status: "completed", items: [{ type: "userMessage", id: "i1", content: [{ type: "text", text: "前の発言" }] }, { type: "agentMessage", id: "i2", text: "前の返事" }] }];
  let opts!: CodexAppServerDriverOptions;
  const driverFactory = (o: CodexAppServerDriverOptions) => {
    opts = o;
    const d = startCodexAppServer(o);
    (d as unknown as { threadResume: unknown }).threadResume = async () => {
      opts.onNotification?.({ method: "deprecationNotice", params: {} } as never);
      return { ok: true, result: { thread: { id: "th-old", turns } } };
    };
    return d;
  };
  const t = setup({ resumeSessionId: "th-old", driverFactory });
  assert.equal((await t.s.start()).ok, true);
  const kinds = t.events().map((e) => e.kind);
  assert.deepEqual(kinds.slice(0, 2), ["user_message", "assistant_block"]);
  assert.ok(kinds.indexOf("notice") > 1, kinds.join(" "));
  // 取り込みの後の知らせは、ためずにそのまま出る
  const before = t.events().length;
  opts.onNotification?.({ method: "deprecationNotice", params: {} } as never);
  assert.equal(t.events().length, before + 1);
  await t.s.stop();
});

test("preflight が拒めば process を起こさず stopped", async () => {
  const t = setup({ preflight: async () => ({ ok: false, reason: "no" }) });
  const r = await t.s.start();
  assert.deepEqual(r, { ok: false, reason: "gate", message: "no" });
  assert.equal(t.s.state, "stopped");
  assert.equal(t.s.pid, undefined);
  assert.ok(!existsSync(t.lockPath));
});

test("permission mode の写し: default は問いの多い untrusted、acceptEdits は on-request、plan・bypassPermissions は今のまま", () => {
  assert.deepEqual(PERMISSION_MODE_TO_CODEX, {
    default: { approvalPolicy: "untrusted", sandbox: "workspace-write" },
    acceptEdits: { approvalPolicy: "on-request", sandbox: "workspace-write" },
    plan: { approvalPolicy: "on-request", sandbox: "read-only" },
    bypassPermissions: { approvalPolicy: "never", sandbox: "danger-full-access" },
  });
});

test("R35 L7 permission mode を変えた turn/start の workspace-write の networkAccess は利用者の設定（workspaceWriteNetworkAccess）に合わせる", async () => {
  const t = setup({ thread: { approvalPolicy: "on-request", sandbox: "workspace-write" }, workspaceWriteNetworkAccess: true });
  await t.s.start();
  assert.equal((await t.s.setPermissionMode("acceptEdits")).ok, true);
  t.s.send("hi");
  await until(() => t.params.some((x) => x.k === "turnStart"));
  const turn = t.params.find((x) => x.k === "turnStart")?.p as { sandboxPolicy?: { type: string; networkAccess?: boolean } };
  assert.equal(turn.sandboxPolicy?.type, "workspaceWrite");
  assert.equal(turn.sandboxPolicy?.networkAccess, true);
  await t.s.stop();
  const d = setup({ thread: { approvalPolicy: "on-request", sandbox: "workspace-write" } });
  await d.s.start();
  assert.equal((await d.s.setPermissionMode("acceptEdits")).ok, true);
  d.s.send("hi");
  await until(() => d.params.some((x) => x.k === "turnStart"));
  assert.equal((d.params.find((x) => x.k === "turnStart")?.p as { sandboxPolicy?: { networkAccess?: boolean } }).sandboxPolicy?.networkAccess, false, "設定が無ければ codex の既定（false）");
  await d.s.stop();
});

test("参照フォルダ（--add-dir）は workspace-write の時だけ thread/start・turn/start の書ける root に載る", async () => {
  const roots = ["/ref/a", "/ref/b"];
  const t = setup({ thread: { approvalPolicy: "on-request", sandbox: "workspace-write" }, writableRoots: roots });
  await t.s.start();
  const ts = t.params.find((x) => x.k === "threadStart")?.p as { sandbox?: string; config?: { sandbox_workspace_write?: { writable_roots?: string[] } } };
  assert.equal(ts.sandbox, "workspace-write");
  assert.deepEqual(ts.config?.sandbox_workspace_write?.writable_roots, roots);
  assert.equal((await t.s.setPermissionMode("acceptEdits")).ok, true);
  t.s.send("hi");
  await until(() => t.params.some((x) => x.k === "turnStart"));
  const turn = t.params.find((x) => x.k === "turnStart")?.p as { sandboxPolicy?: { type: string; writableRoots?: string[] } };
  assert.deepEqual(turn.sandboxPolicy?.type, "workspaceWrite");
  assert.deepEqual(turn.sandboxPolicy?.writableRoots, roots);
  await until(() => t.s.state === "ready");
  // read-only・danger-full-access では足さない
  assert.equal((await t.s.setPermissionMode("plan")).ok, true);
  t.s.send("again");
  await until(() => t.params.filter((x) => x.k === "turnStart").length === 2);
  const turn2 = t.params.filter((x) => x.k === "turnStart")[1]!.p as { sandboxPolicy?: Record<string, unknown> };
  assert.deepEqual(turn2.sandboxPolicy, { type: "readOnly", networkAccess: false });
  await t.s.stop();
  const ro = setup({ thread: { sandbox: "read-only" }, writableRoots: roots });
  await ro.s.start();
  const ts2 = ro.params.find((x) => x.k === "threadStart")?.p as { config?: unknown };
  assert.equal(ts2.config, undefined);
  await ro.s.stop();
});
