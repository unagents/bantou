// scripts/update-center.sh run as it is, in a made-up Mac (update-center-world.mjs): launchctl, codesign, hdiutil, ...
// are stand-ins, so no launchd job, no network and no real app is touched.
// Run: node --test packages/center-app/test/update-center.test.mjs (macOS only: PlistBuddy, plutil, bash 3.2)
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AUTHORITY, LABEL, NEW, OLD, SCRIPT, TOKEN, makeWorld, until, writeApp } from "./update-center-world.mjs";

const options = { skip: process.platform !== "darwin" && "macOS only", concurrency: 6 };
const BEFORE_STOP = ["downloading", "checking", "staging"];
const UP_TO_VERIFY = [...BEFORE_STOP, "stopping", "replacing", "starting", "verifying"];

// Runs `body` in a world where the old center is up.
async function inWorld(body) {
  const w = makeWorld();
  try {
    await w.boot();
    await body(w);
    assert.equal(w.read("unexpected"), "", "only known commands are called (no launchctl kickstart, no other job)");
  } finally {
    w.remove();
  }
}

// Nothing of a finished run is left: no lock, no dmg, no mount, no temporary file.
function assertClean(w, also = []) {
  const left = readdirSync(w.update).filter((f) => !["status.json", "log", "bak", ...also].includes(f));
  assert.deepEqual(left, []);
  assert.equal(w.read("mounts"), "");
}

// The run stopped before the center was touched.
function assertUntouched(w) {
  assert.deepEqual(w.bootouts(), [], "the center was not stopped");
  assert.deepEqual(w.calls("open"), []);
  assert.deepEqual(w.calls("mv"), []);
  assert.equal(w.versionOf(w.app), OLD);
  assert.match(w.read("job"), /^running\|/);
}

const group = (name, cases) => test(name, options, (t) => Promise.all(cases.map(([title, body]) => t.test(title, () => inWorld(body)))));

// ---- checks before the stop ----

const release = (w) => w.at("release/bantou-center.app");
const resign = (app, signature) => writeFileSync(join(app, "Contents/signature"), signature + "\n");
const edit = (w, file, from, to) => writeFileSync(w.at(file), w.read(file).replace(from, to));
const URL_ERROR = /GitHub の release の物でない/;
const badUrl = (url) => [(w) => (w.args.url = url), URL_ERROR];

