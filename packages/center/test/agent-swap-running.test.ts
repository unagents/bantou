/**
 * D141 成功側: 動いている session の種類替え（claude -> codex）は眠りを経ず、新しいエージェントで起こし直す。
 * 偽の claude（fake-claude-supervisor）→ 偽の codex app-server（fake-codex-conversation）で、起動まで通す。
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import { parseConfig } from "../src/config.js";
import { createEventHub } from "../src/events.js";
import { createCore } from "../src/core.js";
import { createInputLock } from "../src/input-lock.js";
import { createRemoteControlSupervisor } from "../src/remote-control.js";
import { createSessionTokens } from "../src/session-auth.js";
import { createSessionManager, type SavedSession, type SleepHandoffRef } from "../src/sessions.js";
import { createStartupInput } from "../src/startup-input.js";
import { createJsonListStore, createJsonObjectStore } from "../src/store.js";
import type { ProjectSettings } from "../src/project-settings.js";

const ROOT = mkdtempSync(join(tmpdir(), "center-agent-swap-running-"));
const FAKE_CLAUDE = fileURLToPath(new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url));
const FAKE_CODEX = fileURLToPath(new URL("./fixtures/fake-codex-conversation.mjs", import.meta.url));
const cleanups: (() => Promise<unknown>)[] = [];
after(async () => {
  for (const c of cleanups) await c().catch(() => {});
  rmSync(ROOT, { recursive: true, force: true });
});
async function until(fn: () => boolean, ms = 8000): Promise<void> {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error("待ち切れない");
    await new Promise((r) => setTimeout(r, 20));
  }
}
const ack = { acknowledgeNewConversation: true, refusal: () => null };

let n = 0;
type Rig = { onWake?: (dir: string) => Promise<void>; onTake?: (dir: string) => Promise<void>; seed?: Record<string, string>; wake?: "none" | "throw"; codexStart?: boolean; peer?: { calls: number }; cxDefault?: string; divider?: boolean; codexBroken?: boolean; midSwap?: () => void; fbHold?: Promise<void>; startHold?: { p: Promise<void>; reached: () => void; after?: boolean; skip?: number }; stopHold?: { p: Promise<void>; reached: () => void } };
const wakeCalls: string[] = [];
const retracted = { n: 0 };
async function rig(o: Rig = {}) {
  const dir = join(ROOT, `r${++n}`);
  const config = parseConfig({ workspace: join(dir, "ws"), projects: [], conversationView: true, remoteControl: { claude: "fake-claude" }, logDir: join(dir, "logs") }, join(dir, "c.json"));
  const logs: string[] = [];
  const log = (m: string) => void logs.push(m);
  const core = createCore();
  const sup = createRemoteControlSupervisor({
    config,
    log,
    spawnImpl: () => {
      throw new Error("端末の道の起動はしない");
    },
    wrapper: { core, tokens: createSessionTokens(), path: "/fake/bantou-pty-wrapper", mcpUrl: () => "http://127.0.0.1:4567/mcp/session", statusLineSelf: ["/fake/bantou-center"] },
  });
  if (o.startHold) {
    // 会話の session の起動は supervisor.start の代わりに conversationLaunch（起動の組み立て）を通る。最初の 1 回をここで詰まらせる
    const hold = o.startHold;
    const orig = sup.conversationLaunch!.bind(sup);
    let first = true;
    let skip = hold.skip ?? 0; // 最初の skip 回は詰まらせず通す（restore の起動を通してから、その後の起動を詰まらせる）
    (sup as { conversationLaunch: typeof sup.conversationLaunch }).conversationLaunch = (async (...a: Parameters<NonNullable<typeof sup.conversationLaunch>>) => {
      if (skip > 0) skip--;
      else if (first) { first = false; hold.reached(); await hold.p; }
      return orig(...a);
    }) as typeof sup.conversationLaunch;
  }
  if (o.stopHold) {
    // supervisor.stop の最初の 1 回（操作の途中の止め）を詰まらせる。利用者の stop（mgr.stop）はその後の呼びなので通る
    const hold = o.stopHold;
    const origStop = sup.stop.bind(sup);
    let first = true;
    (sup as { stop: typeof sup.stop }).stop = (async (...a: Parameters<typeof sup.stop>) => {
      if (first) { first = false; hold.reached(); await hold.p; }
      return origStop(...a);
    }) as typeof sup.stop;
  }
  const inputLock = createInputLock({ log, onUnlocked: (name, reason) => startup.onUnlocked(name, reason) });
  const startup = createStartupInput({ lock: inputLock, log });
  const turns = join(dir, "turns.jsonl");
  const fbCalls: string[] = [];
  const kept: { to: string; taken: unknown[] }[] = [];
  const sleepCalls: [string, boolean][] = [];
  const heldBefore = { id: "held-1" };
  const mgr = createSessionManager({
    config,
    supervisor: sup,
    events: createEventHub(),
    store: createJsonListStore<SavedSession>(join(dir, "sessions.json"), log),
    agentStore: createJsonListStore<SavedSession>(join(dir, "agent-sessions.json"), log),
    centerStore: createJsonObjectStore<ProjectSettings>(join(dir, "center-settings.json"), log),
    log,
    waitMs: 0,
    startup,
    inputLocked: inputLock.isLocked,
    conversation: { claudePath: process.execPath, prefixArgs: [FAKE_CLAUDE], codexPath: process.execPath, codexPrefixArgs: [o.codexBroken ? join(dir, "nope.mjs") : FAKE_CODEX], env: { FAKE_CODEX_TURNS: turns, FAKE_ARGV_OUT: join(dir, "argv.json") } },
    namedAgentInfo: (id: string) => (id === "a-cx" ? { kind: "codex", name: "work-codex", isDefault: false, ...(o.cxDefault ? { defaultModelId: o.cxDefault } : {}) } : id === "claude" || id === "codex" ? { kind: id, name: id, isDefault: true } : null),
    namedLaunch: () => undefined,
    // 替える前に預かった未読（takeUnread）が、替えた後に 1 回だけ渡る
    takeUnread: async () => { await o.onTake?.(dir); return [heldBefore]; },
    onSleepChange: (name: string, sl: boolean) => void sleepCalls.push([name, sl]),
    deliverKept: async (to: string, taken: unknown[]) => void kept.push({ to, taken }),
    fallbackHandoff: async (name: string, reason: string) => {
      fbCalls.push(`${name}:${reason}`);
      if (o.fbHold) await o.fbHold;
      return { id: "fb-1", stored: "file", fallback: true } as SleepHandoffRef;
    },
    peerPresent: o.peer ? async () => { o.peer!.calls++; return true; } : undefined,
    peerGoneTimeoutMs: 150,
    peerGonePollMs: 20,
    ...(o.wake === "none" ? {} : { wakeStartup: async (_n: string, h: SleepHandoffRef) => { wakeCalls.push(h.id); await o.onWake?.(dir); o.midSwap?.(); if (o.wake === "throw") throw new Error("指示を作れない"); const did = o.divider ? core.push("pm1", Buffer.from("WAKE-DIVIDER")) : undefined; return { prompt: `[bantou] 引継ぎ ${h.id} SWAP-HANDOFF-BODY`, settle: async () => undefined, ...(did !== undefined ? { retract: () => { retracted.n++; core.drop("pm1", did); } } : {}) }; } }),
  } as unknown as Parameters<typeof createSessionManager>[0]);
  cleanups.push(async () => {
    for (const x of mgr.list()) await mgr.stop(x.name).catch(() => {});
    await sup.shutdown();
  });
  const rec = { name: "pm1", path: join(dir, "ws", "pm1"), permissionMode: "auto", conversation: true, createdAt: "2026-01-01T00:00:00Z", ...(o.codexStart ? { agent: "codex" } : { agentConfig: { model: "old-claude-model" } }) };
  mkdirSync(rec.path, { recursive: true });
  await writeFile(join(dir, o.codexStart ? "agent-sessions.json" : "sessions.json"), JSON.stringify([rec]));
  for (const [f, body] of Object.entries(o.seed ?? {})) await writeFile(join(dir, f), body);
  await mkdir(join(dir, "bin"), { recursive: true });
  await writeFile(join(dir, "bin", "codex"), '#!/bin/sh\necho "codex-cli 0.200.0"\n', { mode: 0o755 });
  const saved = async (f: string): Promise<SavedSession[]> => JSON.parse(await readFile(join(dir, f), "utf8")) as SavedSession[];
  return { core, dir, mgr, saved, sleepCalls, fbCalls, kept, heldBefore, turns, logs };
}

test("D141 成功: 動いている session を claude -> codex に替えると、眠りを経ず新しい agent で起き、引継ぎが起動の指示に入り、預かりは 1 回だけ渡る", async () => {
  const r = await rig();
  const old = process.env.PATH;
  process.env.PATH = `${join(r.dir, "bin")}:${old}`;
  try {
    await r.mgr.restore();
    await until(() => r.mgr.list().find((x) => x.name === "pm1")?.state === "connected");
    const res = await r.mgr.setAgent("pm1", "a-cx", ack);
    assert.equal(res.changed, true);
    assert.equal(res.restarted, true);
    assert.equal(res.info.agent, "codex");
    assert.notEqual(res.info.sleeping, true, "眠りを経ない");
    assert.deepEqual(r.fbCalls, ["pm1:動いている session の種類替え"]);
    // 起動の最初の発言に引継ぎが入る（新しい codex が受けた）
    await until(() => existsSync(r.turns) && readFileSync(r.turns, "utf8").includes("SWAP-HANDOFF-BODY"), 10000);
  } finally {
    process.env.PATH = old;
  }
  // 記録: 新しい agent。model は旧定義の物を引き継がない（新しい定義の既定）
  const all = (await r.saved("agent-sessions.json").catch(() => [] as SavedSession[])).concat(await r.saved("sessions.json").catch(() => []));
  const rec = all.find((x) => x.name === "pm1")!;
  assert.equal(rec.agentId, "a-cx");
  assert.equal(rec.agent, "codex");
  assert.equal(rec.agentConfig?.model, undefined);
  assert.notEqual(rec.sleeping, true);
  // 預かりは替える前の物が 1 回だけ渡る
  assert.equal(r.kept.filter((k) => k.taken.includes(r.heldBefore)).length, 1);
  assert.equal(r.kept.length, 1);
});

const recOf = async (r: Awaited<ReturnType<typeof rig>>): Promise<SavedSession> =>
  (await r.saved("agent-sessions.json").catch(() => [] as SavedSession[])).concat(await r.saved("sessions.json").catch(() => [])).find((x) => x.name === "pm1")!;
const withCodexPath = async <T>(dir: string, fn: () => Promise<T>): Promise<T> => {
  const old = process.env.PATH;
  process.env.PATH = `${join(dir, "bin")}:${old}`;
  try {
    return await fn();
  } finally {
    process.env.PATH = old;
  }
};

for (const wake of ["none", "throw"] as const) {
  test(`AP-SWAP4 起動の指示を作れない（wakeStartup が${wake === "none" ? "無い" : "投げる"}）時は、替えずに理由つきで断り、元の agent で動き続ける。waking を残さない`, async () => {
    const r = await rig({ wake });
    await withCodexPath(r.dir, async () => {
      await r.mgr.restore();
      await until(() => r.mgr.list().find((x) => x.name === "pm1")?.state === "connected");
      await assert.rejects(r.mgr.setAgent("pm1", "a-cx", ack), /引継ぎの指示を作れないので替えない/);
      const rec = await recOf(r);
      assert.equal(rec.agent, undefined, "元の claude のまま");
      assert.equal(rec.agentId, undefined);
      assert.equal(rec.waking, undefined, "waking を残さない");
      assert.equal(r.mgr.list().find((x) => x.name === "pm1")!.state, "connected", "動き続ける");
      // 以後も替えの検査に「起こしている途中」で跳ねず、眠りも通る
      await assert.rejects(r.mgr.setAgent("pm1", "a-cx", ack), (e: Error) => !/起こしている途中/.test(e.message));
      await r.mgr.sleep("pm1");
      assert.equal(r.mgr.list().find((x) => x.name === "pm1")!.sleeping, true);
    });
  });
}

test("AP-SWAP4 claude -> codex: 止める側が claude なので broker の古い登録が消えるのを待つ（as: prev。外すと新しい種類の身代わりと見て待たない）", async () => {
  const peer = { calls: 0 };
  const r = await rig({ peer });
  await withCodexPath(r.dir, async () => {
    await r.mgr.restore();
    await until(() => r.mgr.list().find((x) => x.name === "pm1")?.state === "connected");
    await r.mgr.setAgent("pm1", "a-cx", ack);
    assert.ok(peer.calls >= 1, `古い登録を見に行った（${peer.calls}）`);
  });
});

test("AP-SWAP4 codex -> claude: 止める側が codex（身代わり）なので古い登録を待たない（as: prev。外すと新しい種類 claude と見て待ってしまう）", async () => {
  const peer = { calls: 0 };
  const r = await rig({ peer, codexStart: true });
  await withCodexPath(r.dir, async () => {
    await r.mgr.restore();
    await until(() => r.mgr.list().find((x) => x.name === "pm1")?.state === "connected");
    // 偽の claude は PATH に無いので、claudePath の rig で起動する。種類替えは claude の既定の定義へ
    await r.mgr.setAgent("pm1", "claude", ack);
    assert.equal(peer.calls, 0, `止める側が身代わりなので待たない（${peer.calls}）`);
  });
});

test("AP-SWAP5 替え先の定義の既定モデルが一覧に無い時は、理由つきで断り、元の agent のまま動き続ける（launchRefusal）", async () => {
  const r = await rig({ cxDefault: "no-such-model-xyz" });
  await withCodexPath(r.dir, async () => {
    await r.mgr.restore();
    await until(() => r.mgr.list().find((x) => x.name === "pm1")?.state === "connected");
    await assert.rejects(r.mgr.setAgent("pm1", "a-cx", ack), (e: Error) => /一覧に無いので起動しない/.test(e.message) && !/元に戻した/.test(e.message), "止める前に断る（止めて巻き戻す道に入らない）");
    assert.equal(r.kept.length, 0, "止めていないので預かりも引き取らない");
    const rec = await recOf(r);
    assert.equal(rec.agent, undefined, "元の claude のまま");
    assert.equal(rec.modelId, undefined);
    assert.equal(r.mgr.list().find((x) => x.name === "pm1")!.state, "connected", "動き続ける");
  });
});

test("AP-SWAP6 断る筋（替え先の既定が一覧に無い）では、引継ぎの指示を作らない（wakeStartup を呼ばない = 端末に起こした区切りを積まず、引継ぎも取り出さない）", async () => {
  const r = await rig({ cxDefault: "no-such-model-xyz" });
  await withCodexPath(r.dir, async () => {
    await r.mgr.restore();
    await until(() => r.mgr.list().find((x) => x.name === "pm1")?.state === "connected");
    wakeCalls.length = 0;
    await assert.rejects(r.mgr.setAgent("pm1", "a-cx", ack), /一覧に無いので起動しない/);
    assert.deepEqual(wakeCalls, [], "断った後に wakeStartup（prepareWake = WAKE_DIVIDER の push・引継ぎの取り出し）が走っていない");
    assert.equal((await recOf(r)).waking, undefined);
  });
});

const readBoth = async (dir: string): Promise<Record<string, string>> => {
  const out: Record<string, string> = {};
  for (const f of ["sessions.json", "agent-sessions.json"]) if (existsSync(join(dir, f))) out[f] = await readFile(join(dir, f), "utf8");
  return out;
};

test("AP-SWAP7 成功の筋: 止める前（未読を引き取る時）の file に waking:true が書かれ、その file から restore すると同じ引継ぎで起こし直す", async () => {
  let atStop: Record<string, string> = {};
  const r = await rig({ onTake: async (d) => { atStop = await readBoth(d); } });
  await withCodexPath(r.dir, async () => {
    await r.mgr.restore();
    await until(() => r.mgr.list().find((x) => x.name === "pm1")?.state === "connected");
    await r.mgr.setAgent("pm1", "a-cx", ack);
  });
  const recs = Object.values(atStop).flatMap((t) => JSON.parse(t) as SavedSession[]);
  const rec = recs.find((x) => x.name === "pm1")!;
  assert.equal(rec.agentId, "a-cx");
  assert.equal(rec.waking, true, "stopping の前の file に waking が在る");
  assert.ok(rec.sleepHandoff);
  assert.equal(rec.sleeping, undefined);
  // その file から restore する
  const r2 = await rig({ seed: atStop, codexStart: false });
  await withCodexPath(r2.dir, async () => {
    await r2.mgr.restore();
    await until(() => r2.logs.some((l) => l.includes("同じ引継ぎで起こし直す: pm1")));
  });
});

test("AP-SWAP8 引継ぎを取り出す前（wakeStartup の時）の file に waking:true が在り、その file から restore すると同じ引継ぎで起こし直す", async () => {
  let atWake: Record<string, string> = {};
  const r = await rig({ onWake: async (d) => { atWake = await readBoth(d); } });
  await withCodexPath(r.dir, async () => {
    await r.mgr.restore();
    await until(() => r.mgr.list().find((x) => x.name === "pm1")?.state === "connected");
    await r.mgr.setAgent("pm1", "a-cx", ack);
  });
  const rec = Object.values(atWake).flatMap((t) => JSON.parse(t) as SavedSession[]).find((x) => x.name === "pm1")!;
  assert.equal(rec.agentId, "a-cx");
  assert.equal(rec.waking, true, "引継ぎを取り出す前の最初の保存に waking が在る");
  assert.ok(rec.sleepHandoff);
  assert.equal(rec.sleeping, undefined);
  wakeCalls.length = 0;
  const r2 = await rig({ seed: atWake, codexStart: false });
  await withCodexPath(r2.dir, async () => {
    await r2.mgr.restore();
    await until(() => r2.logs.some((l) => l.includes("同じ引継ぎで起こし直す: pm1")));
    await until(() => wakeCalls.includes("fb-1"));
  });
});

test("AP-SWAP8 wakeStartup が投げて断った時は、記録が元に戻り（waking・新しい agent・引継ぎが file に残らない）、元のまま動き続ける", async () => {
  const r = await rig({ wake: "throw" });
  await withCodexPath(r.dir, async () => {
    await r.mgr.restore();
    await until(() => r.mgr.list().find((x) => x.name === "pm1")?.state === "connected");
    await assert.rejects(r.mgr.setAgent("pm1", "a-cx", ack), /引継ぎの指示を作れないので替えない/);
    const recs = Object.values(await readBoth(r.dir)).flatMap((t) => JSON.parse(t) as SavedSession[]);
    const rec = recs.find((x) => x.name === "pm1")!;
    assert.equal(rec.waking, undefined);
    assert.equal(rec.agentId, undefined);
    assert.equal(rec.sleepHandoff, undefined);
    assert.equal(r.kept.length, 0);
    assert.equal(r.mgr.list().find((x) => x.name === "pm1")!.state, "connected");
  });
});

const dividers = (core: ReturnType<typeof createCore>): number => {
  let n = 0;
  core.subscribe("pm1", undefined, (ev) => { if (ev.type === "chunk" && ev.data.toString() === "WAKE-DIVIDER") n++; });
  return n;
};

test("AP-STOP6 ① 種類替えの途中で stopSession が来ても、替え終えた後も止まったまま（起動し切らない）", async () => {
  let stopP: Promise<unknown> | undefined;
  let mgrRef: Awaited<ReturnType<typeof rig>>["mgr"] | undefined;
  const r = await rig({ midSwap: () => { stopP = mgrRef!.stop("pm1"); } });
  mgrRef = r.mgr;
  await withCodexPath(r.dir, async () => {
    await r.mgr.restore();
    await until(() => r.mgr.list().find((x) => x.name === "pm1")?.state === "connected");
    await r.mgr.setAgent("pm1", "a-cx", ack);
    await stopP;
    await new Promise((res) => setTimeout(res, 500));
    const st = r.mgr.list().find((x) => x.name === "pm1")!.state;
    assert.notEqual(st, "connected", `止めた session は起動し切らない（${st}）`);
    assert.ok(st === "stopped" || st === "disconnected" || st === "idle" || st !== "starting", st);
  });
});

test("AP-STOP6 ② 区切りを積んだ後に起動が失敗して巻き戻る時は、積んだ区切りを元の端末から取り除く", async () => {
  retracted.n = 0;
  const r = await rig({ divider: true, codexBroken: true });
  await withCodexPath(r.dir, async () => {
    r.core.register("pm1");
    await r.mgr.restore();
    await until(() => r.mgr.list().find((x) => x.name === "pm1")?.state === "connected");
    await assert.rejects(r.mgr.setAgent("pm1", "a-cx", ack), /元に戻した/);
    assert.equal(retracted.n, 1, "積んだ区切りを 1 回取り除く");
    assert.equal(dividers(r.core), 0, "区切りが残らない");
  });
});

// AP-STOP7: 利用者の stop は進行中の操作を待たずに走り、後から終わった操作は止めた印を消さず起こさない
const stoppedState = (st: string | undefined): boolean => st === "stopped" || st === "disconnected" || st === "idle";
function gate(): { p: Promise<void>; open: () => void } {
  let open!: () => void;
  const p = new Promise<void>((res) => { open = res; });
  return { p, open };
}
const soon = async <T>(p: Promise<T>, what: string): Promise<T> => {
  let t: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([p, new Promise<never>((_, rej) => { t = setTimeout(() => rej(new Error(`${what}: 進行中の操作を待っている`)), 3000); })]);
  } finally { clearTimeout(t); }
};

test("AP-STOP7 (a) 起床の途中（起動の指示を作っている最中）の stop はすぐ止まり、詰まりが解けた後も止まったまま。止めた後の起こしは起きる", async () => {
  const hold = gate();
  const reached = gate();
  const sleeping = JSON.stringify([{ name: "pm1", path: "", permissionMode: "auto", conversation: true, createdAt: "2026-01-01T00:00:00Z", sleeping: true, sleepHandoff: { id: "h1", stored: "file" } }]);
  const r = await rig({ onWake: async () => { reached.open(); await hold.p; } });
  const recPath = join(r.dir, "ws", "pm1");
  await writeFile(join(r.dir, "sessions.json"), sleeping.replace('"path":""', `"path":${JSON.stringify(recPath)}`));
  await r.mgr.restore();
  const wakeP = r.mgr.wake("pm1").catch(() => undefined);
  await soon(reached.p, "wake");
  await soon(r.mgr.stop("pm1"), "stop");
  hold.open();
  await wakeP;
  await new Promise((res) => setTimeout(res, 500));
  assert.ok(stoppedState(r.mgr.list().find((x) => x.name === "pm1")!.state), "止めた session は起動し切らない");
  const rec = (await r.saved("sessions.json")).find((x) => x.name === "pm1")!;
  assert.equal(rec.waking, undefined, "waking を残さない");
  // 止めた後の restartSession（stop → wake / start）は起きる
  await r.mgr.restartSession("pm1");
  await until(() => r.mgr.list().find((x) => x.name === "pm1")?.state === "connected");
});

test("AP-STOP7 (b) 種類替えの代替の引継ぎが詰まっている最中の stop はすぐ止まり、詰まりが解けた後も起動し切らない", async () => {
  const hold = gate();
  const r = await rig({ fbHold: hold.p });
  await withCodexPath(r.dir, async () => {
    await r.mgr.restore();
    await until(() => r.mgr.list().find((x) => x.name === "pm1")?.state === "connected");
    const swapP = r.mgr.setAgent("pm1", "a-cx", ack).catch(() => undefined);
    await until(() => r.fbCalls.length > 0);
    await soon(r.mgr.stop("pm1"), "stop");
    hold.open();
    await swapP;
    await new Promise((res) => setTimeout(res, 500));
    assert.ok(stoppedState(r.mgr.list().find((x) => x.name === "pm1")!.state), "止めた session は起動し切らない");
    const recs = Object.values(await readBoth(r.dir)).flatMap((t) => JSON.parse(t) as SavedSession[]);
    assert.equal(recs.find((x) => x.name === "pm1")!.waking, undefined);
  });
});

test("AP-STOP7 (c) restartFresh の途中の stop はすぐ止まり、詰まりが解けた後も起動し切らない", async () => {
  const hold = gate();
  const taking = gate();
  const r = await rig({ onTake: async () => { taking.open(); await hold.p; } });
  await r.mgr.restore();
  await until(() => r.mgr.list().find((x) => x.name === "pm1")?.state === "connected");
  const fresh = r.mgr.restartFresh("pm1").catch(() => undefined);
  await soon(taking.p, "restartFresh");
  await soon(r.mgr.stop("pm1"), "stop");
  hold.open();
  await fresh;
  await new Promise((res) => setTimeout(res, 500));
  assert.ok(stoppedState(r.mgr.list().find((x) => x.name === "pm1")!.state), "止めた session は起動し切らない");
  // (d) 止めた後の起こし（start）は起きる
  await r.mgr.start("pm1", { resume: true });
  await until(() => r.mgr.list().find((x) => x.name === "pm1")?.state === "connected");
});

test("AP-STOP8 supervisor.start 自体が詰まっている最中の stop はすぐ止まり、start が後から返っても connected にならない", async () => {
  const hold = gate();
  const reached = gate();
  const r = await rig({ startHold: { p: hold.p, reached: reached.open } });
  const restoreP = r.mgr.restore().catch(() => undefined);
  await soon(reached.p, "supervisor.start");
  await soon(r.mgr.stop("pm1"), "stop");
  hold.open();
  await restoreP;
  await new Promise((res) => setTimeout(res, 800));
  assert.ok(stoppedState(r.mgr.list().find((x) => x.name === "pm1")!.state), "止めた session は connected にならない");
});

// AP-STOP9: 利用者の stop は記録に印を残し、起こすのは restartSession だけ
const pm1 = (r: { mgr: { list: () => { name: string; state: string; sleeping: boolean }[] } }) => r.mgr.list().find((x) => x.name === "pm1")!;
const sleepingSeed = (dir: string, extra: Record<string, unknown> = {}): Record<string, string> => ({
  "sessions.json": JSON.stringify([{ name: "pm1", path: join(dir, "ws", "pm1"), permissionMode: "auto", conversation: true, createdAt: "2026-01-01T00:00:00Z", sleeping: true, sleepHandoff: { id: "h1", stored: "file" }, ...extra }]),
});
async function readRecs(dir: string): Promise<SavedSession[]> {
  return Object.values(await readBoth(dir)).flatMap((t) => JSON.parse(t) as SavedSession[]);
}
/** Center の再起動: 同じ記録を読み直した新しい manager。 */
async function reborn(r: { dir: string }, o: Rig = {}) {
  const seed: Record<string, string> = {};
  for (const f of ["sessions.json", "agent-sessions.json"]) if (existsSync(join(r.dir, f))) seed[f] = readFileSync(join(r.dir, f), "utf8");
  // 記録の path は元の dir の物（そのまま使う）
  return rig({ ...o, seed });
}
const lastSleep = (r: { sleepCalls: [string, boolean][] }): boolean | undefined => r.sleepCalls.filter((c) => c[0] === "pm1").at(-1)?.[1];

