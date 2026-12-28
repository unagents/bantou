import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, test } from "node:test";
import { parseConfig, type Config, type ProjectConfig } from "../src/config.js";
import { createApprovals } from "../src/approvals.js";
import { createEventHub, type SessionsEvent } from "../src/events.js";
import type { RcStatus, RemoteControlSupervisor } from "../src/remote-control.js";
import { type SavedSession } from "../src/sessions.js";
import { createStartedManager as createSessionManager } from "./helpers/started-manager.js";
import { createSleepGate } from "../src/sleep-gate.js";
import type { LinkClient, LinkInbound, PeerMark } from "../src/server-link.js";
import { createJsonListStore } from "../src/store.js";
import { createInputLock } from "../src/input-lock.js";
import { createStartupInput, type StartupOutcome, type StartupRun } from "../src/startup-input.js";

const FAKE_CLAUDE = fileURLToPath(new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url));
const mgrs: { list(): { name: string }[]; stop(n: string): Promise<unknown> }[] = [];

/** supervisor の偽物（stop を持つ）。 */
function fakeSupervisor(initial: ProjectConfig[]) {
  const map = new Map<string, RcStatus>();
  const calls: string[] = [];
  const starts: { name: string; resume: boolean; prompt?: string }[] = [];
  const mk = (p: ProjectConfig): RcStatus => ({
    project: p.name, path: p.path, state: "stopped", pid: null, sessionUrl: null, environmentUrl: null,
    restarts: 0, lastExit: null, startedAt: null, args: null, instructions: false, claude: { path: "claude", source: "PATH" },
    auth: "ok", loginUrl: null, loginError: null,
  });
  for (const p of initial) map.set(p.name, mk(p));
  const sup = {
    add: (p: ProjectConfig) => {
      calls.push(`add:${p.name}`);
      map.set(p.name, mk(p));
    },
    remove: async (n: string) => {
      calls.push(`remove:${n}`);
      map.delete(n);
    },
    start: async (n: string, o?: { resume?: boolean; prompt?: string }) => {
      calls.push(`start:${n}${o?.resume ? ":resume" : ""}`);
      starts.push({ name: n, resume: o?.resume === true, ...(o?.prompt !== undefined ? { prompt: o.prompt } : {}) });
      const s = map.get(n)!;
      s.state = "connected";
      s.pid = 4242;
      s.startedAt = `t${starts.length}`; s.startSeq = (s.startSeq ?? 0) + 1; // 起動を始めた印（startWith が見分ける）
      s.sessionUrl = `https://claude.ai/code/session_${n}`;
      return { ...s };
    },
    stop: async (n: string) => {
      calls.push(`stop:${n}`);
      const s = map.get(n)!;
      s.state = "stopped";
      s.pid = null;
      return { ...s };
    },
    setInstructions: () => {},
    setAddDirs: () => {},
    setOutputStyle: () => {},
    setMemory: () => {},
    status: (n: string) => ({ ...map.get(n)! }),
    list: () => [...map.values()].map((s) => ({ ...s })),
  } as unknown as RemoteControlSupervisor;
  return { sup, calls, map, starts };
}

