import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { writeFileSync } from "node:fs";
import { checkExchange } from "./schema-check";
import { buildSchema as buildReleased } from "graphql";
import { parse as gqlParse, validate as gqlValidate, type GraphQLSchema } from "graphql";
import { readFileSync as readSdl } from "node:fs";
import { FakeCenter } from "../../center-client/test/helpers/fake-center";
import { AUD, PROXY_KEY, goodClaims, makeKey, sign, startJwks, TEAM } from "../test/server/utils/guard/helpers";

// The e2e stack: the built web backend (`.output`, all of it behind the guard) in front of a fake center, everything on
// 127.0.0.1. The browser gets the shared key and a signed Access JWT as request headers, standing in for Cloudflare.

const pkg = fileURLToPath(new URL("..", import.meta.url));

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => resolve(p));
    });
  });
}

let releasedSchema: GraphQLSchema | undefined;
/** The released center's schema (tag v0.1.121): see test/released-center/fixtures. */
const released = (): GraphQLSchema => (releasedSchema ??= buildReleased(readSdl(fileURLToPath(new URL("../test/released-center/fixtures/center-v0.1.121.graphql", import.meta.url)), "utf8")));

export interface Stack {
  /** The strict released-center mode: every document is validated against the v0.1.121 schema and refused like the real center when it does not fit. */
  setReleasedCenter(on: boolean): void;
  /** How many times each refused document (whitespace folded) was sent, in the strict mode. */
  refused: Map<string, number>;
  base: string;
  center: FakeCenter;
  /** Headers Cloudflare would add. */
  headers: Record<string, string>;
  /** Set the center's session list (names only; `locked` = the sessions whose input the center holds, `inputLocked`). */
  setSessions(names: string[], locked?: string[]): void;
  /** Point the backend at the fake center (default) or at nothing (settings file removed: "no target"). */
  setTarget(on: boolean): void;
  /** Every mutation the fake center received through `/graphql` (the first field's name and the variables), in order. */
  mutations: { name: string; variables: Record<string, unknown> }[];
  /** What the fake center got for the request detail, in order: `read <id>`, `artifact <id>/<name>[:<capability>]`, `delete <id>`. */
  requestLog: string[];
  /** One entry per `sessionChanges` read. */
  sessionChangesReads: number[];
  /** Put a waiting question (`asked`) in the approval ledger. */
  approvalAsk(a: { id: string; session: string; question: string; options: string[] }): void;
  /** Push a `sessions` event from the center to the web backend. */
  pushSessionsEvent(reason: string, name: string, cause?: string): Promise<void>;
  /** Push a `session-message` event (a session's last response of a turn) from the center to the web backend. */
  pushSessionMessage(session: string, text: string, at: string): Promise<void>;
  /** Set the center-wide settings (`centerSettings`; the fields left out are null). */
  setCenterSettings(s: Record<string, unknown>): void;
  /** The agent plugin catalog (`agentPluginCatalog` and its 4 mutations; the same rows as the desktop mock) and the kind of the caller's key (writes need "desktop", else FORBIDDEN). */
  agentPlugins: Record<string, unknown>[];
  setClientKind(kind: "desktop" | "mcp"): void;
  /** Named agents (`namedAgents`); null = an older center (the query is not in its schema). */
  setNamedAgents(list: Record<string, unknown>[] | null): void;
  /** W44: when set, `setSessionAgent` fails with this message (the center's refusal). */
  setAgentError(message: string | null): void;
  /** W67: the agentLogin API (false = an older center without it: a validation error, like the desktop mock). */
  setAgentLoginSupported(on: boolean): void;
  /**
   * 0.1.111: the center treats every agent alike (named-agents.md A.5): the new fields of a NamedAgent, `submitAgentCredential` and
   * `namedAgentChanged` are there, and every agent can be logged in (default false = an older center: each of them is a validation error).
   */
  setAgentsV2(on: boolean): void;
  /** The center has `agentDeleteEstimate` / `deleteNamedAgentWithHandover` (default false = an older center: a validation error). `running`: sessions whose move is deferred. `differNext`: the next removal finds the estimate changed. */
  setAgentDelete(o: { on?: boolean; running?: string[]; differNext?: boolean; countNext?: boolean }): void;
  /**
   * 0.1.112: the center has the agents' colour and the new-session default (`color`, `isNewSessionDefault`, `setDefaultAgent`;
   * default false = a 0.1.111 center: each is a validation error). Needs `setAgentsV2(true)`.
   */
  setAgents112(on: boolean): void;
  /** The center has the default model (`defaultModelId`, `defaultModelUsable`, `agents.models`). false (default) = a center before it: each is a validation error. Needs `setAgents112`. */
  setAgentsModel(on: boolean): void;
  /** #43: the remote agent servers (`remoteAgentServers`; null = an older center without it, the default) and the saved selections per session. */
  remote: {
    servers: Record<string, unknown>[] | null;
    selections: Record<string, Record<string, unknown>[]>;
    /** `setRemoteAgent` fails with this message while set. */
    setError: string | null;
    /** `remoteAgentServers` fails (the center cannot be reached) with this message while set. */
    serversError: string | null;
    /** What each `setRemoteAgent` carried. */
    setRequests: Record<string, unknown>[];
    /** How many times `remoteAgentServers` was read. */
    serversReads: number;
  };
  /** The add / update / setDefault requests: how long they take (ms), and one refusal for the next of them (`agentCode` = extensions.agentCode). */
  setAgentOp(o: { delayMs?: number; failNext?: string | null; agentCode?: string | null }): void;
  /** 0.1.111: what `submitAgentCredential` answers (ok false + reason = the center's refusal). The pasted value is never kept (its length is). */
  setAgentCredentialResult(r: { ok: boolean; reason: string | null }): void;
  /** 0.1.111: `submitAgentCredential` does not answer while true (the center is checking the value). */
  setAgentCredentialHold(on: boolean): void;
  /** 0.1.111: an agent's fields on the center, told by `namedAgentChanged`. */
  setAgent(id: string, patch: Record<string, unknown>): void;
  /** UI8: true = an older center without `centerVersion { protocolFeatures }` (a validation error, like the desktop mock's `protocolFeaturesUnsupported`). */
  setProtocolFeaturesUnsupported(on: boolean): void;
  /** E1: the center has `temp-chat-v1` (default off = an older center). `tempOpenError` makes `openTempChat` fail with that message. `tempCalls` = "open:<name>" / "close:<name>" in order. */
  setTempChat(on: boolean, tempOpenError?: string | null): void;
  /** F1: when set, answering a send_to_main (stm-) ask with allow fails with this reason (main is stopped); null = the text lands in main. */
  setSendToMainFail(reason: string | null): void;
  /** G4: true = main is busy, so a sent text goes into main's queue (the center's `queued: true`). */
  setSendToMainQueued(on: boolean): void;
  tempCalls: string[];
  /** D15: the temp chat of `name` was closed from elsewhere (another screen / the center forgot it): `tempChat(session)` answers null, its conversation is empty, and (live = true) the open streams get a resync. */
  tempGone(name: string, live?: boolean): void;
  /** D15: `openTempChat` answers after this many ms (the real one takes 3-6 s). */
  setTempOpenDelay(ms: number): void;
  /** W67: when set, `startAgentLogin` fails with this message (the center's refusal). */
  setAgentLoginRefuse(message: string | null): void;
  /** W67: the one fake login attempt (null = none); a spec moves its `state` with `patchAgentLogin`. */
  agentLogin(): Record<string, unknown> | null;
  /** W67: merge into the attempt (e.g. `{ state: "SUCCEEDED" }`); `agentLogin` also sets that agent's `login`. */
  patchAgentLogin(patch: Record<string, unknown>, agentLogin?: string): void;
  /** W72: how many `agentLoginAttempt` queries came; `setAgentLoginPollFail(true)` makes them fail. */
  agentLoginPolls(): number;
  setAgentLoginPollFail(on: boolean): void;
  /** W76: back to the first state of the login (no attempt, no polls, no refusal, polls answer, an older center); the stack is shared by the tests of a worker. */
  resetAgentLogin(): void;
  /** UI7: the conversation of a `view: conversation` session (oldest first; `data` = the body without kind / seq / at). */
  conversations: Record<string, { kind: string; seq: number; at: number; data: Record<string, unknown> }[]>;
  /** UI7: the asks waiting for an answer (`pendingAsks`), by session. */
  conversationPendingAsks: Record<string, Record<string, unknown>[]>;
  /** UI7: the center adds an event to a session's conversation and feeds the `conversation` subscriptions. */
  conversationPush(session: string, body: Record<string, unknown>): void;
  /** session -> page size; set to make conversationPage serve older pages (before / hasOlder) */
  conversationPaged: Record<string, number>;
  /** #92: what the latest page (`conversationPage` without `before`) does for a session: "hold" = no answer until `conversationPageRelease`, "fail" = HTTP 502. Unset = answered at once. */
  conversationPageMode: Record<string, "hold" | "fail">;
  /** #92: answer the held latest-page requests of a session with the conversation as it is now (returns how many were held). */
  conversationPageRelease(session: string): number;
  /** #92: how many latest-page requests came for a session. */
  conversationPageCalls(session: string): number;
  /** UI7: `conversation` subscriptions the backend holds open for `session`. */
  conversationStreams(session: string): number;
  /** The center goes away: every open subscription is cut hard and `/graphql` is cut at once, until `centerUp`. */
  centerDown(): void;
  /** The center is back as a new start: a new epoch (the sequence numbers and ids of the conversations are the test's to renew first). */
  centerUp(epoch: string): void;
  /** UI7: what `sendMessage` / `answerAsk` were asked. */
  sendMessageRequests: { session: unknown; text: unknown }[];
  /** the session each `interrupt` mutation named, in order */
  interruptRequests: string[];
  /** the attachmentIds each sendMessage carried (same order as sendMessageRequests) */
  sendMessageAttachments: unknown[];
  answerAskRequests: { session: unknown; askId: unknown; reply: unknown }[];
  /** What the backend process wrote to stdout / stderr so far. */
  logs(): string;
  close(): Promise<void>;
}