test("AP-STOP9 (a) 種類替えの supervisor.add の前後で止めると stoppedAfterSwap を通り、waking が残らず setAgent が断られず、Center の再起動の後も止まったまま", async () => {
  let r!: Awaited<ReturnType<typeof rig>>;
  let once = false;
  r = await rig({ onTake: async () => { if (once) return; once = true; await r.mgr.stop("pm1"); } });
  await withCodexPath(r.dir, async () => {
    await r.mgr.restore();
    await until(() => pm1(r).state === "connected");
    const stopSeen = r.mgr.setAgent("pm1", "a-cx", ack).catch(() => undefined);
    await stopSeen;
    await new Promise((res) => setTimeout(res, 500));
    assert.ok(stoppedState(pm1(r).state), "止めたまま");
    const rec = (await readRecs(r.dir)).find((x) => x.name === "pm1")!;
    assert.equal(rec.waking, undefined, "waking を残さない");
    assert.equal(rec.sleeping, undefined, "眠りにしない");
    assert.equal(rec.userStopped, true, "止めた印を残す");
    assert.ok(rec.sleepHandoff, "引継ぎは残す");
    assert.notEqual(lastSleep(r), true, "身代わりを立てない");
    // setAgent が「起こしている途中」で断られない
    await r.mgr.setAgent("pm1", "claude", ack).catch((e: Error) => assert.ok(!/起こしている途中/.test(e.message), e.message));
    // Center の再起動の後も止まったまま
    const wakesBefore = wakeCalls.length;
    const r2 = await reborn(r);
    await r2.mgr.restore();
    await new Promise((res) => setTimeout(res, 800));
    assert.ok(stoppedState(pm1(r2).state), "再起動の後も止まったまま");
    assert.equal(wakeCalls.length, wakesBefore, "再起動で引継ぎの起床をしない");
  });
});

