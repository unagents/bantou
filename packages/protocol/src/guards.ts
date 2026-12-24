import { PROTOCOL_NAME } from "./envelope.js";
import type {
  CatalogSource,
  CatalogTarget,
  AnswerMessage,
  ApproveMessage,
  BantouMessage,
  CenterEndpoint,
  CenterInfoMessage,
  CenterInfoRequest,
  LaunchMessage,
  MaxParallelMessage,
  MaxParallelReply,
  MaxParallelState,
  RejectMessage,
  SchemaDiscovery,
  ServerInfoMessage,
  ServerInfoReply,
  ServerMessage,
  StopMessage,
  AgentSelection,
  AgentSelectionRejectReason,
  CatalogCheckContext,
  CatalogEntry,
  CatalogEntryShell,
  CatalogQuery,
  CatalogResponse,
  CatalogState,
  CatalogSyncNotice,
  LaunchRefusalReason,
  PluginPrepareState,
  WorkerCapabilities,
} from "./envelope.js";
import {
  CAPABILITY_LABEL_MAX_LENGTH,
  CAPABILITY_MAX_AGENTS,
  CAPABILITY_MAX_MODELS,
  CATALOG_ID_MAX_LENGTH,
  CATALOG_MAX_PLUGINS,
  CATALOG_REASON_MAX_LENGTH,
  CATALOG_SCHEMA_VERSION,
  LAUNCH_REFUSAL_REASONS,
  isValidSemver,
  isValidModel,
  isValidModelId,
  isValidPluginId,
} from "./server.js";

/** Version string of server-info's answer: x.y.z. */
export const SERVER_VERSION_PATTERN = /^\d+\.\d+\.\d+$/;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** A non-empty string without NUL. */
function nonEmpty(v: unknown): v is string {
  return typeof v === "string" && v.length > 0 && !v.includes("\0");
}

function isBase(v: Record<string, unknown>, callType: string, order: string): boolean {
  return v.protocol === PROTOCOL_NAME && v.callType === callType && v.order === order;
}

/** The `schema` of launch: { type: "http", url, headers? }. `headers` is optional (2.2.0); when present it is an object. Other keys are allowed. */
export function isSchemaDiscovery(v: unknown): v is SchemaDiscovery {
  return (
    isRecord(v) &&
    v.type === "http" &&
    nonEmpty(v.url) &&
    (v.headers === undefined || isRecord(v.headers))
  );
}

/** `center`: { hosts: [non-empty string, ...] (at least one), port: 1-65535, token: non-empty string }. Other keys are allowed. */
export function isCenterEndpoint(v: unknown): v is CenterEndpoint {
  return (
    isRecord(v) &&
    Array.isArray(v.hosts) &&
    v.hosts.length > 0 &&
    v.hosts.every((h) => nonEmpty(h)) &&
    typeof v.port === "number" &&
    Number.isInteger(v.port) &&
    v.port >= 1 &&
    v.port <= 65535 &&
    nonEmpty(v.token)
  );
}

/** `workerArgs` of launch (2.3.0): an array of strings (each may be empty, none contains NUL). An empty array is allowed. */
export function isWorkerArgs(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((a) => typeof a === "string" && !a.includes("\0"));
}

const SELECTION_KEYS = new Set(["version", "pluginId", "modelId", "agentOptions"]);
const SELECTION_V2_KEYS = new Set([...SELECTION_KEYS, "pluginVersion", "catalogRevision"]);

/** The fields of a launch other than `agentSelection` (the shape of 2.4.0). */
function hasLaunchBase(v: unknown): v is Record<string, unknown> {
  return (
    isRecord(v) &&
    isBase(v, "invoke", "launch") &&
    nonEmpty(v["parent-id"]) &&
    (v.model === undefined || isValidModel(v.model)) &&
    nonEmpty(v.prompt) &&
    nonEmpty(v.ws) &&
    (v.schema === undefined || isSchemaDiscovery(v.schema)) &&
    (v.workerArgs === undefined || isWorkerArgs(v.workerArgs))
  );
}

/**
 * `agentSelection` of launch (2.5.0): `{ version: 1 | 2, pluginId, modelId, agentOptions?: {} }` (version 2 adds `pluginVersion`, `catalogRevision`). Returns the selection, or why it is refused.
 * Order: not an object -> malformed; `version` is not 1 or 2 -> unsupported-version (a later version may have other keys);
 * an unknown key (including `__proto__`), a bad id or a non-empty / non-object `agentOptions` -> malformed.
 * The conflict with `model` / `workerArgs` is judged by classifyLaunch.
 */