export async function startStack(extraEnv: (center: FakeCenter) => Record<string, string> = () => ({})): Promise<Stack> {
  const key = makeKey("e2e-kid");
  const jwks = await startJwks([key]);
  const center = await FakeCenter.start("e2e-center-token-0123456789");
  const dir = mkdtempSync(join(tmpdir(), "bantou-web-e2e-"));
  const settingsFile = join(dir, "settings.json");
  const settings = JSON.stringify({ enabled: false, port: 7910, workspace: "~/.bantou", token: "", remote: { url: center.url, token: "e2e-center-token-0123456789" } });
  writeFileSync(settingsFile, settings, { mode: 0o600 });
  const conns: ServerResponse[] = [];
  const kindOf = new Map<ServerResponse, string>();
  const mutations: Stack["mutations"] = [];
  const requestLog: string[] = [];
  const sessionChangesReads: number[] = [];
  const sessionSettings = new Map<string, Record<string, unknown>>();
  // center-wide settings (CenterSettings): every field answered, null when unset
  const CENTER_BLANK = { instructions: null, addDirs: null, outputStyle: null, guardrailSchemas: null, openspecUrl: null, workerArgs: null, mcpServers: null, memory: null, projectMemory: null, mcp: null, mcpConnections: null, mcpSecrets: null, coordinator: null };
  let centerSettings: Record<string, unknown> = { ...CENTER_BLANK };
  const approvals: Record<string, unknown>[] = [];
  // named agents (W43): null = an older center (no namedAgents in its schema)
  let namedAgents: Record<string, unknown>[] | null = null;
  // W67: agent login (false = an older center: the 5 fields are not in its schema)
  let agentLoginSupported = false;
  let agentsV2 = false;
  let clientKind: "desktop" | "mcp" = "desktop";
  const agentPluginSync: Record<string, unknown>[] = [
    { server: "srv-a", applied: { catalogId: "c", revision: 1 }, matchesMaster: true, notified: null, plugins: [{ pluginId: "codex", pluginVersion: "1.2.0", state: "ready", reason: null }] },
    { server: "srv-b", applied: { catalogId: "c", revision: 0 }, matchesMaster: false, notified: { catalogId: "c", revision: 1 }, plugins: [{ pluginId: "fresh", pluginVersion: null, state: "preparing", reason: null }, { pluginId: "broken", pluginVersion: null, state: "failed", reason: "sha256 が合わない" }] },
  ];
  const agentPlugins: Record<string, unknown>[] = [
    { pluginId: "codex", enabled: true, source: { type: "https", url: "https://example.test/versions.json" }, pluginVersion: "1.2.0", contractVersion: "1", execution: { modes: ["worker"], startupTimeoutMs: 1000, settingsSchemaVersion: 1, settings: { retries: 3 } }, state: "ready", lastError: null, models: [{ id: "gpt-5", displayName: "GPT-5", default: true }, { id: "gpt-5-mini", displayName: "GPT-5 mini" }], settingsSchema: { retries: { type: "number", default: 1 } }, lastCheckAt: Date.UTC(2026, 0, 2, 3, 4), updateError: "2.0.0: manifest が読めない" },
    { pluginId: "fresh", enabled: true, source: { type: "https", url: "https://example.test/versions.json" }, pluginVersion: null, contractVersion: null, execution: null, state: "preparing", lastError: null, models: null, settingsSchema: null, lastCheckAt: null, updateError: null },
    { pluginId: "broken", enabled: false, source: { type: "https", url: "https://example.test/versions.json" }, pluginVersion: null, contractVersion: null, execution: null, state: "failed", lastError: "no release found", models: null, settingsSchema: null, lastCheckAt: null, updateError: null },
  ];
  let agents112 = false;
  let agentsModel = false;
  const remote: Stack["remote"] = { servers: null, selections: {}, setError: null, serversError: null, setRequests: [], serversReads: 0 };
  let agentDelete = { on: false, running: [] as string[], differNext: false, countNext: false };
  let agentOp: { delayMs: number; failNext: string | null; agentCode: string | null } = { delayMs: 0, failNext: null, agentCode: null };
  let agentCredentialResult: { ok: boolean; reason: string | null } = { ok: true, reason: null };
  let agentCredentialHold = false;
  let agentLoginBefore: Record<string, unknown> = {};
  /** 0.1.111: an agent as the 0.1.111 center lists it (a seed may leave the new fields out). */
  const v2Agent = (a: Record<string, unknown>): Record<string, unknown> => {
    const ok = a.login === "OK";
    return { loginStatus: ok ? "SIGNED_IN" : "NEEDS_LOGIN", loginReason: ok ? null : "ログインしていない", loginExpiresAt: null, loginHome: "OWN", loginMethod: null, checkedAt: 1, ...(agents112 ? { color: "indigo", isNewSessionDefault: false } : {}), ...(agentsModel ? { defaultModelId: null, defaultModelUsable: null } : {}), ...structuredClone(a), isDefault: false };
  };
  const COLORS = ["indigo", "sky", "emerald", "lime", "amber", "orange", "rose", "fuchsia"];
  const nextColor = () => COLORS.reduce((best, c) => ((namedAgents ?? []).filter((a) => a.color === c).length < (namedAgents ?? []).filter((a) => a.color === best).length ? c : best), COLORS[0]!);
  const agentRow = (a: Record<string, unknown>) => (agentsV2 ? v2Agent(a) : a);
  const agentChanged = (id: string, removed = false) => {
    if (!agentsV2) return;
    const row = removed ? undefined : namedAgents?.find((a) => a.id === id);
    for (const c of conns.filter((x) => kindOf.get(x) === "namedAgentChanged")) next(c, { namedAgentChanged: { id, removed: !row, agent: row ? v2Agent(row) : null } });
  };
  const setAgent = (id: string, patch: Record<string, unknown>) => {
    const a = namedAgents?.find((x) => x.id === id);
    if (!a) return;
    Object.assign(a, patch);
    agentChanged(id);
  };
  // UI8: true = an older center (no `protocolFeatures` in its schema: the ui shows the "center が古い" notice)
  let protocolFeaturesUnsupported = false;
  let tempSupported = false;
  let tempOpenError: string | null = null;
  const tempCalls: string[] = [];
  const tempOpen = new Set<string>();
  let tempOpenDelay = 0;
  let agentLoginRefuse: string | null = null;
  let agentLoginPolls = 0;
  let agentLoginPollFail = false;
  let agentLogin: Record<string, unknown> | null = null;
  // W44: the center's refusal of setSessionAgent (null = it switches)
  let setAgentError: string | null = null;
  // The web reaches the center through its GraphQL endpoint (`POST /graphql`; queries / mutations are JSON, subscriptions SSE
  // in graphql-yoga's "distinct connections" form). This stands in for the few operations the screens use in these tests.
  const sse = (res: ServerResponse) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(": hi\n\n");
  };
  // Drift between this fake and the real center's schema: collected here, thrown by close() (fails the run).
  const violations: string[] = [];
  let releasedMode = false;
  const refused = new Map<string, number>();
  const check = (query: string, data: unknown) => {
    if (releasedMode) return; // the strict mode checks the documents only (the answers are the current shapes, trimmed by the center's real resolvers in production)
    for (const p of checkExchange(query, data)) violations.push(`${query.replace(/\s+/g, " ").slice(0, 60)}: ${p}`);
  };
  const queryOf = new Map<ServerResponse, string>();
  const next = (res: ServerResponse, data: unknown) => (check(queryOf.get(res) ?? "", data), res.write(`event: next\ndata: ${JSON.stringify({ data })}\n\n`));
  const sessionOf = (s: { name: string; state: string; inputLocked?: boolean }) => {
    const x: Record<string, unknown> = sessionOfAll(s);
    if (center.tools.get("center_without_model")) (delete x.model, delete x.effectiveModel);
    // a center that knows the model rule (agentsModel) answers the model's id / label / listed / source; the row's own values win
    if (agentsModel && !center.tools.get("center_without_model")) {
      const own = (x.model as string | null) ?? null;
      const ids = (((tool("agent_list") ?? []) as { id: string; models?: { id: string; label?: string }[] }[]).find((k) => k.id === (x.agent as string))?.models ?? []);
      const hit = own ? ids.find((m) => m.id === own) : undefined;
      Object.assign(x, { modelId: own, modelLabel: hit ? (hit.label ?? hit.id) : null, modelListed: own ? !!hit : null, modelSource: own ? "OVERRIDE" : null, ...x });
    }
    return x;
  };
  const sessionOfAll = (s: { name: string; state: string; inputLocked?: boolean }) => ({
    ...Object.fromEntries(["sessionUrl", "source", "lastError", "path", "contextUsage", "instructions", "activity", "activityAt", "background", "remote", "auth", "loginUrl", "loginError"].map((k) => [k, null])),
    sleeping: false,
    view: "conversation",
    inputLocked: false,
    agent: "claude",
    model: null,
    effectiveModel: null,
    backgroundKnown: true,
    model: null,
    ...s,
    // The row's own capabilities win; tempChat / modelExample are filled when the row lacks them.
    // tempChat: claude only, as the screens assume for a center that does not tell it; modelExample: null = the screen's own text
    capabilities: { tempChat: ((s as { agent?: string }).agent ?? "claude") === "claude", modelExample: null, ...((s as { capabilities?: Record<string, unknown> }).capabilities ?? { label: "Claude", remoteUrl: true, backgroundCount: true, outputStyle: true, instructions: "editable" }) },
    // W58: like the real center, the kind's default agent has agentId / agentName = the kind's id ("claude" / "codex")
    agentId: (s as { agentId?: string }).agentId ?? (s as { agent?: string }).agent ?? "claude",
    agentName: (s as { agentName?: string }).agentName ?? (s as { agent?: string }).agent ?? "claude",
  });
  const tool = (name: string) => center.tools.get(name) as Record<string, unknown>[] | undefined;
  // UI7: the conversation of `view: conversation` sessions (as the desktop mock's UI6 one)
  const conversations: Stack["conversations"] = {};
  const conversationPendingAsks: Stack["conversationPendingAsks"] = {};
  const conversationPaged: Record<string, number> = {};
  const conversationPageMode: Stack["conversationPageMode"] = {};
  const conversationPageCount = new Map<string, number>();
  const conversationPageHeld: { session: string; answer: () => unknown }[] = [];
  const conversationSubs = new Map<string, ServerResponse[]>();
  const sendMessageRequests: Stack["sendMessageRequests"] = [];
  const interruptRequests: string[] = [];
  const sendMessageAttachments: unknown[] = [];
  const answerAskRequests: Stack["answerAskRequests"] = [];
  const eventOf = (session: string, e: { kind: string; seq: number; at: number; data: Record<string, unknown> }) => ({ kind: e.kind, seq: e.seq, at: e.at, sessionId: "sid-" + session, data: e.data });
  const conversationPush = (session: string, body: Record<string, unknown>) => {
    const list = (conversations[session] ??= []);
    const { kind, ...data } = body;
    const e = { kind: String(kind), seq: (list.at(-1)?.seq ?? 0) + 1, at: Date.now(), data };
    list.push(e);
    for (const r of conversationSubs.get(session) ?? []) next(r, { conversation: eventOf(session, e) });
  };
  let stmFail: string | null = null;
  let stmQueued = false;
  let epoch = "e2e-epoch";
  let centerIsDown = false;
  center.override = (_method, req, res) => {
    if ((req.url ?? "").split("?")[0] !== "/graphql") return false;
    if (centerIsDown) return res.destroy(), true;
    const body = (center.log.at(-1)?.body ?? {}) as { query?: string; variables?: Record<string, unknown> };
    const q = body.query ?? "";
    const v = body.variables ?? {};
    if (releasedMode && q) {
      const errs = gqlValidate(released(), gqlParse(q));
      if (errs.length) {
        const k = q.replace(/\s+/g, " ").trim();
        refused.set(k, (refused.get(k) ?? 0) + 1);
        return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data: null, errors: errs.map((e) => ({ message: e.message, extensions: { code: "GRAPHQL_VALIDATION_FAILED" } })) })), true;
      }
    }
    const json = (data: unknown) => (check(q, data), res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data })));
    if (/^\s*subscription/.test(q)) {
      if (/namedAgentChanged/.test(q) && (!agentsV2 || (!agents112 && /\bcolor\b/.test(q)) || (!agentsModel && /\bdefaultModelId\b/.test(q)))) return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data: null, errors: [{ message: 'Cannot query field "namedAgentChanged" on type "Subscription".', extensions: { code: "GRAPHQL_VALIDATION_FAILED" } }] })), true;
      sse(res);
      queryOf.set(res, q);
      if (/conversation\(/.test(q)) {
        const session = String(v.session);
        const after = Number(v.after ?? 0);
        const list = conversations[session] ?? [];
        // like the center: another epoch (the center started again) gets a resync and then live events only
        if (v.epoch && v.epoch !== epoch) next(res, { conversation: { kind: "resync", seq: list.at(-1)?.seq ?? 0, at: Date.now(), sessionId: "sid-" + session, data: { epoch } } });
        else for (const e of list) if (e.seq > after) next(res, { conversation: eventOf(session, e) });
        conversationSubs.set(session, [...(conversationSubs.get(session) ?? []), res]);
        res.on("close", () => conversationSubs.set(session, (conversationSubs.get(session) ?? []).filter((r) => r !== res)));
      } else {
        conns.push(res);
        kindOf.set(res, /sessionMessage/.test(q) ? "sessionMessage" : /approvalsChanged/.test(q) ? "approvalsChanged" : /namedAgentChanged/.test(q) ? "namedAgentChanged" : /sessionsChanged/.test(q) ? "sessionsChanged" : "other");
      }
      return true;
    }
    const m = /^\s*mutation\b[^{]*\{\s*(\w+)/.exec(q);
    if (m) mutations.push({ name: m[1]!, variables: v });
    // named agents (W43): the query and the 4 mutations, as the center answers them (duplicate name, path not found, in use)
    {
      const gqlError = (message: string, code: string, agentCode?: string | null) => (res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data: null, errors: [{ message, extensions: { code, ...(agentCode ? { agentCode } : {}) } }] })), true);
      // by default this fake is a center before the default model (no `defaultModelId`, no `agents.models`): the screen asks again without them
      if (!agentsModel && !/remoteAgentServers\s*\{/.test(q) && /\bdefaultModelId\b|\bdefaultModelUsable\b|\bmodels\s*\{/.test(q)) return gqlError('Cannot query field "defaultModelId" on type "NamedAgent".', "GRAPHQL_VALIDATION_FAILED");
      if (!agents112 && namedAgents && (/\bisNewSessionDefault\b/.test(q) || /setDefaultAgent\(/.test(q) || (/\bcolor\b/.test(q) && /namedAgent|NamedAgent|checkAgentLogin/.test(q)))) return gqlError('Cannot query field "color" on type "NamedAgent".', "GRAPHQL_VALIDATION_FAILED");
      if (!agentsV2 && namedAgents && /\bloginStatus\b/.test(q) && !/submitAgentCredential\(/.test(q)) return gqlError('Cannot query field "loginStatus" on type "NamedAgent".', "GRAPHQL_VALIDATION_FAILED");
      if (/submitAgentCredential\(/.test(q)) {
        // the pasted value is not kept: `mutations` (and the center's log) hold the variables, so only its length stays there
        const credentialLength = String(v.credential).length;
        const last = mutations.at(-1);
        if (last?.name === "submitAgentCredential") last.variables = { agentId: v.agentId, credentialLength };
        if (body.variables) body.variables = { agentId: v.agentId, credentialLength };
        if (!agentsV2 || !namedAgents) return gqlError('Cannot query field "submitAgentCredential" on type "Mutation".', "GRAPHQL_VALIDATION_FAILED");
        const ag = namedAgents.find((x) => x.id === v.agentId);
        const answer = () => {
          if (agentCredentialHold) return void setTimeout(answer, 20);
          if (!ag) return void json({ submitAgentCredential: { ok: false, reason: "agent が無い", agent: null } });
          if (!agentCredentialResult.ok) return void json({ submitAgentCredential: { ...agentCredentialResult, agent: null } });
          setAgent(String(ag.id), { login: "OK", loginStatus: "SIGNED_IN", loginReason: null, loginHome: "OWN", loginMethod: "TOKEN" });
          json({ submitAgentCredential: { ...agentCredentialResult, agent: v2Agent(ag) } });
        };
        answer();
        return true;
      }
      if (/startAgentLogin\(|agentLoginAttempt\(|submitAgentLoginCode\(|cancelAgentLogin\(|checkAgentLogin\(/.test(q)) {
        const jsonT = (d: unknown) => (json(d), true);
        const field = /(startAgentLogin|agentLoginAttempt|submitAgentLoginCode|cancelAgentLogin|checkAgentLogin)\(/.exec(q)![1]!;
        if (!agentLoginSupported || !namedAgents) return gqlError(`Cannot query field "${field}" on type "${field === "agentLoginAttempt" ? "Query" : "Mutation"}".`, "GRAPHQL_VALIDATION_FAILED");
        if (field === "startAgentLogin") {
          if (agentLoginRefuse) return gqlError(agentLoginRefuse, "OPERATION_FAILED");
          const ag = namedAgents.find((x) => x.id === v.agentId);
          if (!ag || (ag.isDefault && !agentsV2)) return gqlError("既定の agent は login できない", "OPERATION_FAILED");
          // W74: like the center, a running attempt of the same agent comes back as is
          if (agentLogin && agentLogin.agentId === ag.id && ["STARTING", "WAITING_CODE", "WAITING_DEVICE", "VERIFYING"].includes(String(agentLogin.state))) return jsonT({ startAgentLogin: structuredClone(agentLogin) });
          const t = Date.now();
          const claude = ag.kind === "claude";
          agentLogin = { attemptId: `t${mutations.length}`, agentId: ag.id, kind: ag.kind, state: claude ? "WAITING_CODE" : "WAITING_DEVICE", loginUrl: "https://login.example.invalid/oauth?x=1&padding=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", deviceCode: claude ? null : "ABCD-1234", reason: null, startedAt: t, expiresAt: t + (claude ? 600_000 : 900_000) };
          const { loginStatus, loginReason } = v2Agent(ag);
          agentLoginBefore = { loginStatus, loginReason };
          if (agentsV2) setAgent(String(ag.id), { loginStatus: "IN_PROGRESS", loginReason: null });
          return jsonT({ startAgentLogin: structuredClone(agentLogin) });
        }
        if (field === "agentLoginAttempt") agentLoginPolls++;
        if (field === "agentLoginAttempt" && agentLoginPollFail) return gqlError("center に繋がらない", "OPERATION_FAILED");
        if (field === "agentLoginAttempt") return jsonT({ agentLoginAttempt: agentLogin && agentLogin.attemptId === v.attemptId ? structuredClone(agentLogin) : null });
        if (field === "submitAgentLoginCode" || field === "cancelAgentLogin") {
          const at = agentLogin;
          if (!at || at.attemptId !== v.attemptId) return gqlError("login の試みが無い", "OPERATION_FAILED");
          if (field === "cancelAgentLogin") Object.assign(at, { state: "CANCELLED", reason: "やめた" });
          else if (v.code === "bad") Object.assign(at, { state: "FAILED", reason: "コードが違う" });
          else at.state = "VERIFYING";
          if (agentsV2 && at.state !== "VERIFYING") setAgent(String(at.agentId), agentLoginBefore);
          return jsonT({ [field]: structuredClone(at) });
        }
        const ag = namedAgents.find((x) => x.id === v.agentId);
        if (!ag || (ag.isDefault && !agentsV2)) return gqlError("既定の agent は login を確かめられない", "OPERATION_FAILED");
        return jsonT({ checkAgentLogin: agentRow(ag) });
      }
      // UI8: MainBoard's CenterFeatures (conversation-v1 = the center answers the conversation view)
      if (/centerVersion\s*\{\s*protocolFeatures/.test(q)) {
        if (protocolFeaturesUnsupported) return gqlError('Cannot query field "protocolFeatures" on type "CenterVersion".', "GRAPHQL_VALIDATION_FAILED");
        return json({ centerVersion: { protocolFeatures: tempSupported ? ["conversation-v1", "temp-chat-v1"] : ["conversation-v1"] } }), true;
      }
      const isNamed = /namedAgents\s*[({]|createNamedAgent\(|updateNamedAgent\(|deleteNamedAgent\(|agentDeleteEstimate\(|deleteNamedAgentWithHandover\(|checkAgentExecutable\(|setDefaultAgent\(/.test(q);
      if (isNamed && !namedAgents) return gqlError('Cannot query field "namedAgents" on type "Query".', "GRAPHQL_VALIDATION_FAILED");
      const list = namedAgents ?? [];
      if (/checkAgentExecutable\(/.test(q)) {
        const ok = !String(v.path).includes("missing");
        return json({ checkAgentExecutable: { ok, kind: v.kind, resolvedPath: ok ? v.path : null, version: ok ? "9.9.9" : null, reason: ok ? null : "実行 file が見つからない", warning: ok && String(v.path).includes("groupw") ? "path の親の dir に group の書き込み権が在る" : null } }), true;
      }
      if (/createNamedAgent\(|updateNamedAgent\(|setDefaultAgent\(/.test(q)) {
        if (agentOp.delayMs) {
          const end = res.end.bind(res) as (...a: unknown[]) => ServerResponse;
          res.end = ((...a: unknown[]) => (setTimeout(() => end(...a), agentOp.delayMs), res)) as typeof res.end;
        }
        if (agentOp.failNext) {
          const { failNext, agentCode } = agentOp;
          agentOp = { ...agentOp, failNext: null, agentCode: null };
          return gqlError(failNext, "OPERATION_FAILED", agentCode);
        }
      }
      if (/createNamedAgent\(/.test(q)) {
        if (v.name === "over-limit") return gqlError("名前つきの agent は 50 個までしか作れない。使わない agent を外してから作る", "OPERATION_FAILED");
        if (list.some((a) => a.name === v.name)) return gqlError(`名前が重複しています: ${v.name}`, "OPERATION_FAILED");
        if (String(v.path ?? "").includes("missing")) return gqlError("path の検査に失敗: 実行 file が見つからない", "OPERATION_FAILED");
        const a: Record<string, unknown> = { id: `a${list.length}`, name: v.name, kind: v.kind, isDefault: false, path: v.path ?? null, version: v.path ? "9.9.9" : null, versionReason: null, warning: null, login: "UNKNOWN", sessions: [], sessionCount: 0 };
        if (agents112) Object.assign(a, { color: v.color ?? nextColor(), isNewSessionDefault: list.length === 0 });
        if (agentsModel) {
          const ids = (((tool("agent_list") ?? []) as { id: string; models?: { id: string }[] }[]).find((k) => k.id === v.kind)?.models ?? []).map((m) => m.id);
          if (!v.defaultModelId) return gqlError("defaultModelId が要る", "OPERATION_FAILED", "model_required");
          if (!ids.includes(String(v.defaultModelId))) return gqlError("そのモデルは無い", "OPERATION_FAILED", "unknown_model");
          Object.assign(a, { defaultModelId: v.defaultModelId, defaultModelUsable: true });
        }
        list.push(a);
        agentChanged(a.id as string);
        return json({ createNamedAgent: agentRow(a) }), true;
      }
      if (/setDefaultAgent\(/.test(q)) {
        const target = v.agentId == null ? null : String(v.agentId);
        if (target && !list.some((x) => x.id === target)) return gqlError("そのエージェントは無い（外された）", "OPERATION_FAILED");
        const changed: string[] = [];
        for (const a of list) {
          const on = a.id === target;
          if (a.isNewSessionDefault !== on) { a.isNewSessionDefault = on; changed.push(String(a.id)); }
        }
        changed.forEach((id) => agentChanged(id));
        return json({ setDefaultAgent: changed.map((id) => ({ id })) }), true;
      }
      if (/agentDeleteEstimate\(|deleteNamedAgentWithHandover\(/.test(q)) {
        const est = /agentDeleteEstimate\(/.test(q);
        if (!agentDelete.on) return gqlError(`Cannot query field "${est ? "agentDeleteEstimate" : "deleteNamedAgentWithHandover"}" on type "${est ? "Query" : "Mutation"}".`, "GRAPHQL_VALIDATION_FAILED");
        const a = list.find((x) => x.id === v.id);
        if (!a) return gqlError("agent が無い", "OPERATION_FAILED");
        if (!est && agentOp.delayMs) {
          const end = res.end.bind(res) as (...a: unknown[]) => ServerResponse;
          res.end = ((...x: unknown[]) => (setTimeout(() => end(...x), agentOp.delayMs), res)) as typeof res.end;
        }
        if (!est && agentOp.failNext) {
          const { failNext, agentCode } = agentOp;
          agentOp = { ...agentOp, failNext: null, agentCode: null };
          return gqlError(failNext, "OPERATION_FAILED", agentCode);
        }
        const compute = () => {
          const ss = a.sessions as string[];
          const others = list.filter((x) => x.id !== a.id);
          const to = others.find((x) => x.isDefault) ?? others[0];
          const deferred = ss.filter((n) => agentDelete.running.includes(n)).length;
          return { agentId: String(a.id), movingCount: ss.length - deferred, deferredCount: deferred, willBeUnassigned: !to, newDefaultId: to ? String(to.id) : null, newDefaultModelId: to ? ((to.defaultModelId as string | null | undefined) ?? null) : null, moves: [] };
        };
        if (est) return json({ agentDeleteEstimate: compute() }), true;
        // `differNext`: the target's model changed after the estimate was shown. `countNext`: a session became running (only the counts change).
        const to0 = list.filter((x) => x.id !== a.id).find((x) => x.isDefault) ?? list.filter((x) => x.id !== a.id)[0];
        if (agentDelete.differNext && to0) { agentDelete = { ...agentDelete, differNext: false }; to0.defaultModelId = "changed-model"; }
        if (agentDelete.countNext) { const s0 = (a.sessions as string[]).find((n) => !agentDelete.running.includes(n)); agentDelete = { ...agentDelete, countNext: false, running: s0 ? [...agentDelete.running, s0] : agentDelete.running }; }
        const e = compute();
        const ex = v.expected as { targetAgentId: string | null; targetModelId: string | null; willBeUnassigned: boolean; movingCount: number; deferredCount: number } | null | undefined;
        if (ex && (ex.targetAgentId !== e.newDefaultId || ex.targetModelId !== e.newDefaultModelId || ex.willBeUnassigned !== e.willBeUnassigned)) {
          return json({ deleteNamedAgentWithHandover: { executed: false, removed: false, movedCount: 0, deferredCount: 0, differences: [], estimate: e } }), true;
        }
        const differences: string[] = [];
        if (ex && ex.movingCount !== e.movingCount) differences.push(`移す数が見積りと違う（見積り ${ex.movingCount} → 実際 ${e.movingCount}）`);
        if (ex && ex.deferredCount !== e.deferredCount) differences.push(`後から移す数が見積りと違う（見積り ${ex.deferredCount} → 実際 ${e.deferredCount}）`);
        list.splice(list.indexOf(a), 1);
        agentChanged(String(a.id), true);
        return json({ deleteNamedAgentWithHandover: { executed: true, removed: true, movedCount: e.movingCount, deferredCount: e.deferredCount, differences, estimate: e } }), true;
      }
      if (/updateNamedAgent\(|deleteNamedAgent\(/.test(q)) {
        const a = list.find((x) => x.id === v.id);
        if (!a) return gqlError("agent が無い", "OPERATION_FAILED");
        if (/deleteNamedAgent\(/.test(q)) {
          if ((a.sessions as string[]).length) return gqlError(`使っている session が在る: ${(a.sessions as string[]).join(", ")}`, "OPERATION_FAILED");
          list.splice(list.indexOf(a), 1);
          agentChanged(String(a.id), true);
          return json({ deleteNamedAgent: true }), true;
        }
        if (v.name) a.name = v.name;
        if (v.clearPath) a.path = null;
        else if (v.path) a.path = v.path;
        if (agents112 && v.color) a.color = v.color;
        if (agentsModel && v.defaultModelId) {
          const ids = (((tool("agent_list") ?? []) as { id: string; models?: { id: string }[] }[]).find((k) => k.id === a.kind)?.models ?? []).map((m) => m.id);
          if (!ids.includes(String(v.defaultModelId))) return gqlError("そのモデルは無い", "OPERATION_FAILED", "unknown_model");
          Object.assign(a, { defaultModelId: v.defaultModelId, defaultModelUsable: true });
        }
        if (agents112) agentChanged(String(a.id));
        return json({ updateNamedAgent: agentRow(a) }), true;
      }
      if (isNamed) return json({ namedAgents: list.map(agentRow) }), true;
    }
    if (/conversationPage\(/.test(q)) {
      const session = String(v.session);
      // #92: the latest page (no `before`) can be failed or held by the test
      const latest = v.before === undefined || v.before === null;
      if (latest) conversationPageCount.set(session, (conversationPageCount.get(session) ?? 0) + 1);
      if (latest && conversationPageMode[session] === "fail") return res.writeHead(502, { "content-type": "text/plain" }).end("bad gateway"), true;
      const answer = () => {
      if (res.destroyed || res.writableEnded) return true;
      const list = conversations[session] ?? [];
      // paged (older reads) only when the test sets conversationPaged[session] = page size; otherwise the whole list as before
      const size = conversationPaged[session];
      const before = v.before === undefined || v.before === null ? Infinity : Number(v.before);
      const upto = size ? list.filter((e) => e.seq < before) : list;
      const page = size ? upto.slice(-size) : upto;
      const hasOlder = size ? upto.length > page.length : false;
      return json({ conversationPage: { events: page.map((e) => eventOf(session, e)), oldestSeq: page[0]?.seq ?? 0, headSeq: list.at(-1)?.seq ?? 0, epoch, hasOlder, truncatedBefore: false, partial: [] } }), true;
      };
      if (latest && conversationPageMode[session] === "hold") return conversationPageHeld.push({ session, answer }), true;
      return answer();
    }
    if (/pendingAsks\(/.test(q)) return json({ pendingAsks: (conversationPendingAsks[String(v.session)] ?? []).map((a) => { const { askId, ...data } = a; return { askId, data }; }) }), true;
    if (/interrupt\(/.test(q) && /mutation/.test(q)) {
      interruptRequests.push(String(v.session));
      return json({ interrupt: true }), true;
    }
    if (/sendMessage\(/.test(q)) {
      sendMessageRequests.push({ session: v.session, text: v.text });
      sendMessageAttachments.push(v.attachmentIds);
      // the center takes an empty text when attachments come along (fix/image-only-send-0105)
      const ids = Array.isArray(v.attachmentIds) ? (v.attachmentIds as string[]) : [];
      conversationPush(String(v.session), { kind: "user_message", text: v.text, ...(ids.length ? { attachments: ids.map((id) => ({ id, name: "image", mimeType: "image/png" })) } : {}), from: { kind: "web", id: "web-1" }, queued: false });
      return json({ sendMessage: { result: "ok" } }), true;
    }
    if (/tempChat\(/.test(q) && !/mutation/.test(q)) return json({ tempChat: tempOpen.has(String(v.session)) ? { key: `${v.session}#temp`, state: "active", claudeSessionId: null } : null }), true;
    if (/openTempChat\(/.test(q)) {
      tempCalls.push(`open:${v.session}`);
      if (tempOpenError) {
        const fail = () => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data: null, errors: [{ message: tempOpenError, extensions: { code: "OPERATION_FAILED", reason: /上限/.test(tempOpenError!) ? "temp_chat_refused" : "temp_chat_start_failed" } }] })); // as the center: refused vs. failed to start
        if (tempOpenDelay > 0) return setTimeout(fail, tempOpenDelay), true;
        return fail(), true;
      }
      const answer = () => (tempOpen.add(String(v.session)), json({ openTempChat: { key: `${v.session}#temp`, state: "active", claudeSessionId: null } }));
      if (tempOpenDelay > 0) return setTimeout(answer, tempOpenDelay), true;
      return answer(), true;
    }
    if (/closeTempChat\(/.test(q)) {
      tempCalls.push(`close:${v.session}`);
      tempOpen.delete(String(v.session));
      return json({ closeTempChat: true }), true;
    }
    if (/answerAsk\(/.test(q)) {
      answerAskRequests.push({ session: v.session, askId: v.askId, reply: v.reply });
      // F1: the center's send_to_main (stm-) confirmation: allow = the text goes to main (with the mark and prefix), anything else = not sent
      if (String(v.askId).startsWith("stm-")) {
        const sess = String(v.session);
        const pend = (conversationPendingAsks[sess] ?? []).find((a) => a.askId === v.askId);
        const allow = (v.reply as { decision?: string } | undefined)?.decision === "allow";
        conversationPendingAsks[sess] = (conversationPendingAsks[sess] ?? []).filter((a) => a.askId !== v.askId);
        const text = String((pend?.input as { text?: string } | undefined)?.text ?? "");
        const failed = allow && stmFail !== null;
        conversationPush(sess, { kind: "ask_resolved", askId: v.askId, decision: allow && !failed ? "allow" : failed ? "cancelled" : "deny", by: { kind: "web", id: "web-1" } });
        if (allow && !failed) conversationPush(sess.replace(/#temp$/, ""), { kind: "user_message", text: `[一時チャットより]\n${text}`, from: { kind: "temp-chat", label: "一時チャット" }, queued: stmQueued });
        return json({ answerAsk: { result: "ok", decision: allow && !failed ? "allow" : "deny", by: null, message: failed ? stmFail : null, queued: allow && !failed ? stmQueued : null, resolution: failed ? "failed" : allow ? "sent" : "cancelled" } }), true;
      }
      return json({ answerAsk: { result: "ok", decision: null, by: null, message: null, queued: null, resolution: null } }), true;
    }
    if (/resolveApproval\(|rejectApproval\(/.test(q)) {
      const name = /resolveApproval\(/.test(q) ? "resolveApproval" : "rejectApproval";
      const a = approvals.find((x) => x.id === v.id);
      if (!a) return json({ [name]: null }), true;
      Object.assign(a, name === "resolveApproval" ? { status: "approved", option: String(v.option) } : { status: "rejected" }, { resolvedAt: new Date().toISOString(), resolvedBy: { kind: "desktop", id: "web" } });
      return json({ [name]: a }), true;
    }
    const listed = () => (tool("session_list") ?? []) as { name: string; state: string; [k: string]: unknown }[];
    const patch = (name: string, p: Record<string, unknown>) => center.tools.set("session_list", listed().map((x) => (x.name === name ? { ...x, ...p } : x)));
    if (/sleepSession\(/.test(q)) {
      patch(String(v.name), { sleeping: true, state: "stopped" });
      return json({ sleepSession: { name: String(v.name), state: "stopped", accepted: true, sleeping: true, pending: false } }), true;
    }
    if (/wakeSession\(/.test(q)) {
      patch(String(v.name), { sleeping: false, state: "connected" });
      return json({ wakeSession: sessionOf(listed().find((x) => x.name === v.name) ?? { name: String(v.name), state: "connected" }) }), true;
    }
    // W33: the session's own model; `set_model_error` (a message) makes the center refuse it as a GraphQL error.
    if (/setSessionModel\(/.test(q)) {
      const err = center.tools.get("set_model_error") as unknown as string | undefined;
      if (err) return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data: null, errors: [{ message: err }] })), true;
      // the same checks as the center (W38 L2) and its answer: re-launched or not, and why not (`set_model_restart_refusal`)
      const model = (v.model as string | null | undefined) || null;
      const refuse = (message: string) => (res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data: null, errors: [{ message }] })), true);
      if (model !== null && !/^[A-Za-z0-9._\[\]][A-Za-z0-9._\[\]-]*$/.test(model)) return refuse("model は英数字と . _ [ ] - のみ（先頭は - 不可）");
      if (model !== null && model.length > 200) return refuse("model の名前が長すぎる（200 文字まで）");
      patch(String(v.name), { model, effectiveModel: model });
      const asked = v.restart === true;
      const reason = asked ? ((center.tools.get("set_model_restart_refusal") as unknown as string | undefined) ?? null) : null;
      return json({ setSessionModel: { name: String(v.name), model, effectiveModel: model, modelRestarted: asked ? reason === null : null, modelRestartReason: reason } }), true;
    }
    // #43: the remote agent of a session (before `sessions {`: its query has that too)
    if (/remoteAgentServers\s*\{|remoteAgents\s*\{|setRemoteAgent\(|removeRemoteAgent\(/.test(q)) {
      const err = (message: string, code = "GRAPHQL_VALIDATION_FAILED") => (res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data: null, errors: [{ message, extensions: { code } }] })), true);
      if (!remote.servers) return err(/remoteAgentServers/.test(q) ? 'Cannot query field "remoteAgentServers" on type "Query".' : 'Cannot query field "remoteAgents" on type "Session".');
      if (/remoteAgentServers\s*\{/.test(q)) remote.serversReads++;
      if (/remoteAgentServers\s*\{/.test(q)) return remote.serversError ? err(remote.serversError, "INTERNAL") : (json({ remoteAgentServers: { brokerError: null, servers: structuredClone(remote.servers) } }), true);
      if (/setRemoteAgent\(/.test(q)) {
        remote.setRequests.push({ ...v });
        if (remote.setError) return err(remote.setError, "OPERATION_FAILED");
        const sel = { server: String(v.server), pluginId: String(v.pluginId), modelId: String(v.modelId), state: "usable", message: null };
        const cur = remote.selections[String(v.session)] ?? [];
        remote.selections[String(v.session)] = [...cur.filter((r) => r.server !== sel.server), sel];
        return json({ setRemoteAgent: structuredClone(remote.selections[String(v.session)]) }), true;
      }
      if (/removeRemoteAgent\(/.test(q)) {
        remote.selections[String(v.session)] = (remote.selections[String(v.session)] ?? []).filter((r) => r.server !== v.server);
        return json({ removeRemoteAgent: structuredClone(remote.selections[String(v.session)]) }), true;
      }
      return json({ session: { name: String(v.name), remoteAgents: structuredClone(remote.selections[String(v.name)] ?? []) } }), true;
    }
    if (/startSessionLogin\(/.test(q)) {
      // W61: `login_url` overrides the URL (a short claude.ai one, or null = claude waits for a code without a URL)
      const set = center.tools.has("login_url");
      const loginUrl = set ? ((center.tools.get("login_url") as unknown as string | null) ?? null) : "https://login.example.test/oauth?code=e2e";
      return json({ startSessionLogin: { name: String(v.name), loginUrl } }), true;
    }
    if (/submitSessionLoginCode\(/.test(q)) {
      patch(String(v.name), { auth: "ok" });
      return json({ submitSessionLoginCode: { name: String(v.name), ok: true, auth: "ok", error: null, reason: null } }), true;
    }
    // W68: restartSession(name: String!): Boolean! — `restart_refusal` (a map name → message) makes the center refuse a session's restart.
    if (/restartSession\(/.test(q)) {
      const refusal = ((center.tools.get("restart_refusal") as unknown as Record<string, string> | undefined) ?? {})[String(v.name)];
      if (refusal) return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data: null, errors: [{ message: refusal, extensions: { code: "OPERATION_FAILED" } }] })), true;
      patch(String(v.name), { auth: "ok" });
      return json({ restartSession: true }), true;
    }
    // session settings (ProjectSettings): every field answered, null when unset; the update keeps what the input leaves out.
    const settingsOf = (name: string) => {
      const blank = { instructions: null, agentInstructions: null, addDirs: null, outputStyle: null, servers: null, mcpServers: null, memory: null, projectMemory: null, mcp: null, mcpConnections: null, mcpSecrets: null, coordinator: null };
      return { ...blank, ...(sessionSettings.get(name) ?? {}) };
    };
    if (/updateSessionSettings\(/.test(q)) {
      const name = String(v.name);
      const cur = sessionSettings.get(name) ?? {};
      const input = (v.settings ?? {}) as Record<string, unknown>;
      const next: Record<string, unknown> = { ...cur, ...input };
      // agentInstructions merges by agent id like the center (null / "" removes that agent's text)
      if (input.agentInstructions && typeof input.agentInstructions === "object") {
        const merged = { ...((cur.agentInstructions as Record<string, unknown> | null | undefined) ?? {}), ...(input.agentInstructions as Record<string, unknown>) };
        next.agentInstructions = Object.fromEntries(Object.entries(merged).filter(([, t]) => typeof t === "string" && t !== ""));
      }
      sessionSettings.set(name, next);
      return json({ updateSessionSettings: settingsOf(name) }), true;
    }
    // the update merges like the center: guardrailSchemas by name (null removes one), "" / null removes openspecUrl and workerArgs
    if (/updateCenterSettings\(/.test(q)) {
      const input = (v.settings ?? {}) as Record<string, unknown>;
      const next = { ...centerSettings };
      for (const [k, val] of Object.entries(input)) {
        if (k === "guardrailSchemas" && val && typeof val === "object") {
          const merged = { ...((next.guardrailSchemas as Record<string, unknown> | null) ?? {}) };
          for (const [n, d] of Object.entries(val as Record<string, unknown>)) (d === null ? delete merged[n] : (merged[n] = d));
          next.guardrailSchemas = merged;
        } else next[k] = val === "" ? null : val;
      }
      centerSettings = next;
      return json({ updateCenterSettings: centerSettings }), true;
    }
    if (/centerSettings\s*\{/.test(q)) return json({ centerSettings }), true;
    // W44: switch a session's agent (the list follows; a kind change needs the acknowledgement)
    if (/setSessionAgent\(/.test(q)) {
      const fail = (message: string, code: string) => (res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data: null, errors: [{ message, extensions: { code } }] })), true);
      if (!namedAgents) return fail('Cannot query field "setSessionAgent" on type "Mutation".', "GRAPHQL_VALIDATION_FAILED");
      if (setAgentError) return fail(setAgentError, "OPERATION_FAILED");
      const rows = (tool("session_list") ?? []) as Record<string, unknown>[];
      const row = rows.find((x) => x.name === v.name);
      const a = namedAgents.find((x) => x.id === v.agentId);
      if (!row || !a) return fail("no such session / agent", "OPERATION_FAILED");
      if (a.kind !== (row.agent ?? "claude") && v.acknowledgeNewConversation !== true) return fail("会話は新しく始まる。確認が要る", "OPERATION_FAILED");
      // another kind: the center drops the session's own model (R22)
      // the center's row answers the new kind's capabilities (sessions.ts: capabilities follow the saved agent), so the label follows
      if (a.kind !== (row.agent ?? "claude")) {
        Object.assign(row, { model: null, effectiveModel: null });
        const caps = ((tool("agent_list") ?? []) as { id: string; capabilities?: Record<string, unknown> }[]).find((k) => k.id === a.kind)?.capabilities;
        if (caps) Object.assign(row, { capabilities: caps });
      }
      Object.assign(row, { agent: String(a.kind), agentId: String(a.id), agentName: String(a.name) });
      const s2 = sessionOf(row as { name: string; state: string });
      return json({ setSessionAgent: { name: s2.name, agent: s2.agent, agentId: s2.agentId, agentName: s2.agentName, model: s2.model, state: s2.state, sleeping: s2.sleeping } }), true;
    }
    if (/sessionSettings\(/.test(q)) return json({ sessionSettings: settingsOf(String(v.name)) }), true;
    if (/setServerMaxParallel\(/.test(q)) {
      const row = (tool("server_max_parallel") ?? []).find((x) => x.name === v.server) as { maxParallel: { setting: number | null; default: number; effective: number } } | undefined;
      const mp = row ? { ...row.maxParallel, setting: (v.maxParallel as number | null) ?? null, effective: (v.maxParallel as number | null) ?? row.maxParallel.default } : { setting: null, default: 1, effective: 1 };
      if (row) row.maxParallel = mp;
      return json({ setServerMaxParallel: { server: String(v.server), ok: true, error: null, maxParallel: mp } }), true;
    }
    // The request detail of the changes list (`center.tools`: request_details by id, request_contents by `id/name[:capability]`,
    // request_delete_errors by id). Reads and deletions are counted in `requestLog`.
    const requestOf = (id: string) => ((tool("request_details") as unknown as Record<string, Record<string, unknown>> | undefined) ?? {})[id];
    const failWith = (message: string, code: string, extra: Record<string, unknown> = {}) =>
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ errors: [{ message, extensions: { code, ...extra } }], data: null }));
    if (/agentPluginCatalogSync/.test(q)) return json({ agentPluginCatalogSync: structuredClone(agentPluginSync) }), true;
    if (/agentPluginCatalog|AgentPlugin\(|AgentPluginEnabled\(|AgentPluginExecution\(/.test(q)) {
      const op = /(addAgentPlugin|setAgentPluginEnabled|removeAgentPlugin|setAgentPluginExecution)\(/.exec(q)?.[1];
      if (op) {
        if (clientKind !== "desktop") return failWith("書き込みは desktop の種類の鍵だけ", "FORBIDDEN"), true;
        const id = String(v.pluginId);
        if (op === "addAgentPlugin") agentPlugins.push({ pluginId: id, enabled: true, source: v.source, pluginVersion: null, contractVersion: null, execution: null, state: "preparing", lastError: null, models: null, settingsSchema: null, lastCheckAt: null, updateError: null });
        else if (op === "removeAgentPlugin") agentPlugins.splice(0, agentPlugins.length, ...agentPlugins.filter((p) => p.pluginId !== id));
        else {
          const p = agentPlugins.find((x) => x.pluginId === id);
          if (op === "setAgentPluginEnabled") p!.enabled = v.enabled;
          else p!.execution = v.execution;
        }
      }
      return json({ [op ?? "agentPluginCatalog"]: { catalogId: "c", revision: 1, plugins: structuredClone(agentPlugins) } }), true;
    }
    if (/sessionRequestArtifact\(/.test(q)) {
      const key = `${v.id}/${v.name}${v.capability ? `:${v.capability}` : ""}`;
      requestLog.push(`artifact ${key}`);
      const c = ((tool("request_contents") as unknown as Record<string, string | { error: string }> | undefined) ?? {})[key];
      if (c === undefined) return failWith(`成果物 ${key} は依頼に無い`, "BAD_USER_INPUT"), true;
      if (typeof c === "object") return failWith(c.error, "EXTERNAL_UNAVAILABLE"), true;
      return json({ sessionRequestArtifact: { name: String(v.name), capability: (v.capability as string | null) ?? null, content: c } }), true;
    }
    if (/sessionRequest\(/.test(q)) {
      requestLog.push(`read ${v.id}`);
      const r = requestOf(String(v.id));
      if (!r) return failWith("依頼が見つからない", "NOT_FOUND"), true;
      const artifacts = (r.artifacts as Record<string, unknown>[] | null | undefined) ?? [];
      return json({
        sessionRequest: {
          title: null, lane: "todo", project: "", kind: "", protocol: null, tags: [], change: null, updatedAt: "2026-12-01T09:30:00.000Z", body: "本文", deletable: true,
          ...r,
          id: String(v.id),
          artifacts: r.artifacts === null ? null : artifacts.map((a) => ({ capability: null, approval: { approved: false, approvedAt: null }, ...a })),
          missingSources: ((r.missingSources as Record<string, unknown>[] | undefined) ?? []).map((m) => ({ artifact: null, service: null, detail: null, ...m })),
        },
      }), true;
    }
    if (/deleteSessionRequest\(/.test(q)) {
      requestLog.push(`delete ${v.id}`);
      const err = ((tool("request_delete_errors") as unknown as Record<string, { message: string; code: string; reason?: string; missing?: string[] }> | undefined) ?? {})[String(v.id)];
      if (err) return failWith(err.message, err.code, { ...(err.reason ? { reason: err.reason } : {}), ...(err.missing ? { missing: err.missing } : {}) }), true;
      center.tools.set("session_changes", ((tool("session_changes") ?? []) as { requirementId?: string }[]).filter((c) => c.requirementId !== v.id));
      return json({ deleteSessionRequest: { id: String(v.id), title: String(requestOf(String(v.id))?.title ?? ""), change: (requestOf(String(v.id))?.change as string | null | undefined) ?? null } }), true;
    }
    // add session: the new session is listed from now on (its path is what the screen sent)
    if (/createSession\(/.test(q)) {
      const refuse = tool("create_session_error") as unknown as { message: string; agentCode: string } | undefined;
      if (refuse) return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data: null, errors: [{ message: refuse.message, extensions: { code: "OPERATION_FAILED", agentCode: refuse.agentCode } }] })), true;
      const named = v.agentId ? (namedAgents ?? []).find((a) => a.id === v.agentId) : undefined;
      const made = { name: String(v.name), state: "connected", ...(named ? { agent: String(named.kind), agentId: String(named.id), agentName: String(named.name) } : {}) };
      center.tools.set("session_list", [...((tool("session_list") ?? []) as { name: string; state: string }[]), made]);
      return json({ createSession: sessionOf(made) }), true;
    }
    // #229: this fake is a center before `Session.repositoryMigration` (the list's migration marks ask apart from the session list): rejected like the real one
    else if (/sessions\s*\{/.test(q) && /\brepositoryMigration\b/.test(q)) return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data: null, errors: [{ message: 'Cannot query field "repositoryMigration" on type "Session".', extensions: { code: "GRAPHQL_VALIDATION_FAILED" } }] })), true;
    // W39: an older center (no Session.model / effectiveModel, `center_without_model`): asking for them fails validation like the real one
    else if (/sessions\s*\{/.test(q) && tool("center_without_model") && /\b(model|effectiveModel)\b/.test(q)) {
      const field = /\bmodel\b/.test(q) ? "model" : "effectiveModel";
      return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data: null, errors: [{ message: `Cannot query field "${field}" on type "Session".`, extensions: { code: "GRAPHQL_VALIDATION_FAILED" } }] })), true;
    }
    else if (/sessions\s*\{/.test(q) && !agentsModel && /\bmodelListed\b/.test(q)) return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data: null, errors: [{ message: 'Cannot query field "modelListed" on type "Session".', extensions: { code: "GRAPHQL_VALIDATION_FAILED" } }] })), true;
    else if (/sessions\s*\{/.test(q)) return json({ sessions: { reachable: !tool("sessions_unreachable"), reason: ((tool("sessions_unreachable") ?? tool("sessions_reason")) as unknown as string | undefined) ?? null, sessions: ((tool("session_list") ?? []) as { name: string; state: string; inputLocked?: boolean }[]).map(sessionOf) } }), true;
    else if (/remotes\s*\{/.test(q)) return json({ remotes: (tool("remote_list") ?? []).map((r) => ({ finishedAt: null, model: null, session: null, ...r })) }), true;
    // before `servers {`: the serverMaxParallel query also has a `servers { ... }` field
    else if (/serverMaxParallel/.test(q)) return json({ serverMaxParallel: { brokerError: null, servers: tool("server_max_parallel") ?? [] } }), true;
    else if (/servers\s*\{/.test(q)) return json({ servers: (tool("server_list") ?? []).map((x) => ({ name: x.name, host: x.host ?? null, protocol: x.protocol ?? null, lastSeen: x.last_seen ?? null })) }), true;
    else if (/rcStatus/.test(q)) return json({ rcStatus: [] }), true;
    // the add dialog's folder placeholder asks for the center's workspace
    else if (/centerInfo\s*\{\s*clientKind/.test(q)) return json({ centerInfo: { clientKind } }), true;
    else if (/centerInfo\s*\{/.test(q)) return json({ centerInfo: { workspace: "/work" } }), true;
    // `login`: a kind without a login says false (AgentLoginKinds); the fake's kinds all have one unless the row says otherwise
    // `options`: the kind's setting items (AgentOptions); none unless the row says otherwise
    else if (/agents\s*\{/.test(q)) return json({ agents: (tool("agent_list") ?? []).map((a) => ({ login: true, options: [], ...a })) }), true;
    // the session's saved values of those items (SessionAgentOptions): none here
    else if (/SessionAgentOptions/.test(q)) return json({ session: { name: String(v.name ?? ""), agentOptions: [] } }), true;
    // The PC-width main screen also asks for the approvals ledger and the session's changes (none here).
    else if (/pendingApprovals/.test(q)) return json({ pendingApprovals: approvals.filter((a) => a.status === "asked"), approvals }), true;
    else if (/sessionChanges/.test(q)) return json({ sessionChanges: (tool("session_changes") ?? []).map((c) => ({ title: null, status: null, requirementId: null, ...c })) }), sessionChangesReads.push(1), true;
    return json({}), true;
  };
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const child: ChildProcess = spawn("node", [join(pkg, ".output/server/index.mjs")], {
    cwd: pkg,
    stdio: "pipe",
    env: {
      PATH: process.env.PATH ?? "",
      CF_TEAM: TEAM,
      CF_AUD: AUD,
      ALLOWED_EMAILS: "alice@example.test",
      PROXY_KEY,
      WEB_CF_CERTS_URL: jwks.url,
      WEB_SETTINGS_FILE: settingsFile,
      HOST: "127.0.0.1",
      PORT: String(port),
      ...extraEnv(center),
    },
  });
  let log = "";
  child.stdout?.on("data", (d) => (log += d));
  child.stderr?.on("data", (d) => (log += d));
  const headers = { "x-bantou-proxy-key": PROXY_KEY, "cf-access-jwt-assertion": sign(key, goodClaims({ exp: Math.floor(Date.now() / 1000) + 6 * 3600 })) };
  const close = async () => {
    child.kill("SIGTERM");
    for (const c of conns) c.end();
    for (const l of conversationSubs.values()) for (const r of l) r.end();
    await jwks.close();
    await center.close();
    rmSync(dir, { recursive: true, force: true });
    if (violations.length) throw new Error(`the fake center differs from the real GraphQL schema:\n${[...new Set(violations)].join("\n")}`);
  };
  for (let i = 0; ; i++) {
    try {
      await fetch(base + "/api/me");
      break;
    } catch {
      if (i > 100) {
        await close();
        throw new Error(`server が起動しない (.output は build 済みか): ${log}`);
      }
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  return {
    base,
    center,
    headers,
    setTarget: (on) => (on ? writeFileSync(settingsFile, settings, { mode: 0o600 }) : rmSync(settingsFile, { force: true })),
    setSessions: (names, locked = []) => center.tools.set("session_list", names.map((name) => ({ name, state: "connected", ...(locked.includes(name) ? { inputLocked: true } : {}) }))),
    mutations,
    requestLog,
    sessionChangesReads,
    approvalAsk: (a) => {
      approvals.push({ operation: "merge", target: {}, digest: `sha256-${a.id}`, status: "asked", askedAt: new Date().toISOString(), option: null, resolvedBy: null, resolvedAt: null, revokedBy: null, revokedAt: null, withdrawnAt: null, ackedAt: null, declineReason: null, sessionGoneAt: null, ...a });
    },
    pushSessionsEvent: async (reason, name, cause) => {
      for (let i = 0; i < 100 && conns.length === 0; i++) await new Promise((r) => setTimeout(r, 50));
      for (const c of conns.filter((x) => kindOf.get(x) === "sessionsChanged")) next(c, { sessionsChanged: { reason, name, detail: null, cause: cause ?? null } });
    },
    pushSessionMessage: async (session, text, at) => {
      for (let i = 0; i < 100 && conns.length === 0; i++) await new Promise((r) => setTimeout(r, 50));
      for (const c of conns.filter((x) => kindOf.get(x) === "sessionMessage")) next(c, { sessionMessage: { session, text, at } });
    },
    setCenterSettings: (x) => {
      centerSettings = { ...CENTER_BLANK, ...x };
    },
    agentPlugins,
    setClientKind: (k) => { clientKind = k; },
    setAgents112: (on) => { agents112 = on; },
    remote,
    setAgentsModel: (on) => { agentsModel = on; },
    setAgentDelete: (o) => { agentDelete = { ...agentDelete, ...o }; },
    setAgentOp: (o) => { agentOp = { ...agentOp, ...o }; },
    setNamedAgents: (list) => {
      namedAgents = list ? structuredClone(list) : null;
    },
    setAgentError: (m) => {
      setAgentError = m;
    },
    setAgentLoginSupported: (on) => {
      agentLoginSupported = on;
    },
    setAgentsV2: (on) => {
      agentsV2 = on;
    },
    setAgentCredentialResult: (r) => {
      agentCredentialResult = r;
    },
    setAgentCredentialHold: (on) => {
      agentCredentialHold = on;
    },
    setAgent,
    setSendToMainFail: (reason) => {
      stmFail = reason;
    },
    setSendToMainQueued: (on) => {
      stmQueued = on;
    },
    setTempChat: (on, err = null) => {
      tempSupported = on;
      tempOpenError = err;
    },
    tempCalls,
    setProtocolFeaturesUnsupported: (on) => {
      protocolFeaturesUnsupported = on;
    },
    setAgentLoginRefuse: (m) => {
      agentLoginRefuse = m;
    },
    agentLogin: () => (agentLogin ? structuredClone(agentLogin) : null),
    agentLoginPolls: () => agentLoginPolls,
    setAgentLoginPollFail: (on) => {
      agentLoginPollFail = on;
    },
    resetAgentLogin: () => {
      agentLogin = null;
      agentLoginPolls = 0;
      agentLoginPollFail = false;
      agentLoginRefuse = null;
      agentsV2 = false;
      agents112 = false;
      agentsModel = false;
      Object.assign(remote, { servers: null, selections: {}, setError: null, serversError: null, setRequests: [], serversReads: 0 });
      agentOp = { delayMs: 0, failNext: null, agentCode: null };
      agentDelete = { on: false, running: [], differNext: false, countNext: false };
      agentCredentialResult = { ok: true, reason: null };
      agentCredentialHold = false;
    },
    patchAgentLogin: (patch, login) => {
      if (agentLogin) Object.assign(agentLogin, patch);
      if (login && agentLogin) {
        const ag = (namedAgents ?? []).find((x) => x.id === agentLogin!.agentId);
        if (ag) setAgent(String(ag.id), agentsV2 ? { login, ...(login === "OK" ? { loginStatus: "SIGNED_IN", loginReason: null, loginHome: "OWN", loginMethod: "BROWSER" } : {}) } : { login });
      }
    },
    conversations,
    conversationPendingAsks,
    conversationPush,
    conversationPaged,
    conversationPageMode,
    conversationPageCalls: (session) => conversationPageCount.get(session) ?? 0,
    conversationPageRelease: (session) => {
      const mine = conversationPageHeld.filter((h) => h.session === session);
      for (const h of mine) conversationPageHeld.splice(conversationPageHeld.indexOf(h), 1);
      for (const h of mine) h.answer();
      return mine.length;
    },
    conversationStreams: (session) => (conversationSubs.get(session) ?? []).length,
    centerDown: () => {
      centerIsDown = true;
      for (const c of conns.splice(0)) c.destroy();
      for (const l of conversationSubs.values()) for (const r of l.splice(0)) r.destroy();
    },
    centerUp: (e) => {
      epoch = e;
      centerIsDown = false;
    },
    setTempOpenDelay: (ms) => void (tempOpenDelay = ms),
    tempGone: (name, live = true) => {
      tempOpen.delete(name);
      const key = `${name}#temp`;
      conversations[key] = [];
      if (live) for (const r of conversationSubs.get(key) ?? []) next(r, { conversation: { kind: "resync", seq: 0, at: Date.now(), sessionId: "sid-" + key, data: { epoch } } });
    },
    sendMessageRequests,
    interruptRequests,
    sendMessageAttachments,
    answerAskRequests,
    logs: () => log,
    close,
    setReleasedCenter: (on: boolean) => { releasedMode = on; },
    refused,
  };
}