test("AP-STOP9 (b) 起床の途中で止めると止まったまま・身代わり無し・message で起きない", async () => {
  const hold = gate();
  const reached = gate();
  const r = await rig({ seed: undefined, onWake: async () => { reached.open(); await hold.p; } });
  for (const [f, b] of Object.entries(sleepingSeed(r.dir))) await writeFile(join(r.dir, f), b);
  await r.mgr.restore();
  const wakeP = r.mgr.wake("pm1").catch(() => undefined);
  await soon(reached.p, "wake");
  await soon(r.mgr.stop("pm1"), "stop");
  hold.open();
  await wakeP;
  await new Promise((res) => setTimeout(res, 500));
  const rec = (await readRecs(r.dir)).find((x) => x.name === "pm1")!;
  assert.equal(rec.waking, undefined);
  assert.equal(rec.sleeping, undefined, "sleeping を立てない");
  assert.equal(rec.userStopped, true);
  assert.equal(rec.sleepHandoff?.id, "h1", "引継ぎは残す");
  assert.notEqual(lastSleep(r), true, "身代わりを立てない");
  // message の到着（身代わり・眠りの門）が wake を呼んでも起きない
  await r.mgr.wake("pm1");
  await new Promise((res) => setTimeout(res, 300));
  assert.ok(stoppedState(pm1(r).state));
});