let dir: string;
let config: Config;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "center-sleep-"));
  config = parseConfig({ conversationView: false, workspace: join(dir, "ws"), projects: [{ name: "cfg", path: join(dir, "cfgproj") }] }, join(dir, "c.json"));
});
// 後始末の stop（利用者の stop は身代わりを外し終えるまで待つ）で、手動で放す身代わりの gate を待たない
let cleaning = false;
afterEach(async () => {
  cleaning = true;
  for (const m of mgrs.splice(0)) for (const x of m.list()) await m.stop(x.name).catch(() => {});
  cleaning = false;
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

const setup = (extra: Partial<Parameters<typeof createSessionManager>[0]> = {}) => {
  const fs = fakeSupervisor(config.projects);
  const store = createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {});
  const events = createEventHub();
  const seen: SessionsEvent[] = [];
  events.subscribe((e) => seen.push(e));
  const changes: string[] = [];
  const mgr = createSessionManager({
    config, supervisor: fs.sup, store, log: () => {}, waitMs: 0, events,
    onSleepChange: (n, s) => changes.push(`${n}:${s}`),
    conversation: { claudePath: process.execPath, prefixArgs: [FAKE_CLAUDE] },
    ...extra,
  } as Parameters<typeof createSessionManager>[0]);
  mgrs.push(mgr);
  return { ...fs, store, mgr, seen, changes };
};
const savedOf = async (): Promise<SavedSession[]> => JSON.parse(await readFile(join(dir, "sessions.json"), "utf8")) as SavedSession[];

// E2-3 で消す（端末の道: supervisor.start・stop の呼びの assert）。sleep/wake の性質は conversation-resession-b13・conversation-first-message-b12 が会話の道で確かめる
test.skip("sleep: claude を止め（stop）、sleeping を保存し、一覧は state=stopped・sleeping=true。event と身代わり通知が出る。remove はしない（記録は残る）", async () => {
  const { mgr, calls, seen, changes } = setup();
  await mgr.create({ name: "pm1" });
  const r = await mgr.sleep("pm1");
  assert.equal(r.state, "stopped");
  assert.equal(r.sleeping, true);
  assert.deepEqual(calls, ["add:pm1", "start:pm1", "stop:pm1"]);
  assert.equal(mgr.list().find((s) => s.name === "pm1")?.sleeping, true);
  assert.equal((await savedOf())[0].sleeping, true);
  assert.ok(seen.some((e) => e.reason === "sleep" && e.name === "pm1"));
  assert.deepEqual(changes, ["pm1:true"]);
  // 起きていない他の session は sleeping でない
  assert.equal(mgr.list().find((s) => s.name === "cfg")?.sleeping, false);
});

test("sleep: 眠っている session にもう一度 sleep しても何もしない（stop は 1 回）", async () => {
  const { mgr, calls } = setup();
  await mgr.create({ name: "pm1" });
  await mgr.sleep("pm1");
  await mgr.sleep("pm1");
  assert.equal(calls.filter((c) => c === "stop:pm1").length, 1);
});

test("sleep / wake: config 由来・未定義の session は error", async () => {
  const { mgr } = setup();
  await assert.rejects(() => mgr.sleep("cfg"), /config 由来/);
  await assert.rejects(() => mgr.sleep("nope"), /未定義の session: nope/);
  await assert.rejects(() => mgr.wake("nope"), /未定義の session: nope/);
});

// E2-3 で消す（端末の道: supervisor.start・stop の呼びの assert）。sleep/wake の性質は conversation-resession-b13・conversation-first-message-b12 が会話の道で確かめる
test.skip("wake: スリープを解いて --continue（resume）で起動し直す。保存・event・身代わり解除の通知が出る", async () => {
  const { mgr, calls, seen, changes } = setup();
  await mgr.create({ name: "pm1" });
  await mgr.sleep("pm1");
  const r = await mgr.wake("pm1");
  assert.equal(r.sleeping, false);
  assert.equal(r.state, "connected");
  assert.deepEqual(calls, ["add:pm1", "start:pm1", "stop:pm1", "start:pm1:resume"]);
  assert.equal((await savedOf())[0].sleeping, undefined);
  assert.deepEqual(changes, ["pm1:true", "pm1:false"]);
  assert.equal(seen.filter((e) => e.reason === "sleep").length, 2);
});

// E2-3 で消す（端末の道: supervisor.start・stop の呼びの assert）。sleep/wake の性質は conversation-resession-b13・conversation-first-message-b12 が会話の道で確かめる
test.skip("wake: supervisor.start が失敗したら、眠ったままに戻す（sleeping を保存、身代わりを置き直す通知、エラーを返す）", async () => {
  const { mgr, sup, changes } = setup();
  await mgr.create({ name: "pm1" });
  await mgr.sleep("pm1");
  let fail = true;
  const realStart = sup.start;
  (sup as unknown as { start: unknown }).start = async (n: string, o?: { resume?: boolean }) => {
    if (fail) throw new Error("start 失敗");
    return realStart.call(sup, n, o);
  };
  await assert.rejects(() => mgr.wake("pm1"), /start 失敗/);
  assert.equal(mgr.list().find((s) => s.name === "pm1")?.sleeping, true);
  assert.equal((await savedOf())[0].sleeping, true);
  assert.deepEqual(changes, ["pm1:true", "pm1:false", "pm1:true"]);
  fail = false;
  const r = await mgr.wake("pm1");
  assert.equal(r.sleeping, false);
});

// E2-3 で消す（端末の道: supervisor.start・stop の呼びの assert）。sleep/wake の性質は conversation-resession-b13・conversation-first-message-b12 が会話の道で確かめる
test.skip("wake: 眠っていない session には何もしない（start しない）", async () => {
  const { mgr, calls } = setup();
  await mgr.create({ name: "pm1" });
  const r = await mgr.wake("pm1");
  assert.equal(r.state, "connected");
  assert.deepEqual(calls, ["add:pm1", "start:pm1"]);
});

// E2-3 で消す（端末の道: supervisor.start・stop の呼びの assert）。sleep/wake の性質は conversation-resession-b13・conversation-first-message-b12 が会話の道で確かめる
test.skip("restore: 眠っていた session は起動せず眠ったまま復帰し、身代わりの通知が出る。眠っていない session は --continue で復帰する", async () => {
  const mk = (name: string, sleeping?: boolean): SavedSession => ({ name, path: join(dir, name), permissionMode: "auto", createdAt: "2026-11-21T00:00:00Z", ...(sleeping ? { sleeping } : {}) });
  await writeFile(join(dir, "sessions.json"), JSON.stringify([mk("zzz", true), mk("awake")]));
  const { mgr, calls, changes } = setup();
  await mgr.restore();
  assert.deepEqual(calls, ["add:zzz", "add:awake", "start:awake:resume"]);
  assert.deepEqual(changes, ["zzz:true"]);
  const l = mgr.list();
  assert.equal(l.find((s) => s.name === "zzz")?.sleeping, true);
  assert.equal(l.find((s) => s.name === "zzz")?.state, "stopped");
  assert.equal(l.find((s) => s.name === "awake")?.sleeping, false);
});

const savedMk = (name: string, sleeping?: boolean): SavedSession => ({ name, path: join(dir, name), permissionMode: "auto", createdAt: "2026-11-21T00:00:00Z", ...(sleeping ? { sleeping } : {}) });

/** 起動の指示と入力の停止を実物で組んだ setup（daemon.ts と同じ配線）。 */
const setupStartup = (extra: Partial<Parameters<typeof createSessionManager>[0]> = {}) => {
  const outcomes: string[] = [];
  const lock = createInputLock({ log: () => {}, onUnlocked: (n, r) => startup.onUnlocked(n, r) });
  const startup = createStartupInput({ lock, log: () => {} });
  const run = (name: string): StartupRun => ({ prompt: `P:${name}`, settle: (o: StartupOutcome) => void outcomes.push(`${name}:${o}`) });
  return { ...setup({ startup, restoreStartup: (n) => run(n), ...extra }), lock, outcomes, startup, run };
};

// E2-3 で消す（端末の道: supervisor.start・stop の呼びの assert）。sleep/wake の性質は conversation-resession-b13・conversation-first-message-b12 が会話の道で確かめる
test.skip("restore: 起動の指示は非スリープ・成功の session にだけ。lock してから supervisor.start(resume・prompt)。released で解け、渡し終えになる（A）", async () => {
  await writeFile(join(dir, "sessions.json"), JSON.stringify([savedMk("zzz", true), savedMk("awake")]));
  const { mgr, starts, lock, outcomes } = setupStartup();
  await mgr.restore();
  assert.deepEqual(starts, [{ name: "awake", resume: true, prompt: "P:awake" }]);
  assert.equal(lock.isLocked("awake"), true, "指示が書かれるまで入力を止める");
  assert.equal(lock.isLocked("zzz"), false);
  lock.unlock("awake", "released");
  assert.deepEqual(outcomes, ["awake:released"]);
  assert.equal(lock.isLocked("awake"), false);
});

// E2-3 で消す（端末の道: supervisor.start・stop の呼びの assert）。sleep/wake の性質は conversation-resession-b13・conversation-first-message-b12 が会話の道で確かめる
test.skip("restore: 起動の指示を作らない（リセッション待ち等）session は指示も入力の停止も無い。新規・手で起動し直す・スリープ→wake（引継ぎ無し）・自動の再起動の経路にも無い（A・3 つ以外）", async () => {
  await writeFile(join(dir, "sessions.json"), JSON.stringify([savedMk("zzz", true), savedMk("busy")]));
  const { mgr, starts, lock } = setupStartup({ restoreStartup: () => undefined });
  await mgr.restore();
  await mgr.wake("zzz");
  await mgr.create({ name: "fresh" });
  await mgr.sleep("fresh");
  await mgr.wake("fresh");
  assert.ok(starts.length >= 4);
  assert.ok(starts.every((x) => x.prompt === undefined), "prompt が付くのは 3 つの場面だけ");
  for (const n of ["zzz", "busy", "fresh"]) assert.equal(lock.isLocked(n), false, n);
});

// E2-3 で消す（端末の道: supervisor.start・stop の呼びの assert）。sleep/wake の性質は conversation-resession-b13・conversation-first-message-b12 が会話の道で確かめる
test.skip("restore: supervisor.start が投げたら入力の停止を解き（指示は渡らなかった扱い）、次の session へ進む", async () => {
  await writeFile(join(dir, "sessions.json"), JSON.stringify([savedMk("bad"), savedMk("good")]));
  const { mgr, sup, lock, outcomes } = setupStartup();
  const realStart = sup.start;
  (sup as unknown as { start: unknown }).start = async (n: string, o?: { resume?: boolean }) => {
    if (n === "bad") throw new Error("start 失敗");
    return realStart.call(sup, n, o);
  };
  await mgr.restore();
  assert.equal(lock.isLocked("bad"), false);
  assert.equal(lock.isLocked("good"), true);
  assert.deepEqual(outcomes, ["bad:failed"]);
});

test("startup-input: 入力の停止が解けただけでは結果を決めない（released だけが渡し終え）。結果は finish で 1 回だけ", async () => {
  const { startup, lock, outcomes, run } = setupStartup();
  const reasons = ["exited", "error", "stopped", "removed", "timeout", "trust", "login"] as const;
  const results = ["released", "failed", "unknown"] as const;
  for (const [i, reason] of reasons.entries()) {
    const want = results[i % 3]!;
    startup.begin(reason, run(reason));
    lock.unlock(reason, reason);
    assert.equal(outcomes.length, i, `${reason}: まだ決めない`);
    assert.equal(startup.pending(reason), true);
    startup.finish(reason, want);
    assert.equal(outcomes.at(-1), `${reason}:${want}`);
    assert.equal(startup.pending(reason), false);
    startup.finish(reason, "failed"); // 二度目は何も起きない
  }
  assert.equal(outcomes.length, reasons.length, "settle は 1 回だけ");
});

// E2-3 で消す（端末の道: supervisor.start・stop の呼びの assert）。sleep/wake の性質は conversation-resession-b13・conversation-first-message-b12 が会話の道で確かめる
test.skip("update（名前の変更）は止めて起動し直す操作なので、眠っていた session も起きる", async () => {
  const { mgr, calls, changes } = setup();
  await mgr.create({ name: "pm1" });
  await mgr.sleep("pm1");
  const r = await mgr.update({ name: "pm1", newName: "pm2" });
  assert.equal(r.sleeping, false);
  assert.equal(r.state, "connected");
  assert.ok(calls.includes("start:pm2:resume"));
  assert.equal((await savedOf())[0].sleeping, undefined);
  assert.deepEqual(changes, ["pm1:true", "pm1:false"]);
});

test("delete: 眠っている session を消すと身代わりが外れる", async () => {
  const { mgr, changes } = setup();
  await mgr.create({ name: "pm1" });
  await mgr.sleep("pm1");
  await mgr.delete("pm1");
  assert.deepEqual(changes, ["pm1:true", "pm1:false"]);
});

// ---- 身代わりと本人の claude を broker に同じ名前で重ねて登録しない順（agent-messenger 0.14.0 の broker は同じ名前の登録を断る） ----

/** onSleepChange(false)（身代わりを外す）を手で済ませられる setup。ev に onSleepChange と supervisor の呼びを順に残す。 */
const setupGated = (extra: Partial<Parameters<typeof createSessionManager>[0]> = {}) => {
  const ev: string[] = [];
  const releases: (() => void)[] = [];
  const logs: string[] = [];
  let callsRef: string[] = [];
  let seenCalls = 0;
  /** supervisor の呼びを ev へ写す（onSleepChange との前後が分かるように）。 */
  const flush = (): void => {
    for (; seenCalls < callsRef.length; seenCalls++) ev.push(callsRef[seenCalls]!);
  };
  const s = setup({
    log: (m) => void logs.push(m),
    onSleepChange: (n, sl) => {
      flush();
      ev.push(`${n}:${sl}`);
      if (sl || cleaning) return;
      return new Promise<void>((r) => {
        releases.push(() => {
          flush();
          ev.push(`released:${n}`);
          r();
        });
      });
    },
    ...extra,
  });
  callsRef = s.calls;
  return { ...s, ev, releases, logs, flush };
};

// E2-3 で消す（端末の道: supervisor.start・stop の呼びの assert）。sleep/wake の性質は conversation-resession-b13・conversation-first-message-b12 が会話の道で確かめる
test.skip("wake: 身代わりを外し終える（onSleepChange(false) の Promise が済む）までは supervisor.start を呼ばない", async () => {
  const g = setupGated();
  await g.mgr.create({ name: "pm1" });
  await g.mgr.sleep("pm1");
  const p = g.mgr.wake("pm1");
  await tick();
  assert.equal(g.releases.length, 1);
  assert.ok(!g.calls.includes("start:pm1:resume"), "身代わりの close が終わる前に start しない");
  g.releases[0]!();
  await p;
  g.flush();
  assert.deepEqual(g.ev, ["add:pm1", "start:pm1", "stop:pm1", "pm1:true", "pm1:false", "released:pm1", "start:pm1:resume"]);
});

// E2-3 で消す（端末の道: supervisor.start・stop の呼びの assert）。sleep/wake の性質は conversation-resession-b13・conversation-first-message-b12 が会話の道で確かめる
test.skip("wake: 身代わりを外し終えるのを待つのは上限（standInTimeoutMs）まで。過ぎたら log に残して起動する", async () => {
  const g = setupGated({ standInTimeoutMs: 30 });
  await g.mgr.create({ name: "pm1" });
  await g.mgr.sleep("pm1");
  await g.mgr.wake("pm1"); // releases は呼ばない
  assert.ok(g.calls.includes("start:pm1:resume"));
  assert.ok(g.logs.some((l) => l.includes("身代わりを外し終えるのを待ち切れない")));
});

// E2-3 で消す（端末の道: supervisor.start・stop の呼びの assert）。sleep/wake の性質は conversation-resession-b13・conversation-first-message-b12 が会話の道で確かめる
test.skip("update（名前の変更）: 眠っていた session は、身代わりを外し終えるまで新しい名前の supervisor.start を呼ばない", async () => {
  const g = setupGated();
  await g.mgr.create({ name: "pm1" });
  await g.mgr.sleep("pm1");
  const p = g.mgr.update({ name: "pm1", newName: "pm2" });
  await tick();
  assert.equal(g.releases.length, 1);
  assert.ok(!g.calls.includes("start:pm2:resume"), "身代わりの close が終わる前に start しない");
  g.releases[0]!();
  await p;
  g.flush();
  const i = g.ev.indexOf("released:pm1");
  assert.ok(i >= 0 && g.ev.indexOf("start:pm2:resume") > i, g.ev.join(","));
});

// E2-3 で消す（端末の道: supervisor.start・stop の呼びの assert）。sleep/wake の性質は conversation-resession-b13・conversation-first-message-b12 が会話の道で確かめる
test.skip("restartFresh: 止めた後に身代わりを置き、外し終えてから新しい claude を start する（start の後に身代わりを外さない）", async () => {
  const g = setupGated();
  await g.mgr.create({ name: "pm1" });
  const p = g.mgr.restartFresh("pm1");
  await tick();
  assert.equal(g.releases.length, 1);
  assert.equal(g.calls.filter((c) => c === "start:pm1").length, 1, "身代わりが外れる前に新しい claude を start しない");
  g.releases[0]!();
  await p;
  g.flush();
  assert.deepEqual(g.ev, ["add:pm1", "start:pm1", "stop:pm1", "pm1:true", "pm1:false", "released:pm1", "start:pm1"]);
});

// E2-3 で消す（端末の道: supervisor.start・stop の呼びの assert）。sleep/wake の性質は conversation-resession-b13・conversation-first-message-b12 が会話の道で確かめる
test.skip("restartFresh: 新しい会話の起動に失敗しても、身代わりは start の前に外れている（後から置き直さない）", async () => {
  const g = setupGated();
  await g.mgr.create({ name: "pm1" });
  const orig = g.sup.start.bind(g.sup);
  g.sup.start = (async (n: string, o?: { resume?: boolean }) => {
    if (!o?.resume) throw new Error("起動できない");
    return orig(n, o);
  }) as typeof g.sup.start;
  const p = g.mgr.restartFresh("pm1");
  await tick();
  g.releases[0]!();
  await assert.rejects(p, /起動できない/);
  g.flush();
  assert.deepEqual(g.ev.filter((e) => e.startsWith("pm1:") || e.startsWith("released:")), ["pm1:true", "pm1:false", "released:pm1"]);
});

test("sleep: 止めた claude の古い登録が broker から消えてから身代わりを置く", async () => {
  const order: string[] = [];
  let present = 3;
  const g = setupGated({
    peerPresent: async () => {
      order.push(`present:${present > 0}`);
      return present-- > 0;
    },
    peerGonePollMs: 5,
  });
  const orig = g.sup.stop.bind(g.sup);
  g.sup.stop = (async (n: string) => {
    order.push("stop");
    return orig(n);
  }) as typeof g.sup.stop;
  await g.mgr.create({ name: "pm1" });
  const prev = g.changes.length;
  await g.mgr.sleep("pm1");
  assert.equal(prev, 0);
  assert.deepEqual(order, ["stop", "present:true", "present:true", "present:true", "present:false"]);
  // 身代わり（onSleepChange true）は、消えたのを見た後
  assert.deepEqual(g.ev.slice(-1), ["pm1:true"]);
});

test("sleep: 古い登録が消えなくても、上限（peerGoneTimeoutMs）で抜けて身代わりを置く（止まらない）", async () => {
  let asked = 0;
  const g = setupGated({
    peerPresent: async () => {
      asked++;
      return true;
    },
    peerGoneTimeoutMs: 60,
    peerGonePollMs: 10,
  });
  await g.mgr.create({ name: "pm1" });
  const t0 = Date.now();
  await g.mgr.sleep("pm1");
  assert.ok(Date.now() - t0 < 2_000);
  assert.ok(asked >= 2);
  assert.ok(g.ev.includes("pm1:true"));
  assert.ok(g.logs.some((l) => l.includes("古い登録が broker から消えない")));
});

test("sleep: 登録を調べられない（peerPresent が null・投げる）時は待たずに進む。peerPresent が返らない時も上限で抜ける", async () => {
  const a = setupGated({ peerPresent: async () => null });
  await a.mgr.create({ name: "pm1" });
  await a.mgr.sleep("pm1");
  assert.ok(a.ev.includes("pm1:true"));
  await rm(join(dir, "sessions.json")); // 別の center（同じ名前を使う）
  const b = setupGated({ peerPresent: async () => { throw new Error("down"); } });
  await b.mgr.create({ name: "pm1" });
  await b.mgr.sleep("pm1");
  assert.ok(b.ev.includes("pm1:true"));
  await rm(join(dir, "sessions.json"));
  const c = setupGated({ peerPresent: () => new Promise<boolean>(() => {}), peerGoneTimeoutMs: 40 });
  await c.mgr.create({ name: "pm1" });
  await c.mgr.sleep("pm1");
  assert.ok(c.ev.includes("pm1:true"));
});

// E2-3 で消す（端末の道: supervisor.start・stop の呼びの assert）。sleep/wake の性質は conversation-resession-b13・conversation-first-message-b12 が会話の道で確かめる
test.skip("restartFresh: 止めた claude の古い登録が消えるのを待ち（上限で抜ける）、その後に身代わりを置き、外してから start する", async () => {
  const order: string[] = [];
  const g = setupGated({
    peerPresent: async () => {
      order.push("present");
      return true;
    },
    peerGoneTimeoutMs: 50,
    peerGonePollMs: 10,
  });
  await g.mgr.create({ name: "pm1" });
  const p = g.mgr.restartFresh("pm1");
  await tick(200);
  assert.ok(order.length >= 2);
  assert.equal(g.releases.length, 1, "上限で抜けて身代わりを置き、外しに入る");
  g.releases[0]!();
  await p;
  g.flush();
  assert.deepEqual(g.ev, ["add:pm1", "start:pm1", "stop:pm1", "pm1:true", "pm1:false", "released:pm1", "start:pm1"]);
  assert.ok(g.logs.some((l) => l.includes("古い登録が broker から消えない")));
});

// ---- 身代わり peer（sleep-gate.ts） ----

function fakeClient(opts: { failConnect?: () => boolean } = {}) {
  const handlers: ((m: LinkInbound) => void | Promise<void>)[] = [];
  const state = { connected: false, closed: false };
  const client = {
    connect: async () => {
      if (opts.failConnect?.()) throw new Error("broker に繋がらない");
      state.connected = true;
    },
    close: async () => {
      state.closed = true;
    },
    send: async () => ({}),
    onMessage: (h: (m: LinkInbound) => void | Promise<void>) => {
      handlers.push(h);
      return () => {};
    },
    peer: { id: "standin-1" },
  } as unknown as LinkClient;
  return { client, state, emit: (m: LinkInbound) => handlers.forEach((h) => void h(m)) };
}
const tick = (ms = 20): Promise<void> => new Promise((r) => setTimeout(r, ms));

test("gate: 眠った session に身代わりを置き（名前=peerName）、宛先になったら 身代わりを外す → wake → 起きた peer へ元の送り手付きで渡す", async () => {
  const made: { name: string; fc: ReturnType<typeof fakeClient> }[] = [];
  const order: string[] = [];
  const delivered: { name: string; text: string }[] = [];
  const gate = createSleepGate({
    clientFactory: (n) => {
      const fc = fakeClient();
      made.push({ name: n, fc });
      return fc.client;
    },
    wake: async (n) => {
      order.push(`wake:${n}:standin-closed=${made[0].fc.state.closed}`);
    },
    deliver: async (n, t) => {
      order.push("deliver");
      delivered.push({ name: n, text: t });
      return { ok: true };
    },
    peerName: (n) => `${n}-cap`,
    log: () => {},
    deliverIntervalMs: 5,
  });
  gate.sync("pm1", true);
  await tick();
  assert.deepEqual(made.map((m) => m.name), ["pm1-cap"]);
  assert.equal(made[0].fc.state.connected, true);
  assert.deepEqual(gate.standingIn(), ["pm1"]);
  made[0].fc.emit({ from_name: "worker-x", text: "進捗です", mode: "pull" });
  await tick(50);
  // 身代わりを外してから起こす。その後に渡す
  assert.deepEqual(order, ["wake:pm1:standin-closed=true", "deliver"]);
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].name, "pm1");
  assert.match(delivered[0].text, /worker-x/);
  assert.match(delivered[0].text, /進捗です/);
  assert.deepEqual(gate.standingIn(), []);
  await gate.close();
});

