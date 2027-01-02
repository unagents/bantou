// 認証用の form の自動の送信（#286、docs/adr/0002）。本物の http.ts と中継を、独立の合成 server で確かめる。値は全て合成。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer, request, type IncomingMessage, type OutgoingHttpHeaders } from "node:http";
import { createServer as createRawServer, type AddressInfo, type Socket } from "node:net";
import { after, before, beforeEach, test } from "node:test";
import { startHttpServer, type HttpHandle } from "../src/http.js";
import { autoSubmitCsp, createMcpAuthGrants, MCP_AUTH_GRANT_MS, MCP_AUTH_MAX_GRANTS, MCP_AUTH_SUBMIT_HASH as HASH, type McpAuthGrants } from "../src/mcp-auth-grant.js";
import { createMcpAuthRelay, MCP_AUTH_CSP } from "../src/mcp-auth-relay.js";
import type { ConnectionsData } from "../src/mcp-connections.js";
import { buildSessionMcp, memoryEntry } from "../src/mcp-session.js";
import { autoSubmitOriginsOf, serverDefIssues } from "../src/mcp-server-def.js";

const TOKEN = "test-token-0123456789";
const TO = "https://provider.invalid";
const AUTO_PAGE = `default-src 'none'; form-action ${TO}; script-src ${HASH}; frame-ancestors 'none'`;
const AUTO_CSP = `sandbox allow-forms allow-scripts; default-src 'none'; script-src ${HASH}; form-action ${TO}; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`;
const ALICE = "a".repeat(64);
const BOB = "b".repeat(64);
const nav = (subject = ALICE) => ({ authorization: `Bearer ${TOKEN}`, "x-bantou-web-subject": subject, "x-bantou-web-navigation": "document" });

const seen: IncomingMessage["headers"][] = [];
const logs: string[] = [];
let answer: { status: number; headers: OutgoingHttpHeaders; body: string };
const upstream = createServer((req, res) => {
  seen.push(req.headers);
  res.writeHead(answer.status, answer.headers).end(answer.body);
});
const clock = { t: 1000 };
let data: ConnectionsData;
let grants: McpAuthGrants;
let center: HttpHandle;
let at = "";