test("AP-STOP9 (c) 眠っている session を止めると身代わりが外れ、message で起きず、state は stopped", async () => {
  const r = await rig();
  for (const [f, b] of Object.entries(sleepingSeed(r.dir))) await writeFile(join(r.dir, f), b);
  await r.mgr.restore();
  assert.equal(pm1(r).sleeping, true);
  await r.mgr.stop("pm1");
  assert.equal(lastSleep(r), false, "身代わりを外す");
  assert.equal(pm1(r).state, "stopped");
  assert.equal(pm1(r).sleeping, false, "眠りでなく stopped として返る");
  await r.mgr.wake("pm1");
  await new Promise((res) => setTimeout(res, 300));
  assert.ok(stoppedState(pm1(r).state));
  assert.equal(pm1(r).sleeping, false);
});

test("AP-STOP9 (d) 止めた session は Center の再起動の後も止まったまま（toRestore・rewake で起きない）", async () => {
  const r = await rig();
  await r.mgr.restore();
  await until(() => pm1(r).state === "connected");
  await r.mgr.stop("pm1");
  assert.equal((await readRecs(r.dir)).find((x) => x.name === "pm1")!.userStopped, true);
  const r2 = await reborn(r);
  await r2.mgr.restore();
  await new Promise((res) => setTimeout(res, 800));
  assert.ok(stoppedState(pm1(r2).state), "再起動の後も止まったまま");
  // 眠りの形で引継ぎが残り waking だった記録も、止めた印が在れば rewake しない
  const r3 = await rig();
  for (const [f, b] of Object.entries(sleepingSeed(r3.dir, { sleeping: undefined, waking: true, userStopped: true }))) await writeFile(join(r3.dir, f), b);
  const before = wakeCalls.length;
  await r3.mgr.restore();
  await new Promise((res) => setTimeout(res, 800));
  assert.ok(stoppedState(pm1(r3).state));
  assert.equal(wakeCalls.length, before, "rewake しない");
});