test("gate: 起きた claude の peer がまだ居ない間は渡しを再試行し、現れたら渡す。起こす間に届いた 2 通目も束ねて渡す", async () => {
  const fc = fakeClient();
  let attempts = 0;
  const delivered: string[] = [];
  let wakeResolve!: () => void;
  const wakeGate = new Promise<void>((r) => (wakeResolve = r));
  const gate = createSleepGate({
    clientFactory: () => fc.client,
    wake: async () => wakeGate,
    deliver: async (_n, t) => {
      attempts++;
      if (attempts < 3) return { ok: false, reason: "peer が居ない" };
      delivered.push(t);
      return { ok: true };
    },
    peerName: (n) => `${n}-cap`,
    log: () => {},
    deliverIntervalMs: 5,
  });
  gate.sync("pm1", true);
  await tick();
  fc.emit({ from_name: "a", text: "one" });
  fc.emit({ from_name: "b", text: "two" });
  await tick();
  wakeResolve();
  await tick(100);
  assert.equal(delivered.length, 2);
  assert.match(delivered[0], /one/);
  assert.match(delivered[1], /two/);
  await gate.close();
});

test("gate: 起きた（sync false）・center の終了（close）で身代わりが外れる。眠っていない session には置かない", async () => {
  const clients: ReturnType<typeof fakeClient>[] = [];
  const gate = createSleepGate({
    clientFactory: () => {
      const fc = fakeClient();
      clients.push(fc);
      return fc.client;
    },
    wake: async () => {},
    deliver: async () => ({ ok: true }),
    peerName: (n) => `${n}-cap`,
    log: () => {},
  });
  gate.sync("awake", false);
  assert.equal(clients.length, 0);
  gate.sync("a", true);
  gate.sync("b", true);
  gate.sync("a", true); // 二重に置かない
  await tick();
  assert.equal(clients.length, 2);
  gate.sync("a", false);
  await tick();
  assert.equal(clients[0].state.closed, true);
  assert.equal(clients[1].state.closed, false);
  await gate.close();
  assert.equal(clients[1].state.closed, true);
  assert.deepEqual(gate.standingIn(), []);
});

