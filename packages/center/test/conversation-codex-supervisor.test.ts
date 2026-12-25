/**
 * codex の会話（src/agents/codex/conversation.ts の createCodexConversation = 共通の管理 + codex の対話の plugin）の test。偽の app-server だけを起こす。
 * 旧い supervisor の test を外から見る形に移した物（期待値は同じ。turnId は state === "busy" で、send は await で見る）。
 * 一時の dir（lock）は test の dir の中に作り、最後に消す。
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PERMISSION_MODE_TO_CODEX, startCodexAppServer, type CodexAppServerDriverOptions } from "@agent-hand/bantou-agent-bridge/plugins/codex";
import { createCodexConversation } from "../src/agents/codex/conversation.js";
import type { SupervisorState } from "../src/conversation/conversation-supervisor.js";
import { createAskBroker } from "../src/conversation/ask-broker.js";
import { createBufferBudget } from "../src/conversation/buffer-budget.js";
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

type Extra = {
  firstMessage?: { text: string };
  resumeSessionId?: string;
  permissionMode?: string;
  roots?: string[];
  /** 起動の組み立てが解決した型付きの option（Issue #126）。 */
  launch?: { command: string; options?: { kind: "codex"; model?: string; config: string[]; permissionMode?: string; addDirs?: string[]; workspaceWriteNetworkAccess?: boolean } };
  networkAccess?: boolean;
  preflight?: (signal: AbortSignal) => Promise<{ ok: true } | { ok: false; reason: string }>;
  onRestart?: (i: { attempt: number; sessionId: string | null }) => void;
  driverFactory?: (o: CodexAppServerDriverOptions) => ReturnType<typeof startCodexAppServer>;
};
let n = 0;
function setup(extra: Extra = {}) {
  const base = join(ROOT, `g${++n}`);
  const guard = createProcessGuard({ lockPath: (s) => lockFileIn(join(base, s)) });
  const budget = createBufferBudget({ epoch: "ep1" });
  const hub = createConversationHub({ budget });
  const broker = createAskBroker({ session: "sess", hub });
  const states: SupervisorState[] = [];
  const calls: string[] = [];
  const params: { k: string; p: unknown }[] = [];
  const driverFactory = (o: CodexAppServerDriverOptions) => {
    const d = (extra.driverFactory ?? startCodexAppServer)(o);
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
  const home = join(base, "codex-home");
  if (extra.networkAccess) {
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, "config.toml"), "[sandbox_workspace_write]\nnetwork_access = true\n");
  }
  const s = createCodexConversation({
    session: "sess",
    askBroker: broker,
    ...(extra.preflight ? { preflight: extra.preflight } : {}),
    guard,
    hub,
    budget,
    cwd: process.cwd(),
    env: { ...process.env, CODEX_HOME: home },
    permissionMode: extra.permissionMode ?? "acceptEdits",
    addDirs: () => extra.roots ?? [],
    ...(extra.launch ? { launch: extra.launch } : {}),
    ...(extra.resumeSessionId ? { resumeSessionId: extra.resumeSessionId } : {}),
    ...(extra.firstMessage ? { firstMessage: extra.firstMessage } : {}),
    onStateChange: (st) => states.push(st),
    onRestart: (i) => extra.onRestart?.(i),
    onSessionId: () => {},
    log: () => {},
    overrides: { codexPath: process.execPath, codexPrefixArgs: [FAKE], codexDriverFactory: driverFactory },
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
  await t.s.send("hold");
  await until(() => t.texts().some((x) => x.startsWith("model=")));
  assert.equal(t.texts().find((x) => x.startsWith("model=")), "model=gpt-y approval=on-request sandbox=readOnly");
  assert.equal(t.s.state, "busy");
    assert.equal(await t.s.send("more"), true);
  await until(() => t.texts().includes("steer more"));
  await until(() => t.s.state === "ready");
  assert.deepEqual(t.calls, ["threadStart", "turnStart", "turnSteer"]);
  await t.s.stop();
});

