// 起動の明示選択（agent 名・model の key）を、実 SDK（@kuroco/runtime の試験用の隔離 instance）の登録と照合する独立 fixture（Issue #85）。
// 取得は手元の自己署名 HTTPS だけ。実 API・credential は使わない。設定の台帳・flag は作らない（選択は起動の引数だけ）。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { startKurocoAgent, type KurocoAgentStart, type KurocoSdkPort } from "../../src/runtime/kuroco-agent.ts";
import type { RunResult, RuntimeEvent, ToolApproval } from "../../src/runtime/index.ts";

const AGENT = "agent-sel";
const ROOT = mkdtempSync(join(process.cwd(), ".tmp-kuroco-selection-"));

// 配布物の入口。どの key の model が動いたかを finalText に残す。
const ENTRY = `import { defineModel } from './vendor/contract/dist/src/index.js';
const mk = (name) => defineModel(() => ({
  async query(input, ctx) { await ctx.messages('s-' + name).result({ type: 'success', finalText: name + ':' + input.prompt }); },
  async abort() {},
}));
export const ok = mk('ok');
export const alt = mk('alt');
`;
const KEYS = ["ok", "alt"];

let server: Server;
let sdk: KurocoSdkPort;
let base = "";
let ca = "";
/** createAgent を呼んだ回数（断った起動が SDK の生成へ進んでいないことを見る）。 */
let created = 0;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let sdkModule: any;

const counted = (inner: KurocoSdkPort): KurocoSdkPort => ({
  get agents() { return inner.agents; },
  createAgent: ((...a: Parameters<KurocoSdkPort["createAgent"]>) => { created++; return inner.createAgent(...a); }) as KurocoSdkPort["createAgent"],
});

