/**
 * SDK は bundle にも単体 binary にも入れず、実行子が渡された dir から動的に読む（親の process には SDK も addon も読まない）。
 * 合成の SDK（目印の文字列つき ESM。隣の node_modules に peer の zod）で、entry file の bundle と `bun build --compile` の binary を確かめる。bun が無ければ飛ばす。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { JAI_SESSION_ARG, nodeJaiSessionLaunch, selfJaiSessionLaunch } from "../../../src/plugins/jai/session-launch.ts";

const PKG = join(import.meta.dirname, "..", "..", "..");
const MARK = "SYNTHETIC_SDK_MARKER_7f3a";
const hasBun = spawnSync("bun", ["--version"]).status === 0;

function syntheticSdk(root: string): string {
  const dir = join(root, "sdk");
  mkdirSync(join(dir, "dist"), { recursive: true });
  mkdirSync(join(dir, "node_modules", "zod"), { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "@jai-tools/agent-sdk", version: "9.9.9", type: "module", exports: { ".": "./dist/index.js" }, peerDependencies: { zod: "*" } }));
  writeFileSync(join(dir, "node_modules", "zod", "package.json"), JSON.stringify({ name: "zod", version: "1.0.0", type: "module", main: "index.js" }));
  writeFileSync(join(dir, "node_modules", "zod", "index.js"), 'export const z = { string: () => "ZOD_PEER_OK" };\n');
  writeFileSync(
    join(dir, "dist", "index.js"),
    `import { z } from "zod";\nexport const MARK = "${MARK}";\nexport function query({ options }) {\n  return { close() {}, async interrupt() {}, async setModel() {}, async *[Symbol.asyncIterator]() { yield { type: "synthetic", mark: MARK, zod: z.string(), agent: options.agent }; } };\n}\n`,
  );
  return dir;
}

/** start を送り、子の "end" の行が来るまで stdin を開けておく（親は子の間 stdin を開けている。先に閉じると、SDK を読む前に会話が閉じる）。 */
const runChild = (command: string, args: string[], env: NodeJS.ProcessEnv) =>
  new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const c = spawn(command, args, { env, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => { c.kill("SIGKILL"); reject(new Error("timeout")); }, 30_000);
    c.stdout.on("data", (d: Buffer) => {
      stdout += d.toString();
      if (/"t":"end"/.test(stdout)) c.stdin.end();
    });
    c.stderr.on("data", (d: Buffer) => { stderr += d.toString(); });
    c.on("close", (status) => { clearTimeout(timer); resolve({ status, stdout, stderr }); });
    c.stdin.write(JSON.stringify({ op: "start", options: { agent: "a1" } }) + "\n");
  });

test("実行子は渡された dir の合成 SDK を動的に読む。bundle の entry file と compile した binary のどちらにも SDK は入らない", { skip: !hasBun }, async (t) => {
  const root = mkdtempSync(join(PKG, ".tmp-jai-iso-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const sdk = syntheticSdk(root);
  const entry = join(root, "jai-session.mjs");
  const bin = join(root, "jai-bin");
  assert.equal(spawnSync("bun", ["scripts/jai/build-jai-session.mjs", entry], { cwd: PKG, encoding: "utf8" }).status, 0);
  assert.equal(spawnSync("bun", ["build", "--compile", "src/plugins/jai/entry.ts", "--outfile", bin], { cwd: PKG, encoding: "utf8" }).status, 0);
  for (const f of [entry, bin]) {
    const b = readFileSync(f);
    assert.equal(b.includes(MARK), false, f);
    assert.equal(b.includes("ZOD_PEER_OK"), false, f);
  }
  const env = { ...process.env, JAI_SDK_DIR: sdk };
  // (b) Node が entry file を起こす / (a) 単体 binary（ここでは compile した binary）が起こす。どちらも同じ実装
  const b = nodeJaiSessionLaunch(entry, env);
  const a = { command: bin, args: [] as string[], env };
  for (const l of [b, a]) {
    const r = await runChild(l.command, l.args, l.env);
    assert.equal(r.status, 0, r.stderr);
    const lines = r.stdout.trim().split("\n").map((x) => JSON.parse(x));
    assert.deepEqual(lines, [{ t: "event", event: { type: "synthetic", mark: MARK, zod: "ZOD_PEER_OK", agent: "a1" } }, { t: "end" }]);
  }
});

test("起こし方は command・args・env を driver へ渡す形で返す", () => {
  const env = { A: "1" };
  assert.deepEqual(selfJaiSessionLaunch("/bin/center", env), { command: "/bin/center", args: [JAI_SESSION_ARG], env });
  assert.deepEqual(nodeJaiSessionLaunch("/x/jai-session.mjs", env, "/usr/bin/node"), { command: "/usr/bin/node", args: ["/x/jai-session.mjs"], env });
});

test("実行子の module は SDK を static に import しない", () => {
  for (const f of ["session-child.ts", "entry.ts", "sdk-driver.ts"]) {
    const src = readFileSync(join(PKG, "src", "plugins", "jai", f), "utf8");
    assert.equal(/from\s+["']@jai-tools\/agent-sdk["']/.test(src), false, f);
    assert.equal(/import\(\s*["']@jai-tools/.test(src), false, f);
  }
});
