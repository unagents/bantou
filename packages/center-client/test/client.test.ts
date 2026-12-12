// The assembly (`createCenterClient`): rpc, health, event fan-out. The center is a fake HTTP server on 127.0.0.1.

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { createCenterClient, type CenterClient, type CenterClientOptions, type SettingsStore } from "../src/index.ts";
import { FakeCenter, deadUrl } from "./helpers/fake-center.ts";

const TOKEN = "tok-ABCDEF123456-secret";
const PASS = "pw-Zx9Qq7Lm";

const memStore = (initial?: unknown): SettingsStore & { value: unknown } => {
  const s = {
    value: initial,
    async read() {
      return s.value;
    },
    async write(v: unknown) {
      s.value = v;
    },
  };
  return s;
};

const live: { c: CenterClient; center?: FakeCenter }[] = [];
const mk = (store: SettingsStore, o: Partial<CenterClientOptions> = {}) => {
  const c = createCenterClient({ settingsStore: store, env: {}, ...o });
  live.push({ c });
  return c;
};
afterEach(async () => {
  for (const l of live.splice(0)) {
    await l.c.close();
    await l.center?.close();
  }
});

async function withCenter(over: Partial<CenterClientOptions> = {}) {
  const center = await FakeCenter.start(TOKEN);
  const u = new URL(center.url);
  u.username = "user";
  u.password = PASS;
  const store = memStore({ enabled: false, port: 7910, workspace: "~/.bantou", token: "", remote: { url: u.href, token: TOKEN } });
  const c = mk(store, over);
  live[live.length - 1]!.center = center;
  return { center, c, store };
}

const post = (c: CenterClient, cmd: string, body?: unknown) => c.rpc(cmd, body === undefined ? "" : JSON.stringify(body));
const noSecret = (v: unknown) => {
  const s = JSON.stringify(v);
  assert.ok(!s.includes(TOKEN), `token in ${s}`);
  assert.ok(!s.includes(PASS), `password in ${s}`);
};

test("only own command names are commands (404): unknown, tools, prototype keys, Cork, ip/snippet", async () => {
  const { c } = await withCenter();
  for (const cmd of ["nope", "constructor", "__proto__", "toString", "hasOwnProperty", "center_status", "center_regenerate_token",
    "center_local_ips", "center_connect_snippets", "workspace_open", "session_output_start", "session_input", ""]) {
    const r = await post(c, cmd);
    assert.equal(r.status, 404, cmd);
  }
});

test("center_get_settings: no token, tokenSet, no userinfo", async () => {
  const { c } = await withCenter();
  const r = await post(c, "center_get_settings");
  assert.equal(r.status, 200);
  const s = r.body as { token: string; tokenSet: boolean; remote: { url: string; token: string; tokenSet: boolean } };
  assert.equal(s.token, "");
  assert.equal(s.remote.token, "");
  assert.equal(s.remote.tokenSet, true);
  assert.ok(!s.remote.url.includes("@"));
  noSecret(r.body);
});

test("center_get_settings with the destination from env only (the web's config file): no token, tokenSet", async () => {
  const c = mk(memStore(), { env: { CENTER_URL: "http://127.0.0.1:1/mcp", CENTER_TOKEN: TOKEN } });
  const r = await post(c, "center_get_settings");
  assert.equal(r.status, 200);
  const s = r.body as { token: string; remote: { url: string; token: string; tokenSet: boolean } };
  assert.equal(s.remote.token, "");
  assert.equal(s.remote.tokenSet, true);
  noSecret(r.body);
});

test("center_set_settings is not a command (404) and changes nothing", async () => {
  const { c, store } = await withCenter();
  const before = JSON.stringify(store.value);
  const r = await post(c, "center_set_settings", { settings: { enabled: false, port: 1, workspace: "~", token: "", remote: { url: "http://127.0.0.1:1/mcp", token: "other-token-0123456789" } } });
  assert.equal(r.status, 404);
  assert.equal(JSON.stringify(store.value), before);
});

