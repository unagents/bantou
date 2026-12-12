import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { loadGuardConfig } from "../../../../server/utils/guard/config";
import { GuardError } from "../../../../server/utils/guard/errors";
import { applyBrokenConfigListenEnv, applyListenEnv, parseWebConfig, readWebConfigFile, webConfigFromEnv, WebConfigError } from "../../../../server/utils/config/web-config";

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

  it("guard は任意。guard が欠けると守りは 500（守り無しで起動しない）。listen.host の既定は 127.0.0.1", () => {
    const { center } = good();
    const c = parseWebConfig({ center, listen: { port: 3100 } }, "x.json");
    assert.deepEqual(c.listen, { host: "127.0.0.1", port: 3100 });
    assert.throws(() => loadGuardConfig(c.guardEnv), (e) => e instanceof GuardError && e.status === 500);
    const partial = parseWebConfig({ center, listen: { port: 3100 }, guard: { team: "t", aud: "a", proxyKey: KEY } }, "x.json");
    assert.throws(() => loadGuardConfig(partial.guardEnv), (e) => e instanceof GuardError && e.status === 500);
  });

  it("誤り: どの項目がどう誤りかを言い、token・鍵の値は出さない", () => {
    const g = good();
    const cases: Array<[unknown, RegExp]> = [
      [[], /JSON のオブジェクト/],
      [{ ...g, extra: 1 }, /一番上に知らない項目が 1 個在る/],
      [{ listen: g.listen }, /center: 必須/],
      [{ ...g, center: { url: g.center.url } }, /center\.token: 必須/],
      [{ ...g, center: { url: g.center.url, token: 5 } }, /center\.token: 文字列/],
      [{ ...g, center: { url: "nope", token: TOKEN } }, /center\.url: URL として読めない/],
      [{ ...g, center: { url: "ftp://center.example.invalid/", token: TOKEN } }, /center\.url: http か https/],
      [{ ...g, center: { url: `https://u:${TOKEN}@center.example.invalid/mcp`, token: TOKEN } }, /center\.url: URL に user・password/],
      [{ ...g, listen: { port: 0 } }, /listen\.port: 1〜65535/],
      [{ ...g, listen: { port: "80" } }, /listen\.port/],
      [{ ...g, listen: { host: " ", port: 3100 } }, /listen\.host: 空にしない/],
      [{ center: g.center, guard: g.guard }, /listen: 必須/],
      [{ ...g, listen: { host: "127.0.0.1" } }, /listen\.port: 必須/],
      [{ ...g, center: { ...g.center, token: "short-11ch!" } }, /center\.token: 12 文字以上/],
      [{ ...g, guard: { ...g.guard, allowedEmails: "a@example.invalid" } }, /guard\.allowedEmails: 文字列の配列/],
      [{ ...g, guard: { ...g.guard, proxyKey: 1 } }, /guard\.proxyKey: 文字列/],
      [{ ...g, guard: { ...g.guard, secret: KEY } }, /guard の下に知らない項目が 1 個在る/],
    ];
    for (const [json, re] of cases) assert.match(refusal(json), re);
    // 知らない項目の名前は文に出さない（場所と数だけ）。誤りは項目ごとに全部を出す
    const many = refusal({ ...g, secretName: 1, center: { ...g.center, hiddenKey: 1, otherKey: 2 }, listen: { port: 0 } });
    assert.doesNotMatch(many, /secretName|hiddenKey|otherKey/);
    assert.match(many, /一番上に知らない項目が 1 個在る/);
    assert.match(many, /center の下に知らない項目が 2 個在る/);
    assert.match(many, /listen\.port: 1〜65535/);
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

  it("BANTOU_WEB_CONFIG が空白だけなら「指定無し」にせず誤り（空の文字は指定無し）", () => {
    assert.throws(() => webConfigFromEnv({ BANTOU_WEB_CONFIG: "   " }), (e) => e instanceof WebConfigError && /空白だけ/.test(e.message));
    assert.throws(() => webConfigFromEnv({ BANTOU_WEB_CONFIG: "\t\n" }), WebConfigError);
    assert.equal(webConfigFromEnv({ BANTOU_WEB_CONFIG: "" }), undefined);
  });

  it("center.token は 12 文字以上（center の MIN_TOKEN_LEN）。12 文字ちょうどは通る", () => {
    const g = good();
    assert.equal(parseWebConfig({ ...g, center: { ...g.center, token: "a".repeat(12) } }, "x.json").center.token, "a".repeat(12));
  });

  it("config の file が在れば env の守りの値（CF_TEAM など）は混ざらない", () => {
    const { center, listen } = good();
    const p = write("guard-less.json", { center, listen });
    const env = {
      BANTOU_WEB_CONFIG: p,
      CF_TEAM: "env-team",
      CF_AUD: "env-aud",
      ALLOWED_EMAILS: "env@example.invalid",
      PROXY_KEY: "env-proxy-key-0123456789",
      WEB_CF_CERTS_URL: "https://certs.example.invalid",
    };
    const c = webConfigFromEnv(env)!;
    for (const k of ["CF_TEAM", "CF_AUD", "ALLOWED_EMAILS", "PROXY_KEY", "WEB_CF_CERTS_URL"]) {
      assert.equal(c.guardEnv[k], undefined, k);
    }
    // file に guard が無ければ env が揃っていても守りは 500（env に落ちない）
    assert.throws(() => loadGuardConfig(c.guardEnv), (e) => e instanceof GuardError && e.status === 500);
    const withGuard = webConfigFromEnv({ ...env, BANTOU_WEB_CONFIG: write("guarded.json", good()) })!;
    assert.equal(loadGuardConfig(withGuard.guardEnv).team, "team-x");
  });

  it("listen は Nitro の待ち受けの env に置かれ、env の HOST・PORT・NITRO_HOST・NITRO_PORT は混ざらない", () => {
    const { center } = good();
    const env: NodeJS.ProcessEnv = { HOST: "0.0.0.0", PORT: "8080", NITRO_HOST: "0.0.0.0", NITRO_PORT: "8081" };
    applyListenEnv(parseWebConfig({ center, listen: { port: 3200 } }, "x.json"), env);
    assert.deepEqual(env, { NITRO_HOST: "127.0.0.1", NITRO_PORT: "3200" });
  });

  it("正しい file の時も NITRO_UNIX_SOCKET を読まない", () => {
    const { center } = good();
    const env: NodeJS.ProcessEnv = { NITRO_UNIX_SOCKET: "web.sock" };
    applyListenEnv(parseWebConfig({ center, listen: { port: 3200 } }, "x.json"), env);
    assert.deepEqual(env, { NITRO_HOST: "127.0.0.1", NITRO_PORT: "3200" });
  });

  it("file が誤りの時の待ち受け: env の HOST・PORT・NITRO_HOST・NITRO_PORT・NITRO_UNIX_SOCKET を読まず 127.0.0.1 だけ", () => {
    const env: NodeJS.ProcessEnv = { HOST: "0.0.0.0", PORT: "8080", NITRO_HOST: "::", NITRO_PORT: "8081", NITRO_UNIX_SOCKET: "web.sock" };
    applyBrokenConfigListenEnv(env);
    assert.deepEqual(env, { NITRO_HOST: "127.0.0.1" });
  });
});
