import { test } from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROTOCOL_NAME, type CatalogResponse } from "@agent-hand/bantou-protocol";
import { adoptedFromCopy, buildCatalogQuery, CATALOG_FILE, loadCatalogStore, type CatalogApplyContext } from "../../../../server/utils/bantou/catalog-store";

const C = "center-1";
const ctx = (over: Partial<CatalogApplyContext> = {}): CatalogApplyContext => ({ pendingRequestId: "r1", center: C, ...over });
const ent = (pluginId: string, enabled = true) => ({ pluginId, enabled, source: { type: "https", url: "https://dist.example.com/versions.json" }, pluginVersion: "1.0.0", artifacts: [{ target: { os: "linux", cpu: "x64" }, artifactId: "p.tar.gz", sha256: "a".repeat(64) }], contractVersion: "1.0.0", execution: { modes: ["worker"], startupTimeoutMs: 5000, settingsSchemaVersion: 1 } });
const res = (r: Record<string, unknown>): CatalogResponse =>
  ({ protocol: PROTOCOL_NAME, callType: "reply", order: "catalog-response", requestId: "r1", ...r }) as unknown as CatalogResponse;
const snap = (revision: number, ids: string[] = ["claude"], catalogId = "cat-1") =>
  res({ kind: "snapshot", schemaVersion: 1, catalogId, revision, plugins: ids.map((pluginId) => (ent(pluginId))) });

async function withWs(f: (ws: string) => Promise<void>): Promise<void> {
  const ws = await mkdtemp(join(tmpdir(), "bantou-catalog-test-"));
  try {
    await f(ws);
  } finally {
    await rm(ws, { recursive: true, force: true });
  }
}

test("catalog: 初回の照会は catalogId・revision 無し。以降は今の値。初回は完全版だけ受ける", async () => {
  await withWs(async (ws) => {
    const s = await loadCatalogStore(ws);
    const q0 = buildCatalogQuery(s.get(), "r1");
    assert.equal("catalogId" in q0, false);
    assert.equal("revision" in q0, false);
    assert.deepEqual([q0.order, q0.callType, q0.requestId], ["catalog-query", "status", "r1"]);
    assert.equal((await s.apply(C, res({ kind: "unchanged", catalogId: "cat-1", revision: 1 }), ctx())).kind, "refetch");
    assert.equal(s.get(), undefined);
    assert.equal((await s.apply(C, snap(3), ctx())).kind, "applied");
    const q1 = buildCatalogQuery(s.get(), "r2");
    assert.equal(q1.catalogId, "cat-1");
    assert.equal(q1.revision, 3);
  });
});

test("catalog: 同じ rev の unchanged は何もしない", async () => {
  await withWs(async (ws) => {
    const s = await loadCatalogStore(ws);
    await s.apply(C, snap(3), ctx());
    const before = await readFile(join(ws, CATALOG_FILE), "utf8");
    assert.equal((await s.apply(C, res({ kind: "unchanged", catalogId: "cat-1", revision: 3 }), ctx())).kind, "noop");
    assert.equal(await readFile(join(ws, CATALOG_FILE), "utf8"), before);
  });
});

test("catalog: 連続した差分（upsert・disable・remove）を適用する", async () => {
  await withWs(async (ws) => {
    const s = await loadCatalogStore(ws);
    await s.apply(C, snap(1, ["claude", "codex"]), ctx());
    const d1 = await s.apply(C, res({ kind: "delta", schemaVersion: 1, catalogId: "cat-1", fromRevision: 1, revision: 2, changes: [{ op: "upsert", pluginId: "jai", entry: ent("jai") }, { op: "disable", pluginId: "codex" }] }), ctx());
    assert.equal(d1.kind, "applied");
    assert.deepEqual(s.get()?.body.plugins, [ent("claude"), ent("codex", false), ent("jai")]);
    await s.apply(C, res({ kind: "delta", schemaVersion: 1, catalogId: "cat-1", fromRevision: 2, revision: 3, changes: [{ op: "remove", pluginId: "claude" }] }), ctx());
    assert.equal(s.get()?.revision, 3);
    assert.deepEqual(s.get()?.body.plugins.map((p) => p.pluginId), ["codex", "jai"]);
  });
});