// title: [what is wrong, the message, "changed" when the app or the job of the world is not as assertUntouched wants it]
const REFUSED = {
  // arguments
  "no version": [(w) => delete w.args.version, /版の形/],
  "a version that is not X.Y.Z": [(w) => (w.args.version = "0.1.10-beta"), /版の形/],
  "a sha256 that is not 64 hex digits": [(w) => (w.args.sha256 = "abc"), /64 桁/],
  "an unknown argument": [(w) => (w.args.force = "1"), /知らない引数/],
  "http": badUrl("http://github.com/unagents/bantou/releases/download/v0.1.10/a.dmg"),
  "another host": badUrl("https://example.com/unagents/bantou/releases/download/v0.1.10/a.dmg"),
  "a host that only starts like GitHub": badUrl("https://github.com.example.com/unagents/bantou/releases/download/v0.1.10/a.dmg"),
  "a user part before the host": badUrl("https://github.com@example.com/unagents/bantou/releases/download/v0.1.10/a.dmg"),
  "another repository": badUrl("https://github.com/someone/bantou/releases/download/v0.1.10/a.dmg"),
  "a path that climbs out of the release": badUrl("https://github.com/unagents/bantou/releases/download/../a.dmg"),
  "a file that is not a dmg": badUrl("https://github.com/unagents/bantou/releases/download/v0.1.10/a.tar.gz"),
  // the release
  "the same version as now": [(w) => (w.args.version = OLD), /より新しくない/],
  "an older version": [(w) => (w.args.version = "0.1.8"), /より新しくない/],
  "a download that fails": [(w) => w.set("curl-fails"), /dmg を取れない（curl の exit 22）/],
  "another sha256": [(w) => (w.args.sha256 = "0".repeat(64)), /sha256 が違う/],
  "a dmg that cannot be mounted": [(w) => w.set("attach-fails"), /mount できない/],
  "a dmg mounted writable": [(w) => w.set("mounted-writable"), /読み取り専用/],
  "a dmg without the app": [(w) => rmSync(release(w), { recursive: true }), /dmg に bantou-center.app が無い/],
  "a dmg that holds another version": [(w) => writeApp(release(w), "0.1.11"), /dmg の .*版が 0\.1\.11（0\.1\.10 のはず）/],
  "a dmg app with another bundle identifier": [(w) => writeApp(release(w), NEW, { identifier: "x.y" }), /CFBundleIdentifier/],
  "a dmg app whose signature is broken": [(w) => resign(release(w), `broken|${AUTHORITY}|${LABEL}`), /dmg の .*--deep --strict/],
  "a dmg app signed by another identity": [(w) => resign(release(w), `valid|${AUTHORITY} 2|${LABEL}`), /dmg の .*Authority/],
  "a dmg app signed for another identifier": [(w) => resign(release(w), `valid|${AUTHORITY}|${LABEL}.x`), /dmg の .*Identifier/],
  "a dmg app without the center": [(w) => rmSync(join(release(w), "Contents/MacOS/bantou-center")), /MacOS\/bantou-center が無い/],
  "a dmg app without the launchd plist": [(w) => rmSync(join(release(w), `Contents/Library/LaunchAgents/${LABEL}.plist`)), /\.plist が無い/],
  // the app that runs now
  "a current app whose version cannot be read": [(w) => edit(w, "Apps/bantou-center.app/Contents/Info.plist", OLD, "dev"), /版が読めない/, "changed"],
  "a current app with a broken signature": [(w) => resign(w.app, `broken|${AUTHORITY}|${LABEL}`), /戻す先に使えない/],
  "no config": [(w) => rmSync(w.at("share/center-server.json")), /center-server\.json が読めない/],
  "no token": [(w) => writeFileSync(w.at("share/center-server.json"), "{}"), /token が無い/],
  "a job that does not run": [(w) => writeFileSync(w.at("job"), "waiting|\n"), /job が running でない/, "changed"],
  "no job": [(w) => rmSync(w.at("job")), /launchd に .* が無い/, "changed"],
  "nobody on the port": [(w) => rmSync(w.at("listener")), /listener が居ない/],
  "a listener that is not the job's child": [(w) => edit(w, "procs", "900011 900010", "900011 1"), /job の子でない/],
  "a center that runs from a replaced file": [(w) => edit(w, "procs", /^900011 900010 \d+/m, "900011 900010 1"), /今の .* の物でない/],
  "an app that runs from a replaced file": [(w) => edit(w, "procs", /^900010 1 \d+/m, "900010 1 1"), /今の .* の物でない/],
  "a center that lets anyone in": [(w) => writeFileSync(w.at("answer"), "open-access"), /401 \+ Bearer でない/],
  "a 401 that is not the center's": [(w) => writeFileSync(w.at("answer"), "no-bearer"), /401 \+ Bearer でない/],
  "a token the center refuses": [(w) => writeFileSync(w.at("answer"), "token-refused"), /token で \/graphql が通らない/],
  "a desktop that runs its own center": [
    (w) => writeFileSync(w.at("procs"), `${w.read("procs")}900900 1 5 ${w.at("Apps")}/bantou.app/Contents/MacOS/bantou-center x/bantou-center\n`),
    /desktop の center が動いている/,
  ],
  // the disk
  "too little space": [(w) => w.set("free-mb", "499"), /空きが足りない（499MB/],
  "an app that may not be replaced": [(w) => execFileSync("/bin/chmod", ["555", w.app]), /置き換える権限が無い/],
  "a folder that may not be written": [(w) => execFileSync("/bin/chmod", ["555", w.at("Apps")]), /置き換える権限が無い/],
  // the copy
  "a copy that fails": [(w) => w.set("ditto", "fails"), /copy できない/],
  "a copy with a broken signature": [(w) => w.set("ditto", "breaks-signature"), /stage の app の署名/],
  "a copy with another version": [(w) => w.set("ditto", "breaks-version"), /stage の app の版/],
  "a quarantine that stays": [(w) => w.set("quarantine-stays"), /quarantine/],
  "a lock someone else took": [(w) => w.set("ditto", "steals-lock"), /lock を別の process に取られた/],
};

