// update-center-linux.sh over a made-up host: a bin dir, a stand-in supervisord (fake-supervisord.sh), a state dir.
// Nothing here reaches a real supervisord, systemd or /opt/bantou. Run: node --test packages/center/linux/test/
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../update-center-linux.sh", import.meta.url));
const FAKE = fileURLToPath(new URL("./fake-supervisord.sh", import.meta.url));
const OLD = "center old\n";
const NEW = "center new\n";
const sha = (s) => createHash("sha256").update(s).digest("hex");

function makeWorld(t, extraEnv = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "update-center-linux-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const at = (...p) => join(root, ...p);
  for (const d of ["bin", "state", "sup"]) mkdirSync(at(d));
  writeFileSync(at("bin/bantou-center"), OLD, { mode: 0o755 });
  copyFileSync(FAKE, at("bin/supervisord"));
  chmodSync(at("bin/supervisord"), 0o755);
  writeFileSync(at("sup/supervisord.conf"), "");
  writeFileSync(at("sv"), "Running\n");
  writeFileSync(at("trace"), "");
  const env = {
    PATH: process.env.PATH,
    HOME: root,
    BANTOU_UPDATE_BIN_DIR: at("bin"),
    BANTOU_UPDATE_HOME: root,
    BANTOU_UPDATE_CONF: at("sup/supervisord.conf"),
    BANTOU_UPDATE_STATE_DIR: at("state"),
    BANTOU_UPDATE_TIMEOUT: "3",
    BANTOU_UPDATE_SETTLE: "1",
    ...extraEnv,
  };
  return {
    at,
    run: (...args) => spawnSync("bash", [SCRIPT, ...args], { env, encoding: "utf8", timeout: 60000 }),
    binary: (text) => {
      writeFileSync(at("new"), text);
      return at("new");
    },
    status: () => JSON.parse(readFileSync(at("state/status.json"), "utf8")),
    target: () => readFileSync(at("bin/bantou-center"), "utf8"),
    sv: () => readFileSync(at("sv"), "utf8").trim(),
    actions: () => readFileSync(at("trace"), "utf8").split("\n").map((l) => l.split(" ").slice(3).join(" ")).filter((l) => l && !l.startsWith("status")),
  };
}

test("apply: replaces the binary, restarts the program and ends succeeded", (t) => {
  const w = makeWorld(t);
  const r = w.run("apply", "--version", "0.1.10", "--binary", w.binary(NEW), "--sha256", sha(NEW), "--working", "a,b");
  assert.equal(r.status, 0, r.stderr);
  const s = w.status();
  assert.equal(s.schema, 1);
  assert.equal(s.state, "succeeded");
  assert.equal(s.to, "0.1.10");
  assert.deepEqual(s.workingSessions, ["a", "b"]);
  assert.equal(w.target(), NEW);
  assert.equal(w.sv(), "Running");
  assert.deepEqual(w.actions(), ["stop center", "start center"]);
  assert.equal(existsSync(w.at("bin/.bantou-center.prev")), false);
  assert.equal(existsSync(w.at("bin/.bantou-center.stage")), false);
  assert.equal(readFileSync(w.at("bin/.bantou-center.bak"), "utf8"), OLD);
  assert.equal(existsSync(w.at("state/lock")), false);
  assert.equal(readFileSync(w.at("state/version"), "utf8").trim(), "0.1.10");
});

test("apply: the first update, with no state/version yet, prints no shell error", (t) => {
  const w = makeWorld(t);
  assert.equal(existsSync(w.at("state/version")), false);
  const r = w.run("apply", "--version", "0.1.10", "--binary", w.binary(NEW), "--sha256", sha(NEW));
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stderr, /No such file or directory/);
  assert.doesNotMatch(r.stderr, /state\/version/);
  assert.equal(w.status().state, "succeeded");
  assert.equal(readFileSync(w.at("state/version"), "utf8").trim(), "0.1.10");
});

