// #84: 同期 message の fixture（test/fixtures/catalog-sync）と、受け側の判定（登録 Center だけ・rev 不一致・応答順・別 peer・旧スキーマ）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as now from "../dist/index.js";

const fx = (n) => JSON.parse(readFileSync(new URL(`./fixtures/catalog-sync/${n}.json`, import.meta.url), "utf8"));
const C = "center-peer";
const applied = { catalogId: "cat-1", revision: 4 };
const ctx = { registeredCenter: C, applied };

test("fixture の同期 message は guard を通る", () => {
  assert.equal(now.isCatalogSyncNotice(fx("notice")), true);
  assert.equal(now.isCatalogQuery(fx("query-first")), true);
  assert.equal(now.isCatalogQuery(fx("query-applied")), true);
  for (const n of ["response-unchanged", "response-delta", "response-snapshot"]) assert.equal(now.isCatalogResponse(fx(n)), true, n);
  assert.equal(now.isCatalogState(fx("state")), true);
  assert.equal(now.classifyLaunch(fx("launch-v2")).kind !== undefined, true);
  assert.equal(now.isLaunchMessage(fx("launch-v2")), true);
});

test("catalog-state: 適用 rev とプラグイン準備状態は別の項目。通知を受けただけでは rev を進めない", () => {
  const s = fx("state");
  assert.equal(s.revision, 5);
  assert.deepEqual(s.plugins.map((p) => p.state), ["ready", "preparing", "failed"]);
  assert.equal(now.isCatalogState({ ...s, plugins: [{ pluginId: "jai", state: "failed" }] }), false, "failed は理由が要る");
  assert.equal(now.isCatalogState({ ...s, plugins: [{ pluginId: "jai", state: "ready", reason: "x" }] }), false);
  const n = now.checkCatalogSyncNotice(ctx, C, fx("notice"));
  assert.deepEqual(n, { ok: true, action: "ask" });
});

