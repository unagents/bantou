// 本物の Kuroco（@kuroco/runtime の公開 singleton）に対する test（#83）。
// 公開 singleton は取得許可・CA を差し替えられない（試験専用の instance は package の exports に無い）ので、
// 自己署名 HTTPS での配置の成功はここでは確かめない。通信なしで確かめられる範囲（基点・照会・取得の拒否・配置の失敗）だけを見る。
import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CatalogPlugin } from "@agent-hand/bantou-agent-bridge/contract";
import { createCenterKurocoPort, KurocoError } from "../src/kuroco-port.ts";
import { createCenterPluginDistribution } from "../src/plugin-catalog-distribution.ts";

const ROOT = mkdtempSync(join(process.cwd(), ".tmp-real-kuroco-"));
after(() => rmSync(ROOT, { recursive: true, force: true }));
let n = 0;
const dir = (): string => { const d = join(ROOT, `t${n++}`); mkdirSync(d); return d; };
const SHA = "a".repeat(64);

/** 管理用 manifest（<baseDir>/.kuroco/agents.json）を直接置く。 */
const putRegistry = (baseDir: string, agents: Record<string, unknown>): void => {
  mkdirSync(join(baseDir, ".kuroco"), { recursive: true });
  writeFileSync(join(baseDir, ".kuroco", "agents.json"), JSON.stringify({ schemaVersion: 1, agents }));
};

describe("本物の Kuroco（公式 SDK の公開の口）", () => {
  it("baseDir が相対パスなら口を作らない", () => {
    assert.throws(() => createCenterKurocoPort({ baseDir: "relative/dir" }), /絶対パス/);
  });

  it("agents は <baseDir>/.kuroco/agents.json を読み、models は key・value、defaultModel を返す。台帳が無ければ未登録", () => {
    const empty = dir();
    const p0 = createCenterKurocoPort({ baseDir: empty });
    assert.equal(p0.agents["demo"], undefined);

    const d = dir();
    putRegistry(d, {
      demo: {
        source: "https://example.test/demo/a.tar.gz", version: "1.0.0", sha256: SHA, entry: join(d, ".kuroco", "agents", SHA, "index.mjs"),
        models: [{ key: "small", value: "m-small" }, { key: "large", value: "m-large", contextWindow: 200000 }], defaultModel: "large",
      },
    });
    const p = createCenterKurocoPort({ baseDir: d });
    const a = p.agents["demo"]!;
    assert.deepEqual(a.models.map((m) => ({ ...m })), [{ key: "small", value: "m-small" }, { key: "large", value: "m-large", contextWindow: 200000 }]);
    assert.equal(a.defaultModel, "large");
    // 照会の結果に登録元（source・sha256）は出ない（登録名の証明に使えない: #91）。
    assert.equal((a as Record<string, unknown>)["source"], undefined);
    assert.equal((a as Record<string, unknown>)["sha256"], undefined);
    assert.equal(p.agents["other"], undefined);
  });

  it("loadAgent は https 以外の URL と、sha256 の無い archive URL を拒否する（通信しない）", async () => {
    const p = createCenterKurocoPort({ baseDir: dir() });
    await assert.rejects(p.loadAgent("http://example.test/demo/a.tar.gz", { sha256: SHA }), (e) => e instanceof KurocoError);
    await assert.rejects(p.loadAgent("https://example.test/demo/a.tar.gz"), (e) => e instanceof KurocoError);
  });

  it("取得できない時、distribution は failed と理由を出し、ready にしない", async () => {
    const d = dir();
    const dist = createCenterPluginDistribution({ kuroco: createCenterKurocoPort({ baseDir: d }) });
    // 接続できない宛先（127.0.0.1 の port 1）。
    const plugin = {
      pluginId: "demo", enabled: true, source: { type: "https", url: "https://127.0.0.1:1/demo/versions.json" }, pluginVersion: "1.0.0", contractVersion: "1.0.0",
      artifacts: [{ target: dist.target, artifactId: "1.0.0/a.tar.gz", sha256: SHA }],
      execution: { modes: ["worker"], startupTimeoutMs: 30000, settingsSchemaVersion: 1, settings: {} },
    } as never as CatalogPlugin;
    await assert.rejects(dist.prepare(plugin));
    const s = dist.status(plugin)!;
    assert.equal(s.state, "failed");
    assert.ok(s.error && s.error.length > 0);
    assert.doesNotMatch(s.error!, /登録名を証明できない/);
    assert.equal(dist.infoOf(plugin), null);
    assert.equal(createCenterKurocoPort({ baseDir: d }).agents["demo"], undefined);
  });
});
