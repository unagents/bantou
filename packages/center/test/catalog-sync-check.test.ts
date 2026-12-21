import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkCenterUpdated, createCatalogSyncTrigger, type CatalogSyncCheck } from "../src/catalog-sync-check.js";
import { mutationResolvers } from "../src/graphql/resolvers/mutation.js";

function collect() {
  const logs: string[] = [];
  const trigger = createCatalogSyncTrigger((m) => logs.push(m));
  const got: CatalogSyncCheck[] = [];
  trigger.subscribe((e) => got.push(e));
  return { trigger, got, logs };
}
const ctxOf = (kind: string | undefined, trigger: unknown) => ({ services: { catalogSync: trigger }, launcher: false, ...(kind ? { client: { kind, id: "x" } } : {}) }) as never;
const call = (ctx: never, args: Record<string, unknown>) => Promise.resolve(mutationResolvers.reportDesktopUpdated({}, args, ctx));
const code = (e: unknown) => (e as { extensions?: { code?: string } }).extensions?.code;

test("reportDesktopUpdated: desktop 種は通り、reason=desktop-updated の event が 1 回出る", async () => {
  const { trigger, got, logs } = collect();
  assert.equal(await call(ctxOf("desktop", trigger), { appVersion: "0.2.0", previousVersion: "0.1.9" }), true);
  assert.deepEqual(got, [{ event: "catalogSyncCheck", reason: "desktop-updated", appVersion: "0.2.0", previousVersion: "0.1.9" }]);
  assert.match(logs[0]!, /reason=desktop-updated/);
});

test("reportDesktopUpdated: mcp 種・鍵なしは FORBIDDEN で event は出ない", async () => {
  const { trigger, got } = collect();
  for (const kind of ["mcp", undefined]) {
    await assert.rejects(call(ctxOf(kind, trigger), { appVersion: "0.2.0" }), (e) => code(e) === "FORBIDDEN");
  }
  assert.equal(got.length, 0);
});

test("center の更新: 版が変われば 1 回、同じ版の再起動・初回・版不明では出ない", async () => {
  const dir = await mkdtemp(join(tmpdir(), "catsync-"));
  try {
    const file = join(dir, "center-version.json");
    const { trigger, got } = collect();
    assert.equal(checkCenterUpdated({ file, current: "0.1.0", trigger }), false, "初回は更新でない");
    assert.equal(checkCenterUpdated({ file, current: "0.1.0", trigger }), false, "同じ版");
    assert.equal(checkCenterUpdated({ file, current: undefined, trigger }), false, "版不明");
    assert.equal(got.length, 0);
    assert.equal(checkCenterUpdated({ file, current: "0.2.0", trigger }), true);
    assert.deepEqual(got, [{ event: "catalogSyncCheck", reason: "center-updated", appVersion: "0.2.0", previousVersion: "0.1.0" }]);
    assert.equal(checkCenterUpdated({ file, current: "0.2.0", trigger }), false, "記録済み");
    assert.equal(got.length, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