test("entry 本文: HTTPS 版一覧の配布元・版・成果物 hash・実行設定（info は wire に無い）", () => {
  const e = fx("entry");
  assert.equal(now.isCatalogEntry(e), true);
  assert.equal(now.isCatalogEntry(fx("entry-disabled")), true, "enabled:false の entry も artifacts を持つ");
  for (const r of [fx("response-delta").changes[0].entry, ...fx("response-snapshot").plugins]) assert.equal(now.isCatalogEntry(r), true);
  const bad = [
    { schemaVersion: 1 }, { enabled: "yes" }, { pluginId: "Bad Id" },
    { source: { type: "https", url: "http://example.com/v.json" } }, { source: { type: "https", url: "https://u:p@example.com/v.json" } }, { source: { type: "https", url: "file:///x" } }, { source: {} }, { source: { url: "https://example.com/v.json" } }, { source: { type: "http", url: "https://example.com/v.json" } }, { source: { versionListUrl: "https://example.com/v.json" } }, { source: { type: "https", url: "https://example.com/v.json", token: "t" } },
    { pluginVersion: "^1.2.3" }, { pluginVersion: undefined }, { contractVersion: "" }, { contractVersion: "1" },
    { artifacts: [] }, { artifacts: [{ target: { os: "linux", cpu: "x64" }, artifactId: "a.tar.gz", sha256: "xyz" }] }, { artifacts: [{ target: { os: "linux", cpu: "x64" }, artifactId: "a.tar.gz", sha256: "A".repeat(64) }] },
    { artifacts: [{ target: "linux-x64-gnu", artifactId: "a.tar.gz", sha256: "a".repeat(64) }] }, { artifacts: [{ target: { os: "linux", cpu: "x64", libc: "gnu" }, artifactId: "a.tar.gz", sha256: "a".repeat(64) }] }, { artifacts: [{ target: { os: "linux", cpu: "x64", runtime: "deno" }, artifactId: "a.tar.gz", sha256: "a".repeat(64) }] }, { artifacts: [{ target: { os: "plan9", cpu: "x64" }, artifactId: "a.tar.gz", sha256: "a".repeat(64) }] }, { artifacts: [{ target: { os: "linux", cpu: "z80" }, artifactId: "a.tar.gz", sha256: "a".repeat(64) }] }, { artifacts: [{ target: { os: "linux" }, artifactId: "a.tar.gz", sha256: "a".repeat(64) }] }, { artifacts: [{ target: { os: "linux", cpu: "x64", extra: 1 }, artifactId: "a.tar.gz", sha256: "a".repeat(64) }] }, { artifacts: [{ target: { os: "linux", cpu: "x64" }, sha256: "a".repeat(64) }] },
    { execution: { ...e.execution, env: { A: "1" } } }, { execution: { ...e.execution, command: "sh" } }, { execution: { ...e.execution, startupTimeoutMs: 0 } }, { execution: { ...e.execution, modes: [] } }, { execution: { ...e.execution, modes: ["other"] } }, { execution: { ...e.execution, settingsSchemaVersion: undefined } }, { execution: { ...e.execution, settingsSchemaVersion: 2 } }, { execution: { ...e.execution, settings: { a: null } } }, { execution: { ...e.execution, settings: { a: { b: 1 } } } },
    { execution: { ...e.execution, settings: { token: "t" } } }, { env: {} }, { secret: "s" },
    { info: { models: [], capabilities: [] } },
    { a: { env: {} } }, { Env: {} }, { apiKey: "k" }, { api_key: "k" }, { ref: "local" },
    { execution: { ...e.execution, settings: { x: { y: [{ Token: "t" }] } } } }, { source: { type: "https", url: "https://example.com/v.json", Auth: "x" } },
    { source: { type: "https", url: "https://example.com/v.json?token=t" } }, { source: { type: "https", url: "https://example.com/v.json#f" } }, { source: { type: "https", url: "https://example.com/v.json?" } },
    { artifacts: [e.artifacts[0], { ...e.artifacts[0] }] }, { artifacts: [{ target: { os: "linux", cpu: "x64", libc: "glibc", runtime: "node" }, artifactId: "a.tar.gz", sha256: "a".repeat(64) }, { target: { runtime: "node", libc: "glibc", cpu: "x64", os: "linux" }, artifactId: "b.tar.gz", sha256: "b".repeat(64) }] },
  ];
  bad.forEach((b, i) => assert.equal(now.isCatalogEntry({ ...e, ...b }), false, `bad ${i}`));
  assert.equal(now.isCatalogEntry({ ...e, enabled: false }), true, "enabled:false でも artifacts がある");
  assert.equal(now.isCatalogEntry({ ...e, enabled: false, artifacts: [] }), false, "enabled:false でも artifacts は必須");
  assert.equal(now.isCatalogEntry({ ...e, artifacts: [e.artifacts[0], { ...e.artifacts[0], target: { ...e.artifacts[0].target, libc: "musl" } }] }), true, "libc が違えば別の target");
  assert.equal(now.isCatalogEntry({ ...e, artifacts: [{ target: { os: "linux", cpu: "x64" }, artifactId: "a.tar.gz", sha256: "a".repeat(64) }, { target: { os: "linux", cpu: "x64", runtime: "bun" }, artifactId: "b.tar.gz", sha256: "b".repeat(64) }] }), true, "libc / runtime 省略（不問）と指定は別の target");
});

test("entry: artifactId（版一覧の archive 文字列）: 欠け・空・長すぎ・? # userinfo を断り、相対と https 絶対を受ける", () => {
  const e = fx("entry");
  const withId = (artifactId) => ({ ...e, artifacts: [{ ...e.artifacts[0], artifactId }, e.artifacts[1]] });
  const { artifactId: _omit, ...noId } = e.artifacts[0];
  assert.equal(now.isCatalogEntry({ ...e, artifacts: [noId, e.artifacts[1]] }), false, "欠け");
  for (const [id, m] of [[undefined, "undefined"], [1, "数値"], ["", "空"], ["a".repeat(2049 - ".tar.gz".length) + ".tar.gz", "2049 文字"], ["a b.tar.gz", "空白"], ["a\tb.tar.gz", "tab"], ["a\u0000b.tar.gz", "制御文字"], ["a\u0085b.tar.gz", "C1 制御文字"], ["a.tar.gz?x=1", "query"], ["a.tar.gz#f", "fragment"], ["https://u:p@example.com/a.tar.gz", "userinfo"], ["https://u@example.com/a.tar.gz", "user のみ"], ["//u:p@example.com/a.tar.gz", "scheme 相対 userinfo"], ["https://example.com/a.tar.gz?t=1", "絶対 query"], ["http://example.com/a.tar.gz", "http"], ["file:///a.tar.gz", "file"]]) assert.equal(now.isCatalogEntry(withId(id)), false, m);
  for (const [id, m] of [["a.tar.gz", "相対"], ["./dist/a.tar.gz", "相対 ./"], ["/dl/a.tar.gz", "絶対 path"], ["https://example.com/dl/a.tar.gz", "https 絶対"], ["a".repeat(2048 - ".tar.gz".length) + ".tar.gz", "2048 文字"], ["@scope/a.tar.gz", "相対の @"]]) assert.equal(now.isCatalogEntry(withId(id)), true, m);
});

