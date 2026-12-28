import { after, test, describe } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRegistry, type AgentDeps, type AgentHandle, type RunRequest } from "@agent-hand/bantou-agent-bridge/runtime";
import type { RunEnd, RuntimeEvent } from "@agent-hand/bantou-agent-bridge/runtime/events";
import { runContractSuite } from "@agent-hand/bantou-agent-bridge/runtime/testing";
import { testDeps } from "@agent-hand/bantou-agent-bridge/runtime/testing";
import { createJaiPlugin, jaiCatalogNow, jaiProjectKeyDetail, jaiProjectKeyPlace, jaiProjectKeyState, JAI_SDK_BUILTIN_KEY } from "../../../src/plugins/jai/plugin.ts";
import { JAI_SDK_PINNED_VERSION, JAI_SDK_STAMP, jaiAddonName } from "../../../src/plugins/jai/sdk.ts";
import { jaiSchemaInstruction, jaiWorkerAllows } from "../../../src/plugins/jai/run.ts";

const fixture = fileURLToPath(new URL("./fixtures/fake-jai-session.mjs", import.meta.url));
const catalog = { schemaVersion: 1 as const, recommendedModelId: "m", models: [{ id: "m", label: "M", value: "m" }] };
const mk = (mode = "normal", over: Partial<AgentDeps> = {}, run: { turnStartTimeoutMs?: number } = {}) => {
  const plugin = createJaiPlugin({
    sdk: { env: {}, execPath: "/x", exists: () => false, readText: () => null, packageDir: () => null },
    launch: { command: process.execPath, args: [fixture], env: { ...process.env, FAKE_MODE: mode } },
    catalog,
    run: { readyTimeoutMs: 5000, ...run },
  });
  const inst = createRegistry([plugin]).create("jai", { ...testDeps(), ...over });
  return { plugin, inst };
};
const req = (over: Partial<RunRequest> = {}): RunRequest => ({
  mode: "worker", cwd: process.cwd(), profileRef: "p", modelValue: "m", env: {}, permissionPolicy: { mode: "default" }, input: { text: "hi" }, closeGraceMs: 500, ...over,
});
async function all(h: AgentHandle): Promise<RuntimeEvent[]> { const o: RuntimeEvent[] = []; for await (const e of h.events) o.push(e); return o; }
const end = (evs: RuntimeEvent[]) => evs.at(-1) as RunEnd;
const nextWhere = async (it: AsyncIterator<RuntimeEvent>, f: (e: RuntimeEvent) => boolean) => { for (;;) { const r = await it.next(); if (r.done) throw new Error("ended"); if (f(r.value)) return r.value; } };
const sig = () => new AbortController().signal;
/** interactive の start は発言を受けない: 空で起こして、最初の発言は send で送る。 */
const begin = (inst: { start(r: RunRequest, s: AbortSignal): AgentHandle }, r: RunRequest, s: AbortSignal): AgentHandle => {
  if (r.mode !== "interactive" || !r.input.text) return inst.start(r, s);
  const h = inst.start({ ...r, input: { text: "" } }, s);
  void h.send({ text: r.input.text });
  return h;
};

const logDir = mkdtempSync(join(tmpdir(), "jai-contract-"));
after(() => rmSync(logDir, { recursive: true, force: true }));
let logSeq = 0;
runContractSuite("jai (fake child)", () => mk("contract").plugin, {
  suggestions: false, // SDK の問いに案は無い
  validatesModel: true, // 起動入力の再検証（#7 / #40）: catalog に無い model は実行子を起こす前に invalid_request（launch-input.ts）
  answerProbe: () => {
    const log = join(logDir, `ask${++logSeq}.jsonl`);
    return {
      env: { FAKE_LOG: log },
      async reached(events) {
        // 答えは道具の終わりより前に子へ届く。event を読み進めて、道具の終わりまで待つ（時間で待たない）
        for (;;) {
          const r = await events.next();
          if (r.done || r.value.kind === "tool_result" || r.value.kind === "run_end") break;
        }
        return existsSync(log) ? JSON.parse(readFileSync(log, "utf8").split("\n")[0]).askAnswer : undefined;
      },
    };
  },
  expectReached: (d, kind) => {
    if (d.decision === "allow") return { behavior: "allow", ...(d.updatedInput ? { updatedInput: d.updatedInput } : {}) };
    if (d.decision === "deny") return { behavior: "deny", message: d.reason ?? "denied" };
    // 質問の answer は updatedInput.answers。入力は偽の子が出す questions。許可の問いへの answer は拒否。
    if (kind === "question") {
      const joined = Object.fromEntries(Object.entries(d.answers).map(([k, v]) => [k, (typeof v === "string" ? [v] : [...v]).join(", ")]));
      return { behavior: "allow", updatedInput: { questions: [{ question: "Which?" }], answers: joined } };
    }
    return { behavior: "deny", message: "denied" };
  },
});

