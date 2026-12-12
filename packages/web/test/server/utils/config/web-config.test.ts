import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { loadGuardConfig } from "../../../../server/utils/guard/config";
import { GuardError } from "../../../../server/utils/guard/errors";
import { parseWebConfig, readWebConfigFile, webConfigFromEnv, WebConfigError } from "../../../../server/utils/config/web-config";

const TOKEN = "cfg-token-ABCDEF0123456789";
const KEY = "cfg-proxy-key-0123456789";
const good = () => ({
  center: { url: "https://center.example.invalid/mcp", token: TOKEN },
  listen: { host: "127.0.0.1", port: 3100 },
  guard: { team: "team-x", aud: "aud-x", allowedEmails: ["A@example.invalid", "b@example.invalid"], proxyKey: KEY },
});

// 一時物は test の dir の中（/tmp を使わない）
const dir = mkdtempSync(join(import.meta.dirname, ".tmp-config-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const write = (name: string, v: unknown, mode = 0o600) => {
  const p = join(dir, name);
  writeFileSync(p, typeof v === "string" ? v : JSON.stringify(v));
  chmodSync(p, mode);
  return p;
};

const refusal = (json: unknown): string => {
  try {
    parseWebConfig(json, "x.json");
  } catch (e) {
    assert.ok(e instanceof WebConfigError);
    assert.ok(!e.message.includes(TOKEN) && !e.message.includes(KEY), e.message);
    return e.message;
  }
  assert.fail("通った");
};

describe("web config file", () => {
  it("正しい file: center・listen・guard を読み、guard は loadGuardConfig がそのまま通す", () => {
    const c = parseWebConfig(good(), "x.json");
    assert.deepEqual(c.center, { url: "https://center.example.invalid/mcp", token: TOKEN });
    assert.deepEqual(c.listen, { host: "127.0.0.1", port: 3100 });
    const g = loadGuardConfig(c.guardEnv);
    assert.equal(g.team, "team-x");
    assert.equal(g.aud, "aud-x");
    assert.equal(g.proxyKey, KEY);
    assert.deepEqual([...g.allowedEmails], ["a@example.invalid", "b@example.invalid"]);
  });

  it("listen と guard は任意。guard が欠けると守りは 500（守り無しで起動しない）", () => {
    const { center } = good();
    const c = parseWebConfig({ center }, "x.json");
    assert.deepEqual(c.listen, {});
    assert.throws(() => loadGuardConfig(c.guardEnv), (e) => e instanceof GuardError && e.status === 500);
    const partial = parseWebConfig({ center, guard: { team: "t", aud: "a", proxyKey: KEY } }, "x.json");
    assert.throws(() => loadGuardConfig(partial.guardEnv), (e) => e instanceof GuardError && e.status === 500);
  });

  it("誤り: どの項目がどう誤りかを言い、token・鍵の値は出さない", () => {
    const g = good();
    const cases: Array<[unknown, RegExp]> = [
      [[], /JSON のオブジェクト/],
      [{ ...g, extra: 1 }, /extra: 知らない項目/],
      [{ listen: g.listen }, /center: 必須/],
      [{ ...g, center: { url: g.center.url } }, /center\.token: 必須/],
      [{ ...g, center: { url: g.center.url, token: 5 } }, /center\.token: 文字列/],
      [{ ...g, center: { url: "nope", token: TOKEN } }, /center\.url: URL として読めない/],
      [{ ...g, center: { url: "ftp://center.example.invalid/", token: TOKEN } }, /center\.url: http か https/],
      [{ ...g, center: { url: `https://u:${TOKEN}@center.example.invalid/mcp`, token: TOKEN } }, /center\.url: URL に user・password/],
      [{ ...g, listen: { port: 0 } }, /listen\.port: 1〜65535/],
      [{ ...g, listen: { port: "80" } }, /listen\.port/],
      [{ ...g, listen: { host: " " } }, /listen\.host: 空にしない/],
      [{ ...g, guard: { ...g.guard, allowedEmails: "a@example.invalid" } }, /guard\.allowedEmails: 文字列の配列/],
      [{ ...g, guard: { ...g.guard, proxyKey: 1 } }, /guard\.proxyKey: 文字列/],
      [{ ...g, guard: { ...g.guard, secret: KEY } }, /guard\.secret: 知らない項目/],
    ];
    for (const [json, re] of cases) assert.match(refusal(json), re);
  });

  it("file: 読めない・JSON でない は WebConfigError。他人から読める権限は警告（値は出さない）", () => {
    assert.throws(() => readWebConfigFile(join(dir, "none.json")), (e) => e instanceof WebConfigError && /ENOENT/.test(e.message));
    const bad = write("bad.json", "{ not json");
    assert.throws(() => readWebConfigFile(bad), (e) => e instanceof WebConfigError && /JSON として読めない/.test(e.message));

    const warns: string[] = [];
    readWebConfigFile(write("private.json", good(), 0o600), { warn: (m) => warns.push(m) });
    assert.equal(warns.length, 0);
    readWebConfigFile(write("open.json", good(), 0o644), { warn: (m) => warns.push(m) });
    assert.equal(warns.length, 1);
    assert.match(warns[0]!, /mode 644/);
    assert.ok(!warns[0]!.includes(TOKEN) && !warns[0]!.includes(KEY));
  });

  it("BANTOU_WEB_CONFIG が無ければ undefined（今までの env を使う）、在ればその file だけを読む", () => {
    assert.equal(webConfigFromEnv({ CENTER_URL: "https://other.example.invalid/mcp" }), undefined);
    const p = write("env.json", good());
    const c = webConfigFromEnv({ BANTOU_WEB_CONFIG: p, CENTER_URL: "https://other.example.invalid/mcp", CF_TEAM: "env-team" });
    assert.equal(c?.center.url, "https://center.example.invalid/mcp");
    assert.equal(c?.guardEnv.CF_TEAM, "team-x");
  });
});