test("entry: artifactId の絶対は https:// で始まり、解析でき、host があり、userinfo が無い物だけ（// 始まりは断る）", () => {
  const e = fx("entry");
  const withId = (artifactId) => ({ ...e, artifacts: [{ ...e.artifacts[0], artifactId }, e.artifacts[1]] });
  for (const id of ["//example.com/a.tar.gz", "//example.com", "https://", "https://[bad", "https://h:99999/a", "https://u@example.com/a", "https://u:p@example.com/a", "https://@h/a", "https://h\\@x/a", "HTTPS://example.com/a", "ftp://example.com/a"]) assert.equal(now.isCatalogEntry(withId(id)), false, id);
  for (const id of ["https://example.com/a.tar.gz", "https://example.com:8443/a.tar.gz", "https://h/a@b", "a@b/c.tar.gz", "dl/@scope/a.tar.gz"]) assert.equal(now.isCatalogEntry(withId(id)), true, id);
});

test("entry: settings の値が秘密らしい（sk-… など Center の SECRET_VALUE_RE）なら断る", () => {
  const e = fx("entry");
  const withVal = (v) => ({ ...e, execution: { ...e.execution, settings: { label: v } } });
  for (const v of ["sk-abcdefghijklmnopqrstuvwxyz", "ghp_" + "a".repeat(36), "github_pat_" + "a".repeat(22), "npm_" + "a".repeat(36), "xoxb-1234567890-abc", "AKIA" + "A".repeat(16), "eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0.", "-----BEGIN RSA PRIVATE KEY-----", "use sk-abcdefghijklmnopqrstuvwxyz here"]) assert.equal(now.isCatalogEntry(withVal(v)), false, v);
  for (const v of ["hello", "sk-short", "task-abcdefghijklmnopqrstuvwxyz", "gpt-5", 123, true]) assert.equal(now.isCatalogEntry(withVal(v)), true, String(v));
});

test("応答の判定: 登録 Center だけ・要求中の requestId だけ", () => {
  const unchanged = fx("response-unchanged");
  assert.deepEqual(now.checkCatalogResponse(ctx, C, "q2", unchanged), { ok: true, action: "keep" });
  assert.deepEqual(now.checkCatalogResponse(ctx, "other", "q2", unchanged), { ok: false, reason: "other-peer" });
  assert.deepEqual(now.checkCatalogResponse({ applied }, C, "q2", unchanged), { ok: false, reason: "unregistered-center" });
  assert.deepEqual(now.checkCatalogResponse(ctx, C, "q3", unchanged), { ok: false, reason: "request-mismatch" }, "応答の順の逆転: 新しい要求中に古い応答");
  assert.deepEqual(now.checkCatalogResponse(ctx, C, undefined, unchanged), { ok: false, reason: "request-mismatch" }, "要求していない応答");
});

