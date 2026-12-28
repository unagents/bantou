// center の test を流す（cwd は packages/center。check.sh が呼ぶ）。外す物が無ければ `npm test` そのもの。
// macOS 以外で成り立たない test だけを、名前と理由を出して外す（一覧と流す場所は docs/ops/ci.md）。
// 外す理由が無くなった時・外す test が見つからない時は、この script が落ちる（古い一覧のまま緑にしない）。
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { guardRealClis, runChild } from "../../scripts/test-guard/cli-guard.mjs";

// 本物の claude・codex を test から起こさせない（cwd は packages/center。子の process が環境を引き継ぐ）
guardRealClis();

/** 1 file ずつ流す組（scripts/test.mjs と同じ式。違えば下で落ちる）。 */
const SERIAL = /^(daemon-smoke(-.+)?|rc-orphan)\.test\.ts$/;
/** file の全部が本物の center を起こす物。1 つずつ名前で挙げる（式では外さない。式に当たるのにここに無い file が在れば下で落ちる）。 */
const REAL_CENTER = [
  "daemon-smoke-cut.test.ts",
  "daemon-smoke-migrate.test.ts",
  "daemon-smoke-owner.test.ts",
  "daemon-smoke-rename.test.ts",
  "daemon-smoke-service.test.ts",
  "daemon-smoke-sleep.test.ts",
  "daemon-smoke-stop.test.ts",
  "daemon-smoke.test.ts",
  "headless-start.test.ts",
  "rc-orphan.test.ts",
  "temp-daemon.test.ts",
];
const mac = process.platform === "darwin";

const run = runChild; // 非同期。Ctrl-C・SIGTERM で番人の一時 dir を消してから終わる
const fail = (why) => {
  console.error(`center-test: ${why}。.github/ci/center-test.mjs と docs/ops/ci.md の一覧を直す`);
  process.exit(1);
};

const files = readdirSync("test").filter((f) => f.endsWith(".test.ts")).sort();
if (!readFileSync("scripts/test.mjs", "utf8").includes(SERIAL.source)) fail("scripts/test.mjs の組の分け方が変わった");
const unlisted = files.filter((f) => SERIAL.test(f) && !REAL_CENTER.includes(f));
if (unlisted.length > 0) fail(`一覧に無い通しの test が在る: ${unlisted.join(" ")}（Linux で流すか、理由を挙げて外すかを決める）`);

/** file ごと外す物と、名前で外す物。 */
const dropFiles = new Map();
const dropTests = [];
if (!mac) {
  // center は macOS の open(2) の O_EXLOCK で state を排他し、効かない OS では起動を断る（src/state-lock.ts）。今もそうかを先に確かめる
  const dir = mkdtempSync(join(tmpdir(), "state-lock-"));
  const probe = `import { acquireStateLock, StateLockError } from "./src/state-lock.ts";
    try { acquireStateLock(${JSON.stringify(dir)}).release(); } catch (e) { process.exit(e instanceof StateLockError && e.kind === "invalid" ? 3 : 4); }`;
  const { status } = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", probe], { stdio: "inherit" });
  rmSync(dir, { recursive: true, force: true });
  if (status !== 3) fail(`この OS で center を起こせない、という前提が変わった（state の排他の確かめ: ${status}）`);
  for (const f of REAL_CENTER) dropFiles.set(f, "本物の center を起こす。state の排他（O_EXLOCK）が macOS だけ");
  dropTests.push(["temp-refs.test.ts", "selfCheck: center の起動の時に、壁と写しの結果を 1 行残す。壁が使えなければその理由", "一時チャットの壁（sandbox-exec）が macOS だけ"]);
}

if (dropFiles.size === 0 && dropTests.length === 0) process.exit((await run("npm", ["test"])) ? 0 : 1);

for (const f of dropFiles.keys()) if (!files.includes(f)) fail(`外す file が無い: ${f}`);
for (const [f, name] of dropTests) if (!files.includes(f) || !readFileSync(join("test", f), "utf8").includes(name)) fail(`外す test が無い: ${f}「${name}」`);
console.log(`この環境では流さない test: ${dropFiles.size} file と ${dropTests.length} 件（合格ではなく、未検証）`);
for (const [f, why] of dropFiles) console.log(`  未検証 test/${f} … ${why}`);
for (const [f, name, why] of dropTests) console.log(`  未検証 test/${f}「${name}」… ${why}`);

const skip = dropTests.map(([, name]) => `--test-skip-pattern=^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);
const base = ["--import", "tsx", "--test", "--test-timeout=60000", ...skip];
const path = (f) => `test/${f}`;
const kept = files.filter((f) => !dropFiles.has(f));
const serial = kept.filter((f) => SERIAL.test(f));
const results = [
  await run(process.execPath, [...base, ...kept.filter((f) => !SERIAL.test(f)).map(path)]),
  serial.length === 0 || (await run(process.execPath, [...base, "--test-concurrency=1", ...serial.map(path)])),
  await run("npm", ["run", "test:bun"]),
  // 番人そのものの test（packages/center/scripts/test.mjs と同じ。check.sh の center の組でも流す。件数は check.sh の「# tests N」に数えられる）
  await run(process.execPath, ["--test", join("..", "..", "scripts", "test-guard", "cli-guard.test.mjs")]),
];
process.exit(results.every(Boolean) ? 0 : 1);
