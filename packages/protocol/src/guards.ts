import { PROTOCOL_NAME } from "./envelope.js";
import type {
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
} from "./envelope.js";
import {
  isValidModel,
  isValidModelId,
  isValidPluginId,
} from "./server.js";
import {
  PLUGINS_MAX,
  PLUGIN_MODELS_MAX,
  PLUGIN_MODEL_LABEL_MAX,
  PLUGIN_REASON_CODE_MAX,
  PLUGIN_REASON_MESSAGE_MAX,
} from "./envelope.js";
import type { PluginInfo, PluginModelInfo, PluginSupport, PluginUnavailableReason } from "./envelope.js";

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

/**
 * Why a launch's plugin items (2.5.0) are refused, or undefined when they are fine. Refused (the launch is not a launch):
 * `pluginId` present and not isValidPluginId; `modelId` present and not isValidModelId; `modelId` without `pluginId`;
 * `modelId` together with `model`; `pluginId` other than "claude" together with `model` or `workerArgs` (Claude's arguments).
 * With `pluginId: "claude"`, `model` and `workerArgs` keep their old meaning.
 */
export function launchPluginProblem(v: Record<string, unknown>): string | undefined {
  if (v.pluginId !== undefined && !isValidPluginId(v.pluginId)) return "invalid pluginId";
  if (v.modelId !== undefined && !isValidModelId(v.modelId)) return "invalid modelId";
  if (v.modelId !== undefined && v.pluginId === undefined) return "modelId without pluginId";
  if (v.modelId !== undefined && v.model !== undefined) return "modelId together with model";
  if (v.pluginId !== undefined && v.pluginId !== "claude" && (v.model !== undefined || v.workerArgs !== undefined)) {
    return "model / workerArgs with a plugin other than claude";
  }
  return undefined;
}

/**
 * `center` is not checked here: a launch whose `center` has another shape is still a launch (the receiver checks it with isCenterEndpoint and falls back to `ws`).
 * A launch whose `workerArgs` has another shape is not a launch (like `model` and `schema`: they end up in the worker's arguments).
 */
export function isLaunchMessage(v: unknown): v is LaunchMessage {
  return (
    isRecord(v) &&
    isBase(v, "invoke", "launch") &&
    nonEmpty(v["parent-id"]) &&
    (v.model === undefined || isValidModel(v.model)) &&
    nonEmpty(v.prompt) &&
    nonEmpty(v.ws) &&
    (v.schema === undefined || isSchemaDiscovery(v.schema)) &&
    (v.workerArgs === undefined || isWorkerArgs(v.workerArgs)) &&
    launchPluginProblem(v) === undefined
  );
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
    isMaxParallelMessage(v)
  );
}

/** Any of the 11 messages. */
export function isBantouMessage(v: unknown): v is BantouMessage {
  return isServerMessage(v) || isServerInfoReply(v) || isCenterInfoRequest(v) || isMaxParallelReply(v);
}

/** Parse message text as a server message; `undefined` for non-JSON or anything that is not one of the 8. */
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

const REASON_CODE = /^[a-z][a-z0-9_-]*$/;

function isPluginModelInfo(v: unknown): v is PluginModelInfo {
  return (
    isRecord(v) && isValidModelId(v.id) && typeof v.label === "string" && v.label.length >= 1 && v.label.length <= PLUGIN_MODEL_LABEL_MAX && !v.label.includes("\0")
  );
}

function isPluginReason(v: unknown): v is PluginUnavailableReason {
  return (
    isRecord(v) &&
    typeof v.code === "string" && v.code.length <= PLUGIN_REASON_CODE_MAX && REASON_CODE.test(v.code) &&
    typeof v.message === "string" && v.message.length <= PLUGIN_REASON_MESSAGE_MAX && !v.message.includes("\0")
  );
}

function isPluginInfo(v: unknown): v is PluginInfo {
  return (
    isRecord(v) &&
    isValidPluginId(v.id) &&
    typeof v.available === "boolean" &&
    (v.available ? v.reason === undefined : isPluginReason(v.reason)) &&
    Array.isArray(v.models) &&
    v.models.length <= PLUGIN_MODELS_MAX &&
    v.models.every(isPluginModelInfo) &&
    new Set(v.models.map((m: PluginModelInfo) => m.id)).size === v.models.length
  );
}

/** The `plugins` of server-info's answer (2.5.0): an array of PluginInfo (at most 16, unique ids). Any other shape, or over a limit, is not a list. */
export function isPluginList(v: unknown): v is PluginInfo[] {
  return Array.isArray(v) && v.length <= PLUGINS_MAX && v.every(isPluginInfo) && new Set(v.map((p: PluginInfo) => p.id)).size === v.length;
}

/**
 * Can the server that sent `info` run `pluginId`? Call it before sending a launch with `pluginId`.
 * - A valid list: the entry's `available` decides (`supported` with its models, or `unavailable` with its reason); an id not in the list is `unavailable` (code "not-listed").
 * - No list (an older server, or `info` undefined / without `plugins`) or a malformed list: "claude" is `supported` (send the old form of launch: no new items); any other id is `unknown`.
 * - `pluginId` not isValidPluginId: `unknown`.
 * `unknown` and `unavailable` of a plugin other than claude mean: do not send.
 */
export function pluginSupport(info: { plugins?: unknown } | undefined | null, pluginId: string): PluginSupport {
  if (!isValidPluginId(pluginId)) return { status: "unknown" };
  const list = info && isPluginList(info.plugins) ? info.plugins : undefined;
  if (!list) return pluginId === "claude" ? { status: "supported" } : { status: "unknown" };
  const p = list.find((x) => x.id === pluginId);
  if (!p) return { status: "unavailable", reason: { code: "not-listed", message: "the server does not list this plugin" } };
  return p.available ? { status: "supported", models: p.models } : { status: "unavailable", reason: p.reason as PluginUnavailableReason };
}