test("応答の判定: rev 不一致・差分の欠落は完全版へ・古い rev は適用しない", () => {
  const delta = fx("response-delta");
  assert.deepEqual(now.checkCatalogResponse(ctx, C, "q2", delta), { ok: true, action: "apply-delta" });
  assert.deepEqual(now.checkCatalogResponse({ ...ctx, applied: { catalogId: "cat-1", revision: 3 } }, C, "q2", delta), { ok: false, reason: "needs-snapshot" }, "欠落");
  assert.deepEqual(now.checkCatalogResponse({ ...ctx, applied: { catalogId: "cat-2", revision: 4 } }, C, "q2", delta), { ok: false, reason: "needs-snapshot" }, "catalogId 変更");
  assert.deepEqual(now.checkCatalogResponse({ registeredCenter: C }, C, "q2", delta), { ok: false, reason: "needs-snapshot" }, "初回に差分");
  assert.deepEqual(now.checkCatalogResponse({ ...ctx, applied: { catalogId: "cat-1", revision: 9 } }, C, "q2", delta), { ok: false, reason: "stale-revision" });
  const unchanged = fx("response-unchanged");
  assert.deepEqual(now.checkCatalogResponse({ ...ctx, applied: { catalogId: "cat-1", revision: 3 } }, C, "q2", unchanged), { ok: false, reason: "revision-mismatch" });
  const snap = fx("response-snapshot");
  assert.deepEqual(now.checkCatalogResponse({ registeredCenter: C }, C, "q1", snap), { ok: true, action: "replace" }, "初回は完全版");
  assert.deepEqual(now.checkCatalogResponse({ ...ctx, applied: { catalogId: "cat-9", revision: 99 } }, C, "q1", snap), { ok: true, action: "replace" }, "catalogId 変更は完全版で置換");
  assert.deepEqual(now.checkCatalogResponse({ ...ctx, applied: { catalogId: "cat-1", revision: 9 } }, C, "q1", snap), { ok: false, reason: "stale-revision" });
});

test("通知の判定: 別 peer は読まない・同 rev は取り直さない・落とした通知は再接続／日次の query で復旧できる形", () => {
  const n = fx("notice");
  assert.deepEqual(now.checkCatalogSyncNotice(ctx, "other", n), { ok: false, reason: "other-peer" });
  assert.deepEqual(now.checkCatalogSyncNotice({ applied }, C, n), { ok: false, reason: "unregistered-center" });
  assert.deepEqual(now.checkCatalogSyncNotice({ ...ctx, applied: { catalogId: "cat-1", revision: 5 } }, C, n), { ok: true, action: "up-to-date" });
  assert.deepEqual(now.checkCatalogSyncNotice({ registeredCenter: C }, C, n), { ok: true, action: "ask" });
  // 通知が無くても、適用済みの pair を載せた query（再接続・日次）で同じ応答が得られる
  assert.equal(now.isCatalogQuery(fx("query-applied")), true);
});

test("旧スキーマに新しい要求を送らない判定", () => {
  const sel = fx("selection-v2");
  const v1only = fx("capabilities-v1-only");
  const v2 = fx("capabilities-v2");
  assert.deepEqual(now.checkAgentSelection(v1only, sel), { ok: false, reason: "unsupported-server" }, "launchSchemaVersions 無し = [1]");
  assert.deepEqual(now.checkAgentSelection(undefined, sel), { ok: false, reason: "unsupported-server" }, "能力なし（2.4.0 以前）");
  assert.deepEqual(now.checkAgentSelection({ ...v2, launchSchemaVersions: [1] }, sel), { ok: false, reason: "unsupported-server" });
  assert.deepEqual(now.checkAgentSelection(v2, sel), { ok: true });
  assert.equal(now.supportsLaunchSchema(v1only, 2), false);
  assert.equal(now.supportsLaunchSchema(v2, 2), true);
  assert.equal(now.supportsCatalogSync(v1only), false, "catalogSync 無しの Server に catalog message を送らない");
  assert.equal(now.supportsCatalogSync(v2), true);
  // 版 2 の選択を版 1 に落とさない: version 1 に pluginVersion / catalogRevision を足した物は拒否
  const lowered = { ...sel, version: 1 };
  assert.equal(now.parseAgentSelection(lowered).ok, false);
});

test("info は entry から外れた（wire に Kuroco の info の形を持たない）。settings（値）の禁止キーは今のまま", () => {
  const e = fx("entry");
  assert.equal(now.isPluginInfoSnapshot, undefined);
  assert.equal(now.isCatalogEntry({ ...e, info: { models: [], capabilities: [] } }), false, "info は未知の key");
  assert.equal(now.isCatalogEntry({ ...e, info: { configSchema: { type: "object" } } }), false, "configSchema も持たない");
  assert.equal(now.isCatalogEntry({ ...e, execution: { ...e.execution, settings: { path: "x" } } }), false, "settings の path");
  assert.equal(now.isCatalogEntry({ ...e, execution: { ...e.execution, settings: { nested: { token: "x" } } } }), false, "settings の token");
});