test("gate: broker に繋がらない間は再試行し、繋がったら身代わりを置く。外した後は再試行しない", async () => {
  let fail = true;
  const clients: ReturnType<typeof fakeClient>[] = [];
  const gate = createSleepGate({
    clientFactory: () => {
      const fc = fakeClient({ failConnect: () => fail });
      clients.push(fc);
      return fc.client;
    },
    wake: async () => {},
    deliver: async () => ({ ok: true }),
    peerName: (n) => `${n}-cap`,
    log: () => {},
    retryMs: 10,
  });
  gate.sync("pm1", true);
  await tick(35);
  assert.ok(clients.length >= 2);
  assert.ok(clients.every((c) => !c.state.connected));
  fail = false;
  await tick(40);
  assert.ok(clients.some((c) => c.state.connected));
  const n = clients.length;
  gate.sync("pm1", false);
  await tick(40);
  assert.equal(clients.length, n);
  await gate.close();
});

test("gate: 起こせなかった時、まだ眠っているなら身代わりを置き直す", async () => {
  let made = 0;
  let sleeping = true;
  const fcs: ReturnType<typeof fakeClient>[] = [];
  const gate = createSleepGate({
    clientFactory: () => {
      made++;
      const fc = fakeClient();
      fcs.push(fc);
      return fc.client;
    },
    wake: async () => {
      throw new Error("start 失敗");
    },
    deliver: async () => ({ ok: true }),
    isSleeping: () => sleeping,
    peerName: (n) => `${n}-cap`,
    log: () => {},
  });
  gate.sync("pm1", true);
  await tick();
  fcs[0].emit({ from_name: "a", text: "x" });
  await tick(50);
  assert.equal(made, 2);
  assert.deepEqual(gate.standingIn(), ["pm1"]);
  sleeping = false;
  await gate.close();
});