export function parseAgentSelection(v: unknown): { ok: true; selection: AgentSelection } | { ok: false; reason: AgentSelectionRejectReason } {
  if (!isRecord(v)) return { ok: false, reason: "malformed" };
  if (v.version !== 1 && v.version !== 2) return { ok: false, reason: Object.hasOwn(v, "version") && typeof v.version === "number" ? "unsupported-version" : "malformed" };
  if (!Object.keys(v).every((k) => (v.version === 2 ? SELECTION_V2_KEYS : SELECTION_KEYS).has(k))) return { ok: false, reason: "malformed" };
  // 2.6.0 (version 2): the exact plugin version and the catalog revision are required
  if (v.version === 2 && !(isValidSemver(v.pluginVersion) && isRevision(v.catalogRevision))) return { ok: false, reason: "malformed" };
  if (!isValidPluginId(v.pluginId) || !isValidModelId(v.modelId)) return { ok: false, reason: "malformed" };
  if (Object.hasOwn(v, "agentOptions") && !(isRecord(v.agentOptions) && Object.keys(v.agentOptions).length === 0)) {
    return { ok: false, reason: "malformed" };
  }
  return { ok: true, selection: v as unknown as AgentSelection };
}

/** A catalog revision (2.6.0): a non-negative safe integer. */
function isRevision(v: unknown): v is number {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
}

/** What a launch-shaped message is (2.5.0). */
export type LaunchClassification =
  | { kind: "launch"; message: LaunchMessage }
  | { kind: "invalid-selection"; parentId: string; reason: AgentSelectionRejectReason }
  | { kind: "not-launch" };

/**
 * Read a message as a launch. A launch whose other fields are fine and that has `agentSelection` in an invalid shape / version / with `model` or `workerArgs`
 * is `invalid-selection` (the server answers the parent `parentId` with a failure and `reason`; it never runs it as an old launch).
 * With `agentSelection`, only the presence of `model` / `workerArgs` counts: a value in a bad shape is `invalid-selection` too, so the parent gets the answer.
 * Anything else that is not a launch by the 2.4.0 rules is `not-launch`, as before.
 */
export function classifyLaunch(v: unknown): LaunchClassification {
  if (!isRecord(v) || !isBase(v, "invoke", "launch") || !nonEmpty(v["parent-id"])) return { kind: "not-launch" };
  const parentId = v["parent-id"];
  const selected = Object.hasOwn(v, "agentSelection");
  const legacy = v.model !== undefined || v.workerArgs !== undefined;
  // before hasLaunchBase: it drops a launch whose model / workerArgs has a bad shape
  if (!(selected && legacy) && !hasLaunchBase(v)) return { kind: "not-launch" };
  if (selected) {
    const sel = parseAgentSelection(v.agentSelection);
    if (!sel.ok) return { kind: "invalid-selection", parentId, reason: sel.reason };
    // 2.6.0: a version 2 selection needs the request id (the server's guard against a double start)
    if (sel.selection.version === 2 && !nonEmpty(v.requestId)) return { kind: "invalid-selection", parentId, reason: "malformed" };
    if (legacy) return { kind: "invalid-selection", parentId, reason: "legacy-conflict" };
  }
  return { kind: "launch", message: v as unknown as LaunchMessage };
}

/**
 * `center` is not checked here: a launch whose `center` has another shape is still a launch (the receiver checks it with isCenterEndpoint and falls back to `ws`).
 * A launch whose `workerArgs` has another shape is not a launch (like `model` and `schema`: they end up in the worker's arguments).
 * A launch with an invalid `agentSelection` is not a launch here either; use classifyLaunch / parseLaunch to tell it from a non-launch.
 */
export function isLaunchMessage(v: unknown): v is LaunchMessage {
  return classifyLaunch(v).kind === "launch";
}

/** Parse message text as a launch (classifyLaunch); non-JSON is `not-launch`. */
export function parseLaunch(text: string): LaunchClassification {
  try {
    return classifyLaunch(JSON.parse(text.trim()));
  } catch {
    return { kind: "not-launch" };
  }
}

export function isStopMessage(v: unknown): v is StopMessage {
  return isRecord(v) && isBase(v, "invoke", "stop") && nonEmpty(v["parent-id"]);
}

export function isAnswerMessage(v: unknown): v is AnswerMessage {
  return (
    isRecord(v) &&
    isBase(v, "reply", "answer") &&
    nonEmpty(v["session-id"]) &&
    typeof v.content === "string" &&
    !v.content.includes("\0")
  );
}

export function isApproveMessage(v: unknown): v is ApproveMessage {
  return isRecord(v) && isBase(v, "reply", "approve") && nonEmpty(v["session-id"]);
}

export function isRejectMessage(v: unknown): v is RejectMessage {
  return isRecord(v) && isBase(v, "reply", "reject") && nonEmpty(v["session-id"]);
}