test("center_call: allowed tool passes, tool outside the list is 404 and nothing is sent", async () => {
  const { c, center } = await withCenter();
  center.tools.set("remote_list", { ok: true });
  const ok = await post(c, "center_call", { name: "remote_list", arguments: { a: 1 } });
  assert.equal(ok.status, 200);
  assert.deepEqual((ok.body as { content: { text: string }[] }).content[0]!.text, '{"ok":true}');
  for (const name of ["rc_status", "session_delete", "nope"]) {
    const before = center.count("tools/call");
    const r = await post(c, "center_call", { name });
    assert.equal(r.status, 404, name);
    assert.equal(center.count("tools/call"), before);
  }
  assert.equal((await post(c, "center_call", {})).status, 400);
  assert.equal((await post(c, "center_call", { name: "rc_list", arguments: [] })).status, 400);
});

test("a tool result that carries the token and the URL password is cleaned (raw and inside JSON text)", async () => {
  const { c, center } = await withCenter();
  center.tools.set("center_settings_get", { settings: { note: `t=${TOKEN} p=${PASS}`, weird: 'a"b' } });
  center.rawTools.set("rc_list", `leak ${TOKEN} http://user:${PASS}@127.0.0.1:1/mcp`);
  const r1 = await post(c, "center_call", { name: "center_settings_get" });
  assert.equal(r1.status, 200);
  noSecret(r1.body);
  assert.match(JSON.stringify(r1.body), /\*\*\*/);
  const r2 = await post(c, "center_call", { name: "rc_list" });
  noSecret(r2.body);
});

test("a tool error and a center failure do not carry the secrets", async () => {
  const { c, center } = await withCenter();
  center.errorTools.set("rc_list", `bad ${TOKEN} ${PASS}`);
  const r = await post(c, "center_call", { name: "rc_list" });
  assert.equal(r.status, 502);
  noSecret(r.body);
  center.requiredToken = "changed-token-0123456789"; // now 401
  const r2 = await post(c, "center_call", { name: "remote_list" });
  assert.equal(r2.status, 502);
  noSecret(r2.body);
});

test("rpc body: bad JSON 400, array 400, too large 413, empty and null are no args", async () => {
  const { c } = await withCenter();
  assert.equal((await c.rpc("center_get_settings", "{bad")).status, 400);
  assert.equal((await c.rpc("center_get_settings", "[]")).status, 400);
  assert.equal((await c.rpc("center_get_settings", "null")).status, 200);
  assert.equal((await c.rpc("center_get_settings", " ")).status, 200);
  assert.equal((await c.rpc("center_call", JSON.stringify({ name: "x".repeat(2 * 1024 * 1024) }))).status, 413);
});

test("sessions: list is the cache, refresh reads the center, create / update / settings / hints follow the Rust commands", async () => {
  const { c, center } = await withCenter();
  center.tools.set("session_list", [{ name: "a", state: "running", path: "/w/a" }]);
  center.tools.set("session_create", { name: "b", state: "running" });
  center.tools.set("session_update", { name: "c" });
  center.tools.set("session_sleep", { name: "a", state: "stopped", sleeping: true });
  center.tools.set("session_wake", { name: "a", state: "connected", sleeping: false });
  center.tools.set("session_settings_get", { name: "a", settings: { instructions: "x" } });
  center.tools.set("session_settings_update", { name: "a", settings: { instructions: null } });
  center.tools.set("center_info", { workspace: " /ws " });

  assert.deepEqual((await post(c, "list_sessions")).body, { sessions: [], reachable: true, reason: null, rev: 0 });
  const rf = (await post(c, "refresh_sessions")).body as { sessions: { name: string }[]; rev: number };
  assert.deepEqual(rf.sessions.map((s) => s.name), ["a"]);
  assert.equal(rf.rev, 1);

  const cr = await post(c, "create_session", { name: " b ", path: null, settings: { instructions: "  " } });
  assert.equal(cr.status, 200);
  assert.equal((cr.body as { name: string }).name, "b");
  const sent = center.log.filter((r) => r.body?.method === "tools/call" && r.body.params.name === "session_create").at(-1)!;
  assert.deepEqual(sent.body.params.arguments, { name: "b" });
  assert.ok(center.count("tools/call") >= 3);

  const up = await post(c, "session_update", { name: "a", newName: "c", path: null, moveDir: null });
  assert.equal(up.status, 200);
  const su = center.log.filter((r) => r.body?.params?.name === "session_update").at(-1)!;
  assert.deepEqual(su.body.params.arguments, { name: "a", newName: "c" });

  // sleep / wake: the name (trimmed) goes to the center's tool; the answer is the session with `sleeping`, and the list is read again
  const sl = await post(c, "session_sleep", { name: " a " });
  assert.equal(sl.status, 200);
  assert.equal((sl.body as { sleeping: boolean }).sleeping, true);
  const slSent = center.log.filter((r) => r.body?.params?.name === "session_sleep").at(-1)!;
  assert.deepEqual(slSent.body.params.arguments, { name: "a" });
  const wk = await post(c, "session_wake", { name: "a" });
  assert.equal((wk.body as { sleeping: boolean }).sleeping, false);
  assert.deepEqual(center.log.filter((r) => r.body?.params?.name === "session_wake").at(-1)!.body.params.arguments, { name: "a" });
  assert.equal((await post(c, "session_sleep", {})).status, 400);

  assert.deepEqual((await post(c, "session_get_settings", { name: "a" })).body, { instructions: "x" });
  assert.deepEqual((await post(c, "session_update_settings", { name: "a", settings: { instructions: "  " } })).body, { instructions: null } as never);
  const sus = center.log.filter((r) => r.body?.params?.name === "session_settings_update").at(-1)!;
  assert.deepEqual(sus.body.params.arguments, { name: "a", settings: { instructions: null } });
  assert.deepEqual((await post(c, "session_path_hints")).body, { workspace: "/ws", canPick: false });

  assert.equal((await post(c, "create_session", {})).status, 400);
  assert.equal((await post(c, "session_update_settings", { name: "a", settings: { instructions: 1 } })).status, 400);
  assert.equal((await post(c, "session_update", { name: "a", moveDir: "yes" })).status, 400);
});