test("entry: 未知の field を断る（entry 直下 / artifacts / target / execution）", () => {
  const e = fx("entry");
  const no = (x, m) => assert.equal(now.isCatalogEntry(x), false, m);
  no({ ...e, future: 1 }, "entry 直下");
  no({ ...e, schemaVersion: 1 }, "entry 直下に schemaVersion は無い（Center の CatalogPlugin に無い）");
  no({ ...e, artifacts: [{ ...e.artifacts[0], url: "https://evil.example.com/a.tgz" }, e.artifacts[1]] }, "artifacts[].url");
  no({ ...e, artifacts: [{ ...e.artifacts[0], extra: 1 }, e.artifacts[1]] }, "artifacts[] の未知 key");
  no({ ...e, execution: { ...e.execution, extra: 1 } }, "execution");
  no({ ...e, artifacts: [{ ...e.artifacts[0], target: { ...e.artifacts[0].target, extra: 1 } }, e.artifacts[1]] }, "target の未知 key");
  assert.equal(now.isCatalogEntry(e), true, "既知の key だけなら通る");
});

test("entry: 秘密の語は正規化名に含まれるかで見る。env / path / ref / shell / command / auth は完全一致", () => {
  const e = fx("entry");
  const withSettings = (k) => ({ ...e, execution: { ...e.execution, settings: { [k]: "x" } } });
  // Center の isSecretKey（agent-bridge/src/contract/common.ts）と同じ規則: 語単位。token は末尾で、直前が数・上限の語でない時だけ秘密
  for (const k of ["apiToken", "clientSecret", "secretKey", "api.key", "api key", "dbPassword", "passwd", "myCredentials", "privateKey", "API_KEY", "token", "passphrase", "authorization", "authMode", "accessKey", "access.key", "access_key", "ACCESS_KEY", "accesskey", "awsAccessKeyId", "privatekey", "private_key", "accessKeys"]) assert.equal(now.isCatalogEntry(withSettings(k)), false, k);
  for (const k of ["maxTokens", "tokenLimit", "maxOutputTokens", "max_tokens", "contextTokens", "pathPrefix", "environment", "reasoning", "reference", "myaccesskeyid", "privatekeyfile"]) assert.equal(now.isCatalogEntry(withSettings(k)), true, k);
  for (const k of ["env", "path", "ref", "shell", "command", "auth", "Auth", "ref"]) assert.equal(now.isCatalogEntry(withSettings(k)), false, k);
});

test("Center の 86fd669a が作る entry（plugin-catalog-distribution.test.ts の採用結果）を通す", () => {
  // CatalogPlugin（catalog-v1.ts）: artifacts は { target: { os, cpu, libc?, runtime? }, sha256 }、execution は settingsSchemaVersion を持ち、entry に schemaVersion も info も無い
  const centerEntry = {
    pluginId: "demo", enabled: true, source: { type: "https", url: "https://example.com/demo/versions.json" }, pluginVersion: "1.2.0", contractVersion: "1.0.0",
    artifacts: [{ target: { os: "linux", cpu: "x64", libc: "glibc", runtime: "node" }, artifactId: "demo-1.2.0.tar.gz", sha256: "0123456789abcdef".repeat(4) }],
    execution: { modes: ["interactive", "worker"], startupTimeoutMs: 30000, settingsSchemaVersion: 1, settings: { effort: "mid", verbose: false } },
  };
  assert.equal(now.isCatalogEntry(centerEntry), true);
  assert.equal(now.isCatalogEntry({ ...centerEntry, execution: { ...centerEntry.execution, settings: {} } }), true, "settings が空");
  assert.equal(now.isCatalogEntry({ ...centerEntry, execution: { ...centerEntry.execution, settings: { maxTokens: 4096 } } }), true, "maxTokens");
});