test("interrupt は turn/interrupt を送り、turn_end interrupted で ready に戻る", async () => {
  const t = setup();
  await t.s.start();
  await t.s.send("hold");
  await until(() => t.s.state === "busy");
  // turn の id が決まる（turn/start の答え）前の interrupt は not_sent。外からは「ok になるまで」で見る
  let r = await t.s.interrupt();
  for (let i = 0; i < 100 && !r.ok; i++) { await new Promise((x) => setTimeout(x, 20)); r = await t.s.interrupt(); }
  assert.equal(r.ok, true);
  await until(() => t.s.state === "ready");
  assert.ok(t.events().some((e) => e.kind === "turn_end" && e.result === "interrupted"));
  assert.ok(t.calls.includes("turnInterrupt"));
  await t.s.stop();
});

test("許可の request は broker の ask になり、答えが decision で codex に返る", async () => {
  const t = setup();
  await t.s.start();
  await t.s.send("ask");
  await until(() => t.broker.pending().length === 1);
  const ask = t.broker.pending()[0]!;
  assert.equal(ask.type, "permission");
  assert.equal(ask.toolName, "Bash");
  assert.equal(ask.description, "消す");
  assert.deepEqual(t.broker.answer(ask.askId, { decision: "allow" }, { kind: "center" }), { ok: true, decision: "allow" });
  await until(() => t.texts().includes('reply {"decision":"accept"}'));
  await t.s.send("ask");
  await until(() => t.broker.pending().length === 1);
  t.broker.answer(t.broker.pending()[0]!.askId, { decision: "deny" }, { kind: "center" });
  await until(() => t.texts().includes('reply {"decision":"decline"}'));
  await t.s.send("ask-input");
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
  await t.s.send("die");
  await until(() => t.texts().includes("resumed th-1"));
  await until(() => t.s.state === "ready");
  assert.deepEqual(restarts, [1]);
  assert.equal(t.s.restarts, 1);
  assert.ok(t.events().some((e) => e.kind === "divider" && e.reason === "restart"));
  assert.ok(t.calls.includes("threadResume"));
  await t.s.send("hi");
  await until(() => t.texts().includes("echo hi"));
  await t.s.send("die");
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
  assert.equal(await t.s.send("x"), false);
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
  await until(() => t.events().length === before + 1); // plugin の event は非同期に届く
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
  const t = setup({ networkAccess: true });
  await t.s.start();
  assert.equal((await t.s.setPermissionMode("acceptEdits")).ok, true);
  await t.s.send("hi");
  await until(() => t.params.some((x) => x.k === "turnStart"));
  const turn = t.params.find((x) => x.k === "turnStart")?.p as { sandboxPolicy?: { type: string; networkAccess?: boolean } };
  assert.equal(turn.sandboxPolicy?.type, "workspaceWrite");
  assert.equal(turn.sandboxPolicy?.networkAccess, true);
  await t.s.stop();
  const d = setup();
  await d.s.start();
  assert.equal((await d.s.setPermissionMode("acceptEdits")).ok, true);
  await d.s.send("hi");
  await until(() => d.params.some((x) => x.k === "turnStart"));
  assert.equal((d.params.find((x) => x.k === "turnStart")?.p as { sandboxPolicy?: { networkAccess?: boolean } }).sandboxPolicy?.networkAccess, false, "設定が無ければ codex の既定（false）");
  await d.s.stop();
});

test("#126 型付きの option に許可の方式と参照フォルダが在れば、会話の道は呼び手の値ではなくそれを使う", async () => {
  const t = setup({ roots: ["/caller/ref"], permissionMode: "acceptEdits", launch: { command: process.execPath, options: { kind: "codex", config: [], permissionMode: "default", addDirs: ["/opt/ref"] } } });
  await t.s.start();
  const ts = t.params.find((x) => x.k === "threadStart")?.p as { sandbox?: string; approvalPolicy?: string; config?: { sandbox_workspace_write?: { writable_roots?: string[] } } };
  assert.equal(ts.approvalPolicy, "untrusted");
  assert.equal(ts.sandbox, "workspace-write");
  assert.deepEqual(ts.config?.sandbox_workspace_write?.writable_roots, ["/opt/ref"]);
});

