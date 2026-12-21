// 別 process から VersionCache.prepare を呼ぶ（test 用）。argv: root counterFile version
import { VersionCache } from "../../src/distribution/index.ts";
import { TARGET, entry, pack, world } from "./cache-fixture.ts";

const [root, counterFile, version] = process.argv.slice(2) as [string, string, string];
const bytes = pack(version);
const cache = new VersionCache(root, { fetch: world({ [version]: bytes }, { counterFile, delayMs: 500 }), lockPollMs: 20 });
const r = await cache.prepare(entry(version, bytes), TARGET);
console.log(JSON.stringify(r));