test("entry: execution.modes の重複と startupTimeoutMs の範囲", () => {
  const e = fx("entry");
  const ex = (o) => now.isCatalogEntry({ ...e, execution: { ...e.execution, ...o } });
  assert.equal(ex({ modes: ["interactive", "interactive"] }), false, "modes 重複");
  assert.equal(ex({ modes: ["interactive", "worker"] }), true);
  assert.equal(ex({ startupTimeoutMs: 600000 }), true, "上限ちょうど（Center の STARTUP_TIMEOUT_MAX_MS）");
  assert.equal(ex({ startupTimeoutMs: 600001 }), false, "上限超え");
  assert.equal(ex({ startupTimeoutMs: 1000 }), true, "下限ちょうど");
  assert.equal(ex({ startupTimeoutMs: 999 }), false, "下限未満");
  assert.equal(ex({ startupTimeoutMs: 1.5 }), false);
});

test("catalog-response: snapshot / delta は schemaVersion が必須。対応外の版は適用しない（unchanged は本体が無いので版を持たない）", () => {
  const snap = fx("response-snapshot");
  const delta = fx("response-delta");
  assert.equal(snap.schemaVersion, 1);
  assert.equal(delta.schemaVersion, 1);
  assert.equal(now.CATALOG_SCHEMA_VERSION, 1);
  for (const r of [snap, delta]) {
    const { schemaVersion, ...without } = r;
    assert.equal(now.isCatalogResponse(without), false, "版が無い");
    for (const bad of [0, -1, 1.5, "1", null]) assert.equal(now.isCatalogResponse({ ...r, schemaVersion: bad }), false, String(bad));
  }
  assert.equal(now.isCatalogResponse(fx("response-unchanged")), true, "unchanged は版が要らない");
  assert.deepEqual(now.checkCatalogResponse({ registeredCenter: C }, C, "q1", { ...snap, schemaVersion: 2 }), { ok: false, reason: "unsupported-schema" });
  assert.deepEqual(now.checkCatalogResponse(ctx, C, "q2", { ...fx("response-delta"), schemaVersion: 2 }), { ok: false, reason: "unsupported-schema" });
  assert.deepEqual(now.checkCatalogResponse({ registeredCenter: C }, C, "q1", snap), { ok: true, action: "replace" });
  assert.deepEqual(now.checkCatalogResponse(ctx, "other", "q2", { ...delta, schemaVersion: 2 }), { ok: false, reason: "other-peer" }, "送り手の検査が先");
});

test("entry: target の os・cpu は Kuroco の contract と同じ語（全語を受け、外の語を断る）", () => {
  const e = fx("entry");
  const art = (target) => ({ ...e, artifacts: [{ target, artifactId: "a.tar.gz", sha256: "a".repeat(64) }] });
  const OS = ["aix", "android", "darwin", "freebsd", "linux", "openbsd", "sunos", "win32"];
  const CPU = ["arm", "arm64", "ia32", "loong64", "mips", "mipsel", "ppc64", "riscv64", "s390x", "x64"];
  for (const os of OS) assert.equal(now.isCatalogEntry(art({ os, cpu: "x64" })), true, `os ${os}`);
  for (const cpu of CPU) assert.equal(now.isCatalogEntry(art({ os: "linux", cpu })), true, `cpu ${cpu}`);
  for (const os of ["cygwin", "haiku", "netbsd", "plan9", "Linux", ""]) assert.equal(now.isCatalogEntry(art({ os, cpu: "x64" })), false, `os ${os}`);
  for (const cpu of ["ppc", "s390", "z80", "X64", ""]) assert.equal(now.isCatalogEntry(art({ os: "linux", cpu })), false, `cpu ${cpu}`);
});

test("entry: target の libc は os が linux の時だけ（darwin・win32 は断り、linux の glibc・musl・省略は受ける）", () => {
  const e = fx("entry");
  const art = (target) => ({ ...e, artifacts: [{ target, artifactId: "a.tar.gz", sha256: "a".repeat(64) }] });
  for (const os of ["darwin", "win32"]) for (const libc of ["glibc", "musl"]) assert.equal(now.isCatalogEntry(art({ os, cpu: "x64", libc })), false, `${os}+${libc}`);
  assert.equal(now.isCatalogEntry(art({ os: "darwin", cpu: "arm64" })), true, "darwin で libc 省略は受ける");
  assert.equal(now.isCatalogEntry(art({ os: "win32", cpu: "x64" })), true, "win32 で libc 省略は受ける");
  for (const libc of ["glibc", "musl", undefined]) assert.equal(now.isCatalogEntry(art({ os: "linux", cpu: "x64", libc })), true, `linux+${libc}`);
});
