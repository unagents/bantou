import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createCenterUpdate } from "../src/center-update.js";
import { DEFAULT_LINUX_UPDATE_SCRIPT, linuxUpdateOptions } from "../src/update-linux.js";

const base = { appVersion: "1.2.3", centerStateDir: "/var/empty/bantou-state" };

test("Linux 以外では request を返さない（既存の socket の経路のまま）", () => {
  const o = linuxUpdateOptions({ ...base, platform: "darwin", env: { BANTOU_UPDATE_SCRIPT: "/x/s.sh" }, exists: () => true });
  assert.deepEqual(o, {});
});

test("Linux でも script が無ければ request を返さず、log に理由を残す", () => {
  const logs: string[] = [];
  const seen: string[] = [];
  const o = linuxUpdateOptions({ ...base, platform: "linux", env: {}, exists: (p) => (seen.push(p), false), log: (m) => logs.push(m) });
  assert.deepEqual(o, {});
  assert.deepEqual(seen, [DEFAULT_LINUX_UPDATE_SCRIPT]);
  assert.equal(logs.length, 1);
  assert.match(logs[0]!, /script が無い/);
});

test("script の path が相対なら使わない", () => {
  const o = linuxUpdateOptions({ ...base, platform: "linux", env: { BANTOU_UPDATE_SCRIPT: "s.sh" }, exists: () => true });
  assert.deepEqual(o, {});
});

test("Linux で script が在れば、request が handle へ届き、state dir は center の state dir の下", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bantou-ulw-"));
  try {
    const logs: string[] = [];
    const o = linuxUpdateOptions({ appVersion: "1.2.3", centerStateDir: dir, platform: "linux", env: { BANTOU_UPDATE_SCRIPT: "/x/s.sh" }, exists: () => true, log: (m) => logs.push(m) });
    assert.equal(typeof o.request, "function");
    assert.ok(logs[0]!.includes(join(dir, "center-update")));
    const res = await o.request!({ op: "status" }, 1000);
    assert.equal(res.ok, true);
    assert.deepEqual(res.status, { appVersion: "1.2.3", latestVersion: null, checkedAt: null, checking: false, run: null });
    // findUpdate が無いので check は断られる
    const chk = await o.request!({ op: "check" }, 1000);
    assert.equal(chk.ok, false);
    assert.equal(chk.code, "failed");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("env の BANTOU_UPDATE_STATE_DIR（絶対 path）が在れば、それを state dir にする", () => {
  const logs: string[] = [];
  linuxUpdateOptions({ ...base, platform: "linux", env: { BANTOU_UPDATE_SCRIPT: "/x/s.sh", BANTOU_UPDATE_STATE_DIR: "/srv/upd" }, exists: () => true, log: (m) => logs.push(m) });
  assert.ok(logs[0]!.includes("state /srv/upd"));
});

test("createCenterUpdate へ渡すと、view が handle の status を映す", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bantou-ulw-"));
  try {
    const o = linuxUpdateOptions({ appVersion: "1.2.3", centerStateDir: dir, platform: "linux", env: { BANTOU_UPDATE_SCRIPT: "/x/s.sh" }, exists: () => true });
    const cu = createCenterUpdate({ currentVersion: "1.2.3", working: () => [], ...o });
    const v = await cu.view();
    assert.equal(v.state, "idle");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
