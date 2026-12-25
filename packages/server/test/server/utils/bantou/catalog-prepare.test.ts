import assert from "node:assert/strict";
import { join } from "node:path";
import { describe, it } from "node:test";
import { PREFETCH_UNSUPPORTED_REASON, createCatalogPreparer, hostTarget, isAllowedSourceUrl, pickArtifact, resolveArchiveUrl, type KurocoLoader } from "../../../../server/utils/bantou/catalog-prepare";
import type { CatalogCopy } from "../../../../server/utils/bantou/catalog-store";

// Kuroco（固定 SDK）は差し替える: 取得・SHA-256 の照合・展開・登録は Kuroco の仕事で、ここでは「採用版の行 → archive の URL → loadAgent」の配線だけを見る。通信・配置はしない。
const WORKSPACE = join(import.meta.dirname, "no-such-workspace");
const ORIGIN = "https://plugins.example.test";
const VERSION = "1.0.0";
const SHA = "a".repeat(64);
const target = hostTarget();
const wait = async (f: () => boolean): Promise<void> => { for (let i = 0; i < 200 && !f(); i++) await new Promise((r) => setTimeout(r, 10)); };

function fake(fail?: (url: string, n: number) => unknown) {
  const calls: { url: string; options: unknown }[] = [];
  let active = 0;
  let maxActive = 0;
  const sdk: KurocoLoader = {
    async loadAgent(url, options) {
      calls.push({ url, options });
      active++; maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      const err = fail?.(url, calls.length);
      if (err !== undefined) throw err;
    },
  };
  return { sdk, calls, maxActive: () => maxActive };
}

const entry = (pluginId: string, over: Record<string, unknown> = {}) => ({
  pluginId, enabled: true, source: { type: "https", url: `${ORIGIN}/dist/versions.json` }, pluginVersion: VERSION,
  artifacts: [{ target, artifactId: "pack-1.0.0.tar.gz", sha256: SHA }], contractVersion: "1.0.0",
  execution: { modes: ["worker"], startupTimeoutMs: 5000, settingsSchemaVersion: 1 }, ...over,
});
const copy = (...plugins: Record<string, unknown>[]): CatalogCopy => ({ catalogId: "c", revision: 1, center: "center", body: { plugins: plugins as never } });
const mk = (sdk: KurocoLoader, opts: { timers?: (() => void)[]; logs?: string[] } = {}) =>
  createCatalogPreparer({ storeDir: join(WORKSPACE, "plugin-store"), sdk, schedule: (fn) => { opts.timers?.push(fn); return () => {}; }, log: (m) => void opts.logs?.push(m) });

