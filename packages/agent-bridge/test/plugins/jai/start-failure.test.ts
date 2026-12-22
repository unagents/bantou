/** 起動の失敗の code: 本物の実行子（entry.ts）と、決まった error を投げる合成の SDK で、契約の入口から見る。文の中の path や名前で code が化けない事。 */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRegistry, type RunRequest } from "@agent-hand/bantou-agent-bridge/runtime";
import type { RunEnd, RuntimeEvent } from "@agent-hand/bantou-agent-bridge/runtime/events";
import { testDeps } from "@agent-hand/bantou-agent-bridge/runtime/testing";
import { createJaiPlugin } from "../../../src/plugins/jai/plugin.ts";
import type { JaiSessionLaunch } from "../../../src/plugins/jai/session-launch.ts";

const PKG = join(import.meta.dirname, "..", "..", "..");
const root = mkdtempSync(join(tmpdir(), "jai-start-"));
after(() => rmSync(root, { recursive: true, force: true }));
let n = 0;

/** 投げる error を env（THROW）で指す合成の SDK。 */
const sdkDir = join(root, "sdk");
mkdirSync(join(sdkDir, "dist"), { recursive: true });
writeFileSync(join(sdkDir, "package.json"), JSON.stringify({ name: "@jai-tools/agent-sdk", version: "9.9.9", type: "module" }));
writeFileSync(join(sdkDir, "dist", "index.js"), `export function query({ options }) {
  const e = Object.assign(new Error("x"), JSON.parse(process.env.THROW));
  return { close() {}, async interrupt() {}, async setModel() {}, async *[Symbol.asyncIterator]() { throw e; } };
}
`);
const brokenSdk = join(root, "broken");
mkdirSync(join(brokenSdk, "dist"), { recursive: true });
writeFileSync(join(brokenSdk, "package.json"), JSON.stringify({ type: "module" }));
writeFileSync(join(brokenSdk, "dist", "index.js"), 'import "./gone.js";\n');

type Opt = { throws?: object; sdk?: string | null; config?: string; request?: Partial<RunRequest>; launch?: Partial<JaiSessionLaunch>; env?: Record<string, string> };
async function failure(o: Opt): Promise<{ code: string | undefined; message: string; kinds: string[] }> {
  const home = join(root, `h${++n}`);
  mkdirSync(join(home, ".config", "jai-tui"), { recursive: true });
  if (o.config !== undefined) writeFileSync(join(home, ".config", "jai-tui", "config.json"), o.config);
  const env = { PATH: process.env.PATH ?? "", HOME: home, XDG_CONFIG_HOME: join(home, ".config"), XDG_DATA_HOME: join(home, "data"), THROW: JSON.stringify(o.throws ?? {}), ...(o.sdk === null ? {} : { JAI_SDK_DIR: o.sdk ?? sdkDir }), ...o.env };
  const launch = { command: process.execPath, args: ["--import", "tsx", join(PKG, "src", "plugins", "jai", "entry.ts")], env, ...o.launch };
  const plugin = createJaiPlugin({ sdk: { env: {}, execPath: "/x", exists: () => false, readText: () => null, packageDir: () => null }, launch, catalog: null });
  const h = createRegistry([plugin]).create("jai", testDeps()).start({ mode: "interactive", cwd: PKG, profileRef: "p", modelValue: null, env: {}, permissionPolicy: { mode: "default" }, input: { text: "" }, closeGraceMs: 500, ...o.request }, new AbortController().signal);
  const evs: RuntimeEvent[] = [];
  for await (const e of h.events) evs.push(e);
  const r = (evs.at(-1) as RunEnd).result;
  assert.equal(r.outcome, "error");
  return { code: r.error?.code, message: r.error?.message ?? "", kinds: evs.map((e) => e.kind) };
}

