import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { buildKurocoSdkConfig } from "@agent-hand/bantou-agent-bridge/kuroco";
import { centerKurocoSdkPolicy, KUROCO_SDK_DIR } from "../src/kuroco-sdk.js";

test("centerKurocoSdkPolicy: 置き場は stateDir の下の kuroco-sdk。資格は渡さない", () => {
  const p = centerKurocoSdkPolicy({ stateDir: "/nonexistent-center-state", catalogSources: () => [] });
  assert.equal(KUROCO_SDK_DIR, "kuroco-sdk");
  assert.equal(p.manifestPath, join("/nonexistent-center-state", "kuroco-sdk", "agents.json"));
  assert.equal(p.agentsDir, join("/nonexistent-center-state", "kuroco-sdk", "agents"));
  assert.deepEqual(Object.keys(p).sort(), ["agentsDir", "allowedOrigins", "logger", "manifestPath"]);
  assert.throws(() => centerKurocoSdkPolicy({ stateDir: "relative", catalogSources: () => [] }));
});

test("centerKurocoSdkPolicy: 許す配布元は聞かれた時点のカタログの source（登録・削除に追従し、他の origin と http は断る）", async () => {
  let sources: { url: string }[] = [];
  const logs: string[] = [];
  const cfg = buildKurocoSdkConfig(centerKurocoSdkPolicy({ stateDir: "/nonexistent-center-state", catalogSources: () => sources, log: (m) => logs.push(m) }));
  const ask = (u: string) => cfg.resolveSourceAccess!(u);
  assert.deepEqual(await ask("https://dist.example.com/p/a.tgz"), { allowed: false });
  sources = [{ url: "https://dist.example.com/plugins/x/versions.json" }];
  assert.deepEqual(await ask("https://dist.example.com/p/a.tgz"), { allowed: true });
  assert.deepEqual(await ask("https://other.example.com/p/a.tgz"), { allowed: false });
  assert.deepEqual(await ask("http://dist.example.com/p/a.tgz"), { allowed: false });
  sources = [{ url: "http://dist.example.com/versions.json" }, { url: "not a url" }];
  assert.deepEqual(await ask("https://dist.example.com/p/a.tgz"), { allowed: false });
  sources = [];
  assert.deepEqual(await ask("https://dist.example.com/p/a.tgz"), { allowed: false });
});