before(async () => {
  const pack = join(ROOT, "pack");
  mkdirSync(pack);
  const contract = dirname(dirname(dirname(fileURLToPath(import.meta.resolve("@kuroco/contract")))));
  mkdirSync(join(pack, "vendor", "contract", "dist"), { recursive: true });
  cpSync(join(contract, "dist", "src"), join(pack, "vendor", "contract", "dist", "src"), { recursive: true, dereference: true });
  cpSync(join(contract, "package.json"), join(pack, "vendor", "contract", "package.json"), { dereference: true });
  writeFileSync(join(pack, "agent.mjs"), ENTRY);
  writeFileSync(join(pack, "manifest.json"), JSON.stringify({ version: "1.0.0", agents: { [AGENT]: { entry: "./agent.mjs", models: KEYS.map((key) => ({ key, value: `v_${key}` })), defaultModel: "ok" } } }));
  const archive = join(ROOT, "agent-sel.tar.gz");
  execFileSync("tar", ["-czf", archive, "-C", pack, "manifest.json", "agent.mjs", "vendor"], { env: { ...process.env, COPYFILE_DISABLE: "1" }, stdio: "ignore" });
  const bytes = readFileSync(archive);
  const sha256 = createHash("sha256").update(bytes).digest("hex");

  const key = join(ROOT, "key.pem"), crt = join(ROOT, "cert.pem");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", crt, "-days", "2", "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1,DNS:localhost"], { stdio: "ignore" });
  ca = readFileSync(crt, "utf8");
  server = createServer({ key: readFileSync(key), cert: ca }, (req, res) => {
    if (req.url === "/agent-sel.tar.gz") { res.writeHead(200); res.end(bytes); } else { res.writeHead(404); res.end(); }
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", () => ok()));
  const url = `https://127.0.0.1:${(server.address() as AddressInfo).port}/agent-sel.tar.gz`;

  // 試験用の隔離 instance は公開入口（index）に無いので、同じ package の sdk.js を path で読む
  sdkModule = await import("../../node_modules/@kuroco/runtime/dist/src/sdk.js");
  const iso = sdkModule.createIsolatedSdkForTest();
  iso.setTestOverrides({ resolveSourceAccess: () => ({ allowed: true, ca }) });
  base = join(ROOT, "base");
  mkdirSync(base);
  iso.sdk.configure(base);
  await iso.sdk.loadAgent(url, { sha256 });
  sdk = counted(iso.sdk as KurocoSdkPort);
});
after(async () => {
  await new Promise<void>((ok) => { server.closeAllConnections?.(); server.close(() => ok()); });
  rmSync(ROOT, { recursive: true, force: true });
});

const approval = (async () => ({ decision: "allow" })) as unknown as ToolApproval;
/** 起動の明示選択（Issue #85 の型案と同じ形）。 */
type Selection = { agent: string; modelKey?: string };
async function run(sel: Selection, extra: Partial<KurocoAgentStart> = {}, use: KurocoSdkPort = sdk): Promise<RunResult> {
  const h = startKurocoAgent({ ...sel, sdk: use, options: { cwd: ROOT }, approval, mode: "worker", prompt: "hi", ...extra }, new AbortController().signal);
  const evs: RuntimeEvent[] = [];
  for await (const e of h.events) evs.push(e);
  assert.equal(evs.filter((e) => e.kind === "run_end").length, 1);
  assert.equal(evs.at(-1)?.kind, "run_end");
  return (evs.at(-1) as { result: RunResult }).result;
}
/** 起動を断り、SDK の生成（createAgent）へ進まない。 */
async function refused(sel: Selection, pattern: RegExp, extra: Partial<KurocoAgentStart> = {}): Promise<void> {
  const n = created;
  const r = await run(sel, extra);
  assert.equal(r.outcome, "error");
  assert.match(r.error?.message ?? "", pattern);
  assert.equal(created, n, "断った起動が createAgent を呼んだ");
}

describe("起動の明示選択と実 SDK の登録の照合（Issue #85）", () => {
  it("登録の実体: agent 名は SDK の実名、model の key と value は別物", () => {
    assert.deepEqual(Object.keys(sdk.agents), [AGENT]);
    assert.deepEqual(sdk.agents[AGENT]?.models.map((m) => [m.key, m.value]), [["ok", "v_ok"], ["alt", "v_alt"]]);
    assert.equal(sdk.agents[AGENT]?.defaultModel, "ok");
  });
  it("明示（登録済みの agent と key）: 指定した key の model が動く", async () => {
    const r = await run({ agent: AGENT, modelKey: "alt" });
    assert.equal(r.outcome, "ok");
    assert.equal(r.finalText, "alt:hi");
  });
  it("default: modelKey 無しは、SDK の登録の defaultModel が動く", async () => {
    const r = await run({ agent: AGENT });
    assert.equal(r.outcome, "ok");
    assert.equal(r.finalText, "ok:hi");
  });
  it("明示 unknown（agent）: 未登録の agent 名は断る", async () => {
    await refused({ agent: "agent-nope" }, /配置されていない agent: agent-nope/);
    await refused({ agent: "agent-nope", modelKey: "ok" }, /配置されていない agent: agent-nope/);
  });
  it("明示 unknown（agent）: Object の既定の名前（constructor・__proto__・toString）も登録として扱わない", async () => {
    for (const agent of ["constructor", "__proto__", "toString"]) await refused({ agent }, /配置されていない agent/);
  });
  it("明示 unknown（modelKey）: 未登録の key は断り、default へ黙って替えない", async () => {
    await refused({ agent: AGENT, modelKey: "nope" }, /に無い model の key: nope/);
    await refused({ agent: AGENT, modelKey: "" }, /に無い model の key/);
  });
  it("alias: model の value（v_alt）や大文字違いは key として通さない", async () => {
    await refused({ agent: AGENT, modelKey: "v_alt" }, /に無い model の key: v_alt/);
    await refused({ agent: AGENT, modelKey: "ALT" }, /に無い model の key: ALT/);
    await refused({ agent: AGENT.toUpperCase(), modelKey: "alt" }, /配置されていない agent/);
  });
  it("alias: RunRequest の model の指定が、選んだ key の value と食い違う時は断る（一致なら動く）", async () => {
    await refused({ agent: AGENT, modelKey: "alt" }, /食い違う/, { modelValue: "v_ok" });
    await refused({ agent: AGENT }, /食い違う/, { modelValue: "v_alt" });
    const r = await run({ agent: AGENT, modelKey: "alt" }, { modelValue: "v_alt" });
    assert.equal(r.finalText, "alt:hi");
  });
  it("再起動保持: 同じ配置先を読む別の SDK instance（loadAgent し直さない）でも、同じ選択が同じ model を動かし、unknown は断る", async () => {
    const iso2 = sdkModule.createIsolatedSdkForTest();
    iso2.setTestOverrides({ resolveSourceAccess: () => ({ allowed: true, ca }) });
    iso2.sdk.configure(base);
    const sdk2 = iso2.sdk as KurocoSdkPort;
    assert.deepEqual(sdk2.agents[AGENT]?.models.map((m) => m.key), KEYS);
    assert.equal(sdk2.agents[AGENT]?.defaultModel, "ok");
    const r = await run({ agent: AGENT, modelKey: "alt" }, {}, sdk2);
    assert.equal(r.finalText, "alt:hi");
    const u = await run({ agent: "agent-nope" }, {}, sdk2);
    assert.equal(u.outcome, "error");
  });
});