test("AP-STOP9 (e) restartSession は引継ぎが在れば引継ぎで、無ければ resume で起き、印が消える", async () => {
  // 引継ぎ在り
  const r = await rig();
  for (const [f, b] of Object.entries(sleepingSeed(r.dir, { userStopped: true }))) await writeFile(join(r.dir, f), b);
  await r.mgr.restore();
  assert.ok(stoppedState(pm1(r).state));
  const before = wakeCalls.length;
  await r.mgr.restartSession("pm1");
  await until(() => pm1(r).state === "connected");
  assert.equal(wakeCalls.length, before + 1, "引継ぎで起こした");
  assert.equal((await readRecs(r.dir)).find((x) => x.name === "pm1")!.userStopped, undefined, "印が消える");
  // 引継ぎ無し
  const r2 = await rig();
  await r2.mgr.restore();
  await until(() => pm1(r2).state === "connected");
  await r2.mgr.stop("pm1");
  const b2 = wakeCalls.length;
  await r2.mgr.restartSession("pm1");
  await until(() => pm1(r2).state === "connected");
  assert.equal(wakeCalls.length, b2, "引継ぎは使わない（resume）");
  assert.equal((await readRecs(r2.dir)).find((x) => x.name === "pm1")!.userStopped, undefined);
});

