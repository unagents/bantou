/**
 * Issue #135: 作成時に明示した Kuroco の選択（登録 agent 名・model の key）が、create の入力 → 保存 → 起動の解決（kurocoChoiceFrom）→ Kuroco の Model、と通る事の test。
 * 登録一覧は registeredAgents() の要素と同じ形の fixture を渡す（SDK・台帳は読まない）。偽の SDK と偽の claude（fixtures）だけで動かす。
 * 見る物: 明示した選択はその agent・key で動く、選択なしは今の道のまま、解決できない選択・解決の口が無い時は断る（旧い道へ落とさない）。
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import { parseConfig, type ProjectConfig } from "../src/config.js";
import type { RcStatus, RemoteControlSupervisor } from "../src/remote-control.js";
import { type SavedSession } from "../src/sessions.js";
import { createStartedManager as createSessionManager } from "./helpers/started-manager.js";
import { createJsonListStore, createJsonObjectStore } from "../src/store.js";
import type { Message, Options, PromptInput } from "@kuroco/contract";
import type { KurocoAgentChoice, KurocoLaunchChoice } from "../src/agents/kuroco-conversation.js";
import { kurocoChoiceFrom, type KurocoSelection, type RegisteredKurocoAgent } from "../src/kuroco-selection.js";

const ROOT = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-kuroco-selection-sessions-"));
const FAKE_CLAUDE = fileURLToPath(new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url));
const cleanups: (() => Promise<unknown>)[] = [];
after(async () => {
  for (const c of cleanups) await c().catch(() => {});
  rmSync(ROOT, { recursive: true, force: true });
});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => boolean, ms = 8000) => {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error("timeout");
    await sleep(10);
  }
};

/** registeredAgents() の要素と同じ形の登録一覧。 */
const REGISTERED: readonly RegisteredKurocoAgent[] = [{ agentName: "demo", models: [{ key: "m1", value: {} }, { key: "m2", value: {} }], defaultModel: "m1" }];

/** 偽の SDK。発言ごとに `kuroco:<文>` を返して success で終える。 */
function fakeSdk() {
  const log = { options: [] as Options[], created: [] as string[], keys: [] as string[] };
  const model = (options: Options) => ({
    async *query({ prompt }: { prompt: unknown }): AsyncIterable<Message> {
      const sessionId = options.resume ?? "ks1";
      let i = 0;
      for await (const p of prompt as AsyncIterable<PromptInput>) {
        const text = p.text ?? "";
        yield { kind: "assistant_block", sessionId, messageId: `m${++i}`, index: 0, block: "text", text: `kuroco:${text}` };
        yield { kind: "result", sessionId, type: "success", finalText: `kuroco:${text}` };
      }
    },
    async abort() {},
  });
  const sdk = {
    agents: { demo: { defaultModel: "m1", models: [{ key: "m1" }, { key: "m2" }] } },
    async createAgent(name: string, options: Options) {
      log.created.push(name);
      log.options.push(options);
      return { m1: () => { log.keys.push("m1"); return model(options); }, m2: () => { log.keys.push("m2"); return model(options); } };
    },
  } as unknown as NonNullable<KurocoAgentChoice["sdk"]>;
  return { sdk, log };
}

function fakeTui() {
  const map = new Map<string, RcStatus>();
  const calls: string[] = [];
  const mk = (p: ProjectConfig): RcStatus =>
    ({ project: p.name, path: p.path, state: "stopped", pid: null, sessionUrl: null, environmentUrl: null, restarts: 0, lastExit: null, startedAt: null, args: null, instructions: false, claude: { path: "claude", source: "PATH" }, auth: "ok", loginUrl: null, loginError: null }) as RcStatus;
  const base = {
    add: (p: ProjectConfig) => void map.set(p.name, mk(p)),
    remove: async (n: string) => void map.delete(n),
    start: async (n: string) => {
      calls.push(`start:${n}`);
      return { ...map.get(n)! };
    },
    stop: async (n: string) => ({ ...map.get(n) }),
    status: (n: string) => ({ ...map.get(n)! }),
    list: () => [...map.values()].map((s) => ({ ...s })),
  } as Record<string | symbol, unknown>;
  const sup = new Proxy(base, { get: (t, k) => (k in t ? t[k] : k === "then" || k === "conversationLaunch" ? undefined : () => {}) }) as unknown as RemoteControlSupervisor;
  return { sup, calls };
}

