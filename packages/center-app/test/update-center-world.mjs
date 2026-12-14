// A made-up Mac for scripts/update-center.sh: an app, a release, the center's files, and stand-ins for the commands
// (update-center-fakes.sh) that go first in PATH. Every value that names the real center is replaced: label, app, port,
// config, state dir, HOME.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const SCRIPT = fileURLToPath(new URL("../scripts/update-center.sh", import.meta.url));
const FAKES = fileURLToPath(new URL("./update-center-fakes.sh", import.meta.url));
const COMMANDS = ["launchctl", "codesign", "hdiutil", "ditto", "open", "curl", "lsof", "ps", "xattr", "df", "mount", "mv", "log", "sleep", "start-world"];

export const LABEL = "jp.grrow.test-center-update-helper";
export const OLD = "0.1.9";
export const NEW = "0.1.10";
export const TOKEN = "a-token-nobody-may-see";
export const AUTHORITY = "bantou code signing";
const PORT = "17910";

export function writeApp(dir, version, { signature = `valid|${AUTHORITY}|${LABEL}`, identifier = LABEL, legacyPtyWrapper = false } = {}) {
  mkdirSync(join(dir, "Contents/MacOS"), { recursive: true });
  mkdirSync(join(dir, "Contents/Library/LaunchAgents"), { recursive: true });
  writeFileSync(join(dir, "Contents/Info.plist"), `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${identifier}</string><key>CFBundleShortVersionString</key><string>${version}</string></dict></plist>
`);
  for (const f of ["bantou-center-app", "bantou-center", ...(legacyPtyWrapper ? ["bantou-pty-wrapper"] : [])]) writeFileSync(join(dir, "Contents/MacOS", f), `${f} ${version}`);
  writeFileSync(join(dir, `Contents/Library/LaunchAgents/${LABEL}.plist`), "");
  writeFileSync(join(dir, "Contents/signature"), signature + "\n");
}

export function makeWorld() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "update-center-")));
  const at = (...p) => join(root, ...p);
  for (const d of ["bin", "set", "home", "Apps", "share", "release"]) mkdirSync(at(d));
  for (const c of COMMANDS) symlinkSync(FAKES, at("bin", c));
  // the script runs from a copy, as the center-app does it
  copyFileSync(SCRIPT, at("update-center.sh"));
  chmodSync(at("update-center.sh"), 0o700);
  const app = at("Apps/bantou-center.app");
  const update = at("share/center-update");
  writeFileSync(at("app"), app);
  writeFileSync(at("vars"), Object.entries({ LABEL, PORT, CONFIG: at("share/center-server.json"), TOKEN, UPDATE: update, SCRIPT: at("update-center.sh") })
    .map(([k, v]) => `${k}='${v}'\n`).join(""));
  writeFileSync(at("share/center-server.json"), JSON.stringify({ workspace: "/w", token: TOKEN, remoteControl: null }));
  writeFileSync(at("release.dmg"), "the dmg");
  writeApp(app, OLD, { legacyPtyWrapper: true }); // 古い版の app には pty-wrapper が在る（入れ替えが通る事を保つ）
  writeApp(at("release/bantou-center.app"), NEW);

  const runs = [];
  const world = {
    root, at, app, update,
    env: {
      HOME: at("home"),
      PATH: `${at("bin")}:/usr/bin:/bin:/usr/sbin:/sbin`,
      XPC_SERVICE_NAME: LABEL, // as a child of the launchd job has it
      BANTOU_UPDATE_LABEL: LABEL,
      BANTOU_UPDATE_APP: app,
      BANTOU_UPDATE_PORT: PORT,
      BANTOU_UPDATE_STATE_DIR: update,
      BANTOU_UPDATE_CONFIG: at("share/center-server.json"),
      BANTOU_UPDATE_TIMEOUT: "2",
    },
    args: {
      version: NEW,
      url: `https://github.com/unagents/bantou/releases/download/v${NEW}/bantou_${NEW}_aarch64.dmg`,
      sha256: createHash("sha256").update("the dmg").digest("hex"),
    },
    argv: () => Object.entries(world.args).flatMap(([k, v]) => [`--${k}`, v]),
    set: (name, value = "") => writeFileSync(at("set", name), value),
    unset: (name) => rmSync(at("set", name), { force: true }),
    read: (p) => (existsSync(at(p)) ? readFileSync(at(p), "utf8") : ""),
    status: () => JSON.parse(readFileSync(join(update, "status.json"), "utf8")),
    log: () => readFileSync(join(update, "log"), "utf8"),
    /** The states in the order they were written. */
    states: () => [...world.log().matchAll(/^\S+ \S+ state: ([a-z_]+)/gm)].map((m) => m[1]),
    /** The calls of the stand-ins: [state in status.json at the call, command, arguments]. */
    calls: (cmd) => world.read("trace").split("\n").filter(Boolean).map((l) => l.split("|")).filter((c) => !cmd || c[1] === cmd),
    bootouts: () => world.calls("launchctl").filter((c) => c[2].startsWith("bootout")),
    versionOf: (dir) => /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]*)/.exec(readFileSync(join(dir, "Contents/Info.plist"), "utf8"))?.[1],
    baks: () => (existsSync(join(update, "bak")) ? readdirSync(join(update, "bak")).sort() : []),
    /** The center that runs before the update. */
    boot: () => exec(at("bin/start-world"), [app], world.env).done,
    start: () => {
      const run = exec("/bin/bash", [at("update-center.sh"), ...world.argv()], world.env);
      runs.push(run);
      return run;
    },
    run: () => world.start().done,
    /** Also ends what a failed test left running. */
    remove: () => {
      for (const run of runs) run.kill("SIGKILL");
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    },
  };
  return world;
}

function exec(cmd, args, env) {
  const child = spawn(cmd, args, { env, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  const done = new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("exit", (code, signal) => resolve({ code, signal, out }));
  });
  return { pid: child.pid, kill: (s) => child.kill(s), done };
}

export async function until(what, check, ms = 15000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}