// ---- review 指摘（古い同名 peer・stop 失敗・pending の引き継ぎ） ----

test("gate: 起床前から居た古い同名 peer（眠らせた claude の登録が broker に残る）へは渡さない。新しい claude の peer が現れてから渡す", async () => {
  const fc = fakeClient();
  // broker の模擬: 起こす前は古い peer old-1 だけ。起床の少し後に新しい claude の peer new-1 が登録される
  const brokerPeers = ["old-1"];
  const sentTo: string[] = [];
  const mark = { exclude: new Set(["old-1"]), since: "2026-11-21T00:00:00.000Z" };
  let polls = 0;
  const gate = createSleepGate({
    clientFactory: () => fc.client,
    peerMark: async () => mark,
    wake: async () => {},
    deliver: async (_n, _t, m) => {
      polls++;
      if (polls === 3) brokerPeers.push("new-1");
      const hit = brokerPeers.filter((id) => !m?.exclude.has(id)).pop();
      if (!hit) return { ok: false, reason: "peer が居ない" };
      sentTo.push(hit);
      return { ok: true };
    },
    peerName: (n) => `${n}-cap`,
    log: () => {},
    deliverIntervalMs: 5,
  });
  gate.sync("pm1", true);
  await tick();
  fc.emit({ from_name: "a", text: "x" });
  await tick(100);
  assert.deepEqual(sentTo, ["new-1"]);
  assert.ok(polls >= 3);
  await gate.close();
});

test("gate: 起こせなかった時、溜まっていた message は捨てず、置き直した身代わりへ引き継ぎ、次に起きた時に渡す", async () => {
  const fcs: ReturnType<typeof fakeClient>[] = [];
  let failWake = true;
  const delivered: string[] = [];
  const gate = createSleepGate({
    clientFactory: () => {
      const fc = fakeClient();
      fcs.push(fc);
      return fc.client;
    },
    wake: async () => {
      if (failWake) throw new Error("start 失敗");
    },
    deliver: async (_n, t) => {
      delivered.push(t);
      return { ok: true };
    },
    isSleeping: () => true,
    peerName: (n) => `${n}-cap`,
    log: () => {},
    deliverIntervalMs: 5,
  });
  gate.sync("pm1", true);
  await tick();
  fcs[0].emit({ from_name: "a", text: "first" });
  await tick(50);
  assert.equal(fcs.length, 2); // 置き直し
  assert.deepEqual(delivered, []);
  failWake = false;
  fcs[1].emit({ from_name: "b", text: "second" });
  await tick(100);
  assert.equal(delivered.length, 2);
  assert.match(delivered[0], /first/);
  assert.match(delivered[1], /second/);
  await gate.close();
});

test("gate: 起こした後、渡す前に眠りに戻った時は、置き直した身代わり宛てに送らず（また起こさない）、次に起きた時に渡す", async () => {
  const fcs: ReturnType<typeof fakeClient>[] = [];
  let sleeping = true;
  let wakes = 0;
  let up = false;
  const delivered: string[] = [];
  const gate = createSleepGate({
    clientFactory: () => {
      const fc = fakeClient();
      fcs.push(fc);
      return fc.client;
    },
    wake: async () => {
      wakes++;
      sleeping = false;
    },
    // 名前宛ての送信は、起きた claude が居なければ、その時の同名の peer（= 置き直した身代わり）に届く
    deliver: async (_n, t) => {
      if (!up && !sleeping) return { ok: false, reason: "no peer" };
      if (sleeping) fcs.at(-1)!.emit({ from_name: "loop", text: t });
      delivered.push(t);
      return { ok: true };
    },
    isSleeping: () => sleeping,
    peerName: (n) => `${n}-cap`,
    log: () => {},
    deliverIntervalMs: 20,
  });
  gate.sync("pm1", true);
  await tick();
  fcs[0].emit({ from_name: "a", text: "first" });
  await tick(30);
  assert.equal(wakes, 1);
  sleeping = true; // claude が起動し切れず、眠りに戻った
  gate.sync("pm1", true);
  await tick(80);
  assert.equal(wakes, 1, "自分の message でまた起こさない");
  assert.deepEqual(delivered, []);
  up = true;
  fcs.at(-1)!.emit({ from_name: "b", text: "second" });
  await tick(80);
  assert.equal(wakes, 2);
  assert.deepEqual(delivered.map((t) => /first|second/.exec(t)![0]), ["first", "second"]);
  await gate.close();
});

test("gate: message 無しで起きた（desktop で開く等）時、身代わりが預かっていた message があれば起きた claude へ渡す（起床前の古い peer は除く）", async () => {
  const fcs: ReturnType<typeof fakeClient>[] = [];
  let failWake = true;
  const marks: (PeerMark | undefined)[] = [];
  const delivered: string[] = [];
  const gate = createSleepGate({
    clientFactory: () => {
      const fc = fakeClient();
      fcs.push(fc);
      return fc.client;
    },
    peerMark: async () => ({ exclude: new Set(["old-1"]), since: "2026-11-21T00:00:00.000Z" }),
    wake: async () => {
      if (failWake) throw new Error("start 失敗");
    },
    deliver: async (_n, t, m) => {
      marks.push(m);
      delivered.push(t);
      return { ok: true };
    },
    isSleeping: () => true,
    peerName: (n) => `${n}-cap`,
    log: () => {},
    deliverIntervalMs: 5,
  });
  gate.sync("pm1", true);
  await tick();
  fcs[0].emit({ from_name: "a", text: "kept" });
  await tick(50);
  failWake = false;
  gate.sync("pm1", false); // sessions.wake が呼ぶ
  await tick(100);
  assert.equal(delivered.length, 1);
  assert.match(delivered[0], /kept/);
  assert.ok(marks[0]?.exclude.has("old-1"));
  assert.equal(marks[0]?.since, "2026-11-21T00:00:00.000Z");
  await gate.close();
});

test("sleep: supervisor.stop が失敗したら、眠った事にしない（sleeping を戻して保存、身代わり通知なし、エラーを返す）", async () => {
  const { mgr, sup, changes } = setup();
  await mgr.create({ name: "pm1" });
  (sup as unknown as { stop: () => Promise<never> }).stop = async () => {
    throw new Error("stop できない");
  };
  await assert.rejects(mgr.sleep("pm1"), /stop できない/);
  assert.deepEqual(changes, []);
  assert.equal(mgr.list().find((s) => s.name === "pm1")?.sleeping, false);
  assert.notEqual((await savedOf())[0].sleeping, true);
});