test("catalog: fromRevision が合わない（欠落）は完全版の判定。コピーは変えない", async () => {
  await withWs(async (ws) => {
    const s = await loadCatalogStore(ws);
    await s.apply(C, snap(1), ctx());
    const d = await s.apply(C, res({ kind: "delta", schemaVersion: 1, catalogId: "cat-1", fromRevision: 2, revision: 3, changes: [] }), ctx());
    assert.deepEqual(d, { kind: "refetch", reason: "gap" });
    assert.equal((await s.apply(C, res({ kind: "unchanged", catalogId: "cat-1", revision: 5 }), ctx())).kind, "refetch");
    assert.equal(s.get()?.revision, 1);
  });
});

test("catalog: catalogId の変化は完全版の判定。snapshot なら置換する", async () => {
  await withWs(async (ws) => {
    const s = await loadCatalogStore(ws);
    await s.apply(C, snap(5), ctx());
    assert.deepEqual(await s.apply(C, res({ kind: "delta", schemaVersion: 1, catalogId: "cat-2", fromRevision: 5, revision: 6, changes: [] }), ctx()), { kind: "refetch", reason: "catalog-id-changed" });
    assert.equal((await s.apply(C, res({ kind: "unchanged", catalogId: "cat-2", revision: 5 }), ctx())).kind, "refetch");
    assert.equal((await s.apply(C, snap(1, ["jai"], "cat-2"), ctx())).kind, "applied");
    assert.equal(s.get()?.catalogId, "cat-2");
    assert.equal(s.get()?.revision, 1);
  });
});

test("catalog: 古い応答（requestId 違い）・別の Center・今より古い revision は適用しない", async () => {
  await withWs(async (ws) => {
    const s = await loadCatalogStore(ws);
    await s.apply(C, snap(5), ctx());
    assert.deepEqual(await s.apply(C, snap(9), ctx({ pendingRequestId: "other" })), { kind: "discarded", reason: "stale-request" });
    assert.deepEqual(await s.apply(C, snap(9), ctx({ pendingRequestId: undefined })), { kind: "discarded", reason: "stale-request" });
    assert.deepEqual(await s.apply("center-2", snap(9), ctx()), { kind: "discarded", reason: "other-center" });
    assert.deepEqual(await s.apply(C, snap(4), ctx()), { kind: "discarded", reason: "older-revision" });
    assert.deepEqual(await s.apply(C, res({ kind: "unchanged", catalogId: "cat-1", revision: 4 }), ctx()), { kind: "discarded", reason: "older-revision" });
    assert.deepEqual(await s.apply(C, res({ kind: "delta", schemaVersion: 1, catalogId: "cat-1", fromRevision: 3, revision: 4, changes: [] }), ctx()), { kind: "discarded", reason: "older-revision" });
    assert.equal(s.get()?.revision, 5);
  });
});

test("catalog: 検証に落ちたら最後のコピーを保つ（file も変えない）。検証は差し替えられる", async () => {
  await withWs(async (ws) => {
    const s = await loadCatalogStore(ws);
    await s.apply(C, snap(1), ctx());
    const before = await readFile(join(ws, CATALOG_FILE), "utf8");
    const bad = res({ kind: "snapshot", schemaVersion: 1, catalogId: "cat-1", revision: 2, plugins: "x" });
    assert.equal((await s.apply(C, bad, ctx())).kind, "invalid");
    const d = await s.apply(C, snap(2, ["a"]), ctx({ validate: () => ({ ok: false, reason: "契約違反" }) }));
    assert.deepEqual(d, { kind: "invalid", reason: "契約違反" });
    assert.equal(s.get()?.revision, 1);
    assert.equal(await readFile(join(ws, CATALOG_FILE), "utf8"), before);
    assert.deepEqual((await readdir(ws)).filter((n) => n.includes("tmp")), []);
  });
});

test("catalog: 壊れた file は 1 回だけ退避して、コピー無しとして扱う（退避は上書きで消えない）", async () => {
  await withWs(async (ws) => {
    await writeFile(join(ws, CATALOG_FILE), "{ broken");
    const logs: string[] = [];
    const s = await loadCatalogStore(ws, (m) => logs.push(m));
    assert.equal(s.unreadable, false);
    assert.equal(s.get(), undefined);
    assert.equal(logs.length, 1);
    const kept = (await readdir(ws)).filter((n) => n.startsWith(`${CATALOG_FILE}.corrupt-`));
    assert.equal(kept.length, 1);
    assert.equal(await readFile(join(ws, kept[0]!), "utf8"), "{ broken");
    assert.equal((await s.apply(C, snap(1), ctx())).kind, "applied");
    // 殻が違う file も退避する。前の退避は残る
    await writeFile(join(ws, CATALOG_FILE), JSON.stringify({ catalogId: 1 }));
    const s2 = await loadCatalogStore(ws);
    assert.equal(s2.get(), undefined);
    assert.equal((await readdir(ws)).filter((n) => n.startsWith(`${CATALOG_FILE}.corrupt-`)).length, 2);
    assert.equal(await readFile(join(ws, kept[0]!), "utf8"), "{ broken");
  });
});

