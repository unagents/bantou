// test の入口（`bun run test` / `npm test`）。test/*.test.ts を 2 組に分けて流し、どれか落ちれば全体が落ちる（落ちても残りの組は流す）。
//   並べて流す組: 通しの test 以外（file を並べて流す）
//   通しの組: 名前が daemon-smoke*.test.ts・rc-orphan.test.ts の file（本物の center の process を起こす。並べると CPU を取り合い、file ごとの上限に近づくので 1 file ずつ流す）
// 新しい通しの file は、名前を daemon-smoke-<何か>.test.ts にすれば、漏れずに通しの組へ入る。
import { readdirSync } from "node:fs";
import { guardRealClis, runChild } from "../../../scripts/test-guard/cli-guard.mjs";

// 起こした shell の umask に結果を左右させない（file の mode を見る test が在る。0077 の shell だと agent-login・temp-sandbox が落ちる）。この process と子だけに効く
process.umask(0o022);

// 本物の claude・codex を test から起こさせない（PATH・~/.local/bin に、呼ばれたら落ちる番人を置く）
guardRealClis();

const SERIAL = /^(daemon-smoke(-.+)?|rc-orphan)\.test\.ts$/;
const files = readdirSync("test").filter((f) => f.endsWith(".test.ts")).sort();
const serial = files.filter((f) => SERIAL.test(f)).map((f) => `test/${f}`);
const parallel = files.filter((f) => !SERIAL.test(f)).map((f) => `test/${f}`);
const base = ["--import", "tsx", "--test", "--test-timeout=60000"];
const run = runChild; // 非同期。Ctrl-C・SIGTERM で番人の一時 dir を消してから終わる

const results = [
  await run(process.execPath, [...base, ...parallel]),
  await run(process.execPath, [...base, "--test-concurrency=1", ...serial]),
  await run(process.execPath, ["--test", "../../scripts/test-guard/cli-guard.test.mjs"]), // 番人が働いている事
  await run("bun", ["test", "--timeout", "60000", "test/conn-guard.test.ts", "test/graphql-subscription.test.ts", "test/graphql-subscription-leak.test.ts", "test/codex-copy-sqlite.test.ts"]),
];
process.exit(results.every(Boolean) ? 0 : 1);