export function isServerInfoMessage(v: unknown): v is ServerInfoMessage {
  return isRecord(v) && isBase(v, "status", "server-info") && v.version === undefined;
}

export function isServerInfoReply(v: unknown): v is ServerInfoReply {
  return (
    isRecord(v) &&
    isBase(v, "status", "server-info") &&
    typeof v.version === "string" &&
    SERVER_VERSION_PATTERN.test(v.version)
  );
}

/** The worker parallelism of a server (2.4.0): { setting: integer | null, default: integer, effective: integer }. */
export function isMaxParallelState(v: unknown): v is MaxParallelState {
  const int = (x: unknown): boolean => typeof x === "number" && Number.isInteger(x);
  return isRecord(v) && (v.setting === null || int(v.setting)) && int(v.default) && int(v.effective);
}

/** requestId of max-parallel (2.4.0): a non-empty string. */
function isRequestId(v: unknown): v is string {
  return typeof v === "string" && v.length > 0;
}

/** center -> server (2.4.0): max-parallel with `requestId`, `maxParallel` present and no `ok`. The value is checked by the server (outside 1-32 / null is answered with `ok: false`). */
export function isMaxParallelMessage(v: unknown): v is MaxParallelMessage {
  return isRecord(v) && isBase(v, "invoke", "max-parallel") && isRequestId(v.requestId) && Object.hasOwn(v, "maxParallel") && v.ok === undefined;
}

/** server -> center (2.4.0): the answer to max-parallel. */
export function isMaxParallelReply(v: unknown): v is MaxParallelReply {
  return (
    isRecord(v) &&
    isBase(v, "invoke", "max-parallel") &&
    isRequestId(v.requestId) &&
    isMaxParallelState(v.maxParallel) &&
    (v.ok === true || (v.ok === false && typeof v.error === "string"))
  );
}

