// The web's guards on the GraphQL relay: a mutation not on the web's list and a write of a center-only setting are
// refused (403) before anything reaches the center, and no answer carries the center's token to the browser.

import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, test } from "node:test";
import { createGraphqlRelay, createRedactor, graphqlRefusal, type GraphqlReply, type Target } from "../src/index.ts";

const TOKEN = "tok-ABCDEF123456-secret";
const body = (query: string, variables?: Record<string, unknown>) => JSON.stringify({ query, ...(variables ? { variables } : {}) });

const servers: Server[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    await new Promise<void>((r) => s.close(() => r()));
  }
});

async function center(handler: (res: import("node:http").ServerResponse) => void | Promise<void>) {
  let hits = 0;
  const server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      hits++;
      void handler(res);
    });
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const target: Target = { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`, token: TOKEN, source: "remote" };
  return { target, hits: () => hits };
}

async function text(r: GraphqlReply): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of r.body) chunks.push(Buffer.from(c as Uint8Array));
  return Buffer.concat(chunks).toString("utf8");
}

test("refusal: a mutation not on the web's list is 403 (session deletion, replyWorker, an unknown one)", () => {
  for (const f of ['deleteSession(name: "a")', 'replyWorker(server: "s", sessionId: "x", order: "answer")', "somethingNew"]) {
    assert.equal(graphqlRefusal(body(`mutation { ${f} }`))?.status, 403, f);
  }
});

test("refusal: an allowed mutation and queries / subscriptions pass", () => {
  assert.equal(graphqlRefusal(body('mutation { sleepSession(name: "a") { name } }')), undefined);
  assert.equal(graphqlRefusal(body('mutation { stopSession(name: "a") }')), undefined);
  assert.equal(graphqlRefusal(body('mutation M($n: String!) { restartSession(name: $n) }', { n: "a" })), undefined);
  assert.equal(graphqlRefusal(body("{ sessions { reachable } }")), undefined);
  assert.equal(graphqlRefusal(body("subscription { sessionsChanged { name } }")), undefined);
  assert.equal(graphqlRefusal(body('mutation { updateCenterSettings(settings: { instructions: "x", openspecUrl: "http://h/mcp" }) { instructions } }')), undefined);
});

test("refusal: the desktop's approval and server operations pass; update, deletion and replyWorker do not", () => {
  for (const f of [
    'resolveApproval(id: "a", decision: "allow") { id }',
    'rejectApproval(id: "a") { id }',
    'revokeApproval(id: "a") { id }',
    'setServerMaxParallel(server: "s", value: 2) { name }',
  ]) {
    assert.equal(graphqlRefusal(body(`mutation { ${f} }`)), undefined, f);
  }
  for (const f of ["checkCenterUpdate { available }", "startCenterUpdate", 'deleteSession(name: "a")', 'replyWorker(server: "s", sessionId: "x", order: "answer")']) {
    assert.equal(graphqlRefusal(body(`mutation { ${f} }`))?.status, 403, f);
  }
});

test("refusal: the named-agent operations pass from the web (same as the desktop)", () => {
  for (const f of [
    'createNamedAgent(name: "w", kind: "claude", path: "/opt/c/claude") { id }',
    'updateNamedAgent(id: "a-1", name: "w2") { id }',
    'updateNamedAgent(id: "a-1", color: "rose") { id color }',
    'setDefaultAgent(agentId: "a-1") { id isNewSessionDefault }',
    'setDefaultAgent(agentId: null) { id }',
    'deleteNamedAgent(id: "a-1")',
    'checkAgentExecutable(kind: "claude", path: "/opt/c/claude") { ok }',
    'setSessionAgent(name: "a", agentId: "a-1", acknowledgeNewConversation: true) { name agentId }',
  ]) {
    assert.equal(graphqlRefusal(body(`mutation { ${f} }`)), undefined, f);
  }
  assert.equal(graphqlRefusal(body("query { namedAgents { id name color isNewSessionDefault } defaultAgentId }")), undefined);
});

test("refusal: the named-agent login operations pass from the web (same as the desktop)", () => {
  for (const f of [
    'startAgentLogin(agentId: "a-1") { attemptId state }',
    'submitAgentLoginCode(attemptId: "x", code: "abc") { state }',
    'cancelAgentLogin(attemptId: "x") { state }',
    'checkAgentLogin(agentId: "a-1") { id login }',
  ]) {
    assert.equal(graphqlRefusal(body(`mutation { ${f} }`)), undefined, f);
  }
  assert.equal(graphqlRefusal(body("mutation M($i: String!, $c: String!) { submitAgentLoginCode(attemptId: $i, code: $c) { state } }", { i: "x", c: "abc" })), undefined);
  assert.equal(graphqlRefusal(body('query { agentLoginAttempt(attemptId: "x") { state loginUrl } }')), undefined);
});

test("refusal: submitAgentCredential and namedAgentChanged pass, and the refusal text never carries the variables", () => {
  const q = "mutation M($a: String!, $c: String!) { submitAgentCredential(agentId: $a, credential: $c) { ok reason agent { id } } }";
  assert.equal(graphqlRefusal(body(q, { a: "a-1", c: "sk-ant-oat-SECRET-VALUE" })), undefined);
  assert.equal(graphqlRefusal(body('mutation { submitAgentCredential(agentId: "a-1", credential: "x") { ok } }')), undefined);
  assert.equal(graphqlRefusal(body("subscription { namedAgentChanged { id removed agent { id loginStatus } } }")), undefined);
  // a refused document that carries a credential variable must not echo it
  const refused = graphqlRefusal(body("mutation M($c: String!) { deleteSession(name: $c) }", { c: "sk-ant-oat-SECRET-VALUE" }));
  assert.equal(refused?.status, 403);
  assert.ok(!JSON.stringify(refused).includes("SECRET-VALUE"));
});

test("refusal: deleteSessionRequest (a request of the changes list) passes, by name or variable, while a session deletion stays refused", () => {
  assert.equal(graphqlRefusal(body('mutation { deleteSessionRequest(session: "s", id: "r") { id title change } }')), undefined);
  assert.equal(graphqlRefusal(body("mutation M($s: String!, $i: String!) { deleteSessionRequest(session: $s, id: $i) { id } }", { s: "s", i: "r" })), undefined);
  for (const f of ['deleteSession(name: "a")', 'deleteSessionRequests(session: "s")', 'deleteRequest(id: "r")']) {
    assert.equal(graphqlRefusal(body(`mutation { ${f} }`))?.status, 403, f);
  }
  // an allowed one beside a refused one in the same document is still refused
  assert.equal(graphqlRefusal(body('mutation { deleteSessionRequest(session: "s", id: "r") { id } deleteSession(name: "a") }'))?.status, 403);
});

test("refusal: a center-only key in settings is 403 — inline, by variable, null too, behind an alias", () => {
  const bad = [
    body('mutation { updateCenterSettings(settings: { memory: { type: "http" } }) { instructions } }'),
    body("mutation($s: CenterSettingsInput!) { updateCenterSettings(settings: $s) { instructions } }", { s: { mcpServers: { a: {} } } }),
    body("mutation($m: JSON) { updateSessionSettings(name: \"a\", settings: { mcpSecrets: $m }) { instructions } }", { m: { k: "v" } }),
    body('mutation { x: updateSessionSettings(name: "a", settings: { coordinator: null }) { instructions } }'),
    body('mutation($s: ProjectSettingsInput) { createSession(name: "a", settings: $s) { name } }', { s: { projectMemory: {} } }),
  ];
  for (const b of bad) assert.equal(graphqlRefusal(b)?.status, 403, b);
});

test("refusal: a settings variable with only a default (or no value) cannot get past the guard", () => {
  const bad = [
    body('mutation($s: CenterSettingsInput = { mcpServers: { a: {} } }) { updateCenterSettings(settings: $s) { instructions } }'),
    body('mutation($s: CenterSettingsInput = { memory: null }) { updateCenterSettings(settings: $s) { instructions } }', {}),
    body("mutation($s: CenterSettingsInput) { updateCenterSettings(settings: $s) { instructions } }"),
    body("mutation($s: CenterSettingsInput) { updateCenterSettings(settings: $s) { instructions } }", { other: 1 }),
  ];
  for (const b of bad) assert.equal(graphqlRefusal(b)?.status, 403, b);
  // a variable with a value actually sent (a harmless one, even with a default) passes
  const ok = body('mutation($s: CenterSettingsInput = { instructions: "d" }) { updateCenterSettings(settings: $s) { instructions } }', { s: { instructions: "x" } });
  assert.equal(graphqlRefusal(ok), undefined);
});

test("refusal: an alias cannot hide a mutation; a fragment at the root and every mutation of the document are checked", () => {
  assert.equal(graphqlRefusal(body('mutation { sleepSession: deleteSession(name: "a") }'))?.status, 403);
  assert.equal(graphqlRefusal(body("mutation { ...F } fragment F on Mutation { deleteSession(name: \"a\") }"))?.status, 403);
  assert.equal(graphqlRefusal(body('mutation A { sleepSession(name: "a") { name } } mutation B { deleteSession(name: "a") }') )?.status, 403);
});

test("refusal: what cannot be checked is 400 (not JSON, no query, a batch, not GraphQL)", () => {
  assert.equal(graphqlRefusal("nope")?.status, 400);
  assert.equal(graphqlRefusal("{}")?.status, 400);
  assert.equal(graphqlRefusal("[]")?.status, 400);
  assert.equal(graphqlRefusal(JSON.stringify([{ query: "{ a }" }]))?.status, 400);
  assert.equal(graphqlRefusal(body("mutation {"))?.status, 400);
});

test("relay: a refused mutation is 403 and never reaches the center", async () => {
  const c = await center((res) => void res.end("{}"));
  const relay = createGraphqlRelay({ getTarget: async () => c.target });
  const r = await relay.forward(body('mutation { updateCenterSettings(settings: { memory: null }) { instructions } }'), undefined);
  assert.equal(r.status, 403);
  assert.match(await text(r), /errors/);
  assert.equal(c.hits(), 0);
});

test("relay: the center's token in a JSON answer (a plain one and an error) never reaches the browser", async () => {
  const c = await center((res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ data: { centerSettings: { mcpServers: { a: { headers: { Authorization: `Bearer ${TOKEN}` } } } } }, errors: [{ message: `bad ${TOKEN}` }] }));
  });
  const redactor = createRedactor({ selectTarget: async () => c.target });
  const relay = createGraphqlRelay({ getTarget: async () => c.target, redactor });
  const out = await text(await relay.forward(body("{ centerSettings { mcpServers } }"), undefined));
  assert.ok(!out.includes(TOKEN));
  assert.ok(out.includes("***"));
  JSON.parse(out);
});

test("relay: a token split across two chunks of an SSE stream is still cleaned (frames, not chunks)", async () => {
  const c = await center(async (res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    const frame = `event: next\ndata: {"data":{"x":"${TOKEN}"}}\n\n`;
    const cut = frame.indexOf(TOKEN) + 8;
    res.write(frame.slice(0, cut));
    await new Promise((r) => setTimeout(r, 50));
    res.write(frame.slice(cut));
    res.write("event: next\ndata: {}\n\n");
    res.end("event: complete\ndata:");
  });
  const redactor = createRedactor({ selectTarget: async () => c.target });
  const relay = createGraphqlRelay({ getTarget: async () => c.target, redactor });
  const out = await text(await relay.forward(body("subscription { sessionsChanged { name } }"), "text/event-stream"));
  assert.ok(!out.includes(TOKEN));
  assert.ok(out.startsWith('event: next\ndata: {"data":{"x":"***"}}\n\nevent: next\ndata: {}\n\n'));
  assert.ok(out.endsWith("event: complete\ndata:"));
});

test("refusal: combinations that hide a mutation not on the list behind an allowed name are 403", () => {
  const cases: Array<[string, string?]> = [
    // alias: an allowed name as the alias of a refused field
    ['mutation { sleepSession: deleteSession(name: "a") }'],
    ['mutation { sleepSession(name: "a") { name } restartSession: replyWorker(server: "s", sessionId: "x", order: "o") }'],
    // several operations: the selected one is allowed, another carries the refused one
    ['mutation A { sleepSession(name: "a") { name } } mutation B { deleteSession(name: "a") }', "A"],
    ['query Q { sessions { reachable } } mutation B { sleepSession: deleteSession(name: "a") }', "Q"],
    // fragments: inline and named, at the root, mixed with an allowed field
    ['mutation { sleepSession(name: "a") { name } ... on Mutation { deleteSession(name: "a") } }'],
    ['mutation { sleepSession(name: "a") { name } ...F } fragment F on Mutation { restartSession: deleteSession(name: "a") }'],
    ['mutation A { sleepSession(name: "a") { name } } mutation B { ...F } fragment F on Mutation { sleepSession(name: "a") { name } }', "A"],
    // an alias over the settings mutation with a center-only key
    ['mutation { sleepSession(name: "a") { name } s: updateCenterSettings(settings: { openspecUrl: "http://h/mcp", memory: null }) { instructions } }'],
  ];
  for (const [q, op] of cases) {
    const text = JSON.stringify({ query: q, ...(op ? { operationName: op } : {}) });
    assert.equal(graphqlRefusal(text)?.status, 403, q);
  }
});

test("refusal: the conversation view's setPermissionMode passes from the web (L4: the same as the desktop)", () => {
  assert.equal(graphqlRefusal(body('mutation { setPermissionMode(session: "s", mode: "plan") }')), undefined);
  assert.equal(graphqlRefusal(body("mutation M($s: String!, $m: String!) { setPermissionMode(session: $s, mode: $m) }", { s: "s", m: "plan" })), undefined);
});

test("refusal: the temporary chat's openTempChat / closeTempChat pass from the web", () => {
  assert.equal(graphqlRefusal(body('mutation { openTempChat(session: "s") { key } }')), undefined);
  assert.equal(graphqlRefusal(body('mutation { closeTempChat(session: "s") }')), undefined);
});

test("remote agent: setRemoteAgent and removeRemoteAgent pass the web's list", () => {
  assert.equal(graphqlRefusal(body('mutation { setRemoteAgent(session: "s", server: "v", pluginId: "claude", modelId: "m") { server } }')), undefined);
  assert.equal(graphqlRefusal(body('mutation { removeRemoteAgent(session: "s", server: "v") { server } }')), undefined);
});

test("D127: setSessionAgentOption passes from the web (inline and by variable); a mutation not on the list stays 403", () => {
  assert.equal(graphqlRefusal(body('mutation { setSessionAgentOption(name: "a", key: "k", value: "v") { name } }')), undefined);
  assert.equal(graphqlRefusal(body("mutation M($n: String!, $k: String!) { setSessionAgentOption(name: $n, key: $k, value: null) { name } }", { n: "a", k: "k" })), undefined);
  for (const f of ['deleteSession(name: "a") { name }', 'setSessionAgentOptions(name: "a", key: "k") { name }', 'checkCenterUpdate { ok }']) {
    assert.equal(graphqlRefusal(body(`mutation { ${f} }`))?.status, 403, f);
  }
  // beside a refused one in the same document it is still refused
  assert.equal(graphqlRefusal(body('mutation { setSessionAgentOption(name: "a", key: "k") { name } deleteSession(name: "a") }'))?.status, 403);
});

test("the allow list has the plugin catalog mutations (and refuses a similar name)", () => {
  for (const n of ["addAgentPlugin", "setAgentPluginEnabled", "removeAgentPlugin", "setAgentPluginExecution"]) {
    assert.equal(graphqlRefusal(body(`mutation { ${n}(pluginId: "a") { revision } }`)), undefined, n);
  }
  assert.equal(graphqlRefusal(body(`mutation { addAgentPluginX(pluginId: "a") { revision } }`))?.status, 403);
});

test("refusal: the MCP Apps mutations need the web user, and an open needs the literal settingsOnly: true (#290)", () => {
  const user = "a".repeat(64);
  const open = (arg: string) => body(`mutation { mcpAppOpen(target: { name: "x" }, toolName: "t"${arg}) { status } }`);
  assert.equal(graphqlRefusal(open(", settingsOnly: true"), user), undefined);
  for (const arg of ["", ", settingsOnly: false", ", settingsOnly: null", ', settingsOnly: "true"']) assert.equal(graphqlRefusal(open(arg), user)?.status, 403, arg);
  assert.equal(graphqlRefusal(body('mutation M($s: Boolean) { mcpAppOpen(target: { name: "x" }, toolName: "t", settingsOnly: $s) { status } }', { s: true }), user)?.status, 403);
  // every open in the document is checked, whatever its alias
  assert.equal(graphqlRefusal(body('mutation { a: mcpAppOpen(target: { name: "x" }, toolName: "t", settingsOnly: true) { status } b: mcpAppOpen(target: { name: "x" }, toolName: "t") { status } }'), user)?.status, 403);
  for (const f of ['mcpAppCallTool(appSessionId: "a", callId: "c", name: "n", origin: VIEW) { status }', 'mcpAppReadResource(appSessionId: "a", uri: "ui://a/b") { status }', 'mcpAppAuthPage(appSessionId: "a", url: "u")', 'mcpAppCancel(appSessionId: "a", callId: "c")', 'mcpAppClose(appSessionId: "a")']) {
    assert.equal(graphqlRefusal(body(`mutation { ${f} }`), user), undefined, f);
    for (const bad of [undefined, "", "alice@example.test", user.toUpperCase()]) assert.equal(graphqlRefusal(body(`mutation { ${f} }`), bad)?.status, 403, f);
  }
});

test("#286: the checked origin is told to the center only with a verified user", async () => {
  const seen: Record<string, string>[] = [];
  const relay = createGraphqlRelay({
    getTarget: async () => ({ url: "http://center.invalid/mcp", token: "t", source: "remote" }) as never,
    fetch: (async (_u: unknown, init: { headers: Record<string, string> }) => {
      seen.push(init.headers);
      return new Response('{"data":{}}', { status: 200, headers: { "content-type": "application/json" } });
    }) as never,
  });
  const ask = async (subject?: string, origin?: string) => void (await relay.forward(JSON.stringify({ query: "{ __typename }" }), undefined, undefined, subject, origin));
  await ask("a".repeat(64), "https://web.example.test");
  await ask(undefined, "https://web.example.test");
  await ask("a".repeat(64));
  assert.deepEqual(seen.map((h) => h["x-bantou-web-origin"]), ["https://web.example.test", undefined, undefined]);
});