test("apply: a wrong sha256 fails before the center is stopped", (t) => {
  const w = makeWorld(t);
  const r = w.run("apply", "--version", "0.1.10", "--binary", w.binary(NEW), "--sha256", sha("other"));
  assert.equal(r.status, 1);
  assert.equal(w.status().state, "failed");
  assert.equal(w.target(), OLD);
  assert.deepEqual(w.actions(), []);
  assert.equal(existsSync(w.at("state/lock")), false);
});

test("apply: a new binary that does not stay up is rolled back", (t) => {
  const w = makeWorld(t);
  const bad = "center bad\n";
  const r = w.run("apply", "--version", "0.1.10", "--binary", w.binary(bad), "--sha256", sha(bad));
  assert.equal(r.status, 1);
  assert.equal(w.status().state, "rolled_back");
  assert.equal(w.target(), OLD);
  assert.equal(w.sv(), "Running");
  assert.deepEqual(w.actions(), ["stop center", "start center", "stop center", "start center"]);
  assert.equal(existsSync(w.at("bin/.bantou-center.prev")), false);
  assert.equal(existsSync(w.at("state/lock")), false);
});

test("apply: refuses while another update holds the lock", (t) => {
  const w = makeWorld(t);
  writeFileSync(w.at("state/lock"), `${process.pid}\n\n`);
  const r = w.run("apply", "--version", "0.1.10", "--binary", w.binary(NEW), "--sha256", sha(NEW));
  assert.equal(r.status, 3);
  assert.equal(w.target(), OLD);
  assert.deepEqual(w.actions(), []);
  assert.equal(existsSync(w.at("state/status.json")), false);
});

test("apply: refuses while an interrupted update is not recovered", (t) => {
  const w = makeWorld(t);
  writeFileSync(w.at("bin/.bantou-center.prev"), OLD);
  const r = w.run("apply", "--version", "0.1.10", "--binary", w.binary(NEW), "--sha256", sha(NEW));
  assert.equal(r.status, 1);
  assert.equal(w.status().state, "failed");
  assert.deepEqual(w.actions(), []);
  assert.equal(readFileSync(w.at("bin/.bantou-center.prev"), "utf8"), OLD);
});