test("#126 型付きの option に許可の方式と参照フォルダが無ければ、会話の道は呼び手の値を使う", async () => {
  const t = setup({ roots: ["/caller/ref"], permissionMode: "acceptEdits", launch: { command: process.execPath, options: { kind: "codex", config: [] } } });
  await t.s.start();
  const ts = t.params.find((x) => x.k === "threadStart")?.p as { sandbox?: string; approvalPolicy?: string; config?: { sandbox_workspace_write?: { writable_roots?: string[] } } };
  assert.equal(ts.approvalPolicy, "on-request");
  assert.equal(ts.sandbox, "workspace-write");
  assert.deepEqual(ts.config?.sandbox_workspace_write?.writable_roots, ["/caller/ref"]);
});

test("#126 networkAccess は型付きの option の値を使い、option が在る時は会話の道が config.toml を読み直さない", async () => {
  // config.toml は無いが、起動の組み立てが載せた値が true
  const a = setup({ launch: { command: process.execPath, options: { kind: "codex", config: [], workspaceWriteNetworkAccess: true } } });
  await a.s.start();
  assert.equal((await a.s.setPermissionMode("acceptEdits")).ok, true);
  await a.s.send("hi");
  await until(() => a.params.some((x) => x.k === "turnStart"));
  assert.equal((a.params.find((x) => x.k === "turnStart")?.p as { sandboxPolicy?: { networkAccess?: boolean } }).sandboxPolicy?.networkAccess, true);
  await a.s.stop();
  // config.toml は true だが、起動の組み立てが載せていない（option が在る時は読み直さない）
  const b = setup({ networkAccess: true, launch: { command: process.execPath, options: { kind: "codex", config: [] } } });
  await b.s.start();
  assert.equal((await b.s.setPermissionMode("acceptEdits")).ok, true);
  await b.s.send("hi");
  await until(() => b.params.some((x) => x.k === "turnStart"));
  assert.equal((b.params.find((x) => x.k === "turnStart")?.p as { sandboxPolicy?: { networkAccess?: boolean } }).sandboxPolicy?.networkAccess, false);
  await b.s.stop();
});

test("参照フォルダ（--add-dir）は workspace-write の時だけ thread/start・turn/start の書ける root に載る", async () => {
  const roots = ["/ref/a", "/ref/b"];
  const t = setup({ roots });
  await t.s.start();
  const ts = t.params.find((x) => x.k === "threadStart")?.p as { sandbox?: string; config?: { sandbox_workspace_write?: { writable_roots?: string[] } } };
  assert.equal(ts.sandbox, "workspace-write");
  assert.deepEqual(ts.config?.sandbox_workspace_write?.writable_roots, roots);
  assert.equal((await t.s.setPermissionMode("acceptEdits")).ok, true);
  await t.s.send("hi");
  await until(() => t.params.some((x) => x.k === "turnStart"));
  const turn = t.params.find((x) => x.k === "turnStart")?.p as { sandboxPolicy?: { type: string; writableRoots?: string[] } };
  assert.deepEqual(turn.sandboxPolicy?.type, "workspaceWrite");
  assert.deepEqual(turn.sandboxPolicy?.writableRoots, roots);
  await until(() => t.s.state === "ready");
  // read-only・danger-full-access では足さない
  assert.equal((await t.s.setPermissionMode("plan")).ok, true);
  await t.s.send("again");
  await until(() => t.params.filter((x) => x.k === "turnStart").length === 2);
  const turn2 = t.params.filter((x) => x.k === "turnStart")[1]!.p as { sandboxPolicy?: Record<string, unknown> };
  assert.deepEqual(turn2.sandboxPolicy, { type: "readOnly", networkAccess: false });
  await t.s.stop();
  const ro = setup({ permissionMode: "plan", roots });
  await ro.s.start();
  const ts2 = ro.params.find((x) => x.k === "threadStart")?.p as { config?: unknown };
  assert.equal(ts2.config, undefined);
  await ro.s.stop();
});
