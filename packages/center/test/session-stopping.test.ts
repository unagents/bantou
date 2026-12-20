import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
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
  dir = await mkdtemp(join(tmpdir(), "center-stopping-"));
  config = parseConfig({ conversationView: false, workspace: join(dir, "ws"), projects: [{ name: "cfg", path: join(dir, "cfgproj") }] }, join(dir, "c.json"));
});
afterEach(async () => {
  for (const m of mgrs.splice(0)) for (const x of m.list()) await m.stop(x.name).catch(() => {});
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

/** 止めに掛かる印（onStopping）を記録する。印が立っている間に届いた知らせは held に積み、印が戻って起きた後に 1 回だけ渡す。 */
const setup = () => {
  const fs = fakeSupervisor(config.projects);
  const store = createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {});
  const trace: string[] = [];
  const flag = new Map<string, boolean>();
  const held: string[] = [];
  const delivered: string[] = [];
  const submit = (name: string, text: string): void => {
    if (flag.get(name)) held.push(text);
    else delivered.push(text);
  };
  const flush = (name: string): void => {
    if (flag.get(name)) return;
    delivered.push(...held.splice(0));
  };
  // 止める最中（stop の中）に知らせが届く
  const origStop = fs.sup.stop.bind(fs.sup);
  (fs.sup as unknown as { stop: typeof origStop }).stop = async (n) => {
    trace.push(`stop(flag=${flag.get(n) === true})`);
    submit(n, "during-stop");
    return origStop(n);
  };
  const origRemove = fs.sup.remove.bind(fs.sup);
  (fs.sup as unknown as { remove: typeof origRemove }).remove = async (n) => {
    trace.push(`remove(flag=${flag.get(n) === true})`);
    return origRemove(n);
  };
  const mgr = createSessionManager({
    config, supervisor: fs.sup, store, log: () => {}, waitMs: 0,
    onStopping: (n, v) => {
      flag.set(n, v);
      trace.push(`${n}:${v}`);
    },
    conversation: { claudePath: process.execPath, prefixArgs: [FAKE_CLAUDE] },
  } as Parameters<typeof createSessionManager>[0]);
  mgrs.push(mgr);
  return { ...fs, mgr, trace, flag, held, delivered, flush };
};

test("引継ぎ無しの sleep: 止める前に印を立て、止めている間に届いた知らせは、起きた後に 1 回だけ渡る", async () => {
  const t = setup();
  await t.mgr.create({ name: "pm1" });
  await t.mgr.sleep("pm1");
  assert.ok(t.trace.includes("stop(flag=true)"), t.trace.join(","));
  assert.deepEqual(t.delivered, []);
  assert.deepEqual(t.held, ["during-stop"]);
  await t.mgr.wake("pm1");
  t.flag.set("pm1", false); // 起きた（身代わりを外した時に戻る）
  t.flush("pm1");
  t.flush("pm1");
  assert.deepEqual(t.delivered, ["during-stop"]);
});

test("利用者の停止: 止める前に印を立て、止められなければ戻す。起こす時に戻す", async () => {
  const t = setup();
  await t.mgr.create({ name: "pm1" });
  await t.mgr.stop("pm1");
  assert.ok(t.trace.includes("stop(flag=true)"));
  assert.equal(t.flag.get("pm1"), true);
  t.mgr.markStopping("pm1", false);
  assert.equal(t.flag.get("pm1"), false);
  t.flush("pm1");
  assert.deepEqual(t.delivered, ["during-stop"]);
  // 止められない時は戻す
  (t.sup as unknown as { stop: () => Promise<never> }).stop = async () => { throw new Error("boom"); };
  await assert.rejects(() => t.mgr.stop("pm1"), /boom/);
  assert.equal(t.flag.get("pm1"), false);
});

test("削除・restartFresh・改名: 止めに掛かる前に印を立て、起き直したら戻す", async () => {
  const t = setup();
  await t.mgr.create({ name: "pm1" });
  await t.mgr.restartFresh("pm1");
  assert.ok(t.trace.indexOf("pm1:true") < t.trace.indexOf("stop(flag=true)"), t.trace.join(","));
  assert.equal(t.flag.get("pm1"), false);
  t.trace.length = 0;
  await t.mgr.update({ name: "pm1", newName: "pm2" });
  assert.ok(t.trace.includes("remove(flag=true)"), t.trace.join(","));
  assert.equal(t.flag.get("pm1"), false);
  assert.equal(t.flag.get("pm2"), false);
  t.trace.length = 0;
  await t.mgr.delete("pm2");
  assert.ok(t.trace.includes("remove(flag=true)"), t.trace.join(","));
});
