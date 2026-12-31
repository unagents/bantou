// 1 つの OS の成果物を、版の release へ出す（#276）。もう片方の OS を待たない。手順: docs/ops/release-by-os.md
// 使い方: node scripts/release/publish-center-assets.mjs --os linux|mac --version X.Y.Z --sha <build した commit> --dir <成果物の dir> [--execute]
// --execute が無ければ、検査と「何をするか」の表示だけで、何も書き込まない。build と署名はしない。
import { resolve } from "node:path";
import { applyRelease, checkArtifacts, cli, parseArgs, planRelease, realGh, updaterPubkey } from "./center-assets.mjs";

const USAGE = "usage: publish-center-assets.mjs --os linux|mac --version X.Y.Z --sha <commit> --dir <dir> [--execute]";

await cli(async () => {
  const { os, version, sha, dir, execute } = parseArgs(process.argv.slice(2), ["os", "version", "sha", "dir"], USAGE);
  const assets = checkArtifacts({ os, version, sha, dir: resolve(dir), pubkey: updaterPubkey() });
  const plan = planRelease({ os, version, sha, assets, gh: realGh });
  console.log(JSON.stringify({ os, version, sha, create: plan.create, upload: plan.upload.map((a) => a.name), latest: plan.latest, promote: plan.promote }, null, 2));
  if (!execute) return console.log("何も書き込んでいない（出す時は --execute）");
  await applyRelease({ os, version, sha, assets, plan, gh: realGh });
  console.log(`出した: v${version} ${os}`);
});
