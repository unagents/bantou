import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createLinuxUpdateControl, newerThan, readRun, type LaunchedUpdate } from "../src/update-linux.js";

const SHA = "a".repeat(64);
const cand = (version = "0.1.78") => ({ version, binary: "/tmp/new-center", sha256: SHA });

function setup(extra: Record<string, unknown> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "bantou-update-linux-"));
  const calls: string[][] = [];
  let finish: (code: number | null) => void = () => {};
  const launch = async (_script: string, args: string[]): Promise<LaunchedUpdate> => {
    calls.push(args);
    return { exited: new Promise((r) => (finish = r)) };
  };
  const ctl = createLinuxUpdateControl({ appVersion: "0.1.77", script: "/x/update.sh", stateDir: dir, findUpdate: async () => cand(), launch, ...extra });
  return { dir, calls, ctl, finish: (c: number | null) => finish(c), clean: () => rmSync(dir, { recursive: true, force: true }) };
}
const code = (r: unknown) => (r as { code?: string }).code;

test("newerThan は数として比べる", () => {
  assert.equal(newerThan("0.1.100", "0.1.99"), true);
  assert.equal(newerThan("0.1.77", "0.1.77"), false);
  assert.equal(newerThan("0.1.9", "0.2.0"), false);
});

test("status は調べる前は latestVersion も run も null", async () => {
  const s = setup();
  try {
    assert.deepEqual(await s.ctl.handle({ op: "status" }), {
      ok: true,
      status: { appVersion: "0.1.77", latestVersion: null, checkedAt: null, checking: false, run: null },
    });
  } finally {
    s.clean();
  }
});

test("check の後、start は script を apply の引数で起こす", async () => {
  const s = setup();
  try {
    const c = (await s.ctl.handle({ op: "check" })) as { ok: boolean; status: { latestVersion: string; checkedAt: string } };
    assert.equal(c.ok, true);
    assert.equal(c.status.latestVersion, "0.1.78");
    assert.equal(typeof c.status.checkedAt, "string");
    assert.deepEqual(await s.ctl.handle({ op: "start", version: "0.1.78", workingSessions: ["a", "b,c"] }), { ok: true });
    assert.deepEqual(s.calls, [["apply", "--version", "0.1.78", "--binary", "/tmp/new-center", "--sha256", SHA, "--working", "a,b c"]]);
  } finally {
    s.clean();
  }
});

test("start の拒否: bad_request・not_checked・version_mismatch・not_newer", async () => {
  const s = setup();
  const old = setup({ findUpdate: async () => cand("0.1.77") });
  try {
    assert.equal(code(await s.ctl.handle({ op: "start", version: "0.1.78-x" })), "bad_request");
    assert.equal(code(await s.ctl.handle({ op: "start", version: "0.1.78", workingSessions: [1] })), "bad_request");
    assert.equal(code(await s.ctl.handle({ op: "start", version: "0.1.78" })), "not_checked");
    await s.ctl.handle({ op: "check" });
    assert.equal(code(await s.ctl.handle({ op: "start", version: "0.1.79" })), "version_mismatch");
    await old.ctl.handle({ op: "check" });
    assert.equal(code(await old.ctl.handle({ op: "start", version: "0.1.77" })), "not_newer");
    assert.deepEqual([s.calls, old.calls], [[], []]);
  } finally {
    s.clean();
    old.clean();
  }
});

test("起こした入れ替え役が終わるまで、次の start は busy", async () => {
  const s = setup();
  try {
    await s.ctl.handle({ op: "check" });
    assert.deepEqual(await s.ctl.handle({ op: "start", version: "0.1.78" }), { ok: true });
    assert.equal(code(await s.ctl.handle({ op: "start", version: "0.1.78" })), "busy");
    s.finish(1);
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(await s.ctl.handle({ op: "start", version: "0.1.78" }), { ok: true });
    assert.equal(s.calls.length, 2);
  } finally {
    s.clean();
  }
});

test("status.json が途中の state で pid が生きていれば busy、居なければ始められる", async () => {
  let live = true;
  const s = setup({ alive: () => live });
  try {
    writeFileSync(join(s.dir, "status.json"), JSON.stringify({ schema: 1, state: "stopping", pid: 4242 }));
    await s.ctl.handle({ op: "check" });
    assert.equal(code(await s.ctl.handle({ op: "start", version: "0.1.78" })), "busy");
    live = false;
    assert.deepEqual(await s.ctl.handle({ op: "start", version: "0.1.78" }), { ok: true });
  } finally {
    s.clean();
  }
});

test("check: findUpdate が無い・投げる・形が違う時は failed で、latestVersion を変えない", async () => {
  const none = setup({ findUpdate: undefined });
  const boom = setup({ findUpdate: async () => Promise.reject(new Error("署名が合わない")) });
  const bad = setup({ findUpdate: async () => ({ version: "0.1.78", binary: "rel/path", sha256: SHA }) });
  try {
    assert.equal(code(await none.ctl.handle({ op: "check" })), "failed");
    assert.deepEqual(await boom.ctl.handle({ op: "check" }), { ok: false, code: "failed", message: "署名が合わない" });
    assert.equal(code(await bad.ctl.handle({ op: "check" })), "failed");
    for (const x of [none, boom, bad]) {
      const st = (await x.ctl.handle({ op: "status" })) as { status: { latestVersion: unknown; checking: boolean } };
      assert.equal(st.status.latestVersion, null);
      assert.equal(st.status.checking, false);
    }
  } finally {
    none.clean();
    boom.clean();
    bad.clean();
  }
});

test("知らない op と object でない要求は bad_request", async () => {
  const s = setup();
  try {
    assert.equal(code(await s.ctl.handle({ op: "stop" })), "bad_request");
    assert.equal(code(await s.ctl.handle("status")), "bad_request");
  } finally {
    s.clean();
  }
});

test("既定の起こし方: 実際の process が引数と state dir を受け、status.json が run として読める", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bantou-update-linux-"));
  try {
    const script = join(dir, "stub.sh");
    writeFileSync(
      script,
      '#!/usr/bin/env bash\necho "args: $*"\nprintf \'{"schema":1,"state":"succeeded","to":"%s","pid":%s}\\n\' "$3" "$$" >"$BANTOU_UPDATE_STATE_DIR/status.json"\n',
    );
    const state = join(dir, "state");
    const ctl = createLinuxUpdateControl({ appVersion: "0.1.77", script, stateDir: state, findUpdate: async () => cand() });
    await ctl.handle({ op: "check" });
    assert.deepEqual(await ctl.handle({ op: "start", version: "0.1.78" }), { ok: true });
    const end = Date.now() + 5000;
    while (readRun(state) === null && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
    const st = (await ctl.handle({ op: "status" })) as { status: { run: { state: string; to: string } } };
    assert.equal(st.status.run.state, "succeeded");
    assert.equal(st.status.run.to, "0.1.78");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