/** Parse message text as the answer to max-parallel; `undefined` for non-JSON or anything else. */
export function parseMaxParallelReply(text: string): MaxParallelReply | undefined {
  try {
    const v: unknown = JSON.parse(text.trim());
    return isMaxParallelReply(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

/** center -> server: center-info with `center`. */
export function isCenterInfoMessage(v: unknown): v is CenterInfoMessage {
  return isRecord(v) && isBase(v, "status", "center-info") && isCenterEndpoint(v.center);
}

/** server -> center: center-info without `center` (the question). */
export function isCenterInfoRequest(v: unknown): v is CenterInfoRequest {
  return isRecord(v) && isBase(v, "status", "center-info") && v.center === undefined;
}

/** A message a server receives (center -> server). Anything else, including `callType: "exec"`, is not a message: ignore it. */
export function isServerMessage(v: unknown): v is ServerMessage {
  return (
    isLaunchMessage(v) ||
    isStopMessage(v) ||
    isAnswerMessage(v) ||
    isApproveMessage(v) ||
    isRejectMessage(v) ||
    isServerInfoMessage(v) ||
    isCenterInfoMessage(v) ||
    isMaxParallelMessage(v) ||
    isCatalogSyncNotice(v) ||
    isCatalogResponse(v)
  );
}

/** Any of the 15 messages. */
export function isBantouMessage(v: unknown): v is BantouMessage {
  return isServerMessage(v) || isServerInfoReply(v) || isCenterInfoRequest(v) || isMaxParallelReply(v) || isCatalogQuery(v) || isCatalogState(v);
}

/** Parse message text as a server message; `undefined` for non-JSON or anything that is not one of the 10. */
export function parseServerMessage(text: string): ServerMessage | undefined {
  try {
    const v: unknown = JSON.parse(text.trim());
    return isServerMessage(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

/** Parse message text as server-info's answer; `undefined` for non-JSON or anything else. */
export function parseServerInfoReply(text: string): ServerInfoReply | undefined {
  try {
    const v: unknown = JSON.parse(text.trim());
    return isServerInfoReply(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

/** Parse message text as the server's center-info question; `undefined` for non-JSON or anything else. */
export function parseCenterInfoRequest(text: string): CenterInfoRequest | undefined {
  try {
    const v: unknown = JSON.parse(text.trim());
    return isCenterInfoRequest(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

/**
 * `workerCapabilities` of server-info (2.5.0). Each id is valid and unique; `defaultModelId` is in `models`; label is 1-200 characters; at most 16 agents and 200 models each.
 * A known key in another shape makes the whole value invalid. Other keys are allowed and ignored (a later version may add some):
 * take the value with readWorkerCapabilities, which leaves them out, before showing or storing it.
 */
export function isWorkerCapabilities(v: unknown): v is WorkerCapabilities {
  if (!isRecord(v) || v.launchSchemaVersion !== 1 || !Array.isArray(v.agents) || v.agents.length > CAPABILITY_MAX_AGENTS) return false;
  // 2.6.0: a known key in another shape invalidates the whole value
  if (v.launchSchemaVersions !== undefined && !isLaunchSchemaVersions(v.launchSchemaVersions)) return false;
  if (v.catalogSync !== undefined && !(isRecord(v.catalogSync) && v.catalogSync.version === 1)) return false;
  const seen = new Set<string>();
  for (const a of v.agents) {
    if (!isRecord(a) || !isValidPluginId(a.pluginId) || seen.has(a.pluginId)) return false;
    seen.add(a.pluginId);
    if (!Array.isArray(a.models) || a.models.length > CAPABILITY_MAX_MODELS) return false;
    const ids = new Set<string>();
    for (const m of a.models) {
      if (!isRecord(m) || !isValidModelId(m.modelId) || ids.has(m.modelId)) return false;
      ids.add(m.modelId);
      if (!nonEmpty(m.label) || m.label.length > CAPABILITY_LABEL_MAX_LENGTH) return false;
    }
    if (a.defaultModelId !== undefined && !(typeof a.defaultModelId === "string" && ids.has(a.defaultModelId))) return false;
  }
  return true;
}

/** 2.6.0: `launchSchemaVersions`: a non-empty array of distinct positive integers (at most 16) containing 1. */
function isLaunchSchemaVersions(v: unknown): v is number[] {
  return Array.isArray(v) && v.length > 0 && v.length <= 16 && v.every((n) => Number.isSafeInteger(n) && n >= 1) && new Set(v).size === v.length && v.includes(1);
}

/** Copy of the known keys of `workerCapabilities` (2.5.0); `undefined` when isWorkerCapabilities is false. Keys this version does not know are left out at every level. */
export function readWorkerCapabilities(v: unknown): WorkerCapabilities | undefined {
  if (!isWorkerCapabilities(v)) return undefined;
  return {
    launchSchemaVersion: 1,
    ...(v.launchSchemaVersions !== undefined ? { launchSchemaVersions: [...v.launchSchemaVersions] } : {}),
    ...(v.catalogSync !== undefined ? { catalogSync: { version: 1 as const } } : {}),
    agents: v.agents.map((a) => ({
      pluginId: a.pluginId,
      models: a.models.map((m) => ({ modelId: m.modelId, label: m.label })),
      ...(a.defaultModelId !== undefined ? { defaultModelId: a.defaultModelId } : {}),
    })),
  };
}

/** Result of checkAgentSelection. `unsupported-server` is judged by the sender only and never goes on the wire. */
export type AgentSelectionCheck =
  | { ok: true }
  | { ok: false; reason: "unsupported-server" | Extract<AgentSelectionRejectReason, "unknown-plugin" | "unknown-model"> };

/**
 * Can this selection be sent to / run by the server with these capabilities? The Center calls it before sending (with the server-info's
 * `workerCapabilities`), the Server calls it on receipt (with its own). `capabilities` absent or malformed
 * = `unsupported-server`: do not send (judge by this, not by the server's version). Never rewrite an explicit selection into an old launch (`model`); only a launch without selection is sent as before.
 * `unknown-plugin`: pluginId is not in `agents` (the list has only usable agents). `unknown-model`: modelId is not in that agent's `models`.
 */
export function checkAgentSelection(capabilities: unknown, selection: AgentSelection): AgentSelectionCheck {
  if (!isWorkerCapabilities(capabilities)) return { ok: false, reason: "unsupported-server" };
  // 2.6.0: a version 2 selection goes only to a server whose launchSchemaVersions has 2
  if (selection.version === 2 && !capabilities.launchSchemaVersions?.includes(2)) return { ok: false, reason: "unsupported-server" };
  const agent = capabilities.agents.find((a) => a.pluginId === selection.pluginId);
  if (!agent) return { ok: false, reason: "unknown-plugin" };
  if (!agent.models.some((m) => m.modelId === selection.modelId)) return { ok: false, reason: "unknown-model" };
  return { ok: true };
}

// -- 2.6.0: launch refusal and catalog sync (the wire checks shells only; the typed body is isCatalogEntry, below) ----------------------

/** A reason of a launch refusal (2.6.0). */
export function isLaunchRefusalReason(v: unknown): v is LaunchRefusalReason {
  return typeof v === "string" && (LAUNCH_REFUSAL_REASONS as readonly string[]).includes(v);
}

/** Does the server accept this launch schema version (`agentSelection.version`)? Version 1 is always accepted by a server with valid capabilities; 2 needs `launchSchemaVersions`. */
export function supportsLaunchSchema(capabilities: unknown, version: number): boolean {
  if (!isWorkerCapabilities(capabilities)) return false;
  return version === 1 || (capabilities.launchSchemaVersions?.includes(version) ?? false);
}

/** Does the server support the catalog sync messages? Judge by this, not by a version number. */
export function supportsCatalogSync(capabilities: unknown): boolean {
  return isWorkerCapabilities(capabilities) && capabilities.catalogSync !== undefined;
}

function isCatalogId(v: unknown): v is string {
  return nonEmpty(v) && v.length <= CATALOG_ID_MAX_LENGTH;
}

function isEntryShell(v: unknown): v is CatalogEntryShell {
  return isRecord(v) && isValidPluginId(v.pluginId);
}

/** center -> server (2.6.0): the catalog notice `{ catalogId, revision }`. */
export function isCatalogSyncNotice(v: unknown): v is CatalogSyncNotice {
  return isRecord(v) && isBase(v, "invoke", "catalog-sync") && isCatalogId(v.catalogId) && isRevision(v.revision);
}

/** server -> center (2.6.0): the query. `catalogId` and `revision` are both absent (first time) or both present (the applied ones). */
export function isCatalogQuery(v: unknown): v is CatalogQuery {
  if (!isRecord(v) || !isBase(v, "status", "catalog-query") || !nonEmpty(v.requestId)) return false;
  const has = v.catalogId !== undefined || v.revision !== undefined;
  return !has || (isCatalogId(v.catalogId) && isRevision(v.revision));
}

/** center -> server (2.6.0): the answer: unchanged / delta (consecutive: revision > fromRevision, changes include disable / remove) / snapshot. */
export function isCatalogResponse(v: unknown): v is CatalogResponse {
  if (!isRecord(v) || !isBase(v, "reply", "catalog-response") || !nonEmpty(v.requestId) || !isCatalogId(v.catalogId) || !isRevision(v.revision)) return false;
  if (v.kind === "unchanged") return true;
  // snapshot / delta carry the catalog body, so they carry its schema version (a positive integer; whether it is supported is checkCatalogResponse's call)
  if ((v.kind === "snapshot" || v.kind === "delta") && !(Number.isSafeInteger(v.schemaVersion) && (v.schemaVersion as number) >= 1)) return false;
  if (v.kind === "snapshot") {
    if (!Array.isArray(v.plugins) || v.plugins.length > CATALOG_MAX_PLUGINS || !v.plugins.every(isEntryShell)) return false;
    return new Set(v.plugins.map((p) => (p as CatalogEntryShell).pluginId)).size === v.plugins.length;
  }
  if (v.kind === "delta") {
    if (!isRevision(v.fromRevision) || v.revision <= v.fromRevision || !Array.isArray(v.changes) || v.changes.length > CATALOG_MAX_PLUGINS) return false;
    return v.changes.every((c) => {
      if (!isRecord(c) || !isValidPluginId(c.pluginId)) return false;
      if (c.op === "upsert") return isEntryShell(c.entry) && c.entry.pluginId === c.pluginId;
      return (c.op === "disable" || c.op === "remove") && c.entry === undefined;
    });
  }
  return false;
}

/** One plugin of catalog-state: `state` is ready / preparing / failed; `reason` (1-500 characters) is required for failed and absent otherwise. */
export function isPluginPrepareState(v: unknown): v is PluginPrepareState {
  if (!isRecord(v) || !isValidPluginId(v.pluginId)) return false;
  if (v.pluginVersion !== undefined && !isValidSemver(v.pluginVersion)) return false;
  if (v.state === "failed") return nonEmpty(v.reason) && v.reason.length <= CATALOG_REASON_MAX_LENGTH;
  return (v.state === "ready" || v.state === "preparing") && v.reason === undefined;
}

/** server -> center (2.6.0): the applied `catalogId` / `revision` and the preparation state of each plugin (unique pluginId). */
export function isCatalogState(v: unknown): v is CatalogState {
  return (
    isRecord(v) &&
    isBase(v, "status", "catalog-state") &&
    isCatalogId(v.catalogId) &&
    isRevision(v.revision) &&
    Array.isArray(v.plugins) &&
    v.plugins.length <= CATALOG_MAX_PLUGINS &&
    v.plugins.every(isPluginPrepareState) &&
    new Set(v.plugins.map((p) => (p as PluginPrepareState).pluginId)).size === v.plugins.length
  );
}

/** Parse message text as a catalog-query / catalog-state; `undefined` for non-JSON or anything else. */
export function parseCatalogQuery(text: string): CatalogQuery | undefined {
  try {
    const v: unknown = JSON.parse(text.trim());
    return isCatalogQuery(v) ? v : undefined;
  } catch {
    return undefined;
  }
}
export function parseCatalogState(text: string): CatalogState | undefined {
  try {
    const v: unknown = JSON.parse(text.trim());
    return isCatalogState(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

// -- 2.6.0: catalog entry body, and the checks of who / which revision a catalog message may apply ----------------------------------------

const SHA256_PATTERN = /^[0-9a-f]{64}$/;
/** artifactId: the version list's archive string as written. 1..2048 chars, no whitespace / control chars, no query (`?`) or fragment (`#`); relative (not starting with "//"), or an absolute URL starting with "https://" that parses, has a host and no userinfo. */
function isArtifactId(v: unknown): v is string {
  if (typeof v !== "string" || v.length < 1 || v.length > 2048 || /[\s\u0000-\u001f\u007f-\u009f?#]/u.test(v)) return false;
  if (v.startsWith("//")) return false;
  if (/^https:\/\/[^/]*@/.test(v)) return false; // userinfo in the original string (new URL reads an empty userinfo and "\\" differently)
  if (!/^[a-z][a-z0-9+.-]*:/i.test(v)) return true; // relative (an @ inside is fine)
  if (!v.startsWith("https://")) return false;
  try {
    const u = new URL(v);
    return u.hostname !== "" && u.username === "" && u.password === "";
  } catch {
    return false;
  }
}
/**
 * Keys that must not be anywhere in an entry (shell, env, command, executable path, auth, the local `ref`). Compared after normalizing the key:
 * lower case, without "_" "-" "." and whitespace, by exact match. Secret-like names are judged by isSecretKey (the same rule as Center's).
 */
const FORBIDDEN_ENTRY_KEYS = new Set(["env", "shell", "command", "executablepath", "path", "auth", "ref"]);
// Copied from Center's isSecretKey (agent-bridge/src/contract/common.ts); protocol does not depend on agent-bridge. Keep the two in step.
const SECRET_WORDS = new Set(["secret", "secrets", "password", "passwords", "passwd", "passphrase", "passphrases", "credential", "credentials", "auth", "authorization", "apikey", "apikeys", "privatekey", "privatekeys", "accesskey", "accesskeys"]);
// Copied from Center's SECRET_VALUE_RE (agent-bridge/src/contract/common.ts): a secret-looking value (typical token shapes).
const SECRET_VALUE_RE = /(?<![A-Za-z0-9])(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,}|npm_[A-Za-z0-9]{36}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.)(?![A-Za-z0-9])|-----BEGIN [A-Z ]*PRIVATE KEY-----/;
/** The word before a trailing "token" that makes it a count / limit (maxTokens, tokenLimit is not trailing). */
const COUNT_WORDS = new Set(["max", "min", "num", "count", "limit", "budget", "input", "output", "context", "reserved"]);
/** Is this a secret-like name? Split camelCase / snake_case / kebab-case into words and judge by word (not by containment). Same rule as Center's isSecretKey. */
function isSecretKey(key: string): boolean {
  const words = key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2").split(/[^A-Za-z0-9]+/).filter(Boolean).map((w) => w.toLowerCase());
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    if (SECRET_WORDS.has(w)) return true;
    if ((w === "api" || w === "private" || w === "access") && (words[i + 1] === "key" || words[i + 1] === "keys")) return true;
    if ((w === "token" || w === "tokens") && i === words.length - 1 && !COUNT_WORDS.has(words[i - 1] ?? "")) return true;
  }
  return false;
}
function isForbiddenKeyName(k: string): boolean {
  return FORBIDDEN_ENTRY_KEYS.has(k.toLowerCase().replace(/[_.\s-]/g, "")) || isSecretKey(k);
}
/** True when every own key of o is in allowed (unknown keys are refused). */
function onlyKeys(o: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(o).every((k) => allowed.includes(k));
}
const FORBIDDEN_KEY_MAX_DEPTH = 32;

/** True when a forbidden key (normalized) with a defined value is anywhere in v, nested objects and arrays included. Too deep counts as forbidden. */
function hasForbiddenKey(v: unknown, depth = 0): boolean {
  if (depth > FORBIDDEN_KEY_MAX_DEPTH) return true;
  if (Array.isArray(v)) return v.some((x) => hasForbiddenKey(x, depth + 1));
  if (!isRecord(v)) return false;
  return Object.keys(v).some((k) => v[k] !== undefined && (isForbiddenKeyName(k) || hasForbiddenKey(v[k], depth + 1)));
}

/** An HTTPS URL without userinfo, query or fragment (no credential in the URL). */
export function isHttpsUrlWithoutCredential(v: unknown): v is string {
  if (!nonEmpty(v)) return false;
  try {
    const u = new URL(v);
    return u.protocol === "https:" && u.username === "" && u.password === "" && u.search === "" && u.hash === "" && !v.includes("?") && !v.includes("#") && u.hostname !== "";
  } catch {
    return false;
  }
}

/** The source of a catalog entry: exactly `{ type: "https", url }` (same rule as Center's source; unknown fields are refused). */
export function isCatalogSource(v: unknown): v is CatalogSource {
  return isRecord(v) && Object.keys(v).every((k) => k === "type" || k === "url") && v.type === "https" && isHttpsUrlWithoutCredential(v.url);
}

const PLUGIN_ID_RE = /^[a-z][a-z0-9-]{0,63}$/;
const PLATFORMS = ["aix", "darwin", "freebsd", "linux", "openbsd", "sunos", "win32"];
const ARCHS = ["arm", "arm64", "ia32", "loong64", "mips", "mipsel", "ppc", "ppc64", "riscv64", "s390", "s390x", "x64"];
const TARGET_OS = ["aix", "android", "darwin", "freebsd", "linux", "openbsd", "sunos", "win32"];
const TARGET_CPU = ["arm", "arm64", "ia32", "loong64", "mips", "mipsel", "ppc64", "riscv64", "s390x", "x64"];
/** A target: { os (process.platform), cpu (process.arch), libc? "glibc" | "musl", runtime? "node" | "bun" } (absent libc / runtime = any; libc only when os is linux). Unknown keys are refused. */
function isCatalogTarget(v: unknown): v is CatalogTarget {
  return isRecord(v) && onlyKeys(v, ["os", "cpu", "libc", "runtime"]) && typeof v.os === "string" && TARGET_OS.includes(v.os) && typeof v.cpu === "string" && TARGET_CPU.includes(v.cpu) && (v.libc === undefined || (v.os === "linux" && (v.libc === "glibc" || v.libc === "musl"))) && (v.runtime === undefined || v.runtime === "node" || v.runtime === "bun");
}
const EXECUTION_MODES = ["interactive", "worker"];

/**
 * The body of a catalog entry: the same shape as Center's `CatalogPlugin` (agent-bridge contract/catalog-v1.ts): enabled, an HTTPS version-list source,
 * the exact adopted version, artifacts `{ target: { os, cpu, libc?, runtime? }, artifactId, sha256 }` (each target once), SemVer contractVersion, typed execution
 * `{ modes, startupTimeoutMs, settingsSchemaVersion, settings }` (no env / shell / command / path / credential).
 * The Server prepares the same source / version / hash itself, so there is no info on the wire.
 * Forbidden keys (incl. the local `ref`) are refused at any depth. artifacts stay required even when enabled is false.
 * The server calls it before applying; a failure keeps the applied catalog.
 */
export function isCatalogEntry(v: unknown): v is CatalogEntry {
  if (!isEntryShell(v) || !onlyKeys(v, ["pluginId", "enabled", "source", "pluginVersion", "artifacts", "contractVersion", "execution"]) || !PLUGIN_ID_RE.test(v.pluginId) || typeof v.enabled !== "boolean" || hasForbiddenKey(v)) return false;
  if (!isCatalogSource(v.source)) return false;
  if (!isValidSemver(v.pluginVersion) || !isValidSemver(v.contractVersion)) return false;
  if (!Array.isArray(v.artifacts) || v.artifacts.length === 0 || v.artifacts.length > 64) return false;
  const artifactsOk = v.artifacts.every((a) => isRecord(a) && onlyKeys(a, ["target", "artifactId", "sha256"]) && isCatalogTarget(a.target) && isArtifactId(a.artifactId) && typeof a.sha256 === "string" && SHA256_PATTERN.test(a.sha256));
  if (!artifactsOk) return false;
  const targets = v.artifacts.map((a) => { const t = (a as { target: CatalogTarget }).target; return [t.os, t.cpu, t.libc ?? "", t.runtime ?? ""].join("\0"); });
  if (new Set(targets).size !== targets.length) return false;
  const x = v.execution;
  if (!isRecord(x) || !onlyKeys(x, ["modes", "startupTimeoutMs", "settingsSchemaVersion", "settings"]) || hasForbiddenKey(x) || !Array.isArray(x.modes) || x.modes.length === 0 || !x.modes.every((m) => EXECUTION_MODES.includes(m as string)) || new Set(x.modes).size !== x.modes.length) return false;
  if (typeof x.startupTimeoutMs !== "number" || !Number.isInteger(x.startupTimeoutMs) || x.startupTimeoutMs < 1000 || x.startupTimeoutMs > 600000) return false;
  if (x.settingsSchemaVersion !== 1) return false;
  if (x.settings !== undefined && (!isRecord(x.settings) || hasForbiddenKey(x.settings) || !Object.values(x.settings).every((s) => (typeof s === "string" && !SECRET_VALUE_RE.test(s)) || typeof s === "number" || typeof s === "boolean"))) return false;
  return true;
}

/** Result of checkCatalogResponse. */
export type CatalogResponseCheck =
  | { ok: true; action: "keep" | "apply-delta" | "replace" }
  | {
      ok: false;
      reason:
        | "unregistered-center" // no center is registered
        | "other-peer" // not from the registered center
        | "request-mismatch" // not the answer of the query in flight (out of order / old / unrequested)
        | "unsupported-schema" // a snapshot / delta whose catalog schema version this server does not support (nothing applied)
        | "stale-revision" // older than the applied revision
        | "revision-mismatch" // unchanged that does not match what was applied
        | "needs-snapshot"; // a delta that cannot be applied (nothing applied, another catalogId, a gap): ask again for the whole catalog
    };

/**
 * May this catalog-response be applied? Only the registered center is the master (`from` is the sender's peer id, judged by the transport). The answer must carry the
 * requestId of the query in flight (`pendingRequestId`): an answer out of order, old or not asked for is not applied. Never applies a revision older than the applied one.
 * `unchanged` keeps the applied catalog; `delta` applies only on the exact applied catalogId and fromRevision (else `needs-snapshot`: ask again, the server does not guess);
 * `snapshot` replaces. A malformed answer is judged by isCatalogResponse first.
 */
export function checkCatalogResponse(ctx: CatalogCheckContext, from: string, pendingRequestId: string | undefined, res: CatalogResponse): CatalogResponseCheck {
  if (ctx.registeredCenter === undefined) return { ok: false, reason: "unregistered-center" };
  if (from !== ctx.registeredCenter) return { ok: false, reason: "other-peer" };
  if (pendingRequestId === undefined || res.requestId !== pendingRequestId) return { ok: false, reason: "request-mismatch" };
  // #80 §2: an unsupported schema version is not applied. unchanged carries no body (it keeps what was applied), so it has no version to check.
  if (res.kind !== "unchanged" && res.schemaVersion !== CATALOG_SCHEMA_VERSION) return { ok: false, reason: "unsupported-schema" };
  const a = ctx.applied;
  const sameCatalog = a !== undefined && a.catalogId === res.catalogId;
  if (sameCatalog && res.revision < a.revision) return { ok: false, reason: "stale-revision" };
  if (res.kind === "snapshot") return { ok: true, action: "replace" };
  if (res.kind === "unchanged") return sameCatalog && res.revision === a.revision ? { ok: true, action: "keep" } : { ok: false, reason: "revision-mismatch" };
  return sameCatalog && res.fromRevision === a.revision ? { ok: true, action: "apply-delta" } : { ok: false, reason: "needs-snapshot" };
}

/** Result of checkCatalogSyncNotice: `ask` = send catalog-query; `up-to-date` = already applied (do not fetch the body again). */
export type CatalogNoticeCheck = { ok: true; action: "ask" | "up-to-date" } | { ok: false; reason: "unregistered-center" | "other-peer" };

/** What to do with a catalog-sync notice: only the registered center's is read. The same catalogId with a revision not newer than the applied one is `up-to-date`. A notice is not an applied state. */
export function checkCatalogSyncNotice(ctx: CatalogCheckContext, from: string, notice: CatalogSyncNotice): CatalogNoticeCheck {
  if (ctx.registeredCenter === undefined) return { ok: false, reason: "unregistered-center" };
  if (from !== ctx.registeredCenter) return { ok: false, reason: "other-peer" };
  const a = ctx.applied;
  return { ok: true, action: a !== undefined && a.catalogId === notice.catalogId && notice.revision <= a.revision ? "up-to-date" : "ask" };
}

/**
 * 2.6.1: read a launch refusal from the server's failed report to the cap (`request-id` + `refusal-reason`).
 * Returns it only when status is "failed", `request-id` is a non-empty string and `refusal-reason` is a LaunchRefusalReason.
 * The caller must still match `requestId` with a launch it is waiting on; otherwise it is a plain failed report.
 */
export function readLaunchRefusal(body: unknown): { requestId: string; reason: LaunchRefusalReason } | undefined {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return undefined;
  const o = body as Record<string, unknown>;
  if (o.status !== "failed") return undefined;
  const requestId = o["request-id"];
  const reason = o["refusal-reason"];
  if (typeof requestId !== "string" || requestId.length === 0) return undefined;
  if (!isLaunchRefusalReason(reason)) return undefined;
  return { requestId, reason };
}
