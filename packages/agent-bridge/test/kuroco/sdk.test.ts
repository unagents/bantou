import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { kuroco } from "@kuroco/runtime";
import { buildKurocoSdkConfig, KUROCO_SDK_DEFAULT_LIMITS } from "../../src/kuroco/index.ts";

// SDK の入口（kuroco）へ渡す設定の確かめ。kuroco.configure は呼ばない（singleton の設定を試験から書き換えない）。
const DIR = join(import.meta.dirname, ".kuroco-sdk-never-created");
const ORIGIN = "https://dist.example.com";
const policy = (over: Partial<Parameters<typeof buildKurocoSdkConfig>[0]> = {}) => ({
  manifestPath: join(DIR, "agents.json"),
  agentsDir: join(DIR, "agents"),
  allowedOrigins: [ORIGIN],
  ...over,
});

test("buildKurocoSdkConfig: 置き場と limits がそのまま載り、作っただけでは配置先を作らない", () => {
  assert.equal(typeof kuroco.loadAgent, "function");
  assert.equal(typeof kuroco.createAgent, "function");
  const cfg = buildKurocoSdkConfig(policy({ limits: { maxEntries: 7 } }));
  assert.equal(cfg.manifestPath, join(DIR, "agents.json"));
  assert.equal(cfg.agentsDir, join(DIR, "agents"));
  assert.deepEqual(cfg.limits, { ...KUROCO_SDK_DEFAULT_LIMITS, maxEntries: 7 });
  assert.deepEqual(buildKurocoSdkConfig(policy()).limits, { ...KUROCO_SDK_DEFAULT_LIMITS });
  assert.throws(() => cfg.resolveReleaseUrl?.("https://dist.example.com/never-pinned/versions.json"), /採用版のリリース記述が決まっていない/, "pin の無い source は断る（Kuroco の既定の latest を見ない）");
  const pinned = buildKurocoSdkConfig(policy({ releasePins: { pin() {}, resolve: (s) => `${s}#pinned` } }));
  assert.equal(pinned.resolveReleaseUrl?.("https://dist.example.com/list/versions.json"), "https://dist.example.com/list/versions.json#pinned", "リリース記述の URL は渡した対応から引く");
  assert.equal(existsSync(DIR), false);
});

test("既定の limits は 4 項目とも正の安全な整数", () => {
  for (const k of ["maxReleaseBytes", "maxArchiveBytes", "maxExtractedBytes", "maxEntries"] as const) assert.ok(Number.isSafeInteger(KUROCO_SDK_DEFAULT_LIMITS[k]) && KUROCO_SDK_DEFAULT_LIMITS[k] > 0, k);
});

test("resolveSourceAccess: 許した origin だけ通し、資格は許した URL にだけ窓口から渡す", async () => {
  const asked: string[] = [];
  const cfg = buildKurocoSdkConfig(policy({ credentials: (u) => { asked.push(u); return { headers: { authorization: "Bearer t" } }; } }));
  const access = cfg.resolveSourceAccess!;
  for (const url of ["https://evil.example/x", "http://dist.example.com/x", "https://user:pw@dist.example.com/x", "https://@dist.example.com/x", "not a url"]) {
    assert.deepEqual(await access(url), { allowed: false }, url);
  }
  assert.deepEqual(asked, [], "許していない URL では窓口を呼ばない");
  assert.deepEqual(await access(`${ORIGIN}/a.tar.gz`), { allowed: true, headers: { authorization: "Bearer t" } });
  assert.deepEqual(asked, [`${ORIGIN}/a.tar.gz`]);
  const plain = buildKurocoSdkConfig(policy());
  assert.deepEqual(await plain.resolveSourceAccess!(`${ORIGIN}/a.tar.gz`), { allowed: true });
});

test("resolveSourceAccess: 許す origin が空なら全て断る", async () => {
  const cfg = buildKurocoSdkConfig(policy({ allowedOrigins: [] }));
  assert.deepEqual(await cfg.resolveSourceAccess!(`${ORIGIN}/a.tar.gz`), { allowed: false });
});

test("resolveSourceAccess: 資格の窓口が失敗したら断り、log に query を出さない", async () => {
  const warns: string[] = [];
  const cfg = buildKurocoSdkConfig(policy({ credentials: () => { throw new Error("boom secret-in-error"); }, logger: { warn: (m) => warns.push(m) } }));
  assert.deepEqual(await cfg.resolveSourceAccess!(`${ORIGIN}/a.tar.gz?token=secret-in-query#frag`), { allowed: false });
  assert.equal(warns.length, 1);
  assert.ok(warns[0]!.includes(`${ORIGIN}/a.tar.gz`));
  assert.ok(!warns[0]!.includes("secret-in-query") && !warns[0]!.includes("secret-in-error") && !warns[0]!.includes("frag"));
});

test("設定の誤りは作る時に断る（相対パス・https 以外の origin・未知や不正な limits）", () => {
  assert.throws(() => buildKurocoSdkConfig(policy({ manifestPath: "agents.json" })), /manifestPath/);
  assert.throws(() => buildKurocoSdkConfig(policy({ agentsDir: "agents" })), /agentsDir/);
  assert.throws(() => buildKurocoSdkConfig(policy({ allowedOrigins: ["http://h.example"] })), /https/);
  assert.throws(() => buildKurocoSdkConfig(policy({ allowedOrigins: ["https://u:p@h.example"] })), /https/);
  assert.throws(() => buildKurocoSdkConfig(policy({ limits: { maxVersionListBytes: 1 } as never })), /未知/);
  assert.throws(() => buildKurocoSdkConfig(policy({ limits: { maxEntries: 0 } })), /正の安全な整数/);
  assert.throws(() => buildKurocoSdkConfig(policy({ limits: { maxArchiveBytes: 1.5 } })), /正の安全な整数/);
  assert.equal(existsSync(DIR), false);
});

test("allowedOrigins が関数なら、聞かれるたびにその時点の一覧を引く（誤った項目・関数の失敗は断る）", async () => {
  let list: string[] = [];
  const cfg = buildKurocoSdkConfig(policy({ allowedOrigins: () => list }));
  const ask = (u: string) => cfg.resolveSourceAccess!(u);
  assert.deepEqual(await ask(`${ORIGIN}/a.tgz`), { allowed: false });
  list = [ORIGIN];
  assert.deepEqual(await ask(`${ORIGIN}/a.tgz`), { allowed: true });
  list = ["http://dist.example.com", "https://u:p@dist.example.com", "not a url"];
  assert.deepEqual(await ask(`${ORIGIN}/a.tgz`), { allowed: false });
  const broken = buildKurocoSdkConfig(policy({ allowedOrigins: () => { throw new Error("x"); } }));
  assert.deepEqual(await broken.resolveSourceAccess!(`${ORIGIN}/a.tgz`), { allowed: false });
});