test("gate: 新しい claude の peer が上限（deliverTimeoutMs）まで現れなかった時は、渡せなかった事を log に出し、message の全文（送り手・本文）を log に残す（捨てない）", async () => {
  const fc = fakeClient();
  const logs: string[] = [];
  const gate = createSleepGate({
    clientFactory: () => fc.client,
    wake: async () => {},
    deliver: async () => ({ ok: false, reason: "古い peer しか居ない" }),
    peerName: (n) => `${n}-cap`,
    log: (m) => logs.push(m),
    deliverIntervalMs: 5,
    deliverTimeoutMs: 40,
  });
  gate.sync("pm1", true);
  await tick();
  fc.emit({ from_name: "worker-x", text: "大事な連絡です" });
  await tick(150);
  const l = logs.find((x) => x.includes("渡せなかった"));
  assert.ok(l, "log に出る");
  assert.match(l!, /worker-x/);
  assert.match(l!, /大事な連絡です/);
  assert.match(l!, /古い peer しか居ない/);
  await gate.close();
});

test("gate: 起こせず、もう眠っていない時は、溜まっていた message の全文（送り手・本文）を log に残す", async () => {
  const logs: string[] = [];
  const fcs: ReturnType<typeof fakeClient>[] = [];
  const gate = createSleepGate({
    clientFactory: () => {
      const fc = fakeClient();
      fcs.push(fc);
      return fc.client;
    },
    wake: async () => {
      throw new Error("start 失敗");
    },
    deliver: async () => ({ ok: true }),
    isSleeping: () => false,
    peerName: (n) => `${n}-cap`,
    log: (m) => logs.push(m),
  });
  gate.sync("pm1", true);
  await tick();
  fcs[0].emit({ from_name: "a", text: "本文その1" });
  await tick(50);
  assert.ok(logs.some((l) => l.includes("渡せなかった message") && l.includes("from=a") && l.includes("本文その1")));
  await gate.close();
});

test("gate: 他の経路で起きる時、身代わりが外れる間（close 中）に出し切られた message も捨てず、起きた claude へ渡す", async () => {
  const fcs: ReturnType<typeof fakeClient>[] = [];
  const delivered: string[] = [];
  const gate = createSleepGate({
    clientFactory: () => {
      const fc = fakeClient();
      const close = fc.client.close.bind(fc.client);
      // 身代わりは止まる前に mailbox の残りを出し切る。close の間に 2 通が handler へ届く
      fc.client.close = async () => {
        fc.emit({ from_name: "a", text: "drained-1" });
        fc.emit({ from_name: "a", text: "drained-2" });
        await close();
      };
      fcs.push(fc);
      return fc.client;
    },
    wake: async () => {},
    deliver: async (_n, t) => {
      delivered.push(t);
      return { ok: true };
    },
    isSleeping: () => true,
    peerName: (n) => `${n}-cap`,
    log: () => {},
    deliverIntervalMs: 5,
  });
  gate.sync("pm1", true);
  await tick();
  gate.sync("pm1", false); // message を受けずに起きる（desktop で開く・wake）
  await tick(100);
  assert.equal(fcs[0].state.closed, true);
  assert.equal(delivered.length, 2);
  assert.match(delivered[0], /drained-1/);
  assert.match(delivered[1], /drained-2/);
  await gate.close();
});

test("gate: sync(false) の Promise は身代わりの close（子 process の停止）が済むまで解けない。預かった message の受け渡しは待たない", async () => {
  let finishClose!: () => void;
  const fcs: ReturnType<typeof fakeClient>[] = [];
  const gate = createSleepGate({
    clientFactory: () => {
      const fc = fakeClient();
      const close = fc.client.close.bind(fc.client);
      fc.client.close = async () => {
        fc.emit({ from_name: "a", text: "drained" });
        await new Promise<void>((r) => (finishClose = r));
        await close();
      };
      fcs.push(fc);
      return fc.client;
    },
    wake: async () => {},
    // 起きた claude の peer はまだ居ない（受け渡しは再試行で待ち続ける）
    deliver: async () => ({ ok: false, reason: "まだ居ない" }),
    peerName: (n) => `${n}-cap`,
    log: () => {},
    deliverIntervalMs: 5,
    deliverTimeoutMs: 200,
  });
  await gate.sync("pm1", true);
  assert.equal(fcs[0].state.connected, true, "sync(true) の Promise は最初の登録の試みの後に解ける");
  let done = false;
  const p = gate.sync("pm1", false).then(() => void (done = true));
  await tick();
  assert.equal(done, false, "close が済むまで解けない");
  finishClose();
  await p;
  assert.equal(fcs[0].state.closed, true);
  // 外した後、もう一度 sync(false) しても即座に解ける
  await gate.sync("pm1", false);
  await gate.close();
});

// ---- 引継ぎつきの眠り（docs/design/sleep-resession.md の I1・T7〜T11） ----

const REF = { id: "c1:handoff-1", stored: "memory" as const };

/** wakeStartup（起動の指示を作る）を記録する setup。呼ばれた時点までに supervisor に来ていた呼びも残す（起動の前に呼ぶ事の確認）。 */
const setupWake = () => {
  const wakes: { name: string; ref: unknown; callsBefore: string[] }[] = [];
  let callsRef: string[] = [];
  const outcomes: StartupOutcome[] = [];
  const lock = createInputLock({ log: () => {}, onUnlocked: (n, r) => startup.onUnlocked(n, r) });
  const startup = createStartupInput({ lock, log: () => {} });
  const s = setup({
    startup,
    wakeStartup: async (name, ref) => {
      wakes.push({ name, ref, callsBefore: [...callsRef] });
      return { prompt: `WAKE:${(ref as { id: string }).id}`, settle: (o) => void outcomes.push(o) };
    },
  });
  callsRef = s.calls;
  return { ...s, wakes, outcomes, lock };
};

// E2-3 で消す（端末の道: supervisor.start の呼びの assert）。同じ性質は conversation-resession-b13・conversation-first-message-b12 が会話の道で確かめる
test.skip("T1: sleep(handoff) は sleeping と sleepHandoff を保存して止める", async () => {
  const { mgr, calls } = setupWake();
  await mgr.create({ name: "pm1" });
  await mgr.sleep("pm1", { handoff: REF });
  assert.deepEqual(calls, ["add:pm1", "start:pm1", "stop:pm1"]);
  const rec = (await savedOf())[0];
  assert.equal(rec.sleeping, true);
  assert.deepEqual(rec.sleepHandoff, REF);

});

test("sleep(handoff): supervisor.stop が失敗したら、sleeping も sleepHandoff も戻して保存する", async () => {
  const { mgr, sup } = setupWake();
  await mgr.create({ name: "pm1" });
  (sup as unknown as { stop: () => Promise<never> }).stop = async () => {
    throw new Error("stop できない");
  };
  await assert.rejects(mgr.sleep("pm1", { handoff: REF }), /stop できない/);
  const rec = (await savedOf())[0];
  assert.notEqual(rec.sleeping, true);
  assert.equal(rec.sleepHandoff, undefined);
});

test("sleep(handoff 無し) は前の（渡し終えていない）参照を引き継がない", async () => {
  const { mgr } = setupWake();
  await mgr.create({ name: "pm1" });
  await mgr.sleep("pm1", { handoff: REF });
  await mgr.wake("pm1");
  // 渡す前（clear 前）にもう一度、引継ぎ無しで眠る
  await mgr.sleep("pm1");
  assert.equal((await savedOf())[0].sleepHandoff, undefined);
});

