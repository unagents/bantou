/**
 * JAI の橋の実行 file の確かめ（src/agents/jai/path.ts）の test。実物の jai-host は起こさない。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { defaultJaiResolveDeps, jaiHelloFrame, jaiHostVersion, parseJaiHello, resolveJai, type JaiResolveDeps } from "../src/agents/jai/path.js";

const deps = (over: Partial<JaiResolveDeps>): JaiResolveDeps => ({ ...defaultJaiResolveDeps(), isExecutable: async () => true, env: { PATH: "" }, ...over });
const host = (out: string): JaiResolveDeps["host"] => async () => out;
const logs: string[] = [];
const log = (m: string) => void logs.push(m);

const HELLO_OK = '{"id":"s-probe","kind":"response","payload":{"ok":true,"result":{"capabilities":[],"hostVersion":"0.1.3","protocolVersion":1}},"protocolVersion":1}\n{"id":"h-1","kind":"event","payload":{"reason":"closed","type":"query.closed"},"protocolVersion":1}\n';
const HELLO_NO_VERSION = '{"id":"s-probe","kind":"response","payload":{"ok":true,"result":{"capabilities":[],"protocolVersion":1}},"protocolVersion":1}\n';

test("hello の frame は 1 行で、版 1 を申し出る", () => {
  const f = jaiHelloFrame();
  assert.ok(f.endsWith("\n"));
  assert.equal(f.trimEnd().includes("\n"), false);
  const v = JSON.parse(f) as { kind: string; payload: { method: string; params: { protocolVersions: number[] } } };
  assert.equal(v.kind, "request");
  assert.equal(v.payload.method, "hello");
  assert.deepEqual(v.payload.params.protocolVersions, [1]);
});

test("hello の返事: 版 1 の ok だけを橋と見る", () => {
  assert.deepEqual(parseJaiHello(HELLO_OK), { hostVersion: "0.1.3" });
  assert.deepEqual(parseJaiHello(HELLO_NO_VERSION), { hostVersion: "" });
  assert.equal(parseJaiHello("unknown argument: --host\n"), null);
  assert.equal(parseJaiHello(""), null);
  assert.equal(parseJaiHello('{"id":"s-probe","kind":"response","payload":{"ok":false,"error":{"code":"version","message":"x"}},"protocolVersion":1}\n'), null);
  assert.equal(parseJaiHello('{"id":"s-probe","kind":"response","payload":{"ok":true,"result":{"hostVersion":"9","protocolVersion":2}},"protocolVersion":2}\n'), null);
  assert.equal(parseJaiHello('{"id":"other","kind":"response","payload":{"ok":true,"result":{"hostVersion":"9","protocolVersion":1}},"protocolVersion":1}\n'), null);
});

test("jaiHostVersion: 版は hello の hostVersion。話せない・起こせない・版が無い時は理由", async () => {
  assert.deepEqual(await jaiHostVersion("/x/jai-host", { host: host(HELLO_OK) }), { ok: true, version: "0.1.3" });
  const silent = await jaiHostVersion("/x/secret-dir/jai-host", { host: host("") });
  assert.equal(silent.ok, false);
  if (!silent.ok) {
    assert.match(silent.reason, /jai-host/);
    assert.match(silent.reason, /protocolVersion 1/);
    assert.ok(!silent.reason.includes("secret-dir"));
  }
  const fails = await jaiHostVersion("/x/secret-dir/jai-host", { host: async () => Promise.reject(new Error("boom /x/secret-dir")) });
  assert.equal(fails.ok, false);
  if (!fails.ok) {
    assert.match(fails.reason, /時間切れ/);
    assert.ok(!fails.reason.includes("secret-dir"));
  }
  assert.deepEqual(await jaiHostVersion("/x/jai-host", { host: host(HELLO_NO_VERSION) }), { ok: false, reason: "jai-host の版を読めない（hello の hostVersion が無い）" });
});

test("resolveJai: 設定の path。橋を話せる物は ok、話せない物・実行できない物は理由を返す（path は理由に入れない）", async () => {
  const ok = await resolveJai("/x/secret-dir/jai-host", log, deps({ host: host(HELLO_OK) }));
  assert.deepEqual(ok, { ok: true, path: "/x/secret-dir/jai-host", source: "config", version: "0.1.3" });
  const noBridge = await resolveJai("/x/secret-dir/jai-host", log, deps({ host: host("unknown argument\n") }));
  assert.equal(noBridge.ok, false);
  if (!noBridge.ok) {
    assert.match(noBridge.reason, /jai-host/);
    assert.ok(!noBridge.reason.includes("secret-dir"));
  }
  const notExec = await resolveJai("/x/jai-host", log, deps({ isExecutable: async () => false }));
  assert.deepEqual(notExec, { ok: false, reason: "設定の jai-host の path が実行できる file ではない" });
});

test("resolveJai: 設定が無い時は JAI_HOST_PATH > PATH > login shell の順に探す", async () => {
  const viaEnv = await resolveJai(undefined, log, deps({ env: { JAI_HOST_PATH: "/e/jai-host", PATH: "/p" }, host: host(HELLO_OK) }));
  assert.deepEqual(viaEnv, { ok: true, path: "/e/jai-host", source: "env", version: "0.1.3" });
  // env の path が使えない時は、他を探さずに断る
  const badEnv = await resolveJai(undefined, log, deps({ env: { JAI_HOST_PATH: "/e/secret-dir/jai-host", PATH: "/p" }, isExecutable: async (p) => p === "/p/jai-host", host: host(HELLO_OK) }));
  assert.deepEqual(badEnv, { ok: false, reason: "JAI_HOST_PATH の path が実行できる file ではない" });
  const viaPath = await resolveJai(undefined, log, deps({ env: { PATH: "/p" }, isExecutable: async (p) => p === "/p/jai-host", host: host(HELLO_OK) }));
  assert.deepEqual(viaPath, { ok: true, path: "/p/jai-host", source: "PATH", version: "0.1.3" });
  const viaShell = await resolveJai(undefined, log, deps({ env: { PATH: "", SHELL: "/bin/sh" }, isExecutable: async (p) => p === "/s/jai-host", exec: async () => "/s/jai-host\n", host: host(HELLO_OK) }));
  assert.deepEqual(viaShell, { ok: true, path: "/s/jai-host", source: "login-shell", version: "0.1.3" });
  const none = await resolveJai(undefined, log, deps({ env: { PATH: "", SHELL: "/bin/sh" }, isExecutable: async () => false, exec: async () => Promise.reject(new Error("no")) }));
  assert.equal(none.ok, false);
  if (!none.ok) assert.match(none.reason, /jai-host が見つからない/);
});