group("a check that fails ends the update before the center is stopped", Object.entries(REFUSED).map(([title, [arrange, message, changed]]) => [title, async (w) => {
  arrange(w);
  const before = w.read("job");
  const r = await w.run();
  execFileSync("/bin/chmod", ["755", w.at("Apps"), w.app]); // so the world can be removed
  assert.equal(r.code, 1);
  const s = w.status();
  assert.equal(s.state, "failed");
  assert.match(s.message, message);
  assert.deepEqual(w.states().slice(0, -1), BEFORE_STOP.slice(0, w.states().length - 1));
  if (!changed) assertUntouched(w);
  for (const did of [w.bootouts(), w.calls("open"), w.calls("mv")]) assert.deepEqual(did, []);
  assert.equal(w.read("job"), before);
  assert.deepEqual(w.baks(), []);
  assertClean(w, w.read("set/ditto") === "steals-lock" ? ["lock"] : []);
}]));

group("a missing app", [["the message says where an interrupted update left it", async (w) => {
  rmSync(w.app, { recursive: true });
  assert.equal((await w.run()).code, 1);
  assert.equal(w.status().state, "failed");
  assert.equal(w.status().from, "");
  assert.ok(w.status().message.includes(join(w.update, "bak")));
  assert.deepEqual(w.bootouts(), []);
}]]);

// ---- success ----