test("center down: refresh keeps the old list with reachable false; path hints have no workspace", async () => {
  const { c, center } = await withCenter();
  center.tools.set("session_list", [{ name: "a" }]);
  await post(c, "refresh_sessions");
  center.requiredToken = "changed-token-0123456789";
  const r = (await post(c, "refresh_sessions")).body as { sessions: unknown[]; reachable: boolean; reason: string };
  assert.equal(r.reachable, false);
  assert.equal(r.sessions.length, 1);
  noSecret(r);
  assert.deepEqual((await post(c, "session_path_hints")).body, { workspace: null, canPick: false });
});

test("health: no target / ok / unreachable, no secrets and no destination", async () => {
  const none = mk(memStore());
  const h0 = await none.health();
  assert.equal(h0.status, "no-target");
  assert.equal(h0.connected, false);
  assert.equal(h0.kind, "no-target");
  assert.ok(h0.reason);

  const { c, center } = await withCenter();
  const h1 = await c.health();
  assert.equal(h1.status, "ok");
  assert.ok(!("host" in h1), "no host in the health answer");
  assert.ok(!JSON.stringify(h1).includes(new URL(center.url).host), "the destination is not shown");
  assert.equal(h1.source, "remote");
  noSecret(h1);

  const dead = await deadUrl();
  const u = new URL(dead);
  u.username = "user";
  u.password = PASS;
  const down = mk(memStore({ enabled: false, port: 7910, workspace: "~", token: "", remote: { url: u.href, token: TOKEN } }));
  const h2 = await down.health();
  assert.equal(h2.status, "unreachable");
  noSecret(h2);
  assert.ok(!("host" in h2), "no host in the health answer");
  assert.ok(h2.kind !== undefined && h2.kind !== "no-target", String(h2.kind));
  const s2 = JSON.stringify(h2);
  assert.ok(!s2.includes(u.host) && !s2.includes(u.hostname), `the address is not in the answer: ${s2}`);
  assert.ok(!/\d+\.\d+\.\d+\.\d+|:\d{2,5}\b/.test(s2), `no address-like text: ${s2}`);
});

test("center_get_settings: the destination (remote.url) is not in the answer; connected items stay", async () => {
  const { c, center } = await withCenter();
  const r = await post(c, "center_get_settings");
  assert.equal(r.status, 200);
  const body = r.body as { remote?: { url: string; tokenSet?: boolean }; envLocks?: unknown };
  assert.equal(body.remote?.url, "");
  assert.equal(body.remote?.tokenSet, true);
  const s = JSON.stringify(r.body);
  assert.ok(!s.includes(new URL(center.url).host), `the destination is not shown: ${s}`);
  noSecret(r.body);
});