test("AP-STOP9 (f) 詰まっている起動の最中に stop → start で起こすと、古い起動が返っても新しい起動を止めない", async () => {
  const hold = gate();
  const reached = gate();
  const r = await rig({ startHold: { p: hold.p, reached: reached.open } });
  for (const [f, b] of Object.entries(sleepingSeed(r.dir))) await writeFile(join(r.dir, f), b);
  await r.mgr.restore();
  const wakeP = r.mgr.wake("pm1").catch(() => undefined);
  await soon(reached.p, "launch");
  await soon(r.mgr.stop("pm1"), "stop");
  await r.mgr.start("pm1", { resume: true });
  await until(() => pm1(r).state === "connected");
  hold.open();
  await wakeP;
  await new Promise((res) => setTimeout(res, 800));
  assert.equal(pm1(r).state, "connected", "新しい起動が止まらない");
});

test("AP-STOP10 autostart（start の auto）は止めた session を起こさず、印も消さない。明示の start は印を消して起こす", async () => {
  const r = await rig();
  await r.mgr.restore();
  await until(() => pm1(r).state === "connected");
  await r.mgr.stop("pm1");
  assert.ok(stoppedState(pm1(r).state));
  // 同じ process の autostart
  await r.mgr.start("pm1", { auto: true });
  await new Promise((res) => setTimeout(res, 500));
  assert.ok(stoppedState(pm1(r).state), "autostart で起きない");
  assert.equal((await readRecs(r.dir)).find((x) => x.name === "pm1")!.userStopped, true, "印が残る");
  // Center の再起動の後の autostart（restore の後に走る）
  const r2 = await reborn(r);
  await r2.mgr.restore();
  await r2.mgr.start("pm1", { auto: true });
  await new Promise((res) => setTimeout(res, 500));
  assert.ok(stoppedState(pm1(r2).state), "再起動の後の autostart でも起きない");
  assert.equal((await readRecs(r2.dir)).find((x) => x.name === "pm1")!.userStopped, true, "再起動の後も印が残る");
  // 明示の start は起こす
  await r2.mgr.start("pm1", { resume: true });
  await until(() => pm1(r2).state === "connected");
  assert.equal((await readRecs(r2.dir)).find((x) => x.name === "pm1")!.userStopped, undefined, "明示の start は印を消す");
  // 止めていない session の autostart は今まで通り起こす
  const r3 = await rig();
  await r3.mgr.restore();
  await r3.mgr.start("pm1", { auto: true });
  await until(() => pm1(r3).state === "connected");
});