describe("jai plugin", () => {
  test("worker: 終端 1 回・finalText・providerSessionId・孤児なし", async () => {
    const { inst } = mk();
    let pid = 0;
    const evs = await all(begin(inst, req({ hooks: { onSpawn: (p) => { pid = p.pid; } } }), sig()));
    assert.equal(end(evs).result.outcome, "ok");
    assert.equal(end(evs).result.finalText, "echo hi");
    assert.equal(end(evs).result.providerSessionId, "jc-1");
    await new Promise((r) => setTimeout(r, 300));
    assert.throws(() => process.kill(pid, 0), "実行子が残っていない");
  });
  test("worker: 許可の問いは断る（host に届かない）", async () => {
    let reached = 0;
    const { inst } = mk("normal", { approval: async () => { reached++; return { decision: "allow" }; } });
    const evs = await all(begin(inst, req({ input: { text: "ask" } }), sig()));
    assert.equal(reached, 0);
    assert.equal(end(evs).result.finalText, "denied worker run: approval is not available");
  });
  test("worker: permissionPolicy の mode が auto でも SDK の options へ mode を渡さない", async () => {
    const { inst } = mk();
    const evs = await all(begin(inst, req({ permissionPolicy: { mode: "auto" }, input: { text: "params" } }), sig()));
    assert.equal(JSON.parse(end(evs).result.finalText as string).mode, null);
  });
  test("worker: 許可は permissionPolicy に明示した MCP の道具だけ（境目が 1 通りに読める名前だけ・拒否が先・他は断る）", () => {
    const t = "mcp__bantou__bash";
    const S = ["bantou", "bt_stdio"];
    const rows: [string[], string[] | undefined, string[] | undefined, string, boolean][] = [
      [S, ["mcp__bantou"], [], t, true], // server 単位（Server の worker が渡す形）
      [S, [t], [], t, true],
      [S, ["mcp__bt_stdio__echo"], ["Bash(git clone:*)"], "mcp__bt_stdio__echo", true], // 関係の無い禁止は効かない
      [["bantou", "bantou"], ["mcp__bantou"], [], t, true], // 同じ名前の重複は 1 つ
      [S, undefined, undefined, t, false],
      [S, [], [], t, false],
      [S, ["mcp__bantou__other"], [], t, false],
      [S, ["mcp__ban"], [], t, false], // 前方一致では通さない
      [S, ["*"], [], t, false],
      [S, ["mcp__bantou__*"], [], t, false],
      [[], ["mcp__bantou"], [], t, false], // mcpServers に無い server
      [["other"], ["mcp__bantou", t], [], t, false],
      [S, ["mcp__bantou"], [t], t, false], // 競合は拒否が先
      [S, [t], ["mcp__bantou"], t, false],
      [S, ["mcp__bantou"], ["mcp__bantou__*"], t, false],
      [S, ["mcp__bantou"], ["mcp__bantou__bash(rm:*)"], t, false],
      [S, ["shell"], [], "shell", false], // 組み込みの道具は明示が在っても通さない
      [S, ["AskUserQuestion"], [], "AskUserQuestion", false], // 対話の質問
      // 境目が 1 通りに読めない名前は、許可が在っても無条件で断る（SDK は host の設定の MCP も足すので、実際の server の集合は分からない）
      [["a__b"], ["mcp__a"], [], "mcp__a__b__c", false],
      [["a__b"], ["mcp__a__b"], [], "mcp__a__b__c", false],
      [["a__b"], ["mcp__a__b__c"], [], "mcp__a__b__c", false],
      [["a"], ["mcp__a", "mcp__a__b__c"], [], "mcp__a__b__c", false],
      [["a", "a__b"], ["mcp__a", "mcp__a__b", "mcp__a__b__c"], [], "mcp__a__b__c", false],
      [["a", "a__b"], ["mcp__a"], [], "mcp__a__x", true], // 1 通りに読める道具は通る
      [["a"], ["mcp__a", "mcp__a___t"], [], "mcp__a___t", false], // `___` は境目が重なる
      [["a_"], ["mcp__a_", "mcp__a___t"], [], "mcp__a___t", false],
      [["a"], ["mcp__a"], [], "mcp__a___", false],
      [["a"], ["mcp__a"], [], "mcp__a__", false], // 道具の名前が空
      [["a"], ["mcp__a"], [], "mcp____a", false], // server の名前が空
      [["a"], ["mcp__a"], ["mcp__a"], "mcp__a__x", false], // 拒否が先
    ];
    for (const [servers, allowedTools, disallowedTools, name, want] of rows) {
      assert.equal(jaiWorkerAllows({ allowedTools, disallowedTools }, name, servers), want, JSON.stringify({ servers, allowedTools, disallowedTools, name }));
    }
  });
  test("interactive: 続き・割り込み・許可の allow / deny", async () => {
    for (const [decision, text] of [["allow", "allowed"], ["deny", "denied no"]] as const) {
      const { inst } = mk("normal", { approval: async () => ({ decision, reason: "no" }) });
      const h = begin(inst, req({ mode: "interactive", input: { text: "ask" } }), sig());
      const it = h.events[Symbol.asyncIterator]();
      const b = await nextWhere(it, (e) => e.kind === "assistant_block" && e.text === text);
      assert.ok(b);
      await h.close();
    }
  });
  test("interactive: 許可の取り消し（interrupt）", async () => {
    let aborted = false;
    const { inst } = mk("normal", { approval: (r) => new Promise((res) => { r.signal.addEventListener("abort", () => { aborted = true; res({ decision: "deny" }); }); }) });
    const h = begin(inst, req({ mode: "interactive", input: { text: "ask" } }), sig());
    const it = h.events[Symbol.asyncIterator]();
    await nextWhere(it, (e) => e.kind === "tool_call");
    await h.interrupt();
    await nextWhere(it, (e) => e.kind === "turn_end");
    assert.equal(aborted, true);
    await h.close();
  });
  test("interactive: resume は保存済みの sessionId、project を足さない", async () => {
    const { inst } = mk();
    const h = begin(inst, req({ mode: "interactive", resumeRef: "saved-1", input: { text: "params" } }), sig());
    const it = h.events[Symbol.asyncIterator]();
    const b = (await nextWhere(it, (e) => e.kind === "assistant_block")) as { text: string };
    const p = JSON.parse(b.text);
    assert.equal(p.resume, "saved-1");
    assert.equal(p.project, null);
    await h.close();
  });
  test("interactive: setModel と interrupt、close は 1 回の cancelled", async () => {
    const { inst } = mk();
    const h = begin(inst, req({ mode: "interactive" }), sig());
    const it = h.events[Symbol.asyncIterator]();
    await nextWhere(it, (e) => e.kind === "turn_end");
    await h.setModel("m2");
    await h.close();
    const e = await nextWhere(it, (x) => x.kind === "run_end");
    assert.equal((e as RunEnd).result.outcome, "cancelled");
  });
  test("断片の think tag は両 mode で 1 回だけ分けられる", async () => {
    for (const mode of ["worker", "interactive"] as const) {
      const { inst } = mk();
      const h = begin(inst, req({ mode, input: { text: "think-frag" } }), sig());
      const seen: RuntimeEvent[] = [];
      for await (const e of h.events) { seen.push(e); if (e.kind === "turn_end") break; }
      await h.close();
      const blocks = seen.filter((e) => e.kind === "assistant_block") as { block: string; text: string }[];
      assert.deepEqual(blocks.map((b) => [b.block, b.text]), [["thinking", "reason"], ["text", "answer"]]);
    }
  });
  test("error の対応: 認証 / session / 403 / crash / 時間切れ", async () => {
    const cases: [string, string, Partial<RunRequest>, string][] = [
      ["auth", "hi", {}, "auth_missing"],
      ["resume-fail", "hi", { resumeRef: "gone" }, "session_missing"],
      ["normal", "forbidden", {}, "provider_error"],
      ["normal", "credit", {}, "provider_error"],
      ["normal", "expire", {}, "auth_missing"],
      ["normal", "die", {}, "crashed"],
      ["normal", "hold", { timeoutMs: 300 }, "timed_out"],
    ];
    for (const [mode, text, over, code] of cases) {
      const { inst } = mk(mode);
      const r = end(await all(begin(inst, req({ input: { text }, ...over }), sig()))).result;
      assert.equal(r.outcome, "error", `${mode}/${text}`);
      assert.equal(r.error?.code, code, `${mode}/${text}: ${r.error?.message}`);
    }
    // SDK の文はそのまま載せない（決まった文だけ）
    const { inst } = mk();
    const r = end(await all(begin(inst, req({ input: { text: "forbidden" } }), sig()))).result;
    assert.doesNotMatch(r.error!.message, /403 Forbidden/);
    const c = end(await all(begin(inst, req({ input: { text: "credit" } }), sig()))).result;
    assert.doesNotMatch(c.error!.message, /daily credit limit/);
    assert.notEqual(c.error!.code, "auth_missing", "credit の上限（403）は認証の欠落ではない");
  });
  test("worker: 子が始まりの合図（run.started）を返さない時は、timeoutMs が無くても timed_out で 1 回だけ終わり、実行子を残さない", async () => {
    const { inst } = mk("normal", {}, { turnStartTimeoutMs: 200 });
    let pid = 0;
    let exits = 0;
    const h = begin(inst, req({ input: { text: "swallow" }, hooks: { onSpawn: (p) => { pid = p.pid; }, onExit: () => { exits++; } } }), sig());
    let timer: NodeJS.Timeout | undefined;
    const evs = await Promise.race([all(h), new Promise<null>((r) => { timer = setTimeout(() => r(null), 5000); })]);
    clearTimeout(timer);
    if (!evs) {
      await h.close();
      assert.fail("run_end が 5 秒出ない（timeoutMs の無い run が終わらない）");
    }
    assert.equal(evs.filter((e) => e.kind === "run_end").length, 1);
    const r = end(evs).result;
    assert.equal(r.outcome, "error");
    assert.equal(r.error?.code, "timed_out", r.error?.message);
    assert.equal(r.timedOut, true);
    // 合図の待ちの notice は終端より前に届く
    assert.ok(evs.some((e) => e.kind === "notice" && e.code === "turn_start_timeout"));
    assert.equal(exits, 1, "onExit は終端より前に 1 回");
    for (const until = Date.now() + 3000; ; await new Promise((res) => setTimeout(res, 20))) {
      try { process.kill(pid, 0); } catch { break; }
      assert.ok(Date.now() < until, "実行子が残っている");
    }
  });
  test("crash の隔離: 親は生きていて次の run が動く", async () => {
    const { inst } = mk();
    assert.equal(end(await all(begin(inst, req({ input: { text: "die" } }), sig()))).result.error?.code, "crashed");
    assert.equal(end(await all(begin(inst, req(), sig()))).result.outcome, "ok");
  });
  test("outputSchema: JSON を読む / JSON でなければ output_invalid", async () => {
    const outputSchema = { type: "object", required: ["a"], properties: { a: { type: "number" } } };
    const { inst } = mk();
    const ok = end(await all(begin(inst, req({ outputSchema, input: { text: 'say:{"a":1}' } }), sig()))).result;
    assert.deepEqual(ok.structuredOutput, { a: 1 });
    const ng = end(await all(begin(inst, req({ outputSchema, input: { text: "say:前置き {\"a\":1}" } }), sig()))).result;
    assert.equal(ng.error?.code, "output_invalid");
    assert.match(jaiSchemaInstruction(outputSchema), /JSON schema/);
  });
  test("probe: SDK が無い・版違い・対応外の OS・壊れた置き場は、使えない理由を返す（一覧の有無とは関係しない）", async () => {
    const files = (over: Record<string, string> = {}, pinned = JAI_SDK_PINNED_VERSION) => {
      const m = new Map<string, string>(Object.entries({
        [`/d/${pinned}/${JAI_SDK_STAMP}`]: "a".repeat(64), [`/d/${pinned}/package.json`]: JSON.stringify({ version: pinned }),
        [`/d/${pinned}/dist/index.js`]: "", [`/d/${pinned}/native/${jaiAddonName()}`]: "", ...over,
      }));
      return m;
    };
    const probeWith = async (m: Map<string, string>, over: { catalog?: null; platform?: string; env?: Record<string, string>; auth?: boolean } = {}) => {
      const sdk = { env: {}, execPath: "/x", dataRoot: () => "/d", exists: (p: string) => [...m.keys()].some((k) => k === p || k.startsWith(p + "/")), readText: (p: string) => m.get(p) ?? null, listDir: (p: string) => [...new Set([...m.keys()].filter((k) => k.startsWith(p + "/")).map((k) => k.slice(p.length + 1).split("/")[0]))], packageDir: () => null };
      const plugin = createJaiPlugin({ sdk, launch: { command: "x", args: [], env: {} }, catalog: over.catalog === null ? null : catalog });
      const inst = createRegistry([plugin]).create("jai", { ...testDeps(), fs: { readFile: async () => "", writeFile: async () => undefined, exists: async () => over.auth !== false } });
      return inst.probe({ platform: over.platform ?? process.platform, env: { JAI_PROJECT_API_KEY: "k", ...over.env } });
    };
    const ok = await probeWith(files());
    assert.deepEqual(ok, { available: true, version: JAI_SDK_PINNED_VERSION });
    assert.equal((await probeWith(files(), { catalog: null })).available, true, "一覧が無くても probe は使える（選べないだけ）");
    const none = await probeWith(new Map());
    assert.equal(none.available === false && none.code, "executable_missing");
    const wrong = await probeWith(files({}, "0.0.1"));
    assert.equal(wrong.available === false && wrong.code, "unsupported_platform");
    assert.match(wrong.available === false ? wrong.reason : "", /版/);
    const win = await probeWith(files(), { platform: "win32" });
    assert.equal(win.available === false && win.code, "unsupported_platform");
    const broken = await probeWith(files({ [`/d/${JAI_SDK_PINNED_VERSION}/${JAI_SDK_STAMP}`]: "" }));
    assert.equal(broken.available, false);
    const noAddon = files(); noAddon.delete(`/d/${JAI_SDK_PINNED_VERSION}/native/${jaiAddonName()}`);
    assert.equal((await probeWith(noAddon)).available, false);
    // 鍵の在りかは在るが SDK が必ず断る形は、使えると答えない。理由に鍵の値を写さない
    const spaced = await probeWith(files(), { env: { JAI_PROJECT_API_KEY: "sec ret" } });
    assert.equal(spaced.available === false && spaced.code, "auth_missing");
    assert.match(spaced.available === false ? spaced.reason : "", /空白または制御文字/);
    assert.doesNotMatch(JSON.stringify(spaced), /sec ret/);
    const blank = await probeWith(files(), { env: { JAI_PROJECT_API_KEY: "  " } });
    assert.equal(blank.available === false && blank.code, "auth_missing");
    assert.match(blank.available === false ? blank.reason : "", /空または空白だけ/);
  });
  test("probe: 認証は Project の鍵の在りかの有無だけ（SDK 0.2.0 の読み順。個人の認証の file・JAI_API_KEY は認証ではない）", async () => {
    const env = { HOME: "/h" };
    const mkfs = (files: Record<string, string>) => ({ exists: async (p: string) => p in files, readFile: async (p: string) => files[p] ?? "" });
    const PJ = "/h/.config/jai-tui/project.json";
    const LEGACY = "/h/.config/jai-studio/config.json";
    const legacy = (profiles: unknown) => ({ [LEGACY]: JSON.stringify({ profiles }) });
    assert.equal(await jaiProjectKeyPlace({ ...env, JAI_PROJECT_API_KEY: "k" }, mkfs({})), "env");
    assert.equal(await jaiProjectKeyPlace({ ...env, JAI_PROJECT_API_KEY: "  " }, mkfs({ [PJ]: "x" })), null, "空の env から下位へ落ちない");
    assert.equal(await jaiProjectKeyPlace({ ...env, JAI_API_KEY: "k", JAI_USER_ID: "u" }, mkfs({})), null, "個人の鍵の env は認証ではない");
    const personal = { "/h/.config/jai-tui/credentials.enc": "x", "/h/.local/share/jai-tui/secret.key": "x", "/h/.config/jai-tui/config.json": JSON.stringify({ project: "jai" }) };
    assert.equal(await jaiProjectKeyPlace(env, mkfs(personal)), null, "個人の認証の file と config.json は認証ではない");
    assert.equal(await jaiProjectKeyPlace(env, mkfs({ [PJ]: "x" })), "project_file");
    assert.equal(await jaiProjectKeyPlace({ ...env, XDG_CONFIG_HOME: "/c" }, mkfs({ "/c/jai-tui/project.json": "x" })), "project_file");
    assert.equal(await jaiProjectKeyPlace(env, mkfs({ [PJ]: "x", [LEGACY]: "{not json" })), "project_file", "上位が在れば旧設定を見ない");
    // 旧 jai-studio の設定: profile jai が production を明示し、apiKey が空でない時だけ
    assert.equal(await jaiProjectKeyPlace(env, mkfs(legacy({ jai: { env: "production", apiKey: "k" } }))), "legacy_profile");
    assert.equal(await jaiProjectKeyPlace(env, mkfs(legacy({ jai: { env: "staging", apiKey: "k" } }))), null, "production でない");
    assert.equal(await jaiProjectKeyPlace(env, mkfs(legacy({ jai: { apiKey: "k" } }))), null, "env の明示が無い");
    assert.equal(await jaiProjectKeyPlace(env, mkfs(legacy({ other: { env: "production", apiKey: "k" } }))), null, "別の profile は読まない");
    assert.equal(await jaiProjectKeyPlace(env, mkfs(legacy({ jai: { env: "production", apiKey: " " } }))), null, "鍵が空");
    assert.equal(await jaiProjectKeyPlace(env, mkfs(legacy({ jai: { env: "production", apiKey: "\u0085" } }))), null, "U+0085 だけは Rust の trim で空（JS の trim() は除かない）");
    assert.equal(await jaiProjectKeyPlace(env, mkfs(legacy({ jai: { env: "production", apiKey: "\uFEFF" } }))), "legacy_profile", "U+FEFF は Rust の空白ではない（JS の trim() は除く）");
    // 上流は profiles の全部を { env: 文字列, apiKey: 文字列 } として読む（serde で実測）。別の profile の形が 1 つでも違えば file 全体を読めず、鍵は無い扱い
    const good = { env: "production", apiKey: "k" };
    for (const other of [{ apiKey: "k" }, { env: "staging" }, { env: "staging", apiKey: null }, "x", {}]) {
      assert.equal(await jaiProjectKeyPlace(env, mkfs(legacy({ jai: good, other }))), null, "別の profile の形が違う");
    }
    assert.equal(await jaiProjectKeyPlace(env, mkfs(legacy({ jai: { env: "production", apiKey: 1 } }))), null, "apiKey が文字列でない");
    assert.equal(await jaiProjectKeyPlace(env, mkfs(legacy(null))), null, "profiles が null");
    // 独立レビューの推奨: 配列と null の形も固定する（isRec の定義が変わっても落ちる様に）
    for (const other of [[], { env: null, apiKey: "k" }]) {
      assert.equal(await jaiProjectKeyPlace(env, mkfs(legacy({ jai: good, other }))), null, "別の profile が配列・env が null");
    }
    assert.equal(await jaiProjectKeyPlace(env, mkfs(legacy([good]))), null, "profiles が配列");
    assert.equal(await jaiProjectKeyPlace(env, mkfs(legacy({ jai: { apiKey: "k" } }))), null, "jai が env を欠く");
    assert.equal(await jaiProjectKeyPlace(env, mkfs({ [LEGACY]: JSON.stringify({}) })), null, "profiles の鍵が無い");
    assert.equal(await jaiProjectKeyPlace(env, mkfs({ [LEGACY]: JSON.stringify({ apiKey: "k", activeProfile: "x", profiles: { jai: { ...good, url: "u" }, other: { env: "staging", apiKey: "k", x: 1 } } }) })), "legacy_profile", "余分な field とトップレベルの鍵は上流も通す");
    assert.equal(await jaiProjectKeyPlace(env, mkfs({ [LEGACY]: JSON.stringify({ apiKey: "k" }) })), null, "トップレベルの鍵は読まない");
    // JSON の同じ鍵の重複（上流の lock と同じ serde 1.0.229・serde_json 1.0.154 で実測）。JSON.parse は後勝ちで通すが、上流は duplicate field で file 全体を読めない
    const raw = (text: string) => jaiProjectKeyPlace(env, mkfs({ [LEGACY]: text }));
    assert.equal(await raw('{"profiles":{"jai":{"env":"staging","env":"production","apiKey":"k"}}}'), null, "env の重複");
    assert.equal(await raw('{"profiles":{"jai":{"env":"production","apiKey":"","apiKey":"k"}}}'), null, "apiKey の重複");
    assert.equal(await raw('{"profiles":{"other":{"env":"staging","apiKey":"k","apiKey":"k"},"jai":{"env":"production","apiKey":"k"}}}'), null, "別の profile の中の重複");
    assert.equal(await raw('{"profiles":{},"profiles":{"jai":{"env":"production","apiKey":"k"}}}'), null, "profiles の重複");
    assert.equal(await raw(String.raw`{"profiles":{"jai":{"\u0065nv":"production","env":"production","apiKey":"k"}}}`), null, "escape で書いた同じ鍵");
    assert.equal(await raw('{"profiles":{"jai":{"env":"staging"},"jai":{"env":"production","apiKey":"k"}}}'), null, "前の jai の形が違う（上流は断る。JS からは前が見えない）");
    // profile 名の重複は、上流は後勝ちで通す。probe は前の形を見られないので、安全側で「鍵が無い」に倒す（上流と違う所）
    assert.equal(await raw('{"profiles":{"jai":{"env":"staging","apiKey":"k"},"jai":{"env":"production","apiKey":"k"}}}'), null, "profile 名の重複は安全側");
    // 読まれない field の重複・文字列の中の見かけの重複は上流も通す
    assert.equal(await raw('{"activeProfile":"a","activeProfile":"b","profiles":{"jai":{"env":"production","apiKey":"k","url":"a","url":"b"}}}'), "legacy_profile", "読まれない field の重複");
    assert.equal(await raw('{"profiles":{"jai":{"env":"production","apiKey":"k","x":{"env":1,"env":2}}}}'), "legacy_profile", "読まれない field の中の重複");
    assert.equal(await raw(String.raw`{"profiles":{"jai":{"env":"production","apiKey":"k","url":"{\"env\":1,\"env\":2}"}}}`), "legacy_profile", "文字列の中の見かけの重複");
    assert.equal(await raw('{ "profiles" : { "jai" : { "env" : "production" ,\n "apiKey" : "k" } } }'), "legacy_profile", "空白と改行");
    // 対になっていないサロゲートの escape（上流の lock と同じ serde 1.0.229・serde_json 1.0.154 で実測）。JSON.parse は通すが、上流は読まれる文字列で断る
    const loneBad: [string, string][] = [
      [String.raw`{"profiles":{"jai":{"env":"production","apiKey":"\uD800"}}}`, "apiKey が単独の上位"],
      [String.raw`{"profiles":{"jai":{"env":"production","apiKey":"k\uD800"}}}`, "apiKey の末尾に単独の上位"],
      [String.raw`{"profiles":{"jai":{"env":"production","apiKey":"\uDC00k"}}}`, "apiKey に単独の下位"],
      [String.raw`{"profiles":{"jai":{"env":"production","apiKey":"k"},"other":{"env":"\uD800","apiKey":"k"}}}`, "別の profile の env に単独"],
      [String.raw`{"profiles":{"jai":{"env":"production","apiKey":"k"},"\uD800":{"env":"staging","apiKey":"k"}}}`, "profile 名に単独"],
      [String.raw`{"profiles":{"jai":{"env":"production","apiKey":"k","\uD800":1}}}`, "profile の中の読まれない鍵の名前に単独"],
      [String.raw`{"\uD800":1,"profiles":{"jai":{"env":"production","apiKey":"k"}}}`, "トップレベルの読まれない鍵の名前に単独"],
      [String.raw`{"profiles":{"jai":{"env":"production","apiKey":"\uD800\u0041"}}}`, "上位の後に対でない escape"],
      [String.raw`{"profiles":{"jai":{"env":"\uD800","apiKey":"k"}}}`, "jai の env に単独"],
      [String.raw`{"profiles":{"jai":{"env":"production","apiKey":"k"},"other":{"env":"staging","apiKey":"\uDC00"}}}`, "別の profile の apiKey に単独の下位"],
      [String.raw`{"profiles":{"jai":{"env":"production","apiKey":"\uDE00\uD83D"}}}`, "下位・上位の逆順"],
      [String.raw`{"profiles":{"jai":{"env":"production","apiKey":"\uD800\uD800"}}}`, "上位が 2 つ続く"],
      [String.raw`{"profiles":{"jai":{"env":"production","apiKey":"\uDC00\uDC00"}}}`, "下位が 2 つ続く"],
      [String.raw`{"profiles":{"jai":{"env":"production","apiKey":"\uD83D\uDE00\uD800"}}}`, "正しい対の直後の端に単独の上位"],
      [String.raw`{"profiles":{"jai":{"env":"production","apiKey":"A\uD800B"}}}`, "文字の間に単独の上位"],
    ];
    for (const [text, why] of loneBad) assert.equal(await raw(text), null, why);
    // 読まれない field の値の中と、正しい対は上流も通す
    const loneOk: [string, string][] = [
      [String.raw`{"profiles":{"jai":{"env":"production","apiKey":"k","url":"\uD800"}}}`, "読まれない field の値に単独"],
      [String.raw`{"activeProfile":"\uD800","profiles":{"jai":{"env":"production","apiKey":"k"}}}`, "トップレベルの読まれない field の値に単独"],
      [String.raw`{"x":{"a":["\uDC00"]},"profiles":{"jai":{"env":"production","apiKey":"k"}}}`, "読まれない field の入れ子の値に単独"],
      [String.raw`{"profiles":{"jai":{"env":"production","apiKey":"\uD83D\uDE00"}}}`, "正しい対"],
      [String.raw`{"x":{"\uD800":1},"profiles":{"jai":{"env":"production","apiKey":"k"}}}`, "読まれない field の値の object の鍵の名前に単独"],
      [String.raw`{"profiles":{"jai":{"env":"production","apiKey":"k","x":{"\uDC00":1}}}}`, "profile の中の読まれない field の値の object の鍵の名前に単独"],
      [String.raw`{"x":[{"a":{"\uD800":1}}],"profiles":{"jai":{"env":"production","apiKey":"k"}}}`, "読まれない配列の中の object の鍵の名前に単独"],
      [String.raw`{"profiles":{"jai":{"env":"production","apiKey":"k","x":["\uD800"]}}}`, "profile の中の読まれない field の値の配列に単独"],
      [String.raw`{"profiles":{"jai":{"env":"production","apiKey":"k"},"\uD800\uDC00":{"env":"staging","apiKey":"k"}}}`, "profile 名が正しい対"],
      [String.raw`{"profiles":{"jai":{"env":"production","apiKey":"\uD800\uDE00"}}}`, "範囲の端の正しい対"],
    ];
    for (const [text, why] of loneOk) assert.equal(await raw(text), "legacy_profile", why);
    // 不正な UTF-8 の file（上流は fs::read_to_string が InvalidData で断る）。host の readFile(p, "utf8") は不正な byte を U+FFFD に置き換えて返すので、同じ decode を通した text を渡す
    const bytes = (head: string, bad: number[], tail: string) => Buffer.concat([Buffer.from(head, "utf8"), Buffer.from(bad), Buffer.from(tail, "utf8")]).toString("utf8");
    const badUtf8: [number[], string][] = [[[0xff], "0xFF"], [[0xc3], "途中で切れた 2 byte"], [[0xed, 0xa0, 0x80], "UTF-8 で書いたサロゲート"], [[0xc0, 0xaf], "冗長な符号化"]];
    for (const [bad, why] of badUtf8) {
      assert.equal(await raw(bytes('{"profiles":{"jai":{"env":"production","apiKey":"k', bad, '"}}}')), null, `不正な UTF-8（apiKey の中）: ${why}`);
      assert.equal(await raw(bytes('{"profiles":{"jai":{"env":"production","apiKey":"k","url":"', bad, '"}}}')), null, `不正な UTF-8（読まれない field の中でも file 全体を断る）: ${why}`);
    }
    assert.equal(await raw(Buffer.from('{"profiles":{"jai":{"env":"production","apiKey":"鍵🔑é"}}}', "utf8").toString("utf8")), "legacy_profile", "正しい UTF-8 の多 byte の字は通す");
    assert.equal(await raw(String.raw`{"profiles":{"jai":{"env":"production","apiKey":"k\uFFFD"}}}`), "legacy_profile", "escape で書いた U+FFFD は置換ではないので通す");
    // 制約: HostFs の readFile は文字列しか返さないので、置換で出来た U+FFFD と、file に元から在る字としての U+FFFD を区別できない。後者の正しい UTF-8 の file も断る（安全側）
    assert.equal(await raw('{"profiles":{"jai":{"env":"production","apiKey":"k\uFFFD"}}}'), null, "制約: 字としての U+FFFD を含む file は断る");
    assert.equal(await jaiProjectKeyPlace(env, mkfs({ [LEGACY]: "{not json" })), null);
    assert.equal(await jaiProjectKeyPlace(env, mkfs({})), null);
    // SDK が起動で必ず断る形（上流 v0.2.0 の project_key.rs の resolve）。値を取り出さずに分かる物だけ
    assert.equal(await jaiProjectKeyState({ ...env, JAI_PROJECT_API_KEY: "" }, mkfs({ [PJ]: "x" })), "env_empty");
    assert.equal(await jaiProjectKeyState({ ...env, JAI_PROJECT_API_KEY: " \u3000\n" }, mkfs({ [PJ]: "x" })), "env_empty", "空白だけ（全角の空白を含む）");
    assert.equal(await jaiProjectKeyState({ ...env, JAI_PROJECT_API_KEY: "  k\n" }, mkfs({})), "env", "前後の空白は除く");
    assert.equal(await jaiProjectKeyState({ ...env, JAI_PROJECT_API_KEY: "\u0085" }, mkfs({})), "env_empty", "U+0085 は空白");
    for (const ok of ["\u200Ek", "k\u200F", "\uFEFFk", "k\u200B", "\u180Ek"]) {
      assert.equal(await jaiProjectKeyState({ ...env, JAI_PROJECT_API_KEY: ok }, mkfs({})), "env", "Rust の空白でも制御文字でもない字は SDK も断らない");
    }
    for (const bad of ["a b", "a\tb", "a\u0000b", "a\u007fb", "a\u3000b", "a\u0085b", "a\u000bb", "a\u009fb"]) {
      assert.equal(await jaiProjectKeyState({ ...env, JAI_PROJECT_API_KEY: bad }, mkfs({ [PJ]: "x" })), "env_chars");
      assert.equal(await jaiProjectKeyPlace({ ...env, JAI_PROJECT_API_KEY: bad }, mkfs({ [PJ]: "x" })), null, "使えない env から下位へ落ちない");
    }
    if (process.platform !== "win32") {
      const withMode = (mode: number | null) => ({ ...mkfs({ [PJ]: "x", ...legacy({ jai: { env: "production", apiKey: "k" } }) }), mode: async () => mode });
      for (const open of [0o644, 0o640, 0o604, 0o660, 0o601]) {
        assert.equal(await jaiProjectKeyState(env, withMode(open)), "file_perm");
        assert.equal(await jaiProjectKeyPlace(env, withMode(open)), null, "開いた project.json から旧設定へ落ちない");
      }
      for (const closed of [0o600, 0o400, 0o700]) assert.equal(await jaiProjectKeyState(env, withMode(closed)), "project_file");
      assert.equal(await jaiProjectKeyState(env, withMode(null)), "project_file", "権限を見られない時は決めつけない");
    }
  });
  test("catalog: 置き場の models.json を呼ぶ度に読む（SDK を後から置いても次の plugin で一覧が出る）・無い／壊れていれば null", () => {
    let text: string | null = null;
    const sdk = { env: {}, execPath: "/x", dataRoot: () => "/d", exists: () => true, readText: (p: string) => (p.endsWith("models.json") ? text : p.endsWith(JAI_SDK_STAMP) ? "a".repeat(64) : p.endsWith("package.json") ? JSON.stringify({ version: JAI_SDK_PINNED_VERSION }) : null), listDir: () => [], packageDir: () => null };
    assert.equal(jaiCatalogNow(sdk), null);
    text = "{bad"; assert.equal(jaiCatalogNow(sdk), null);
    text = JSON.stringify({ ...catalog, recommendedModelId: "nope" }); assert.equal(jaiCatalogNow(sdk), null);
    text = JSON.stringify(catalog); assert.equal(jaiCatalogNow(sdk)?.models[0].id, "m");
    const p = createJaiPlugin({ sdk, launch: { command: "x", args: [], env: {} }, catalog: () => jaiCatalogNow(sdk) });
    assert.equal(p.manifest.catalog?.recommendedModelId, "m");
    text = null;
    assert.equal(createJaiPlugin({ sdk, launch: { command: "x", args: [], env: {} }, catalog: () => jaiCatalogNow(sdk) }).manifest.catalog, null);
  });
  test("probe: catalog は置いた直後の probe で出る・壊れた時は無し。Project の鍵の在りかが無ければ使えると答えない", async () => {
    let models: string | null = null;
    const sdkFiles = new Map<string, string>([
      [`/d/${JAI_SDK_PINNED_VERSION}/${JAI_SDK_STAMP}`, "a".repeat(64)], [`/d/${JAI_SDK_PINNED_VERSION}/package.json`, JSON.stringify({ version: JAI_SDK_PINNED_VERSION })],
      [`/d/${JAI_SDK_PINNED_VERSION}/dist/index.js`, ""], [`/d/${JAI_SDK_PINNED_VERSION}/native/${jaiAddonName()}`, ""],
    ]);
    const sdk = { env: {}, execPath: "/x", dataRoot: () => "/d", exists: (p: string) => p.endsWith("models.json") ? models !== null : [...sdkFiles.keys()].some((k) => k === p || k.startsWith(p + "/")), readText: (p: string) => (p.endsWith("models.json") ? models : sdkFiles.get(p) ?? null), listDir: () => [JAI_SDK_PINNED_VERSION], packageDir: () => null };
    // 組込みの鍵を持たない SDK（builtinKey: false）での答え。既定（固定の版 0.10.1 は true）は下で別に見る
    const probe = async (home: Record<string, string>) => {
      const plugin = createJaiPlugin({ sdk, launch: { command: "x", args: [], env: {} }, catalog: () => jaiCatalogNow(sdk), builtinKey: false });
      const fs = { readFile: async (p: string) => home[p] ?? "", writeFile: async () => undefined, exists: async (p: string) => p in home };
      return createRegistry([plugin]).create("jai", { ...testDeps(), fs }).probe({ platform: process.platform, env: { HOME: "/h" } });
    };
    const tui = (project: string) => ({ "/h/.config/jai-tui/config.json": JSON.stringify({ project }) });
    const studio = (profiles: unknown) => ({ "/h/.config/jai-studio/config.json": JSON.stringify({ profiles }) });
    const withAuth = { "/h/.config/jai-tui/project.json": "x" };
    // catalog
    const r0 = await probe(withAuth);
    assert.equal(r0.available, true);
    assert.equal(r0.available && r0.catalog, undefined, "models.json が無い間は一覧が出ない");
    models = JSON.stringify(catalog);
    const r1 = await probe(withAuth);
    assert.equal(r1.available && r1.catalog?.models[0].id, "m", "置いた直後の probe で一覧が出る");
    models = "{bad";
    const r2 = await probe(withAuth);
    assert.equal(r2.available && r2.catalog, undefined, "壊れた時は一覧が無い（probe は使える）");
    // Project の鍵の在りかが無い host は使えない。個人の認証・jai-tui の config.json の project・別の profile は鍵の代わりにならない
    const personal = await probe({ "/h/.config/jai-tui/credentials.enc": "x", "/h/.local/share/jai-tui/secret.key": "x", ...tui("proj"), ...studio({ proj: { env: "production", apiKey: "secret-k" } }) });
    assert.equal(personal.available === false && personal.code, "auth_missing", "個人の認証と別の profile だけでは足りない");
    assert.match(personal.available === false ? personal.reason : "", /Project の鍵が無い/);
    assert.doesNotMatch(personal.available === false ? personal.reason : "secret-k", /secret-k|\bproj\b/);
    assert.equal((await probe(studio({ jai: { env: "production", apiKey: "k" } }))).available, true, "旧設定の profile jai（production）");
    const staging = await probe(studio({ jai: { env: "staging", apiKey: "k" } }));
    assert.equal(staging.available === false && staging.code, "auth_missing", "production でない旧設定は使わない");
    const bad = await probe({ ...withAuth, "/h/.config/jai-studio/config.json": "{not json" });
    assert.equal(bad.available, true, "project.json が在れば、旧設定の崩れは関係しない");
    // 組込みの鍵（上流 docs/builtin-project-key.md 2 節）。固定の版 0.10.1 は組込みの鍵を持ち得るので、既定では外部の鍵が無くても決めつけない
    assert.equal(JAI_SDK_BUILTIN_KEY, true, "固定の版 0.10.1 は組込みの鍵を持ち得る（版の固定を替える時に一緒に替える）");
    const dflt = await createRegistry([createJaiPlugin({ sdk, launch: { command: "x", args: [], env: {} }, catalog: () => jaiCatalogNow(sdk) })])
      .create("jai", { ...testDeps(), fs: { readFile: async () => "", writeFile: async () => undefined, exists: async () => false } })
      .probe({ platform: process.platform, env: { HOME: "/h" } });
    assert.equal(dflt.available, true, "既定: 外部の鍵がどこにも無い時は決めつけない");
    const none = await probe({});
    assert.equal(none.available === false && none.code, "auth_missing", "組込みの鍵を持たない SDK では、外部の鍵がどこにも無ければ使えない");
    // 組込みの鍵を持ち得る SDK（builtinKey: true）: 外部の鍵がどこにも無い時だけ決めつけない。SDK が組込みの鍵へ進まずに止まる形は、今のまま使えない
    const probeB = async (home: Record<string, string>, env: Record<string, string> = {}) => {
      const plugin = createJaiPlugin({ sdk, launch: { command: "x", args: [], env: {} }, catalog: () => jaiCatalogNow(sdk), builtinKey: true });
      const fs = { readFile: async (p: string) => home[p] ?? "", writeFile: async () => undefined, exists: async (p: string) => p in home };
      return createRegistry([plugin]).create("jai", { ...testDeps(), fs }).probe({ platform: process.platform, env: { HOME: "/h", ...env } });
    };
    assert.equal((await probeB({})).available, true, "組込み: 外部の鍵がどこにも無い時は決めつけない");
    assert.equal((await probeB(studio({ other: { env: "production", apiKey: "k" } }))).available, true, "組込み: 旧設定に profile jai が無い");
    assert.equal((await probeB(studio({ jai: { env: "production", apiKey: " " } }))).available, true, "組込み: production で apiKey が空");
    assert.equal((await probeB(withAuth)).available, true, "組込み: 外部の鍵が在れば今までどおり");
    const stagingB = await probeB(studio({ jai: { env: "staging", apiKey: "k" } }));
    assert.equal(stagingB.available === false && stagingB.code, "auth_missing", "組込み: production でない旧 profile は組込みへ進まない");
    const brokenB = await probeB({ "/h/.config/jai-studio/config.json": "{not json" });
    assert.equal(brokenB.available === false && brokenB.code, "auth_missing", "組込み: 旧設定が JSON として読めない時は組込みへ進まない");
    const shapeB = await probeB(studio({ jai: { apiKey: "k" } }));
    assert.equal(shapeB.available === false && shapeB.code, "auth_missing", "組込み: 旧設定の形が崩れている時は組込みへ進まない");
    const emptyEnvB = await probeB({}, { JAI_PROJECT_API_KEY: " " });
    assert.equal(emptyEnvB.available === false && emptyEnvB.code, "auth_missing", "組込み: 空の env の明示値から組込みへ落ちない");
    // 鍵が無い時の 2 つの見分け（absent = 組込みへ進む形、null = SDK が止まる形）。jaiProjectKeyState の答えは変わらない
    const dfs = (files: Record<string, string>) => ({ exists: async (p: string) => p in files, readFile: async (p: string) => files[p] ?? "" });
    const h = { HOME: "/h" };
    assert.equal(await jaiProjectKeyDetail(h, dfs({})), "absent");
    assert.equal(await jaiProjectKeyState(h, dfs({})), null);
    assert.equal(await jaiProjectKeyDetail(h, dfs(studio({ other: { env: "production", apiKey: "k" } }))), "absent");
    assert.equal(await jaiProjectKeyDetail(h, dfs(studio({ jai: { env: "production", apiKey: "\u0085" } }))), "absent", "Rust の trim で空");
    assert.equal(await jaiProjectKeyDetail(h, dfs(studio({ jai: { env: "staging", apiKey: "k" } }))), null);
    assert.equal(await jaiProjectKeyDetail(h, dfs(studio({ jai: "x" }))), null);
    assert.equal(await jaiProjectKeyDetail(h, dfs({ "/h/.config/jai-studio/config.json": "{not json" })), null);
    assert.equal(await jaiProjectKeyDetail(h, dfs(studio({ jai: { env: "production", apiKey: "k" } }))), "legacy_profile");
    assert.equal(await jaiProjectKeyDetail({ ...h, JAI_PROJECT_API_KEY: "" }, dfs({})), "env_empty");
  });
  test("probe: 一覧は addon の解決と同じ env（host.env を重ねた物）の置き場から読む（plugin を作った時の env の置き場からは読まない）", async () => {
    const root = "/e";
    const m = new Map<string, string>([
      [`${root}/${JAI_SDK_PINNED_VERSION}/${JAI_SDK_STAMP}`, "a".repeat(64)], [`${root}/${JAI_SDK_PINNED_VERSION}/package.json`, JSON.stringify({ version: JAI_SDK_PINNED_VERSION })],
      [`${root}/${JAI_SDK_PINNED_VERSION}/dist/index.js`, ""], [`${root}/${JAI_SDK_PINNED_VERSION}/native/${jaiAddonName()}`, ""],
      [`${root}/${JAI_SDK_PINNED_VERSION}/models.json`, JSON.stringify(catalog)],
    ]);
    // dataRoot を渡さない = 置き場は env（JAI_SDK_HOME）から決まる。plugin を作った時の env には無く、probe の host.env にだけ在る
    const sdk = { env: {}, execPath: "/x", exists: (p: string) => [...m.keys()].some((k) => k === p || k.startsWith(p + "/")), readText: (p: string) => m.get(p) ?? null, listDir: (p: string) => [...new Set([...m.keys()].filter((k) => k.startsWith(p + "/")).map((k) => k.slice(p.length + 1).split("/")[0]))], packageDir: () => null };
    const plugin = createJaiPlugin({ sdk, launch: { command: "x", args: [], env: {} }, catalog: null });
    const inst = createRegistry([plugin]).create("jai", { ...testDeps(), fs: { readFile: async () => "", writeFile: async () => undefined, exists: async () => false } });
    const r = await inst.probe({ platform: process.platform, env: { JAI_PROJECT_API_KEY: "k", JAI_SDK_HOME: root } });
    assert.equal(r.available, true, "addon は host.env の置き場で見つかる");
    assert.equal(r.available && r.catalog?.models[0].id, "m", "一覧も同じ置き場から出る");
    const other = await inst.probe({ platform: process.platform, env: { JAI_PROJECT_API_KEY: "k", JAI_SDK_HOME: "/none" } });
    assert.equal(other.available, false, "別の置き場を指した host.env では addon が見つからず、利用不可（前の probe の成功を使い回さない）");
  });
  test("probe: 有効な置き場が 2 つ在る時、addon も一覧も host.env の置き場から出る（plugin を作った時の env の置き場は読まない）", async () => {
    const V = JAI_SDK_PINNED_VERSION;
    const place = (root: string, id: string): [string, string][] => [
      [`${root}/${V}/${JAI_SDK_STAMP}`, "a".repeat(64)], [`${root}/${V}/package.json`, JSON.stringify({ version: V })],
      [`${root}/${V}/dist/index.js`, ""], [`${root}/${V}/native/${jaiAddonName()}`, ""],
      [`${root}/${V}/models.json`, JSON.stringify({ schemaVersion: 1, recommendedModelId: id, models: [{ id, label: id, value: id }] })],
    ];
    // 置き場 /a（一覧の model は "a"）と /b（"b"）はどちらも有効。plugin を作った時の env は /a、probe の host.env は /b を指す
    const m = new Map<string, string>([...place("/a", "a"), ...place("/b", "b")]);
    // 一覧の file（models.json）の readText だけを記録する（exists・listDir の探索は判定に使わない）
    const modelsRead: string[] = [];
    const sdk = {
      env: { JAI_SDK_HOME: "/a" }, execPath: "/x", packageDir: () => null,
      exists: (p: string) => [...m.keys()].some((k) => k === p || k.startsWith(p + "/")),
      readText: (p: string) => { if (p.endsWith("/models.json")) modelsRead.push(p); return m.get(p) ?? null; },
      listDir: (p: string) => [...new Set([...m.keys()].filter((k) => k.startsWith(p + "/")).map((k) => k.slice(p.length + 1).split("/")[0]))],
    };
    const plugin = createJaiPlugin({ sdk, launch: { command: "x", args: [], env: {} }, catalog: null });
    const inst = createRegistry([plugin]).create("jai", { ...testDeps(), fs: { readFile: async () => "", writeFile: async () => undefined, exists: async () => false } });
    modelsRead.length = 0;
    const r = await inst.probe({ platform: process.platform, env: { JAI_PROJECT_API_KEY: "k", JAI_SDK_HOME: "/b" } });
    assert.equal(r.available, true, "addon は host.env の置き場（/b）で見つかる");
    assert.equal(r.available && r.catalog?.models[0].id, "b", "一覧は host.env の置き場（/b）の物");
    assert.deepEqual([...new Set(modelsRead)], [`/b/${V}/models.json`], "一覧の file は /b の物だけを読んだ（/a の models.json は読まない）");
    // host.env が置き場を指さない時は、plugin を作った時の env の置き場（/a）で揃う
    modelsRead.length = 0;
    const r2 = await inst.probe({ platform: process.platform, env: { JAI_PROJECT_API_KEY: "k" } });
    assert.equal(r2.available && r2.catalog?.models[0].id, "a", "host.env に指定が無ければ /a の一覧");
    assert.deepEqual([...new Set(modelsRead)], [`/a/${V}/models.json`], "この時、一覧の file は /a の物だけを読む");
  });
});