test("healthKind: error texts map to kinds without the text", async () => {
  const { healthKind } = await import("../src/client.ts");
  assert.equal(healthKind("connect ECONNREFUSED 192.0.2.1:7910"), "refused");
  assert.equal(healthKind("getaddrinfo ENOTFOUND center.example.invalid"), "dns");
  assert.equal(healthKind("connect EHOSTUNREACH 192.0.2.1:7910"), "host-unreachable");
  assert.equal(healthKind("The operation was aborted due to timeout"), "timeout");
  assert.equal(healthKind("HTTP 401"), "auth");
  assert.equal(healthKind("boom"), "error");
});

test("events: both center events and session changes reach every listener; one center subscription", async () => {
  const { c, center } = await withCenter();
  const conns: import("node:http").ServerResponse[] = [];
  center.onGet = (req, res) => {
    if (req.url !== "/events") return false;
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(": hi\n\n");
    conns.push(res);
    return true;
  };
  const a: unknown[] = [];
  const b: unknown[] = [];
  const ua = c.subscribe((e) => a.push(e));
  const ub = c.subscribe((e) => b.push(e));
  for (let i = 0; i < 100 && conns.length === 0; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(conns.length, 1);
  conns[0]!.write('event: sessions\ndata: {"reason":"created","name":"pm-a"}\n\n');
  for (let i = 0; i < 100 && (a.length === 0 || b.length === 0); i++) await new Promise((r) => setTimeout(r, 20));
  const want = [{ event: "center-sessions-changed", data: { reason: "created", name: "pm-a" } }];
  assert.deepEqual(a, want);
  assert.deepEqual(b, want);
  conns[0]!.write('event: session-message\ndata: {"session":"pm-a","text":"done","at":"2026-11-09T00:00:00.000Z"}\n\n');
  for (let i = 0; i < 100 && (a.length < 2 || b.length < 2); i++) await new Promise((r) => setTimeout(r, 20));
  const msg = { event: "center-session-message", data: { session: "pm-a", text: "done", at: "2026-11-09T00:00:00.000Z" } };
  assert.deepEqual(a[1], msg);
  assert.deepEqual(b[1], msg);
  center.tools.set("session_list", [{ name: "z" }]);
  await c.sessions.refresh();
  assert.deepEqual(a.at(-1), { event: "bantou://sessions-changed", data: null });
  ua();
  ub();
});

test("openEventStream: SSE frames, comment first, keep-alive, close ends it", async () => {
  const c = mk(memStore(), { keepAliveMs: 30 });
  const { readable, close } = c.openEventStream();
  let text = "";
  readable.on("data", (d: Buffer) => (text += d.toString()));
  await new Promise((r) => setTimeout(r, 120));
  assert.ok(text.startsWith(": ok\n\n"));
  assert.match(text, /: ka\n\n/);
  const ended = new Promise<void>((r) => readable.on("close", () => r()));
  close();
  await ended;
});

// ---- review of 3d: spellings of the secrets on every path, and the redactor branches ----

test("a tool body with the token in other spellings (case, URL-encoded, base64, \\u, JSON-escaped special chars) is cleaned", async () => {
  const special = 'sp"ec\\ial-tok-0123456789';
  const center = await FakeCenter.start(special);
  const store = memStore({ enabled: false, port: 7910, workspace: "~", token: "", remote: { url: center.url, token: special } });
  const c = mk(store);
  live[live.length - 1]!.center = center;
  const u = [...special].map((ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`).join("");
  center.tools.set("center_settings_get", {
    raw: special,
    upper: special.toUpperCase(),
    enc: encodeURIComponent(special),
    b64: Buffer.from(special).toString("base64"),
    b64url: Buffer.from(special).toString("base64url"),
    uni: u,
  });
  const r = await post(c, "center_call", { name: "center_settings_get" });
  assert.equal(r.status, 200);
  const text = JSON.stringify(r.body);
  for (const bad of [special, special.toUpperCase(), JSON.stringify(special).slice(1, -1), JSON.stringify(special.toUpperCase()).slice(1, -1),
    encodeURIComponent(special), Buffer.from(special).toString("base64"), Buffer.from(special).toString("base64url"), u]) {
    assert.ok(!text.includes(bad), `left: ${bad}`);
  }
  assert.ok(!text.toLowerCase().includes("sp\\\"ec"));
  assert.ok(!text.includes("0123456789"));
});

test("error text with the token in other spellings is cleaned (rpc error body)", async () => {
  const { c, center } = await withCenter();
  center.errorTools.set("rc_list", `${TOKEN.toUpperCase()} ${encodeURIComponent(TOKEN)} ${Buffer.from(TOKEN).toString("base64")}`);
  const r = await post(c, "center_call", { name: "rc_list" });
  assert.equal(r.status, 502);
  const s = JSON.stringify(r.body);
  assert.ok(!s.toUpperCase().includes(TOKEN.toUpperCase()));
  assert.ok(!s.includes(encodeURIComponent(TOKEN)) && !s.includes(Buffer.from(TOKEN).toString("base64")));
});

test("health reason: a secret only the redactor knows is cleaned (redactor on the health path)", async () => {
  const { c, center } = await withCenter();
  c.redactor.note(["only-redactor-knows-1"]);
  center.override = (method, _req, res) => {
    if (method !== "ping") return false;
    res.writeHead(500).end("boom only-redactor-knows-1 ONLY-REDACTOR-KNOWS-1");
    return true;
  };
  const h = await c.health();
  assert.equal(h.status, "unreachable");
  assert.ok(h.reason, "a reason is given");
  assert.ok(!(h.reason ?? "").toLowerCase().includes("only-redactor-knows-1"), h.reason);
});

test("rpc error text: a secret only the redactor knows is cleaned (redactor on the error path)", async () => {
  const { c, center } = await withCenter();
  c.redactor.note(["only-redactor-knows-2"]);
  center.errorTools.set("rc_list", "bad only-redactor-knows-2");
  const r = await post(c, "center_call", { name: "rc_list" });
  assert.equal(r.status, 502);
  assert.ok(!JSON.stringify(r.body).includes("only-redactor-knows-2"));
});

test("rpc result: a secret only the redactor knows is cleaned inside the value (redactor on the result path)", async () => {
  const { c, center } = await withCenter();
  c.redactor.note(["only-redactor-knows-3"]);
  center.tools.set("remote_list", { v: "x only-redactor-knows-3" });
  const r = await post(c, "center_call", { name: "remote_list" });
  assert.ok(!JSON.stringify(r.body).includes("only-redactor-knows-3"));
});

test("SSE body: a secret in an event is cleaned (redactor on the stream path)", async () => {
  const { c, center } = await withCenter();
  c.redactor.note(["only-redactor-knows-4"]);
  const conns: import("node:http").ServerResponse[] = [];
  center.onGet = (req, res) => {
    if (req.url !== "/events") return false;
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(": hi\n\n");
    conns.push(res);
    return true;
  };
  const { readable, close } = c.openEventStream();
  let text = "";
  readable.on("data", (d: Buffer) => (text += d.toString()));
  try {
    for (let i = 0; i < 100 && conns.length === 0; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(conns.length, 1);
    conns[0]!.write(`event: sessions\ndata: {"reason":"${TOKEN} only-redactor-knows-4","name":"n"}\n\n`);
    for (let i = 0; i < 100 && !text.includes("center-sessions-changed"); i++) await new Promise((r) => setTimeout(r, 20));
    assert.match(text, /center-sessions-changed/);
    assert.ok(!text.includes("only-redactor-knows-4"), text);
    assert.ok(!text.includes(TOKEN), text);
  } finally {
    close();
  }
});

test("log: warn lines of a failed rpc do not carry the secrets", async () => {
  const lines: string[] = [];
  const { c, center } = await withCenter({ logger: { info: (m) => lines.push(m), warn: (m) => lines.push(m) } });
  center.errorTools.set("rc_list", `bad ${TOKEN} ${TOKEN.toUpperCase()}`);
  await post(c, "center_call", { name: "rc_list" });
  assert.ok(lines.length > 0);
  noSecret(lines);
  assert.ok(!lines.join("\n").toUpperCase().includes(TOKEN.toUpperCase()));
});

test("log: a failed rpc is logged without a secret only the redactor knows", async () => {
  const lines: string[] = [];
  const { c, center } = await withCenter({ logger: { info: (m) => lines.push(m), warn: (m) => lines.push(m) } });
  c.redactor.note(["only-redactor-knows-5"]);
  center.errorTools.set("rc_list", "bad only-redactor-knows-5");
  await post(c, "center_call", { name: "rc_list" });
  assert.ok(lines.some((l) => l.includes("rpc center_call failed")), lines.join("|"));
  assert.ok(!lines.join("\n").includes("only-redactor-knows-5"));
});

// web: no answer to the browser names the center (URL, host, IP, port). Same idea as /api/health.
const noAddress = (v: unknown, url: string) => {
  const s = JSON.stringify(v);
  const u = new URL(url);
  assert.ok(!s.includes(u.host) && !s.includes(u.hostname), `the address is in the answer: ${s}`);
  assert.ok(!/\d+\.\d+\.\d+\.\d+|:\d{2,5}\b|:\/\//.test(s), `address-like text: ${s}`);
};

async function downClient() {
  const dead = await deadUrl();
  const c = mk(memStore({ enabled: false, port: 7910, workspace: "~", token: "", remote: { url: dead, token: TOKEN } }));
  return { c, dead };
}

test("web address: center_connection carries no URL and its error as a fixed sentence", async () => {
  const { c, center } = await withCenter();
  const ok = (await post(c, "center_connection")).body as { url?: string; connected: boolean };
  assert.equal(ok.connected, true);
  const { HIDDEN_URL } = await import("../src/client.ts");
  assert.equal(ok.url, HIDDEN_URL);
  noAddress(ok, center.url);
  const { c: down, dead } = await downClient();
  await post(down, "refresh_sessions");
  const r = (await post(down, "center_connection")).body as { url?: string; connected: boolean; lastError?: string };
  assert.equal(r.connected, false);
  assert.ok(r.lastError, "a sentence is given");
  noAddress(r, dead);
  const none = (await post(mk(memStore()), "center_connection")).body as { url?: string };
  assert.ok(!("url" in none));
});

test("web address: list_sessions / refresh_sessions reason has no address", async () => {
  const { c, dead } = await downClient();
  const r = (await post(c, "refresh_sessions")).body as { reachable: boolean; reason: string };
  assert.equal(r.reachable, false);
  assert.ok(r.reason);
  noAddress(r, dead);
  noAddress((await post(c, "list_sessions")).body, dead);
});

test("web address: an rpc error (center down) has no address", async () => {
  const { c, dead } = await downClient();
  const r = await post(c, "center_call", { name: "session_list", args: {} });
  assert.equal(r.status, 502);
  noAddress(r.body, dead);
});

test("web address: a connection failure carries only the fixed sentence of its kind; what the center answered passes as is", async () => {
  const { McpClient } = await import("../src/mcp.ts");
  const { HEALTH_REASON } = await import("../src/unreachable.ts");
  const errOf = (code: string | undefined) => {
    const cause = Object.assign(new Error(`connect ${code} 192.0.2.1:7910 center.example.invalid http%3A%2F%2Fhost\n3221225985`), code ? { code } : {});
    return Object.assign(new TypeError("fetch failed"), { cause });
  };
  const cases: Array<[unknown, keyof typeof HEALTH_REASON]> = [
    [errOf("ECONNREFUSED"), "refused"],
    [errOf("ENOTFOUND"), "dns"],
    [Object.assign(new Error("The operation was aborted due to timeout center.example.invalid"), { name: "TimeoutError" }), "timeout"],
    [errOf("EHOSTUNREACH"), "host-unreachable"],
    [errOf(undefined), "error"],
  ];
  for (const [err, kind] of cases) {
    const m = new McpClient({ fetch: (async () => { throw err; }) as unknown as typeof fetch });
    await assert.rejects(m.callTool("http://192.0.2.1:7910/mcp", "tok-0123456789ab", "session_list"), (e: Error) => {
      assert.equal(e.message, `session_list: ${HEALTH_REASON[kind]}`);
      for (const bad of ["192.0.2.1", "example.invalid", "3221225985", "%3A", "fetch failed", "7910"]) assert.ok(!e.message.includes(bad), e.message);
      return true;
    });
    assert.equal(m.lastError(), HEALTH_REASON[kind]);
  }
  // the center's own texts pass unchanged through safeText
  const { c } = await downClient();
  for (const t of ["session work:1 not found", "12:30 に再試行", "version 1.2.3.4"]) assert.equal(await c.safeText(t), t);
});