type Asked = { name: string; agent: unknown; kind: string; kuroco?: KurocoSelection };
let n = 0;
/** kurocoChoice = undefined は「解決の口が無い center」。 */
function rig(kurocoChoice: ((s: Asked) => KurocoLaunchChoice | undefined) | undefined) {
  const dir = join(ROOT, `r${++n}`);
  const config = parseConfig({ workspace: join(dir, "ws"), projects: [], conversationView: true }, join(dir, "c.json"));
  const tui = fakeTui();
  const logs: string[] = [];
  const asked: Asked[] = [];
  const mgr = createSessionManager({
    config,
    supervisor: tui.sup,
    store: createJsonListStore<SavedSession>(join(dir, "sessions.json"), () => {}),
    agentStore: createJsonListStore<SavedSession>(join(dir, "agent-sessions.json"), () => {}),
    centerStore: createJsonObjectStore(join(dir, "center-settings.json"), () => {}),
    log: (m: string) => void logs.push(m),
    waitMs: 0,
    namedAgentInfo: (id: string) => (id === "claude" || id === "codex" || id === "jai" ? { kind: id, name: id, isDefault: true } : null),
    conversation: {
      claudePath: process.execPath,
      prefixArgs: [FAKE_CLAUDE],
      ...(kurocoChoice ? { kurocoChoice: (s: Asked) => { asked.push(s); return kurocoChoice(s); } } : {}),
    },
  } as Parameters<typeof createSessionManager>[0]);
  cleanups.push(async () => {
    for (const s of mgr.list()) await mgr.stop(s.name).catch(() => {});
  });
  const events = (name: string) => mgr.conversationOf?.(name)?.hub.page(name, { latest: true }, 200).events ?? [];
  const texts = (name: string) => events(name).map((e) => (e as { text?: string }).text ?? "");
  const sup = (name: string) => mgr.conversationOf?.(name)?.supervisor;
  return { mgr, tui, logs, asked, events, texts, sup };
}

/** 登録一覧の fixture を kurocoChoiceFrom に渡し、偽の SDK だけを足す（解決は src の物をそのまま使う）。 */
function choiceWith(sdk: NonNullable<KurocoAgentChoice["sdk"]>, registered: () => readonly RegisteredKurocoAgent[] = () => REGISTERED) {
  const choose = kurocoChoiceFrom(registered);
  return (s: Asked): KurocoLaunchChoice | undefined => {
    const r = choose(s);
    return r !== undefined && r.ok ? { ...r, sdk } : r;
  };
}

test("#135 選択: 明示した登録 agent 名・model の key で作った session は、その agent・key の Kuroco の Model で動く", async () => {
  const { sdk, log } = fakeSdk();
  const r = rig(choiceWith(sdk));
  await r.mgr.create({ name: "s1", kuroco: { agent: "demo", modelKey: "m2" } });
  await until(() => r.sup("s1")?.state === "ready");
  assert.deepEqual(log.created, ["demo"]);
  assert.deepEqual(log.keys, ["m2"]);
  assert.equal(r.asked.length, 1, "起動 1 回につき解決は 1 回");
  assert.deepEqual(r.asked[0]?.kuroco, { agent: "demo", modelKey: "m2" }, "保存した選択がそのまま解決へ渡る");
  assert.equal(await r.mgr.conversationSend?.("s1", "こんにちは"), true);
  await until(() => r.texts("s1").includes("kuroco:こんにちは"));
  assert.deepEqual(r.tui.calls, [], "端末の道は使わない");
  const t = (await r.mgr.temp?.open("s1")) as { ok: boolean; reason?: string } | undefined;
  assert.equal(t?.ok, false, JSON.stringify(t));
  await r.mgr.delete("s1");
});