test("AP-STOP10 (f の残り) restartFresh の起動を詰まらせた最中に stop → start で起こすと、古い restartFresh が返っても新しい起動を止めない", async () => {
  const hold = gate();
  const reached = gate();
  const r = await rig({ startHold: { p: hold.p, reached: reached.open, skip: 1 } });
  await r.mgr.restore();
  await until(() => pm1(r).state === "connected");
  const fresh = r.mgr.restartFresh("pm1").catch(() => undefined);
  await soon(reached.p, "restartFresh の起動");
  await soon(r.mgr.stop("pm1"), "stop");
  await r.mgr.start("pm1", { resume: true });
  await until(() => pm1(r).state === "connected");
  hold.open();
  await fresh;
  await new Promise((res) => setTimeout(res, 800));
  assert.equal(pm1(r).state, "connected", "新しい起動が止まらない");
  assert.equal((await readRecs(r.dir)).find((x) => x.name === "pm1")!.userStopped, undefined);
});

test("AP-STOP10 (f の残り) setAgent の起動を詰まらせた最中に stop → start で起こすと、古い setAgent が返っても新しい起動を止めない", async () => {
  const hold = gate();
  const reached = gate();
  const r = await rig({ startHold: { p: hold.p, reached: reached.open, skip: 1 } });
  await withCodexPath(r.dir, async () => {
    await r.mgr.restore();
    await until(() => pm1(r).state === "connected");
    const sw = r.mgr.setAgent("pm1", "a-cx", ack).catch(() => undefined);
    await soon(reached.p, "setAgent の起動");
    await soon(r.mgr.stop("pm1"), "stop");
    await r.mgr.start("pm1", { resume: true });
    await until(() => pm1(r).state === "connected");
    hold.open();
    await sw;
    await new Promise((res) => setTimeout(res, 800));
    assert.equal(pm1(r).state, "connected", "新しい起動が止まらない");
  });
});