test("recover: an update that died after the swap is put back; a center that is Running is not stopped or started", (t) => {
  const w = makeWorld(t);
  writeFileSync(w.at("bin/.bantou-center.prev"), OLD, { mode: 0o755 });
  writeFileSync(w.at("bin/bantou-center"), NEW, { mode: 0o755 });
  writeFileSync(w.at("state/lock"), "999999\nMon Jan  1 00:00:00 2001\n");
  writeFileSync(w.at("state/status.json"), JSON.stringify({ schema: 1, state: "verifying", from: "0.1.9", to: "0.1.10", startedAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:01Z", pid: 999999, message: "", workingSessions: [] }));
  const r = w.run("recover");
  assert.equal(r.status, 0, r.stderr);
  const s = w.status();
  assert.equal(s.state, "rolled_back");
  assert.equal(s.from, "0.1.9");
  assert.equal(s.to, "0.1.10");
  assert.equal(s.startedAt, "2026-01-01T00:00:00Z");
  assert.equal(w.target(), OLD);
  assert.equal(existsSync(w.at("bin/.bantou-center.prev")), false);
  assert.deepEqual(w.actions(), []);
  assert.equal(existsSync(w.at("state/lock")), false);
});

test("recover: with nothing left over it changes nothing", (t) => {
  const w = makeWorld(t);
  const r = w.run("recover");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(existsSync(w.at("state/status.json")), false);
  assert.equal(w.target(), OLD);
  assert.equal(readFileSync(w.at("trace"), "utf8"), "");
});

test("apply: rollback retries a start that the supervisor refused once", (t) => {
  const w = makeWorld(t, { BANTOU_UPDATE_TIMEOUT: "12" });
  writeFileSync(w.at("refuse"), "1\n");
  const bad = "center bad\n";
  const r = w.run("apply", "--version", "0.1.10", "--binary", w.binary(bad), "--sha256", sha(bad));
  assert.equal(r.status, 1);
  assert.equal(w.status().state, "rolled_back");
  assert.equal(w.target(), OLD);
  assert.equal(w.sv(), "Running");
  assert.deepEqual(w.actions(), ["stop center", "start center", "stop center", "start center", "start center"]);
});

test("apply: rollback ends rollback_failed when the supervisor keeps refusing the start", (t) => {
  const w = makeWorld(t);
  writeFileSync(w.at("refuse"), "99\n");
  const bad = "center bad\n";
  const r = w.run("apply", "--version", "0.1.10", "--binary", w.binary(bad), "--sha256", sha(bad));
  assert.equal(r.status, 1);
  assert.equal(w.status().state, "rollback_failed");
  assert.equal(w.target(), OLD);
  assert.equal(w.sv(), "Stopped");
  const starts = w.actions().filter((a) => a === "start center").length;
  assert.ok(starts >= 2 && starts <= 6, `start center was called ${starts} times`);
});

test("apply: retries a start of the new binary that the supervisor refused once", (t) => {
  const w = makeWorld(t, { BANTOU_UPDATE_TIMEOUT: "12" });
  writeFileSync(w.at("refuse"), "1\n");
  const r = w.run("apply", "--version", "0.1.10", "--binary", w.binary(NEW), "--sha256", sha(NEW));
  assert.equal(r.status, 0, r.stderr);
  assert.equal(w.status().state, "succeeded");
  assert.equal(w.target(), NEW);
  assert.equal(w.sv(), "Running");
  assert.deepEqual(w.actions(), ["stop center", "start center", "start center"]);
});

function interrupted(w) {
  writeFileSync(w.at("bin/.bantou-center.prev"), OLD, { mode: 0o755 });
  writeFileSync(w.at("bin/bantou-center"), NEW, { mode: 0o755 });
  writeFileSync(w.at("sv"), "Stopped\n");
  writeFileSync(w.at("state/status.json"), JSON.stringify({ schema: 1, state: "starting", from: "0.1.9", to: "0.1.10", startedAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:01Z", pid: 999999, message: "", workingSessions: [] }));
}

test("recover: a stopped center is started on the old binary before rolled_back is written", (t) => {
  const w = makeWorld(t);
  interrupted(w);
  const r = w.run("recover");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(w.status().state, "rolled_back");
  assert.equal(w.target(), OLD);
  assert.equal(w.sv(), "Running");
  assert.deepEqual(w.actions(), ["start center"]);
  assert.equal(existsSync(w.at("state/lock")), false);
});

test("recover: ends rollback_failed when the old binary is back but the center cannot be started", (t) => {
  const w = makeWorld(t);
  interrupted(w);
  writeFileSync(w.at("refuse"), "99\n");
  const r = w.run("recover");
  assert.equal(r.status, 1);
  const s = w.status();
  assert.equal(s.state, "rollback_failed");
  assert.match(s.message, /center を起こせない/);
  assert.equal(w.target(), OLD);
  assert.equal(w.sv(), "Stopped");
  assert.ok(w.actions().filter((a) => a === "start center").length >= 1);
});

test("recover: ends rollback_failed when the old binary is back but the supervisor does not answer", (t) => {
  const w = makeWorld(t);
  interrupted(w);
  rmSync(w.at("sup/supervisord.conf"));
  const r = w.run("recover");
  assert.equal(r.status, 1);
  const s = w.status();
  assert.equal(s.state, "rollback_failed");
  assert.match(s.message, /前の binary には戻した/);
  assert.match(s.message, /監督が応答しない/);
  assert.equal(w.target(), OLD);
  assert.equal(existsSync(w.at("bin/.bantou-center.prev")), false);
  assert.deepEqual(w.actions(), []);
  assert.equal(existsSync(w.at("state/lock")), false);
});

// ---- recover-pre / recover-post (the two steps the systemd unit runs around supervisord) ----

test("recover-pre: puts the old binary back without calling the supervisor and leaves the check to recover-post", (t) => {
  const w = makeWorld(t);
  interrupted(w);
  const r = w.run("recover-pre");
  assert.equal(r.status, 0, r.stderr);
  const s = w.status();
  assert.equal(s.state, "rolling_back");
  assert.equal(s.from, "0.1.9");
  assert.equal(s.to, "0.1.10");
  assert.equal(w.target(), OLD);
  assert.equal(existsSync(w.at("bin/.bantou-center.prev")), false);
  assert.equal(readFileSync(w.at("state/recover-pending"), "utf8").trim(), sha(OLD));
  assert.equal(readFileSync(w.at("trace"), "utf8"), "");
  assert.equal(existsSync(w.at("state/lock")), false);
});

test("recover-post: after recover-pre, a center that is Running on the old binary ends rolled_back", (t) => {
  const w = makeWorld(t);
  interrupted(w);
  assert.equal(w.run("recover-pre").status, 0);
  writeFileSync(w.at("sv"), "Running\n");
  const r = w.run("recover-post");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(w.status().state, "rolled_back");
  assert.equal(w.target(), OLD);
  assert.equal(existsSync(w.at("state/recover-pending")), false);
  assert.deepEqual(w.actions(), []);
  assert.equal(existsSync(w.at("state/lock")), false);
  const again = w.run("recover-post");
  assert.equal(again.status, 0, again.stderr);
  assert.equal(w.status().state, "rolled_back");
});

test("recover-post: after recover-pre, a center that is not Running ends rollback_failed and fails the unit", (t) => {
  const w = makeWorld(t);
  interrupted(w);
  assert.equal(w.run("recover-pre").status, 0);
  const r = w.run("recover-post");
  assert.equal(r.status, 1);
  const s = w.status();
  assert.equal(s.state, "rollback_failed");
  assert.match(s.message, /前の binary には戻した/);
  assert.equal(w.target(), OLD);
  assert.equal(readFileSync(w.at("state/recover-pending"), "utf8").trim(), sha(OLD));
  assert.deepEqual(w.actions(), []);
  // a restart of the unit checks again and keeps failing while the center is down
  const again = w.run("recover-pre");
  assert.equal(again.status, 0, again.stderr);
  assert.equal(w.status().state, "rollback_failed");
  const again2 = w.run("recover-post");
  assert.equal(again2.status, 1);
  assert.equal(w.status().state, "rollback_failed");
  assert.equal(readFileSync(w.at("state/recover-pending"), "utf8").trim(), sha(OLD));
  // once the center is Running on the old binary the next start ends rolled_back and drops the mark
  writeFileSync(w.at("sv"), "Running\n");
  const ok = w.run("recover-post");
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(w.status().state, "rolled_back");
  assert.equal(existsSync(w.at("state/recover-pending")), false);
  assert.equal(existsSync(w.at("state/lock")), false);
});

test("recover-pre / recover-post: with nothing left over they change nothing", (t) => {
  const w = makeWorld(t);
  for (const cmd of ["recover-pre", "recover-post"]) {
    const r = w.run(cmd);
    assert.equal(r.status, 0, r.stderr);
  }
  assert.equal(existsSync(w.at("state/status.json")), false);
  assert.equal(existsSync(w.at("state/recover-pending")), false);
  assert.equal(w.target(), OLD);
  assert.equal(readFileSync(w.at("trace"), "utf8"), "");
});

test("recover-pre / recover-post: while another update holds the lock they exit 0 and touch nothing", (t) => {
  const w = makeWorld(t);
  interrupted(w);
  writeFileSync(w.at("state/lock"), `${process.pid}\n\n`);
  for (const cmd of ["recover-pre", "recover-post"]) {
    const r = w.run(cmd);
    assert.equal(r.status, 0, r.stderr);
  }
  assert.equal(w.target(), NEW);
  assert.equal(readFileSync(w.at("bin/.bantou-center.prev"), "utf8"), OLD);
  assert.equal(existsSync(w.at("state/recover-pending")), false);
  assert.equal(w.status().state, "starting");
  assert.equal(readFileSync(w.at("state/lock"), "utf8"), `${process.pid}\n\n`);
});