// E2-3 で消す（端末の道: supervisor.start の呼びの assert）。同じ性質は conversation-resession-b13・conversation-first-message-b12 が会話の道で確かめる
test.skip("T5/T9: 引継ぎつきの眠りの wake は入力を止めて resume 無し・prompt つきで起動し、起動の前に wakeStartup が参照つきで呼ばれる。released で渡し終え。clearSleepHandoff は id が一致する時だけ参照を外す", async () => {
  const { mgr, calls, wakes, starts, lock, outcomes } = setupWake();
  await mgr.create({ name: "pm1" });
  await mgr.sleep("pm1", { handoff: REF });
  await mgr.wake("pm1");
  assert.equal(calls.at(-1), "start:pm1", "--continue（resume）を付けない");
  assert.deepEqual(starts.at(-1), { name: "pm1", resume: false, prompt: `WAKE:${REF.id}` });
  assert.equal(lock.isLocked("pm1"), true);
  assert.deepEqual(outcomes, []);
  lock.unlock("pm1", "released");
  assert.deepEqual(outcomes, ["released"]);
  assert.deepEqual(wakes.map((w) => [w.name, w.ref]), [["pm1", REF]]);
  assert.equal(wakes[0].callsBefore.filter((c) => c === "start:pm1").length, 1, "wakeStartup の時点で起動はまだ 1 回（create のもの）= 起動の前");
  assert.equal(wakes[0].callsBefore.at(-1), "stop:pm1");
  assert.deepEqual((await savedOf())[0].sleepHandoff, REF, "渡し終えるまで参照は残る");
  await mgr.clearSleepHandoff("pm1", "別の id");
  assert.deepEqual((await savedOf())[0].sleepHandoff, REF);
  await mgr.clearSleepHandoff("pm1", REF.id);
  assert.equal((await savedOf())[0].sleepHandoff, undefined);
});

// E2-3 で消す（端末の道: supervisor.start の呼びの assert）。同じ性質は conversation-resession-b13・conversation-first-message-b12 が会話の道で確かめる
test.skip("T7: 引継ぎつきの wake で起動が失敗したら眠ったままに戻る（sleepHandoff が残る）。入力の停止は解け、指示は failed。次の wake でまた起動できる", async () => {
  const { mgr, sup, outcomes, lock, wakes, calls } = setupWake();
  await mgr.create({ name: "pm1" });
  await mgr.sleep("pm1", { handoff: REF });
  let fail = true;
  const realStart = sup.start;
  (sup as unknown as { start: unknown }).start = async (n: string, o?: { resume?: boolean }) => {
    if (fail) throw new Error("start 失敗");
    return realStart.call(sup, n, o);
  };
  await assert.rejects(mgr.wake("pm1"), /start 失敗/);
  assert.deepEqual(outcomes, ["failed"]);
  assert.equal(lock.isLocked("pm1"), false);
  const rec = (await savedOf())[0];
  assert.equal(rec.sleeping, true);
  assert.deepEqual(rec.sleepHandoff, REF);
  fail = false;
  await mgr.wake("pm1");
  assert.equal(wakes.length, 2, "次の起こしでもう一度引継ぎを渡す");
  assert.equal(calls.at(-1), "start:pm1");
});

// E2-3 で消す（端末の道: supervisor.start の呼びの assert）。同じ性質は conversation-resession-b13・conversation-first-message-b12 が会話の道で確かめる
test.skip("T8: center の再起動（新しい manager + restore）: 眠ったままで起こされず、sleepHandoff が残り、その後の wake で渡る（resume 無し）", async () => {
  const first = setupWake();
  await first.mgr.create({ name: "pm1" });
  await first.mgr.sleep("pm1", { handoff: REF });
  // 同じ状態 file から新しい manager（center の再起動）
  const second = setupWake();
  await second.mgr.restore();
  assert.deepEqual(second.calls, ["add:pm1"], "起こさない（start も --continue も無い）");
  assert.equal(second.mgr.list().find((s) => s.name === "pm1")?.sleeping, true);
  assert.deepEqual(second.changes, ["pm1:true"]);
  assert.deepEqual((await savedOf())[0].sleepHandoff, REF);
  await second.mgr.wake("pm1");
  assert.equal(second.calls.at(-1), "start:pm1");
  assert.deepEqual(second.wakes.map((w) => w.ref), [REF]);
});

// E2-3 で消す（端末の道: supervisor.start の呼びの assert）。同じ性質は conversation-resession-b13・conversation-first-message-b12 が会話の道で確かめる
test.skip("T10: 眠っている session 宛の message（sleep-gate）で起きる時も、新しい会話（resume 無し）で起動し、起動の前に wakeStartup が呼ばれる", async () => {
  const { mgr, calls, wakes } = setupWake();
  await mgr.create({ name: "pm1" });
  await mgr.sleep("pm1", { handoff: REF });
  const made: ReturnType<typeof fakeClient>[] = [];
  const gate = createSleepGate({
    clientFactory: () => {
      const fc = fakeClient();
      made.push(fc);
      return fc.client;
    },
    wake: (n) => mgr.wake(n),
    deliver: async () => ({ ok: true }),
    peerName: (n) => `${n}-cap`,
    log: () => {},
    deliverIntervalMs: 5,
  });
  gate.sync("pm1", true);
  await tick();
  made[0].emit({ from_name: "worker-x", text: "進捗です", mode: "pull" });
  await tick(50);
  assert.equal(calls.at(-1), "start:pm1");
  assert.deepEqual(wakes.map((w) => w.ref), [REF]);
  assert.equal(wakes[0].callsBefore.includes("start:pm1"), true, "最初の start は create のもの。起こす start は wakeStartup の後");
  assert.equal(calls.filter((c) => c === "start:pm1").length, 2);
  await gate.close();
});

test("delete: 承認の台帳へ「session が消えた」印を付ける（onDeleted）。sleep / wake では付かず、件は残る。同じ名前で作り直しても前の件は届かない", async () => {
  const approvals = await createApprovals(join(dir, "approvals.jsonl"), () => {});
  const { mgr } = setup({ onDeleted: (name) => approvals.sessionRemoved(name) });
  const op = { question: "q", options: ["go", "no"], operation: "merge", target: { b: "x" } };
  await mgr.create({ name: "pm1" });
  const r = await approvals.request("pm1", op);
  await approvals.resolve(r.id, "go", { kind: "desktop", id: "k" });
  const q = await approvals.request("pm1", { ...op, operation: "publish" });
  // スリープ・起こす（起動し直し）は削除ではない
  await mgr.sleep("pm1");
  await mgr.wake("pm1");
  assert.equal(approvals.byId(r.id)!.sessionGoneAt, undefined);
  assert.equal(approvals.check("pm1", { operation: "merge", target: { b: "x" }, option: "go" }).length, 1);
  assert.equal(approvals.byId(q.id)!.status, "asked");
  // 削除
  await mgr.delete("pm1");
  assert.equal(approvals.byId(q.id)!.status, "withdrawn");
  assert.ok(approvals.byId(r.id)!.sessionGoneAt);
  await mgr.create({ name: "pm1" });
  assert.equal(approvals.check("pm1", { operation: "merge", target: { b: "x" }, option: "go" }).length, 0);
  assert.throws(() => approvals.get("pm1"));
  assert.equal(approvals.list({ session: "pm1" }).length, 2, "行は消えない");
  // 印を書けない時は、削除したが印を書けないと分かる形で失敗する
  let broken = false;
  const { mgr: m2 } = setup({ onDeleted: () => (broken ? Promise.reject(new Error("disk")) : Promise.resolve()) });
  await m2.create({ name: "pm2" });
  broken = true;
  await assert.rejects(m2.delete("pm2"), /印を書けない/);
  // create も、印を書けない時は作らずに失敗する（残った件を新しい session に届かせない）
  await assert.rejects(m2.create({ name: "pm3" }), /印を書けない/);
  // 印を書けずに失敗した時は、空の dir も残さない
  const dirPm4 = join(dir, "pm4-dir");
  await assert.rejects(m2.create({ name: "pm4", path: dirPm4 }), /印を書けない/);
  await assert.rejects(stat(dirPm4), /ENOENT/);
});