// AP-STOP12 A: 種類替えの巻き戻しで、止めた印・waking の消しが戻らない（記録を stop の前の写しで戻すと印が消え、次の Center の再起動で起きる）
test("AP-STOP12 A 種類替えの引継ぎの指示を作っている最中の stop → 巻き戻しの後も止めた印が残り、Center の再起動で起きない", async () => {
  const hold = gate();
  const reached = gate();
  const r = await rig({ onWake: async () => { reached.open(); await hold.p; } });
  await withCodexPath(r.dir, async () => {
    await r.mgr.restore();
    await until(() => pm1(r).state === "connected");
    const sw = r.mgr.setAgent("pm1", "a-cx", ack).catch(() => undefined);
    await soon(reached.p, "wakeStartup");
    await soon(r.mgr.stop("pm1"), "stop");
    hold.open();
    await sw;
    await new Promise((res) => setTimeout(res, 300));
    const rec = (await readRecs(r.dir)).find((x) => x.name === "pm1")!;
    assert.equal(rec.userStopped, true, "止めた印が巻き戻しで消えない");
    assert.equal(rec.waking, undefined);
    assert.notEqual(rec.sleeping, true);
    const r2 = await reborn(r);
    await r2.mgr.restore();
    await new Promise((res) => setTimeout(res, 600));
    assert.ok(stoppedState(pm1(r2).state), "再起動の後も止まったまま");
  });
});

// AP-STOP12 C: setModel の restart の、止めた後の起動
test("AP-STOP12 C setModel(restart) の supervisor.stop の最中の stop → 起動に進まず止まったまま", async () => {
  const hold = gate();
  const reached = gate();
  const r = await rig({ stopHold: { p: hold.p, reached: reached.open } });
  await r.mgr.restore();
  await until(() => pm1(r).state === "connected");
  const sm = r.mgr.setModel("pm1", "sonnet", { restart: true }).catch(() => undefined);
  await soon(reached.p, "supervisor.stop");
  await soon(r.mgr.stop("pm1"), "stop");
  hold.open();
  await sm;
  await new Promise((res) => setTimeout(res, 600));
  assert.ok(stoppedState(pm1(r).state), "止めた session を setModel が起こさない");
  assert.equal((await readRecs(r.dir)).find((x) => x.name === "pm1")!.userStopped, true);
});