group("a successful update", [
  ["goes through every state, in the order of the steps", async (w) => {
    w.args.working = 'alpha,be "ta\\,日本語 の名前,,tab\there';
    const t0 = Math.floor(Date.now() / 1000) * 1000;
    const run = w.start();
    assert.equal((await run.done).code, 0);
    assert.deepEqual(w.states(), [...UP_TO_VERIFY, "succeeded"]);
    const s = w.status();
    assert.deepEqual(Object.keys(s), ["schema", "state", "from", "to", "startedAt", "updatedAt", "pid", "message", "workingSessions"]);
    assert.deepEqual([s.schema, s.state, s.from, s.to, s.pid, s.message], [1, "succeeded", OLD, NEW, run.pid, ""]);
    assert.deepEqual(s.workingSessions, ["alpha", 'be "ta\\', "日本語 の名前", "tab here"]);
    for (const at of [s.startedAt, s.updatedAt]) assert.match(at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
    assert.ok(Date.parse(s.startedAt) >= t0 && Date.parse(s.updatedAt) >= Date.parse(s.startedAt));
    // what status.json held when each step ran
    const stateAt = (cmd, args = "") => [...new Set(w.calls(cmd).filter((c) => c[2].includes(args)).map((c) => c[0]))];
    assert.deepEqual(stateAt("curl", "https://github.com/"), ["downloading"]);
    assert.deepEqual(stateAt("hdiutil", "attach"), ["checking"]);
    assert.deepEqual(stateAt("ditto"), ["staging"]);
    assert.deepEqual(stateAt("launchctl", "bootout"), ["stopping"]);
    assert.deepEqual(stateAt("mv"), ["replacing"]);
    assert.deepEqual(stateAt("open"), ["starting"]);
    // the order of what changes something
    const steps = w.calls().filter((c) => ["ditto", "mv", "open"].includes(c[1]) || c[2].startsWith("bootout")).map((c) => c[1]);
    assert.deepEqual(steps, ["ditto", "launchctl", "mv", "mv", "open"]);
    assert.equal(w.versionOf(w.app), NEW);
    assert.equal(w.baks().length, 1);
    assert.equal(w.versionOf(join(w.update, "bak", w.baks()[0], "bantou-center.app")), OLD);
    assertClean(w);
  }],
  ["downloads over https only, redirects included, without the user's curlrc", async (w) => {
    assert.equal((await w.run()).code, 0);
    const [, , args] = w.calls("curl").find((c) => c[2].includes("https://github.com/"));
    assert.match(args, /^-q /);
    assert.match(args, /--proto =https --proto-redir =https/);
    assert.ok(args.endsWith(` ${w.args.url}`));
  }],
  ["the token is in no argument, log or status", async (w) => {
    assert.equal((await w.run()).code, 0);
    assert.ok(w.calls("curl").some((c) => c[2].includes("-H @-")));
    for (const text of [w.read("trace"), w.log(), JSON.stringify(w.status())]) assert.ok(!text.includes(TOKEN));
    for (const f of ["log", "status.json"]) assert.equal(statSync(join(w.update, f)).mode & 0o077, 0);
  }],
  ["without a token in the config, the center's own one is used", async (w) => {
    writeFileSync(w.at("share/center-server.json"), "{}");
    writeFileSync(w.at("share/internal-token"), TOKEN + "\n");
    assert.equal((await w.run()).code, 0);
  }],
  ["the port is the config's when none is given", async (w) => {
    delete w.env.BANTOU_UPDATE_PORT;
    writeFileSync(w.at("share/center-server.json"), JSON.stringify({ token: TOKEN, port: 17910 }));
    assert.equal((await w.run()).code, 0);
  }],
  ["a first spawn that fails (Launch Constraint Violation, copy_bundle_path) is not a failure", async (w) => {
    w.set(`start.${NEW}`, "late");
    w.env.BANTOU_UPDATE_TIMEOUT = "20";
    assert.equal((await w.run()).code, 0);
    assert.deepEqual(w.states(), [...UP_TO_VERIFY, "succeeded"]);
    assert.match(w.log(), /記録だけ.*copy_bundle_path/);
  }],
  ["the app is opened without the XPC_SERVICE_NAME of the job", async (w) => {
    assert.equal(w.env.XPC_SERVICE_NAME, LABEL);
    assert.equal((await w.run()).code, 0);
    assert.equal(w.read("open-env"), "unset\n");
  }],
  ["the script file may be overwritten while it runs", async (w) => {
    w.set("overwrite-script");
    assert.equal((await w.run()).code, 0);
    assert.ok(w.read("update-center.sh").startsWith("echo overwritten"));
    assert.ok(!w.log().includes("overwritten"));
    assert.equal(w.status().state, "succeeded");
  }],
  ["the last two replaced apps are kept", async (w) => {
    for (const d of ["20200101-000000", "20210101-000000", "20220101-000000"]) writeApp(join(w.update, "bak", d, "bantou-center.app"), "0.0.1");
    mkdirSync(join(w.update, "bak", "20230101-000000")); // left by an update that died: no app in it
    assert.equal((await w.run()).code, 0);
    assert.equal(w.baks().length, 2);
    assert.equal(w.baks()[0], "20220101-000000");
    assert.equal(w.versionOf(join(w.update, "bak", w.baks()[1], "bantou-center.app")), OLD);
  }],
  ["a messenger that does not connect is told, not rolled back", async (w) => {
    w.set("messenger", "fails");
    assert.equal((await w.run()).code, 0);
    assert.equal(w.status().state, "succeeded");
    assert.match(w.status().message, /ローカルネットワーク/);
    assert.equal(w.versionOf(w.app), NEW);
  }],
  ["a center without a messenger succeeds without a message", async (w) => {
    w.set("messenger", "none");
    assert.equal((await w.run()).code, 0);
    assert.deepEqual([w.status().state, w.status().message], ["succeeded", ""]);
  }],
]);

// ---- after the stop ----

// The old app is back, and (unless told otherwise) was opened and runs.
function assertRolledBack(w, message) {
  const s = w.status();
  assert.equal(s.state, "rolled_back");
  assert.match(s.message, message);
  assert.match(s.message, /前の版（0\.1\.9）に戻した/);
  assert.deepEqual(w.states().slice(-2), ["rolling_back", "rolled_back"]);
  assert.equal(w.versionOf(w.app), OLD);
  assert.match(w.read("job"), /^running\|/);
  assert.deepEqual(w.baks(), [], "the old app is not in bak any more");
  assertClean(w, ["stage"]);
}

const NOT_UP = {
  "nothing": /job が running でない/,
  "spawn-failed": /job が running でない/,
  "no-listener": /listener が居ない/,
  "not-child": /job の子でない/,
  "other-center": /の物でない/,
  "other-app": /の物でない/,
  "other-version": /の版が 9\.9\.9/,
  "no-handoff": /launchd の job に任せた行が無い/,
  "open-access": /401 \+ Bearer でない/,
  "no-bearer": /401 \+ Bearer でない/,
  "token-refused": /200 にならない/,
};
group("a new center that does not come up is replaced by the old one", Object.entries(NOT_UP).map(([kind, message]) => [kind, async (w) => {
  w.set(`start.${NEW}`, kind);
  assert.equal((await w.run()).code, 1);
  assert.deepEqual(w.states(), [...UP_TO_VERIFY, "rolling_back", "rolled_back"]);
  assertRolledBack(w, message);
  assert.match(w.status().message, /2 秒の内に/);
  assert.equal(w.calls("open").length, 2);
  assert.ok(existsSync(join(w.update, "stage/bantou-center.app")), "the new app is kept to look at");
}]));

async function withProcess(body) {
  const p = spawn("/bin/sleep", ["60"], { stdio: "ignore" });
  const gone = new Promise((r) => p.on("exit", (_, signal) => r(signal)));
  try {
    await body(p.pid, gone);
  } finally {
    p.kill("SIGKILL");
  }
}

group("a step that fails after the stop is rolled back", [
  ["a bootout that stops nothing: the old center is left as it is", async (w) => {
    w.set("bootout", "stuck");
    assert.equal((await w.run()).code, 1);
    assert.deepEqual(w.states(), [...BEFORE_STOP, "stopping", "rolling_back", "rolled_back"]);
    assertRolledBack(w, /job が在る/);
    assert.equal(w.bootouts().length, 1);
    assert.deepEqual(w.calls("open"), []);
    assert.deepEqual(w.calls("mv"), []);
  }],
  ...["app-left", "center-left"].map((kind) => [`${kind}: the process is stopped, the old app opened`, (w) => withProcess(async (pid, gone) => {
    w.set("left-pid", String(pid));
    w.set("bootout", kind);
    assert.equal((await w.run()).code, 1);
    assert.equal(await gone, "SIGTERM");
    assertRolledBack(w, /終わらない/);
    assert.deepEqual(w.calls("mv"), []);
  })]),
  ["the process of an app in another place is left alone", (w) => withProcess(async (pid) => {
    writeFileSync(w.at("procs"), `${w.read("procs")}${pid} 1 5 /elsewhere/bantou-center.app/Contents/MacOS/bantou-center-app Contents/MacOS/bantou-center-app\n`);
    w.set(`start.${NEW}`, "nothing");
    assert.equal((await w.run()).code, 1);
    assertRolledBack(w, /job が running でない/);
    process.kill(pid, 0);
  })],
  ["a desktop that starts its own center", async (w) => {
    w.set("bootout", "desktop-starts");
    assert.equal((await w.run()).code, 1);
    assertRolledBack(w, /desktop が自分の center を起こした/);
  }],
  ["the old app cannot be moved away", async (w) => {
    w.set("mv-fails", `${w.app} -> */bak/*\n`);
    assert.equal((await w.run()).code, 1);
    assert.deepEqual(w.states(), [...BEFORE_STOP, "stopping", "replacing", "rolling_back", "rolled_back"]);
    assertRolledBack(w, /退避できない/);
  }],
  ["the new app cannot be put in place", async (w) => {
    w.set("mv-fails", `*/stage/* -> ${w.app}\n`);
    assert.equal((await w.run()).code, 1);
    assertRolledBack(w, /置けない/);
  }],
  ["the new app is broken once in place", async (w) => {
    w.set("mv-breaks-signature");
    assert.equal((await w.run()).code, 1);
    assertRolledBack(w, /入れ替えた .* の署名/);
    assert.equal(w.calls("open").length, 1);
  }],
  ["the new app cannot be opened", async (w) => {
    w.set("open-fails", NEW);
    assert.equal((await w.run()).code, 1);
    assert.deepEqual(w.states(), [...BEFORE_STOP, "stopping", "replacing", "starting", "rolling_back", "rolled_back"]);
    assertRolledBack(w, /open できない/);
  }],
]);

// ---- a rollback that fails ----

function assertNotRolledBack(w, message) {
  const s = w.status();
  assert.equal(s.state, "rollback_failed");
  assert.deepEqual(w.states().slice(-2), ["rolling_back", "rollback_failed"]);
  assert.match(s.message, message);
  assert.ok(s.message.includes(join(w.update, "log")));
  assert.match(w.log(), /手で戻す/);
  assertClean(w, ["stage"]);
}
group("a rollback that fails is told, with the way to do it by hand", [
  ["the old center does not come up either", async (w) => {
    w.set(`start.${NEW}`, "nothing");
    w.set(`start.${OLD}`, "spawn-failed");
    assert.equal((await w.run()).code, 1);
    assertNotRolledBack(w, /0\.1\.10 の center が 2 秒の内に.*戻せない: 0\.1\.9 の center が 2 秒の内に/);
    assert.equal(w.versionOf(w.app), OLD);
  }],
  ["the old app cannot be opened", async (w) => {
    w.set(`start.${NEW}`, "nothing");
    w.set("open-fails", OLD);
    assert.equal((await w.run()).code, 1);
    assertNotRolledBack(w, /戻せない: .*open できない/);
  }],
  ["the new app cannot be moved away: the old one stays in bak", async (w) => {
    w.set(`start.${NEW}`, "nothing");
    w.set("mv-fails", `${w.app} -> */stage/*\n`);
    assert.equal((await w.run()).code, 1);
    assertNotRolledBack(w, /戻せない: .*退けられない/);
    assert.equal(w.versionOf(join(w.update, "bak", w.baks()[0], "bantou-center.app")), OLD);
  }],
  ["the old app cannot be put back: it stays in bak", async (w) => {
    w.set(`start.${NEW}`, "nothing");
    w.set("mv-fails", `*/bak/* -> ${w.app}\n`);
    assert.equal((await w.run()).code, 1);
    assertNotRolledBack(w, /戻せない: 退避した app を/);
    assert.equal(w.versionOf(join(w.update, "bak", w.baks()[0], "bantou-center.app")), OLD);
  }],
  ["another process took the port", async (w) => {
    w.set("bootout", "port-taken");
    assert.equal((await w.run()).code, 1);
    assertNotRolledBack(w, /port 17910 が 2 秒で空かない（\/opt\/other\/server）.*戻せない: port 17910 が空いていない/);
    assert.deepEqual(w.calls("open"), []);
  }],
]);

// ---- stopped from outside ----

const stateIs = (w, state) => () => existsSync(join(w.update, "status.json")) && w.status().state === state;

const isAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

group("a signal to the script", [
  ...["SIGTERM", "SIGHUP"].map((signal) => [`${signal} in the download: failed at once, curl ended, the center untouched`, async (w) => {
    w.set("curl-hold"); // curl does not end by itself
    const run = w.start();
    await until("the download", () => w.read("curl-started").trim());
    const curl = Number(w.read("curl-started"));
    assert.ok(isAlive(curl));
    run.kill(signal);
    let end;
    run.done.then((r) => (end = r));
    await until("the end", () => end, 8000);
    assert.equal(end.code, 130);
    assert.ok(!isAlive(curl), "curl is not left running");
    assert.equal(w.status().state, "failed");
    assert.match(w.status().message, /途中で止められた/);
    assertUntouched(w);
    assertClean(w);
  }]),
  ["while the dmg is being mounted: waits for the mount and takes it off", async (w) => {
    w.set("slow", "checking hdiutil 1\n");
    const run = w.start();
    await until("the mount", () => w.calls("hdiutil").length);
    run.kill("SIGTERM");
    assert.equal((await run.done).code, 130);
    assert.equal(w.status().state, "failed");
    assert.deepEqual(w.calls("hdiutil").map((c) => c[2].split(" ")[0]), ["attach", "detach"]);
    assertClean(w);
  }],
  ["after the stop: rolled back, also when it comes again", async (w) => {
    w.set(`start.${NEW}`, "nothing");
    w.env.BANTOU_UPDATE_TIMEOUT = "30";
    const run = w.start();
    await until("verifying", stateIs(w, "verifying"));
    run.kill("SIGTERM");
    await until("rolling back", () => w.states().includes("rolling_back"));
    run.kill("SIGTERM");
    assert.equal((await run.done).code, 130);
    assertRolledBack(w, /途中で止められた/);
  }],
]);

// ---- updatedAt while a step takes long ----
// The center and the app call a run stopped when updatedAt is older than 10 minutes.

// Reads status.json all the time while the script runs: every different text, in order (a half-written one throws).
async function watch(w, run) {
  const seen = [];
  let end;
  run.done.then((r) => (end = r));
  while (!end) {
    const text = w.read("share/center-update/status.json");
    if (text && text !== seen.at(-1)?.text) seen.push({ text, ...JSON.parse(text) });
    await new Promise((r) => setTimeout(r, 4));
  }
  return { code: end.code, seen };
}
const runsOf = (list) => list.filter((x, i) => x !== list[i - 1]);
const ORDER = [...UP_TO_VERIFY, "rolling_back", "succeeded", "rolled_back"];

// `times`: how often updatedAt was renewed within a state, at least. Nothing else of the report changes with it.
function assertBeats(seen, times) {
  const order = runsOf(seen.map((s) => s.state)).map((s) => ORDER.indexOf(s));
  assert.deepEqual(order, [...new Set(order)].sort((a, b) => a - b), "the state never goes back");
  const at = seen.map((s) => Date.parse(s.updatedAt));
  assert.deepEqual(at, [...at].sort((a, b) => a - b));
  for (const [state, n] of Object.entries(times)) {
    const in_ = seen.filter((s) => s.state === state);
    assert.ok(in_.length - 1 >= n, `${state}: renewed ${in_.length - 1} times`);
    assert.equal(new Set(in_.map(({ text, updatedAt, ...rest }) => JSON.stringify(rest))).size, 1);
  }
}

group("updatedAt is renewed while a step takes long", [
  ["the download, the checks, the copy and the wait for the new center; the state never goes back", async (w) => {
    w.env.BANTOU_UPDATE_BEAT = "1";
    w.env.BANTOU_UPDATE_TIMEOUT = "30";
    w.args.working = "alpha,beta";
    w.set("slow", "downloading curl 3.5\nchecking hdiutil 2.5\nchecking codesign 1.5\nstaging ditto 2.5\n");
    w.set(`start.${NEW}`, "late");
    w.set("late-looks", "25");
    const { code, seen } = await watch(w, w.start());
    assert.equal(code, 0);
    assertBeats(seen, { downloading: 2, checking: 2, staging: 1, verifying: 1 });
  }],
  ["the rollback, with its reason", async (w) => {
    w.env.BANTOU_UPDATE_BEAT = "1";
    w.env.BANTOU_UPDATE_TIMEOUT = "20";
    w.set("open-fails", NEW);
    w.set("slow", "rolling_back codesign 1.5\n");
    w.set(`start.${OLD}`, "late");
    w.set("late-looks", "25");
    const { code, seen } = await watch(w, w.start());
    assert.equal(code, 1);
    assertBeats(seen, { rolling_back: 2 });
    assert.match(seen.find((s) => s.state === "rolling_back").message, /open できない/);
    assert.equal(seen.at(-1).state, "rolled_back");
    assert.equal(seen.filter((s) => s.state === "rolled_back").length, 1);
  }],
  ["not after the result: its time stays while the messenger is waited for", async (w) => {
    w.env.BANTOU_UPDATE_BEAT = "1";
    w.env.BANTOU_UPDATE_TIMEOUT = "4";
    w.set("messenger", "none");
    const { code, seen } = await watch(w, w.start());
    assert.equal(code, 0);
    assert.equal(seen.filter((s) => s.state === "succeeded").length, 1);
  }],
  ["once a minute when no other interval is given; a step that ends is not waited for", async (w) => {
    w.set("slow", "downloading curl 2.5\n");
    const t0 = Date.now();
    const { code, seen } = await watch(w, w.start());
    assert.equal(code, 0);
    assert.ok(Date.now() - t0 < 40000);
    assert.equal(seen.filter((s) => s.state === "downloading").length, 1);
  }],
]);

// ---- the lock ----

const startOf = (pid) => execFileSync("/bin/ps", ["-o", "lstart=", "-p", String(pid)], { env: { LC_ALL: "C", TZ: "UTC" } }).toString().trim().replace(/\s+/g, " ");
const writeLock = (w, text) => {
  mkdirSync(w.update, { recursive: true });
  writeFileSync(join(w.update, "lock"), text);
};

group("one update at a time", [
  ["a second one is refused and changes nothing, the first one goes on", async (w) => {
    w.set("curl-hold");
    const first = w.start();
    await until("the download", () => w.read("curl-started"));
    const held = readFileSync(join(w.update, "status.json"), "utf8");
    let second;
    w.run().then((r) => (second = r));
    await until("the refusal", () => second);
    assert.equal(second.code, 3);
    assert.match(second.out, /別の更新が動いている/);
    assert.equal(readFileSync(join(w.update, "status.json"), "utf8"), held);
    assert.equal(w.status().pid, first.pid);
    assertUntouched(w);
    w.unset("curl-hold");
    assert.equal((await first.done).code, 0);
    assert.deepEqual([w.status().state, w.status().pid], ["succeeded", first.pid]);
    assert.equal(w.bootouts().length, 1);
    assertClean(w);
  }],
  ["the lock of an update that was killed is taken over", async (w) => {
    w.set("curl-hold");
    const first = w.start();
    await until("the download", () => w.read("curl-started"));
    first.kill("SIGKILL");
    await first.done;
    assert.equal(w.status().state, "downloading");
    assert.ok(readFileSync(join(w.update, "lock"), "utf8").startsWith(`${first.pid}\n`));
    w.unset("curl-hold");
    const second = w.start();
    assert.equal((await second.done).code, 0);
    assert.deepEqual([w.status().state, w.status().pid], ["succeeded", second.pid]);
    assertClean(w);
  }],
  ["what a killed update left mounted and staged is removed", async (w) => {
    mkdirSync(join(w.update, "dl/mnt"), { recursive: true });
    writeApp(join(w.update, "stage/bantou-center.app"), "0.0.1");
    writeFileSync(w.at("mounts"), `/dev/disk99s1 on ${join(w.update, "dl/mnt")} (hfs, read-only)\n`);
    assert.equal((await w.run()).code, 0);
    assert.equal(w.versionOf(w.app), NEW);
    assertClean(w);
  }],
  ["a dmg a killed update left mounted, that cannot be unmounted, ends the update before the stop", async (w) => {
    mkdirSync(join(w.update, "dl/mnt"), { recursive: true });
    writeFileSync(w.at("mounts"), `/dev/disk99s1 on ${join(w.update, "dl/mnt")} (hfs, read-only)\n`);
    w.set("detach-fails");
    assert.equal((await w.run()).code, 1);
    assert.equal(w.status().state, "failed");
    assert.match(w.status().message, /前の更新の dmg を外せない/);
    assertUntouched(w);
  }],
  ["a lock whose owner is alive is respected", async (w) => {
    writeLock(w, `${process.pid}\n${startOf(process.pid)}\n`);
    assert.equal((await w.run()).code, 3);
    assert.ok(!existsSync(join(w.update, "status.json")));
    assertUntouched(w);
  }],
  ["a lock whose pid now is another process (after a restart) is taken over", async (w) => {
    writeLock(w, `${process.pid}\nThu Jan 1 00:00:00 2026\n`);
    assert.equal((await w.run()).code, 0);
    assertClean(w);
  }],
  ["an empty lock is taken over", async (w) => {
    writeLock(w, "");
    assert.equal((await w.run()).code, 0);
    assertClean(w);
  }],
  ["a guard left by a process that died while it took a lock over does not block for good", async (w) => {
    writeLock(w, "");
    mkdirSync(join(w.update, "lock.guard"));
    utimesSync(join(w.update, "lock.guard"), 1700000000, 1700000000);
    assert.equal((await w.run()).code, 0);
    assertClean(w);
  }],
  ["of many that find a dead lock at once, one runs", async (w) => {
    writeLock(w, "99999999\nThu Jan 1 00:00:00 2026\n");
    w.set("curl-hold");
    const runs = Array.from({ length: 8 }, () => w.start());
    const codes = [];
    for (const r of runs) r.done.then((d) => codes.push(d.code));
    await until("seven refusals", () => codes.length === 7);
    w.unset("curl-hold");
    await Promise.all(runs.map((r) => r.done));
    assert.deepEqual(codes.sort(), [0, 3, 3, 3, 3, 3, 3, 3]);
    assert.equal(w.bootouts().length, 1);
    assertClean(w);
  }],
]);

// ---- the text of the script ----

test("without the test variables, the script works on the real center", () => {
  const text = readFileSync(SCRIPT, "utf8");
  for (const line of [
    'LABEL="${BANTOU_UPDATE_LABEL:-jp.grrow.bantou-center}"',
    'APP="${BANTOU_UPDATE_APP:-/Applications/bantou-center.app}"',
    'CONFIG="${BANTOU_UPDATE_CONFIG:-${HOME}/.local/share/bantou/center-server.json}"',
    'STATE_DIR="${BANTOU_UPDATE_STATE_DIR:-${HOME}/.local/share/bantou/center-update}"',
    'PORT="${BANTOU_UPDATE_PORT:-}"',
    'TIMEOUT="${BANTOU_UPDATE_TIMEOUT:-120}"',
    'BEAT="${BANTOU_UPDATE_BEAT:-60}"',
    "|| PORT=7910",
  ]) assert.ok(text.includes(line), line);
  const code = text.split("\n").filter((l) => !/^\s*(#|say )/.test(l)).join("\n");
  assert.doesNotMatch(code, /kickstart|sudo/);
  assert.ok(statSync(SCRIPT).mode & 0o100);
});

test("no variable is followed by a full-width character (bash 3.2 reads it as part of the name)", () => {
  assert.deepEqual(readFileSync(SCRIPT, "utf8").split("\n").filter((l) => /\$[A-Za-z_]\w*[^\x00-\x7f]/.test(l)), []);
});

test("the app still writes the lines the script waits for", () => {
  const src = (f) => readFileSync(new URL(`../src-tauri/src/${f}`, import.meta.url), "utf8");
  assert.ok(src("login_item.rs").includes('log::line("launchd に載せ直した")'));
  assert.ok(src("lib.rs").includes('"launchd の instance が動いている'));
  assert.ok(src("log.rs").includes('format!("[{secs}] {msg}")') && src("log.rs").includes('join("center-app.log")'));
});