describe("事前配置（Kuroco の loadAgent）", () => {
  it("合う artifacts の行の archive を、版一覧の URL から引いた URL・その行の sha256・workspace の baseDir で配置し ready", async () => {
    const f = fake();
    const p = mk(f.sdk);
    let changes = 0;
    p.onChange(() => changes++);
    const c = copy(entry("synthetic-host"), entry("synthetic-host-2", { enabled: false }));
    p.reconcile(c);
    assert.deepEqual(p.states(c).map((s) => s.state), ["preparing"]);
    assert.equal(p.ref("synthetic-host"), undefined);
    await wait(() => p.states(c)[0]?.state !== "preparing");
    assert.deepEqual(p.states(c), [{ pluginId: "synthetic-host", pluginVersion: VERSION, state: "ready" }]);
    assert.deepEqual(f.calls, [{ url: `${ORIGIN}/dist/pack-1.0.0.tar.gz`, options: { sha256: SHA, baseDir: WORKSPACE } }]);
    assert.deepEqual(p.ref("synthetic-host"), { pluginId: "synthetic-host", pluginVersion: VERSION, sha256: SHA, archiveUrl: `${ORIGIN}/dist/pack-1.0.0.tar.gz`, baseDir: WORKSPACE });
    assert.equal(p.ref("synthetic-host-2"), undefined);
    assert.ok(changes >= 1);
    p.stop();
  });

  it("同じ（pluginId・版・対象・sha256）の配置は 1 件に合流する。別の項目は 1 件ずつ呼ぶ", async () => {
    const f = fake();
    const p = mk(f.sdk);
    const c = copy(entry("synthetic-host"));
    p.reconcile(c);
    p.reconcile(c);
    p.reconcile(copy(entry("synthetic-host")));
    await wait(() => p.states(c)[0]?.state === "ready");
    assert.equal(f.calls.length, 1);
    const two = copy(entry("synthetic-host"), entry("other", { artifacts: [{ target, artifactId: "other-1.0.0.tgz", sha256: "b".repeat(64) }] }), entry("third", { artifacts: [{ target, artifactId: "third-1.0.0.tgz", sha256: "c".repeat(64) }] }));
    p.reconcile(two);
    await wait(() => p.states(two).every((s) => s.state === "ready"));
    assert.equal(f.calls.length, 3);
    assert.equal(f.maxActive(), 1);
    p.stop();
  });

  it("失敗は failed + Kuroco の code と理由（資格を含まない）。再試行を予約し、成功で ready。対象に合う行が無ければ Kuroco を呼ばず対象非対応", async () => {
    const f = fake((_url, n) => (n === 1 ? Object.assign(new Error("digest mismatch for https://user:secret@plugins.example.test/x"), { code: "digest_mismatch" }) : undefined));
    const timers: (() => void)[] = [];
    const p = mk(f.sdk, { timers });
    const c = copy(entry("synthetic-host"));
    p.reconcile(c);
    await wait(() => p.states(c)[0]?.state === "failed");
    const s = p.states(c)[0]!;
    assert.match(s.reason ?? "", /digest_mismatch/);
    assert.ok(!/secret/.test(s.reason ?? "") && (s.reason ?? "").length <= 500, s.reason);
    assert.equal(p.ref("synthetic-host"), undefined);
    assert.equal(timers.length, 1);
    timers.shift()!();
    await wait(() => p.states(c)[0]?.state === "ready");
    assert.equal(f.calls.length, 2);
    assert.ok(p.ref("synthetic-host"));

    const g = fake();
    const q = mk(g.sdk);
    const other = copy(entry("synthetic-host", { artifacts: [{ target: { os: "linux", cpu: "x64", libc: target.libc === "glibc" ? "musl" : "glibc" }, artifactId: "a.tar.gz", sha256: SHA }] }));
    q.reconcile(other);
    assert.match(q.states(other)[0]!.reason ?? "", /対象非対応/);
    assert.equal(pickArtifact(other.body.plugins[0] as never, target), undefined);
    assert.equal(g.calls.length, 0);
    p.stop(); q.stop();
  });

  it("archive の URL はカタログの配布元の origin だけ許す（絶対の artifactId が別 origin なら Kuroco を呼ばず failed、再試行もしない）", async () => {
    const f = fake();
    const timers: (() => void)[] = [];
    const p = mk(f.sdk, { timers });
    const c = copy(entry("synthetic-host", { artifacts: [{ target, artifactId: "https://elsewhere.example.test/pack-1.0.0.tar.gz", sha256: SHA }] }));
    p.reconcile(c);
    assert.equal(p.states(c)[0]!.state, "failed");
    assert.match(p.states(c)[0]!.reason ?? "", /配布元が許可されていない/);
    assert.equal(f.calls.length, 0);
    assert.equal(timers.length, 0);
    // 別の項目の配布元として同じ origin がカタログに在れば許す
    const d = copy(c.body.plugins[0] as never, entry("other", { source: { type: "https", url: "https://elsewhere.example.test/versions.json" }, artifacts: [{ target, artifactId: "o.tgz", sha256: "b".repeat(64) }] }));
    p.reconcile(d);
    // 同じ key の slot は作り直さない（カタログの内容が変わった時だけやり直す）ので、採用版の行を変えて確かめる
    const d2 = copy(entry("synthetic-host", { artifacts: [{ target, artifactId: "https://elsewhere.example.test/pack-1.0.0.tgz", sha256: SHA }] }), d.body.plugins[1] as never);
    p.reconcile(d2);
    await wait(() => p.states(d2).every((s) => s.state === "ready"));
    assert.deepEqual(f.calls.map((x) => x.url).sort(), ["https://elsewhere.example.test/o.tgz", "https://elsewhere.example.test/pack-1.0.0.tgz"]);
    assert.equal(resolveArchiveUrl(`${ORIGIN}/dist/versions.json`, "../p.tgz"), `${ORIGIN}/p.tgz`);
    assert.equal(isAllowedSourceUrl(`${ORIGIN}/p.tgz`, [ORIGIN]), true);
    assert.equal(isAllowedSourceUrl("http://plugins.example.test/p.tgz", [ORIGIN]), false);
    assert.equal(isAllowedSourceUrl("https://u:p@plugins.example.test/p.tgz", [ORIGIN]), false);
    assert.equal(isAllowedSourceUrl("https://@plugins.example.test/p.tgz", [ORIGIN]), false);
    p.stop();
  });

  it("採用版が変わったら新しい行で配置をやり直す。Kuroco が断ったら（別の archive で登録済み）failed にし、上書きしない。ref は新しい版の配置が済むまで無い", async () => {
    const f = fake((url) => (url.endsWith("pack-1.1.0.tar.gz") ? Object.assign(new Error("agent name synthetic is already registered from another source"), { code: "agent_name_taken" }) : undefined));
    const p = mk(f.sdk);
    const c1 = copy(entry("synthetic-host"));
    p.reconcile(c1);
    await wait(() => p.states(c1)[0]?.state === "ready");
    assert.equal(p.ref("synthetic-host")?.pluginVersion, VERSION);
    const c2 = copy(entry("synthetic-host", { pluginVersion: "1.1.0", artifacts: [{ target, artifactId: "pack-1.1.0.tar.gz", sha256: "d".repeat(64) }] }));
    p.reconcile(c2);
    assert.equal(p.ref("synthetic-host"), undefined);
    await wait(() => p.states(c2)[0]?.state === "failed");
    assert.deepEqual(f.calls.map((x) => x.options), [{ sha256: SHA, baseDir: WORKSPACE }, { sha256: "d".repeat(64), baseDir: WORKSPACE }]);
    assert.equal(p.states(c2)[0]!.pluginVersion, "1.1.0");
    assert.match(p.states(c2)[0]!.reason ?? "", /agent_name_taken/);
    assert.equal(p.ref("synthetic-host"), undefined);
    assert.deepEqual(Object.keys(f.sdk), ["loadAgent"], "removeAgent などの口は使わない");
    p.stop();
  });

  it("clear で slots・ref を空にする。stop の後は配置しない", async () => {
    const f = fake();
    const p = mk(f.sdk);
    const c = copy(entry("synthetic-host"));
    p.reconcile(c);
    await wait(() => p.states(c)[0]?.state === "ready");
    p.clear();
    assert.equal(p.ref("synthetic-host"), undefined);
    assert.deepEqual(p.states(c), []);
    p.stop();
    p.reconcile(c);
    assert.deepEqual(p.states(c), []);
    assert.equal(f.calls.length, 1);
  });
});

describe("新版の先取り（固定 SDK では明示の未対応）", () => {
  it("予約も取得もせず、未対応を 1 回だけ log に残す。採用版の配置・state・コピーは変えない", async () => {
    const f = fake();
    const timers: (() => void)[] = [];
    const logs: string[] = [];
    const p = mk(f.sdk, { timers, logs });
    const c = copy(entry("synthetic-host"));
    const snap = JSON.stringify(c);
    p.reconcile(c);
    await wait(() => p.states(c)[0]?.state === "ready");
    let changes = 0;
    p.onChange(() => changes++);
    p.startPrefetch();
    p.startPrefetch();
    assert.deepEqual(await p.prefetchNow(), []);
    assert.deepEqual(p.prefetched(), []);
    assert.equal(timers.length, 0);
    assert.equal(f.calls.length, 1);
    assert.equal(changes, 0);
    assert.equal(logs.filter((m) => m === PREFETCH_UNSUPPORTED_REASON).length, 1);
    assert.equal(JSON.stringify(c), snap);
    assert.deepEqual(p.states(c), [{ pluginId: "synthetic-host", pluginVersion: VERSION, state: "ready" }]);
    p.stop();
  });
});