test("catalog: 読めない一時の失敗（権限）は上書きも退避もせず、後で読み直す", async (t) => {
  if (process.getuid?.() === 0) return t.skip("root は権限で読めなくならない");
  await withWs(async (ws) => {
    const s0 = await loadCatalogStore(ws);
    await s0.apply(C, snap(4), ctx());
    await chmod(join(ws, CATALOG_FILE), 0o000);
    try {
      const s = await loadCatalogStore(ws);
      assert.equal(s.unreadable, true);
      assert.equal((await s.apply(C, snap(5), ctx())).kind, "invalid");
      assert.deepEqual((await readdir(ws)).filter((n) => n.includes("corrupt")), []);
      await chmod(join(ws, CATALOG_FILE), 0o600);
      await s.reload();
      assert.equal(s.unreadable, false);
      assert.equal(s.get()?.revision, 4);
    } finally {
      await chmod(join(ws, CATALOG_FILE), 0o600);
    }
  });
});

test("catalog: 再起動で読み直す（コピーと Center の識別が残る）", async () => {
  await withWs(async (ws) => {
    const s = await loadCatalogStore(ws);
    await s.apply(C, snap(7, ["claude", "codex"]), ctx());
    const s2 = await loadCatalogStore(ws);
    assert.equal(s2.unreadable, false);
    assert.equal(s2.get()?.revision, 7);
    assert.equal(s2.get()?.center, C);
    assert.equal(s2.get()?.catalogId, "cat-1");
    assert.equal(buildCatalogQuery(s2.get(), "r9").revision, 7);
    assert.deepEqual(await s2.apply("center-2", snap(8), ctx()), { kind: "discarded", reason: "other-center" });
  });
});

test("clear: コピーと file を捨てる（無くても失敗しない）", async () => {
  const { mkdtemp, rm, readdir } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const ws = await mkdtemp(join(tmpdir(), "bantou-catstore-clear-"));
  try {
    const store = await loadCatalogStore(ws);
    await store.clear();
    await store.apply("c", { protocol: "bantou", callType: "reply", order: "catalog-response", requestId: "r", kind: "snapshot", schemaVersion: 1, catalogId: "x", revision: 1, plugins: [ent("p")] } as never, { pendingRequestId: "r", center: "c" });
    assert.ok(store.get());
    assert.ok((await readdir(ws)).includes(CATALOG_FILE));
    await store.clear();
    assert.equal(store.get(), undefined);
    assert.ok(!(await readdir(ws)).includes(CATALOG_FILE));
    assert.equal((await loadCatalogStore(ws)).get(), undefined);
  } finally {
    await rm(ws, { recursive: true, force: true });
  }
});

test("catalog: 未対応の schemaVersion・登録外の Center は適用せず、既存のコピーを保つ", async () => {
  await withWs(async (ws) => {
    const s = await loadCatalogStore(ws);
    await s.apply(C, snap(1), ctx());
    const bad = res({ kind: "snapshot", schemaVersion: 99, catalogId: "cat-1", revision: 2, plugins: [ent("a")] });
    assert.equal((await s.apply(C, bad, ctx())).kind, "invalid");
    assert.equal((await s.apply("other", snap(3), ctx())).kind, "discarded");
    assert.equal(s.get()?.revision, 1);
  });
});

test("catalog: adoptedFromCopy は写しの中の plugin の版と写しの revision を返す。写し無し・項目無し・契約に合わない項目は undefined", async () => {
  await withWs(async (ws) => {
    const s = await loadCatalogStore(ws);
    assert.equal(adoptedFromCopy(s.get(), "claude"), undefined);
    assert.equal((await s.apply(C, snap(4, ["claude", "codex"]), ctx())).kind, "applied");
    assert.deepEqual(adoptedFromCopy(s.get(), "codex"), { pluginVersion: "1.0.0", catalogRevision: 4 });
    assert.equal(adoptedFromCopy(s.get(), "nope"), undefined);
    const copy = s.get()!;
    const broken = { ...copy, body: { plugins: [{ pluginId: "codex" } as unknown as (typeof copy.body.plugins)[number]] } };
    assert.equal(adoptedFromCopy(broken, "codex"), undefined);
  });
});
