// 別 process から VersionCache.prepare を呼ぶ（test 用）。argv: root counterFile pluginId
import { VersionCache } from "../../src/distribution/index.ts";
import { TARGET, dist, entry, world } from "./v2-fixture.ts";

const [root, counterFile, id] = process.argv.slice(2) as [string, string, string];
const bytes = dist("1.0.0");
const cache = new VersionCache(root, { fetch: world([{ version: "1.0.0", bytes }], { counterFile, delayMs: 500 }), lockPollMs: 20 });
const r = await cache.prepare(entry(id, "1.0.0", bytes), TARGET);
console.log(JSON.stringify(r));