test("#135 選択: 止めて起こし直しても、保存した選択で解決される", async () => {
  const { sdk, log } = fakeSdk();
  const r = rig(choiceWith(sdk));
  await r.mgr.create({ name: "s2", kuroco: { agent: "demo", modelKey: "m2" } });
  await until(() => r.sup("s2")?.state === "ready");
  await r.mgr.stop("s2");
  await r.mgr.start("s2");
  await until(() => r.asked.length === 2);
  await until(() => log.keys.length === 2);
  assert.deepEqual(r.asked[1]?.kuroco, { agent: "demo", modelKey: "m2" });
  assert.deepEqual(log.keys, ["m2", "m2"]);
  assert.deepEqual(r.tui.calls, [], "端末の道は使わない");
  await r.mgr.delete("s2");
});

test("#135 選択: model の key を省くと、その agent の既定の key で動く", async () => {
  const { sdk, log } = fakeSdk();
  const r = rig(choiceWith(sdk));
  await r.mgr.create({ name: "s3", kuroco: { agent: "demo" } });
  await until(() => r.sup("s3")?.state === "ready");
  assert.deepEqual(log.created, ["demo"]);
  assert.deepEqual(log.keys, ["m1"]);
  assert.deepEqual(r.asked[0]?.kuroco, { agent: "demo" }, "省いた key は保存しない");
  await r.mgr.delete("s3");
});

test("#135 選択: 選択なしの session は今の道のまま。解決へ選択は渡らず、SDK は呼ばれない", async () => {
  const { sdk, log } = fakeSdk();
  const r = rig(choiceWith(sdk));
  await r.mgr.create({ name: "p1" });
  await until(() => r.sup("p1")?.state === "ready");
  assert.deepEqual(log.created, []);
  assert.equal(r.asked.length, 1);
  assert.equal("kuroco" in (r.asked[0] ?? {}), false, "選択の欄は付かない");
  await r.mgr.delete("p1");
});

test("#135 選択: 未登録の agent・その agent に無い key・採用なしを返す解決は起動を断り、旧い道へ落とさない", async () => {
  const { sdk, log } = fakeSdk();
  const choose = choiceWith(sdk);
  const r = rig((s) => (s.name === "u3" ? undefined : choose(s)));
  const cases = [
    ["u1", { agent: "nope" }, "登録されていない agent: nope"],
    ["u2", { agent: "demo", modelKey: "zz" }, "無い model の key: zz"],
    ["u3", { agent: "demo" }, "採用されなかった"],
  ] as const;
  for (const [name, kuroco, why] of cases) {
    await r.mgr.create({ name, kuroco });
    await until(() => r.logs.some((m) => m.includes("Kuroco の実行を組めない") && m.includes(name) && m.includes(why)));
    await sleep(150);
    assert.equal(r.sup(name)?.state, undefined, `${name} の supervisor は作られない`);
  }
  assert.deepEqual(log.created, [], "SDK は呼ばれない");
  assert.deepEqual(r.tui.calls, [], "端末の道へ渡さない");
  for (const [name] of cases) await r.mgr.delete(name);
});

test("#135 選択: 解決の口が無い center では、選択つきの作成を断る（session を作らない）", async () => {
  const r = rig(undefined);
  await assert.rejects(async () => r.mgr.create({ name: "x1", kuroco: { agent: "demo" } }), /Kuroco を選べない/);
  assert.equal(r.mgr.list().some((s) => s.name === "x1"), false);
  assert.deepEqual(r.tui.calls, [], "端末の道へ渡さない");
});
