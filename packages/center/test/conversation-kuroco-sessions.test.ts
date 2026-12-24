/**
 * Issue #135: sessions の会話の起動の入口（startConversation）で、外から受け取った解決済みの Kuroco の agent 名・model の key を渡す注入点の test。
 * 偽の SDK（agents・createAgent）と、偽の claude・codex（fixtures）だけで動かす。本物の Kuroco・CLI・API は起こさない。
 * 見る物: 採用した claude・codex の session は Kuroco の Model で動く、採用していない session は今の道のまま、解決できない時は起動を断る（旧い道へ落とさない）。
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { parseConfig, type ProjectConfig } from "../src/config.js";
import type { RcStatus, RemoteControlSupervisor } from "../src/remote-control.js";
import { type SavedSession } from "../src/sessions.js";
import { descriptorOf } from "../src/agents/registry.js";
import { createStartedManager as createSessionManager } from "./helpers/started-manager.js";
import { createJsonListStore, createJsonObjectStore } from "../src/store.js";
import type { Message, Options, PromptInput } from "@kuroco/contract";
import type { KurocoAgentChoice, KurocoLaunchChoice } from "../src/agents/kuroco-conversation.js";

const ROOT = mkdtempSync(join(fileURLToPath(new URL("./", import.meta.url)), ".tmp-kuroco-sessions-"));
const FAKE_CODEX = fileURLToPath(new URL("./fixtures/fake-codex-conversation.mjs", import.meta.url));
const FAKE_CLAUDE = fileURLToPath(new URL("./fixtures/fake-claude-supervisor.mjs", import.meta.url));
const cleanups: (() => Promise<unknown>)[] = [];
const oldPath = process.env.PATH;
before(() => {
  mkdirSync(join(ROOT, "bin"), { recursive: true });
  writeFileSync(join(ROOT, "bin", "codex"), '#!/bin/sh\necho "codex-cli 0.200.0"\n', { mode: 0o755 });
  process.env.PATH = `${join(ROOT, "bin")}:${oldPath}`;
});
after(async () => {
  for (const c of cleanups) await c().catch(() => {});
  process.env.PATH = oldPath;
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

type Asked = { name: string; agent: unknown; kind: string };
let n = 0;
function rig(kurocoChoice: (s: Asked) => KurocoLaunchChoice | undefined) {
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
      codexPath: process.execPath,
      codexPrefixArgs: [FAKE_CODEX],
      kurocoChoice: (s: Asked) => { asked.push(s); return kurocoChoice(s); },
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

test("#135 採用した claude の session は、受け取った agent 名で Kuroco の Model が作られ、発言・応答・会話の id が今の会話の道に入る", async () => {
  const { sdk, log } = fakeSdk();
  const r = rig((s) => (s.name === "k1" ? { ok: true, agent: "demo", sdk } : undefined));
  await r.mgr.create({ name: "k1" });
  await until(() => r.sup("k1")?.state === "ready");
  assert.deepEqual(log.created, ["demo"]);
  assert.equal(r.asked.length, 1, "起動 1 回につき解決は 1 回");
  assert.equal(r.asked[0]?.name, "k1");
  assert.equal(r.asked[0]?.kind, "claude");
  assert.equal(typeof log.options[0]?.cwd, "string", "今の組み立ての cwd が Options へ渡る");
  assert.equal(typeof log.options[0]?.canUseTool, "function", "許可の問いは今の approval へ繋がる");
  assert.equal(await r.mgr.conversationSend?.("k1", "こんにちは"), true);
  await until(() => r.texts("k1").includes("kuroco:こんにちは"));
  assert.equal(r.events("k1").filter((e) => e.kind === "user_message").length, 1, "user_message は center の 1 つだけ");
  await until(() => r.sup("k1")?.sessionId === "ks1");
  await until(() => r.sup("k1")?.state === "ready");
  assert.deepEqual(r.tui.calls, [], "端末の道は使わない");
  // 一時チャット: Kuroco を採用した session では開かせない（旧い道の claude を黙って起こさない）
  const t = (await r.mgr.temp?.open("k1")) as { ok: boolean; reason?: string } | undefined;
  assert.equal(t?.ok, false, JSON.stringify(t));
  assert.match(t?.reason ?? "", /Kuroco の実行で動く session では一時チャットはまだ使えない/);
  assert.deepEqual(log.created, ["demo"], "一時チャットの為に SDK・旧い道を起こさない");
  await r.mgr.delete("k1");
});

test("#135 採用した codex の session は、受け取った model の key の Model で動く", async () => {
  const { sdk, log } = fakeSdk();
  const r = rig((s) => (s.kind === "codex" ? { ok: true, agent: "demo", modelKey: "m2", sdk } : undefined));
  await r.mgr.create({ name: "kc1", agent: "codex" });
  await until(() => r.sup("kc1")?.state === "ready");
  assert.deepEqual(log.created, ["demo"]);
  assert.deepEqual(log.keys, ["m2"]);
  assert.equal(await r.mgr.conversationSend?.("kc1", "やあ"), true);
  await until(() => r.texts("kc1").includes("kuroco:やあ"));
  assert.deepEqual(r.tui.calls, []);
  await r.mgr.delete("kc1");
});

test("#135 採用した jai の session は、子 process（jai-session）を起こさず、受け取った agent 名の Kuroco の Model で動く", async (t) => {
  // JAI の SDK（非公開）は無い host が在る。ここで見るのは Kuroco の分岐なので、JAI は使える物とする（session-agent-option.test.ts と同じ差し替え。終わりに戻す）
  const jai = descriptorOf("jai")!;
  const realProbe = jai.probe;
  jai.probe = async () => ({ ok: true, path: "/fake/jai-addon.node", source: "config" });
  t.after(() => { jai.probe = realProbe; });
  const { sdk, log } = fakeSdk();
  const r = rig((s) => (s.kind === "jai" ? { ok: true, agent: "demo", sdk } : undefined));
  await r.mgr.create({ name: "kj1", agent: "jai" });
  await until(() => r.sup("kj1")?.state === "ready");
  assert.deepEqual(log.created, ["demo"]);
  assert.equal(r.asked.length, 1, "起動 1 回につき解決は 1 回");
  assert.equal(r.asked[0]?.kind, "jai");
  assert.equal(typeof log.options[0]?.canUseTool, "function", "許可の問いは今の approval へ繋がる");
  assert.equal(await r.mgr.conversationSend?.("kj1", "もしもし"), true);
  await until(() => r.texts("kj1").includes("kuroco:もしもし"));
  assert.equal(r.events("kj1").filter((e) => e.kind === "user_message").length, 1, "user_message は center の 1 つだけ");
  await until(() => r.sup("kj1")?.sessionId === "ks1");
  assert.equal(r.logs.some((m) => m.includes("Kuroco の実行を組めない")), false, "jai は断られない");
  assert.deepEqual(r.tui.calls, [], "端末の道は使わない");
  await r.mgr.delete("kj1");
});

test("#135 採用していない session（解決が undefined）は今の道のまま。SDK は呼ばれない", async () => {
  const { sdk, log } = fakeSdk();
  const r = rig((s) => (s.name === "never" ? { ok: true, agent: "demo", sdk } : undefined));
  await r.mgr.create({ name: "p1" });
  await until(() => r.sup("p1")?.state === "ready");
  assert.deepEqual(log.created, []);
  assert.equal(r.asked.length, 1);
  await r.mgr.delete("p1");
});

test("#135 採用しているが解決できない時（ok: false・空の agent 名・解決が投げる）は起動を断り、旧い道（偽の claude・端末）へ落とさない", async (t) => {
  const { sdk, log } = fakeSdk();
  const r = rig((s) => {
    if (s.name === "u1") return { ok: false, error: "台帳に対応が無い" };
    if (s.name === "u2") return { ok: true, agent: "", sdk };
    if (s.name === "u3") throw new Error("台帳を読めない");
    return undefined;
  });
  for (const [name, why] of [["u1", "台帳に対応が無い"], ["u2", "agent 名が空"], ["u3", "台帳を読めない"]] as const) {
    await r.mgr.create({ name });
    await until(() => r.logs.some((m) => m.includes("Kuroco の実行を組めない") && m.includes(name) && m.includes(why)));
    await sleep(150);
    assert.notEqual(r.sup(name)?.state, "ready", `${name} は起きない`);
    assert.equal(r.sup(name)?.state, undefined, `${name} の supervisor は作られない`);
    t.diagnostic(`${name}: ${JSON.stringify(r.mgr.list().find((s) => s.name === name)).slice(0, 400)}`);
  }
  assert.deepEqual(log.created, [], "SDK は呼ばれない");
  assert.deepEqual(r.tui.calls, [], "端末の道へ渡さない");
  for (const name of ["u1", "u2", "u3"]) await r.mgr.delete(name);
});