test("SDK が無い host（probe を通さない起動）は executable_missing。置き方の文が出る", async () => {
  const r = await failure({ sdk: null });
  assert.equal(r.code, "executable_missing", r.message);
  assert.match(r.message, /置かれていません/);
  assert.ok(r.message.includes("手順は docs/ops/jai-setup.md の 3 節"), r.message);
});
test("置いてある SDK を import できない時は executable_missing（path を出さない）", async () => {
  const r = await failure({ sdk: brokenSdk });
  assert.equal(r.code, "executable_missing", r.message);
  assert.equal(r.message.includes(root), false);
  assert.ok(r.message.includes("手順は docs/ops/jai-setup.md の 3 節"), r.message);
});
test("実行子の実行 file が無い時は executable_missing で、文が空でない", async () => {
  const r = await failure({ launch: { command: "/nonexistent/jai-session", args: [] } });
  assert.equal(r.code, "executable_missing", r.message);
  assert.match(r.message, /実行 file を起こせません/);
});
test("addon を読めない時は executable_missing。path に auth などの語が在っても認証の欠落に化けない", async () => {
  const r = await failure({ throws: { kind: "spawn", message: "cannot load (/home/auth-user/credential/api key/x.node): dlopen" } });
  assert.equal(r.code, "executable_missing", r.message);
});
test("別の CPU 用の addon は unsupported_platform（macOS・Linux の loader の文）", async () => {
  for (const m of ["dlopen(/auth/x.node): (mach-o file, but is an incompatible architecture (have 'x86_64', need 'arm64'))", "/x.node: wrong ELF class: ELFCLASS32"]) assert.equal((await failure({ throws: { kind: "spawn", message: m } })).code, "unsupported_platform", m);
});
test("SDK の版・対象外の OS は unsupported_platform、続けられない会話は session_missing、個人の認証の欠落は auth_missing", async () => {
  assert.equal((await failure({ throws: { kind: "version", message: "x" } })).code, "unsupported_platform");
  assert.equal((await failure({ throws: { kind: "unsupported", message: "x" } })).code, "unsupported_platform");
  assert.equal((await failure({ throws: { kind: "protocol", code: "resumeFailed", message: "auth/sessions/1: no such file" }, request: { resumeRef: "gone" } })).code, "session_missing");
  assert.equal((await failure({ throws: { kind: "protocol", code: "internal", message: "資格情報がない" } })).code, "auth_missing");
});
test("Project の鍵の error（SDK 0.2.0 の文・code internal）は auth_missing。権限の時は chmod 600、旧 profile の時は production を示し、path は出さない", async () => {
  // 上流 v0.2.0 の project_key.rs の HOW_TO_SET の全文。SDK（query.ts の toError）は文の頭に「code: 」を付ける
  const HOW = 'Project API key（project jai）は JAI_PROJECT_API_KEY に設定するか、$XDG_CONFIG_HOME/jai-tui/project.json（既定 ~/.config/jai-tui/project.json）に {"apiKey": "..."} を所有者だけ読める権限で書いてください。Personal API key（JAI_API_KEY）は使いません。';
  const P = "/home/secret-user/.config/jai-tui/project.json";
  const of = (m: string) => failure({ throws: { kind: "protocol", code: "internal", message: "internal: " + m + "。" + HOW } });
  const perm = await of(P + " の権限（0644）が group/other に読み書きを許しているため、鍵を使いません。`chmod 600 " + P + "` で所有者だけが読み書きできる権限にしてください（file は変更していません）");
  assert.equal(perm.code, "auth_missing", perm.message);
  assert.match(perm.message, /chmod 600/);
  assert.equal(perm.message.includes("secret-user"), false, perm.message);
  const legacy = await of("旧設定の profile「jai」は production ではないため、鍵は使いません（旧設定の環境・URL・activeProfile は接続先に採用しません）");
  assert.equal(legacy.code, "auth_missing", legacy.message);
  assert.match(legacy.message, /production ではない/);
  for (const m of ["JAI_PROJECT_API_KEY が空または空白だけです", "JAI_PROJECT_API_KEY に空白または制御文字が含まれています", P + " の apiKey が空", P + " が JSON として読めません（expected value at line 1 column 1）", P + " を読めません（Permission denied (os error 13)）", P + " が JSON のオブジェクトではない", P + " に文字列の apiKey が無い", "JAI_PROJECT_API_KEY が UTF-8 として読めません", "Project API key（project jai）が未設定です"]) {
    const r = await of(m);
    assert.equal(r.code, "auth_missing", m);
    assert.match(r.message, /空白や制御文字/, m);
    assert.match(r.message, /所有者だけが読める権限/, m);
    assert.equal(r.message.includes("secret-user") || r.message.includes("chmod"), false, r.message);
  }
});
test("project の指定を SDK が断った時は auth_missing と直し方の文。設定の値（project の名前・SDK の文）は出さない", async () => {
  const throws = { code: "invalidConfig", message: "no key: secret-proj" };
  const r = await failure({ throws, request: { providerOptions: { jai: { project: "secret-proj" } } } });
  assert.equal(r.code, "auth_missing", r.message);
  assert.match(r.message, /JAI の project の指定を使えません/);
  assert.equal(r.message.includes("secret-proj"), false);
  // jai-tui の config.json の project は SDK へ渡さないので、原因にしない
  const c = await failure({ throws, config: JSON.stringify({ project: "secret-proj" }) });
  assert.equal(c.code, "provider_error", c.message);
  assert.equal(c.message.includes("secret-proj"), false);
});
test("project を渡していない・作業 dir が無い時の invalidConfig は、認証のせいにしない", async () => {
  const throws = { code: "invalidConfig", message: "bad: secret-value" };
  const a = await failure({ throws });
  assert.equal(a.code, "provider_error");
  assert.equal(a.message.includes("secret-value"), false);
});
test("jai-tui の config.json が壊れていても、起動の失敗の原因にしない（読まない。値・path を出さない）", async () => {
  const r = await failure({ throws: { code: "invalidConfig", message: "bad" }, config: "secret-invalid-json" });
  assert.equal(r.code, "provider_error", r.message);
  assert.equal(r.message.includes("secret") || r.message.includes(root), false);
});