before(async () => {
  await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
  at = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
  const log = (m: string) => void logs.push(m);
  grants = createMcpAuthGrants({ connections: () => data, now: () => clock.t });
  center = await startHttpServer({
    createServer: () => { throw new Error("unused"); },
    mcpAuth: createMcpAuthRelay({ connections: () => data, log, grants, timeoutMs: 1000 }),
    port: 0, bind: "127.0.0.1", token: TOKEN, log,
  });
});
after(async () => {
  await center.close();
  upstream.closeAllConnections();
  upstream.close();
});
let n = 0;
let id = "";
beforeEach(() => {
  seen.length = logs.length = 0;
  id = `MARKAUTO${++n}`;
  data = {
    version: 1,
    common: {
      on: { type: "http", url: `${at}/mcp`, headers: { "X-Secret": "conn-secret" }, authAutoSubmitOrigins: [TO] },
      off: { type: "http", url: `${at}/mcp` },
      empty: { type: "http", url: `${at}/mcp`, authAutoSubmitOrigins: [] },
    },
    sessions: { p1: { on: { type: "http", url: `${at}/mcp` } } },
  } as unknown as ConnectionsData;
  answer = { status: 200, headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": AUTO_PAGE, "set-cookie": "a=b" }, body: "<form>page</form>" };
});

const get = (path: string, headers: OutgoingHttpHeaders = nav()) =>
  new Promise<{ status: number; csp: string; headers: IncomingMessage["headers"]; body: string }>((ok, ng) => {
    const q = request({ host: "127.0.0.1", port: center.port, path, headers }, (res) => {
      let body = "";
      res.setEncoding("utf8").on("data", (c) => (body += c)).on("end", () => ok({ status: res.statusCode ?? 0, csp: String(res.headers["content-security-policy"]), headers: res.headers, body }));
    });
    q.on("error", ng).end();
  });
const keyId = `token`;
const give = (name = "on", o: { session?: string; subject?: string; key?: string } = {}) =>
  grants.give({ ...(o.session ? { session: o.session } : {}), name, page: `credential/form/${id}` }, { key: o.key ?? keyId, subject: o.subject ?? ALICE });
const form = (name = "on", scope = "common") => `/mcp-auth/${scope}/${name}/credential/form/${id}`;
const metadata = () => seen.map((h) => [h["sec-fetch-mode"], h["sec-fetch-dest"]]);
/** 今までと同じ手動の page で、上流へ Sec-Fetch の header を 1 つも送っていない（node の fetch は cors を付けてしまい、印を見る MCP server が断る）。 */
const manual = async (why: string, r: ReturnType<typeof get>) => {
  const x = await r;
  assert.equal(x.status, 200, why);
  assert.equal(x.csp, `${AUTO_PAGE}, ${MCP_AUTH_CSP}`, why);
  const names = seen.flatMap((h) => Object.keys(h)).filter((k) => k.startsWith("sec-"));
  assert.deepEqual(names, [], why);
};

test("固定の script の hash は、設計文書の script の物", () => {
  const script = `if(window.top===window.self&&document.prerendering!==true){document.querySelector("button").disabled=true;HTMLFormElement.prototype.submit.call(document.forms[0])}`;
  assert.equal(HASH, `'sha256-${createHash("sha256").update(script).digest("base64")}'`);
});

test("許可と移動の両方が揃う 1 回だけ自動になる。上流へは固定の 2 つの header だけを足し、鍵も利用者も送らない", async () => {
  give();
  const r = await get(form(), { ...nav(), cookie: "CF_Authorization=jwt", "sec-fetch-site": "evil", "x-forwarded-for": "1.2.3.4" });
  assert.deepEqual([r.status, r.csp, r.body], [200, `${AUTO_PAGE}, ${AUTO_CSP}`, "<form>page</form>"]);
  assert.ok(!AUTO_CSP.includes("allow-same-origin") && !AUTO_CSP.includes("unsafe"));
  assert.deepEqual([r.headers["cache-control"], r.headers["referrer-policy"], r.headers["x-content-type-options"], r.headers["set-cookie"]], ["no-store", "no-referrer", "nosniff", undefined]);
  // user-agent と accept-encoding は bun が自分の値を足す（browser の物ではない）
  const { host: _h, connection: _c, "user-agent": agent, "accept-encoding": _e, ...sent } = seen[0]!;
  assert.ok(agent === undefined || agent.startsWith("Bun/"));
  assert.deepEqual(sent, { accept: "text/html", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" });
  seen.length = 0;
  await manual("2 回目", get(form()));
  assert.ok(logs.some((l) => l.includes("自動の送信")));
  for (const m of [id, ALICE, "conn-secret", TO]) assert.ok(!logs.join("\n").includes(m), m);
});

test("登録済みの接続でも、渡していない form・設定の無い接続・違う範囲では自動にしない", async () => {
  await manual("渡していない", get(form()));
  for (const name of ["off", "empty"]) {
    give(name);
    await manual(name, get(form(name)));
  }
  give("on", { session: "p1" });
  await manual("session が共通を置き換えた", get(form("on", "session/p1")));
  give();
  await manual("共通に渡した物を session で読む", get(form("on", "session/p1")));
});

test("移動の印が無い、利用者が違う、期限切れ、設定の変更では手動で、許可は残らない。印か利用者の形が違えば断り、許可も form も残る", async () => {
  const { "x-bantou-web-navigation": _n, ...noNav } = nav();
  const { "x-bantou-web-subject": _s, ...noSubject } = nav();
  give();
  for (const h of [{ ...nav(), "x-bantou-web-navigation": "iframe" }, { ...nav(), "x-bantou-web-navigation": "" }, { ...nav(), "x-bantou-web-navigation": ["document", "document"] }, noSubject, nav("x"), { ...nav(), "x-bantou-web-subject": [ALICE, BOB] }] as OutgoingHttpHeaders[]) assert.equal((await get(form(), h)).status, 403, JSON.stringify(h));
  assert.equal(seen.length, 0);
  assert.equal((await get(form())).csp, `${AUTO_PAGE}, ${AUTO_CSP}`);
  seen.length = 0;
  const bad: [string, OutgoingHttpHeaders][] = [
    ["印が無い", noNav],
    ["browser の印だけ", { ...noNav, "sec-fetch-mode": "navigate", "sec-fetch-dest": "document", "sec-fetch-site": "same-origin" }],
    ["他の利用者", nav(BOB)],
  ];
  for (const [why, h] of bad) {
    give();
    await manual(why, get(form(), h));
    await manual(`${why} の後の正しい要求`, get(form()));
  }
  give("on", { key: "key-other" });
  await manual("他の鍵", get(form()));
  give();
  clock.t += MCP_AUTH_GRANT_MS;
  await manual("期限切れ", get(form()));
  give();
  (data.common.on as Record<string, unknown>).headers = { "X-Secret": "changed" };
  await manual("渡した後に設定が変わった", get(form()));
  // 認証の無い要求は許可に届かない
  give();
  assert.equal((await get(form(), { ...nav(), authorization: "Bearer no" })).status, 401);
  assert.equal((await get(form())).csp, `${AUTO_PAGE}, ${AUTO_CSP}`);
});

test("上流の答えが契約と違えば、script を動かさない", async () => {
  const withCsp = async (csp: string | string[] | undefined) => {
    answer.headers = { "content-type": "text/html", ...(csp === undefined ? {} : { "content-security-policy": csp }) };
    give();
    return (await get(form())).csp;
  };
  const other = `'sha256-${createHash("sha256").update("evil()").digest("base64")}'`;
  for (const csp of [
    undefined, "default-src 'none'", `form-action ${TO}`, `script-src ${HASH}`,
    ...[other, `${HASH} ${other}`, `${HASH} 'unsafe-inline'`, "'unsafe-inline'", "'none'", "*"].map((s) => `script-src ${s}; form-action ${TO}`),
    ...[`${TO}/`, `${TO}/apps/new`, "https://other.invalid", `${TO} https://other.invalid`, "https://*.invalid", "*", "'self'", "http://provider.invalid", ""].map((s) => `script-src ${HASH}; form-action ${s}`),
    `script-src ${HASH}; script-src 'unsafe-inline'; form-action ${TO}`, `script-src ${HASH}; script-src-elem 'unsafe-inline'; form-action ${TO}`, `script-src ${HASH}; form-action ${TO}; form-action *`,
    [`script-src ${HASH}; form-action ${TO}`, "default-src 'none'"],
  ]) {
    const got = await withCsp(csp);
    assert.ok(!got.includes("allow-scripts") && got.includes(MCP_AUTH_CSP), JSON.stringify(csp));
  }
  for (const [status, type] of [[204, "text/html"], [400, "text/html"], [201, "text/html"], [200, "text/plain"]] as const) {
    answer = { status, headers: { "content-type": type, "content-security-policy": AUTO_PAGE }, body: status === 204 ? "" : "x" };
    give();
    const r = await get(form());
    assert.deepEqual([r.status, r.csp], [status, `${AUTO_PAGE}, ${MCP_AUTH_CSP}`]);
  }
  // redirect は追わず、大きすぎる物・page でない物も今までと同じ 502
  const before = seen.length;
  for (const a of [
    { status: 302, headers: { location: `${at}/elsewhere`, "content-type": "text/html", "content-security-policy": AUTO_PAGE }, body: "" },
    { status: 200, headers: { "content-type": "application/json" }, body: "{}" },
    { status: 200, headers: { "content-type": "text/html", "content-security-policy": AUTO_PAGE }, body: "x".repeat(300 * 1024) },
  ]) {
    answer = a;
    give();
    const r = await get(form());
    assert.deepEqual([r.status, r.headers.location, r.csp.includes("allow-scripts")], [502, undefined, false]);
  }
  assert.equal(seen.length, before + 3);
  assert.ok(metadata().every((m) => m[0] === "navigate" && m[1] === "document"));
});

/** 終わらない本文を、読まれる限り送る相手。bun の中の server は切断が分からないので、別の node で動かす。 */
const ENDLESS = `
  const s = require("node:net").createServer((c) => {
    let n = 0;
    c.on("error", () => {}).on("close", () => console.log("closed " + n));
    c.once("data", () => {
      c.write("HTTP/1.1 200 OK\\r\\ncontent-type: text/html\\r\\ntransfer-encoding: chunked\\r\\n\\r\\n");
      const part = "10000\\r\\n" + "x".repeat(65536) + "\\r\\n";
      const pump = () => { while (!c.destroyed && n < 2 ** 30) { n += 65536; if (!c.write(part)) return void c.once("drain", pump); } };
      pump();
    });
  }).listen(0, "127.0.0.1", () => console.log("port " + s.address().port));
`;

test("終わらない大きな本文: 上限を超えた所で 502 にし、接続も切る。残りを読み続けない", async () => {
  const sender = spawn("node", ["-e", ENDLESS], { stdio: ["ignore", "pipe", "inherit"] });
  let out = "";
  sender.stdout.setEncoding("utf8").on("data", (d) => (out += d));
  const line = async (re: RegExp) => {
    for (let i = 0; i < 200; i++) {
      const m = re.exec(out);
      if (m) return Number(m[1]);
      await new Promise((f) => setTimeout(f, 25));
    }
    throw new Error(`出ない: ${re} ${out}`);
  };
  try {
    const url = `http://127.0.0.1:${await line(/port (\d+)/)}/mcp`;
    for (const name of ["on", "off"]) {
      (data.common[name] as Record<string, unknown>).url = url;
      give(name);
      out = "";
      assert.equal((await get(form(name))).status, 502);
      const sent = await line(/closed (\d+)/);
      assert.ok(sent < 128 * 1024 * 1024, `${name}: 切れるまでに ${sent} byte`);
    }
  } finally {
    sender.kill();
  }
});

test("途中の切断・時間切れ・不正な status は 502。手動でも自動でも同じで、その後も動く", async () => {
  let answerRaw: (s: Socket) => void = () => {};
  const open = new Set<Socket>();
  const server = createRawServer((s) => {
    open.add(s);
    s.on("error", () => {}).once("data", () => answerRaw(s));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
  const head = (more = "", status = "200 OK") => `HTTP/1.1 ${status}\r\ncontent-type: text/html\r\n${more}\r\n`;
  const cases: [string, (s: Socket) => void, slow?: boolean][] = [
    ["長さだけ大きい", (s) => void s.write(head(`content-length: ${2 ** 30}\r\n`) + "x".repeat(300 * 1024))],
    ["途中で切れる", (s) => void s.write(head("content-length: 100\r\n") + "abc", () => s.destroy())],
    ["chunked の途中で切れる", (s) => void s.write(head("transfer-encoding: chunked\r\n") + "3\r\nabc\r\n", () => s.destroy())],
    ["header の前に切れる", (s) => void s.destroy()],
    ["本文が止まる", (s) => void s.write(head("content-length: 100\r\n") + "abc"), true],
    ["答えない", () => {}, true],
    ["101", (s) => void s.write("HTTP/1.1 101 Switching Protocols\r\nupgrade: x\r\nconnection: upgrade\r\n\r\n")],
    ["HTTP でない", (s) => void s.end("garbage\r\n\r\n")],
    ...["600 X", "999 X", "304 Not Modified"].map((st): [string, (s: Socket) => void] => [st, (s) => void s.end(head("content-length: 0\r\nconnection: close\r\n", st))]),
  ];
  try {
    for (const name of ["on", "off"]) {
      const c = data.common[name] as Record<string, unknown>;
      const good = c.url;
      c.url = url;
      for (const [why, f, slow] of cases) {
        answerRaw = f;
        give(name);
        const t = performance.now();
        const r = await get(form(name));
        const ms = performance.now() - t;
        assert.deepEqual([r.status, r.csp.includes("allow-scripts")], [502, false], `${name}: ${why}`);
        // 中継の時間の上限は、この試験では 1 秒
        assert.ok(slow ? ms > 900 && ms < 2500 : ms < 900, `${name}: ${why} ${ms} ms`);
      }
      c.url = good;
    }
    give();
    assert.equal((await get(form())).csp, `${AUTO_PAGE}, ${AUTO_CSP}`);
  } finally {
    for (const s of open) s.destroy();
    server.close();
  }
});

test("許可の取り消しは、その許可だけに効く", async () => {
  const ref = { name: "on", page: `credential/form/${id}` };
  const who = { key: keyId, subject: ALICE };
  const old = grants.give(ref, who);
  const now = grants.give(ref, who);
  old();
  assert.equal((await get(form())).csp, `${AUTO_PAGE}, ${AUTO_CSP}`, "置き換わった後の古い取り消しは効かない");
  now();
  grants.give(ref, who)();
  seen.length = 0;
  await manual("取り消した後", get(form()));
});

test("callback では許可を使わず、移動の印も送らない", async () => {
  give();
  const r = await get("/mcp-auth/common/on/credential/callback?code=1&state=2");
  assert.deepEqual([r.status, r.csp], [200, `${AUTO_PAGE}, ${MCP_AUTH_CSP}`]);
  assert.ok(seen[0]!["sec-fetch-mode"] !== "navigate" && seen[0]!["sec-fetch-dest"] === undefined);
  assert.equal((await get(form())).csp, `${AUTO_PAGE}, ${AUTO_CSP}`);
});

test("許可の数には上限が在り、期限が切れた物から空く", () => {
  const g = createMcpAuthGrants({ connections: () => data, now: () => clock.t });
  const ref = (i: number) => ({ name: "on", page: `credential/form/f${i}` });
  const who = { key: "k", subject: ALICE };
  for (let i = 0; i <= MCP_AUTH_MAX_GRANTS; i++) g.give(ref(i), who);
  assert.deepEqual(g.take(ref(MCP_AUTH_MAX_GRANTS), who), []);
  clock.t += MCP_AUTH_GRANT_MS;
  g.give(ref(1000), who);
  assert.deepEqual(g.take(ref(1000), who), [TO]);
  g.give(ref(1), { key: null, subject: ALICE });
  assert.deepEqual(g.take(ref(1), { key: null, subject: ALICE }), []);
  assert.equal(autoSubmitCsp(null, [TO]), undefined);
});

test("設定: https の origin の配列だけを受ける。無い物・旧形式・http 以外は自動にしない。agent の起動の設定には載らない", () => {
  const def = (v: unknown, type = "http") => ({ type, url: "http://127.0.0.1:1/mcp", ...(v === undefined ? {} : { authAutoSubmitOrigins: v }) });
  for (const v of [undefined, [], [TO], [TO, "https://a.example:8443"]]) assert.deepEqual(serverDefIssues(def(v)), [], JSON.stringify(v));
  for (const v of [null, TO, {}, [1], ["*"], ["https://*.example"], [`${TO}/`], [`${TO}/x`], ["http://a.example"], ["HTTPS://a.example"], ["https://u@a.example"], ["https:"], ["null"], Array(9).fill(TO)]) {
    const issues = serverDefIssues(def(v));
    assert.equal(issues.length, 1, JSON.stringify(v));
    assert.ok(!issues[0]!.includes("a.example"));
    assert.deepEqual(autoSubmitOriginsOf(def(v)), []);
  }
  // 設定の画面は見えない項目を残して保存するので、接続方式を変えても保存でき、効かない
  for (const other of [def([TO], "sse"), { command: "x", authAutoSubmitOrigins: [TO] }]) {
    assert.deepEqual(serverDefIssues(other), []);
    assert.deepEqual(autoSubmitOriginsOf(other), []);
  }
  assert.deepEqual(autoSubmitOriginsOf({ ...def([TO]), transport: "http" }), []);
  const mcp = buildSessionMcp(data, { get: () => undefined } as never, "p2");
  assert.deepEqual(Object.keys(mcp.servers).sort(), ["empty", "off", "on"]);
  assert.ok(!JSON.stringify([mcp, memoryEntry(def([TO]), "p2")]).includes("authAutoSubmit"));
  assert.equal((data.common.on as Record<string, unknown>).authAutoSubmitOrigins !== undefined, true);
});