test("create: その名前の残りの件に「session が消えた」印を付ける（印を書けずに残った件・config から外れて消えた session の件。冪等）", async () => {
  const approvals = await createApprovals(join(dir, "approvals.jsonl"), () => {});
  const { mgr } = setup({ onDeleted: (name) => approvals.sessionRemoved(name) });
  const op = { question: "q", options: ["go", "no"], operation: "merge", target: { b: "x" } };
  // 前の session の件が、削除の印の無いまま台帳に残っている
  const left = await approvals.request("ghost", op);
  await approvals.resolve(left.id, "go", { kind: "desktop", id: "k" });
  assert.equal(approvals.check("ghost", { operation: "merge", target: { b: "x" }, option: "go" }).length, 1);
  await mgr.create({ name: "ghost" });
  assert.ok(approvals.byId(left.id)!.sessionGoneAt);
  assert.equal(approvals.check("ghost", { operation: "merge", target: { b: "x" }, option: "go" }).length, 0);
  // 新しい session の件には、後から作っても印は付かない
  const mine = await approvals.request("ghost", op);
  assert.equal(approvals.byId(mine.id)!.sessionGoneAt, undefined);
});

test("update: 名前の変更が成功したら、その session の件を新しい名前へ付け替える（行は消えない）。元の名前を別の session が使っても前の件は届かない", async () => {
  const approvals = await createApprovals(join(dir, "approvals.jsonl"), () => {});
  const { mgr } = setup({ onDeleted: (name) => approvals.sessionRemoved(name), onRenamed: (a, b) => approvals.sessionRenamed(a, b) });
  const op = { question: "q", options: ["go", "no"], operation: "merge", target: { b: "x" } };
  await mgr.create({ name: "pm1" });
  const r = await approvals.request("pm1", op);
  await approvals.resolve(r.id, "go", { kind: "desktop", id: "k" });
  await mgr.update({ name: "pm1", newName: "pm9" });
  assert.equal(approvals.byId(r.id)!.session, "pm9");
  assert.equal(approvals.check("pm9", { operation: "merge", target: { b: "x" }, option: "go" }).length, 1);
  assert.equal(approvals.check("pm1", { operation: "merge", target: { b: "x" }, option: "go" }).length, 0);
  // 元の名前を別の session が使っても、前の件は届かない
  await mgr.create({ name: "pm1", path: join(dir, "other-pm1") });
  assert.throws(() => approvals.get("pm1"));
  assert.equal(approvals.get("pm9", r.id).id, r.id);
  // 改名しない更新（path だけ）では付け替えない
  const calls: string[] = [];
  const { mgr: m2 } = setup({ onRenamed: (a, b) => void calls.push(`${a}>${b}`) });
  await m2.create({ name: "q1" });
  await m2.update({ name: "q1", newName: "q2" });
  assert.deepEqual(calls, ["q1>q2"]);
  // 付け替えを書けなくても、改名は成功する
  const { mgr: m3 } = setup({ onRenamed: () => Promise.reject(new Error("disk")) });
  await m3.create({ name: "z1" });
  assert.equal((await m3.update({ name: "z1", newName: "z2" })).name, "z2");
});

test("sleep: 身代わりが常設の session（codex）は、古い登録を待たない。claude は待つ", async () => {
  const asked: string[] = [];
  const g = setupGated({ peerPresent: async (n: string) => (asked.push(n), true), peerGoneTimeoutMs: 600, peerGonePollMs: 10, isStandIn: (n: string) => n === "cx" });
  await g.mgr.create({ name: "cx" });
  const t0 = Date.now();
  await g.mgr.sleep("cx");
  assert.ok(Date.now() - t0 < 400, "待たない");
  assert.deepEqual(asked, []);
  await g.mgr.create({ name: "cl" });
  const t1 = Date.now();
  await g.mgr.sleep("cl");
  assert.ok(Date.now() - t1 >= 500, "claude は今のまま待つ");
});

test("sleep: codex を眠らせている間、同時の操作は上限（600ms）を待たされない。眠って起きた後に身代わりの登録が増えない", async () => {
  // 測るのは「眠りの待ちに create が巻き込まれない」事。リポジトリの置き場を作る git の時間（#224）は測る対象でないので、dir を作るだけの物に差し替える
  const repoLayout = { exists: async () => false, initLocal: async (p: string) => void (await mkdir(join(p, "repo"))), cloneInto: async () => {}, publishTo: async () => {} };
  const g = setupGated({ peerPresent: async () => true, peerGoneTimeoutMs: 600, peerGonePollMs: 10, isStandIn: (n: string) => n === "cx", repoLayout });
  await g.mgr.create({ name: "cx" });
  const t0 = Date.now();
  await Promise.all([g.mgr.sleep("cx"), g.mgr.create({ name: "other" })]);
  const took = Date.now() - t0;
  assert.ok(took < 400, `待たされた: ${took}ms`);
  console.log(`C: codex 眠り中の同時 create = ${took}ms（待ちの上限 600ms の設定。既定は 20000ms）`);
});

test("update（名前の変更）: claude 以外（codex）の眠っていた session は眠ったまま改名する（起動しない）。引継ぎの参照は元の名前つきで残る", async () => {
  await mkdir(join(dir, "bin"), { recursive: true });
  await writeFile(join(dir, "bin", "codex"), '#!/bin/sh\necho "codex-cli 0.200.0"\n', { mode: 0o755 });
  const oldPath = process.env.PATH;
  process.env.PATH = `${join(dir, "bin")}:${oldPath}`;
  try {
    const { mgr, calls, changes } = setup({ agentStore: createJsonListStore<SavedSession>(join(dir, "agent-sessions.json"), () => {}) });
    await mgr.create({ name: "cx1", agent: "codex" });
    await mgr.sleep("cx1", { handoff: { id: "h1", stored: "memory" } });
    const r = await mgr.update({ name: "cx1", newName: "cx2" });
    assert.equal(r.sleeping, true);
    assert.equal(r.state, "stopped");
    assert.ok(!calls.some((c) => c.startsWith("start:cx2")));
    const rec = (JSON.parse(await readFile(join(dir, "agent-sessions.json"), "utf8")) as SavedSession[])[0];
    assert.equal(rec.name, "cx2");
    assert.deepEqual(rec.sleepHandoff, { id: "h1", stored: "memory", session: "cx1" });
    assert.deepEqual(changes, ["cx1:true", "cx1:false", "cx2:true"]);
  } finally {
    process.env.PATH = oldPath;
  }
});

test("5 sleep: process が終わっても残る古い登録が、待つ間に受けた message を、登録と一緒に消える前に引き取って 1 回渡す", async () => {
  // 偽の broker: 古い登録の queue。登録が外れると queue ごと消える
  let oldQueue: { id: number; text: string }[] | null = [];
  let checks = 0;
  const delivered: unknown[] = [];
  const { mgr } = setup({
    peerGonePollMs: 5,
    peerPresent: async () => {
      checks++;
      if (checks === 1) {
        oldQueue!.push({ id: 7, text: "late" }); // 名前宛てに 1 件（古い登録が受ける）
        return true;
      }
      oldQueue = null; // 登録が消える（未確認も消える）
      return false;
    },
    takeUnread: async () => (oldQueue ? oldQueue.map((m) => ({ ...m })) : []),
    deliverKept: async (_to, taken) => void delivered.push(...taken),
  });
  await mgr.create({ name: "pm1" });
  await mgr.sleep("pm1");
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(delivered, [{ id: 7, text: "late" }]);
});
