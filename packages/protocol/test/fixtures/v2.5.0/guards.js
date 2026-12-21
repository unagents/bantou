import { PROTOCOL_NAME } from "./envelope.js";
import { CAPABILITY_LABEL_MAX_LENGTH, CAPABILITY_MAX_AGENTS, CAPABILITY_MAX_MODELS, isValidModel, isValidModelId, isValidPluginId, } from "./server.js";
/** Version string of server-info's answer: x.y.z. */
export const SERVER_VERSION_PATTERN = /^\d+\.\d+\.\d+$/;
function isRecord(v) {
    return typeof v === "object" && v !== null && !Array.isArray(v);
}
/** A non-empty string without NUL. */
function nonEmpty(v) {
    return typeof v === "string" && v.length > 0 && !v.includes("\0");
}
function isBase(v, callType, order) {
    return v.protocol === PROTOCOL_NAME && v.callType === callType && v.order === order;
}
/** The `schema` of launch: { type: "http", url, headers? }. `headers` is optional (2.2.0); when present it is an object. Other keys are allowed. */
export function isSchemaDiscovery(v) {
    return (isRecord(v) &&
        v.type === "http" &&
        nonEmpty(v.url) &&
        (v.headers === undefined || isRecord(v.headers)));
}
/** `center`: { hosts: [non-empty string, ...] (at least one), port: 1-65535, token: non-empty string }. Other keys are allowed. */
export function isCenterEndpoint(v) {
    return (isRecord(v) &&
        Array.isArray(v.hosts) &&
        v.hosts.length > 0 &&
        v.hosts.every((h) => nonEmpty(h)) &&
        typeof v.port === "number" &&
        Number.isInteger(v.port) &&
        v.port >= 1 &&
        v.port <= 65535 &&
        nonEmpty(v.token));
}
/** `workerArgs` of launch (2.3.0): an array of strings (each may be empty, none contains NUL). An empty array is allowed. */
export function isWorkerArgs(v) {
    return Array.isArray(v) && v.every((a) => typeof a === "string" && !a.includes("\0"));
}
const SELECTION_KEYS = new Set(["version", "pluginId", "modelId", "agentOptions"]);
/** The fields of a launch other than `agentSelection` (the shape of 2.4.0). */
function hasLaunchBase(v) {
    return (isRecord(v) &&
        isBase(v, "invoke", "launch") &&
        nonEmpty(v["parent-id"]) &&
        (v.model === undefined || isValidModel(v.model)) &&
        nonEmpty(v.prompt) &&
        nonEmpty(v.ws) &&
        (v.schema === undefined || isSchemaDiscovery(v.schema)) &&
        (v.workerArgs === undefined || isWorkerArgs(v.workerArgs)));
}
/**
 * `agentSelection` of launch (2.5.0): `{ version: 1, pluginId, modelId, agentOptions?: {} }`. Returns the selection, or why it is refused.
 * Order: not an object -> malformed; `version` is not 1 -> unsupported-version (a later version may have other keys);
 * an unknown key (including `__proto__`), a bad id or a non-empty / non-object `agentOptions` -> malformed.
 * The conflict with `model` / `workerArgs` is judged by classifyLaunch.
 */
export function parseAgentSelection(v) {
    if (!isRecord(v))
        return { ok: false, reason: "malformed" };
    if (v.version !== 1)
        return { ok: false, reason: Object.hasOwn(v, "version") && typeof v.version === "number" ? "unsupported-version" : "malformed" };
    if (!Object.keys(v).every((k) => SELECTION_KEYS.has(k)))
        return { ok: false, reason: "malformed" };
    if (!isValidPluginId(v.pluginId) || !isValidModelId(v.modelId))
        return { ok: false, reason: "malformed" };
    if (Object.hasOwn(v, "agentOptions") && !(isRecord(v.agentOptions) && Object.keys(v.agentOptions).length === 0)) {
        return { ok: false, reason: "malformed" };
    }
    return { ok: true, selection: v };
}
/**
 * Read a message as a launch. A launch whose other fields are fine and that has `agentSelection` in an invalid shape / version / with `model` or `workerArgs`
 * is `invalid-selection` (the server answers the parent `parentId` with a failure and `reason`; it never runs it as an old launch).
 * With `agentSelection`, only the presence of `model` / `workerArgs` counts: a value in a bad shape is `invalid-selection` too, so the parent gets the answer.
 * Anything else that is not a launch by the 2.4.0 rules is `not-launch`, as before.
 */
export function classifyLaunch(v) {
    if (!isRecord(v) || !isBase(v, "invoke", "launch") || !nonEmpty(v["parent-id"]))
        return { kind: "not-launch" };
    const parentId = v["parent-id"];
    const selected = Object.hasOwn(v, "agentSelection");
    const legacy = v.model !== undefined || v.workerArgs !== undefined;
    // before hasLaunchBase: it drops a launch whose model / workerArgs has a bad shape
    if (!(selected && legacy) && !hasLaunchBase(v))
        return { kind: "not-launch" };
    if (selected) {
        const sel = parseAgentSelection(v.agentSelection);
        if (!sel.ok)
            return { kind: "invalid-selection", parentId, reason: sel.reason };
        if (legacy)
            return { kind: "invalid-selection", parentId, reason: "legacy-conflict" };
    }
    return { kind: "launch", message: v };
}
/**
 * `center` is not checked here: a launch whose `center` has another shape is still a launch (the receiver checks it with isCenterEndpoint and falls back to `ws`).
 * A launch whose `workerArgs` has another shape is not a launch (like `model` and `schema`: they end up in the worker's arguments).
 * A launch with an invalid `agentSelection` is not a launch here either; use classifyLaunch / parseLaunch to tell it from a non-launch.
 */
export function isLaunchMessage(v) {
    return classifyLaunch(v).kind === "launch";
}
/** Parse message text as a launch (classifyLaunch); non-JSON is `not-launch`. */
export function parseLaunch(text) {
    try {
        return classifyLaunch(JSON.parse(text.trim()));
    }
    catch {
        return { kind: "not-launch" };
    }
}
export function isStopMessage(v) {
    return isRecord(v) && isBase(v, "invoke", "stop") && nonEmpty(v["parent-id"]);
}
export function isAnswerMessage(v) {
    return (isRecord(v) &&
        isBase(v, "reply", "answer") &&
        nonEmpty(v["session-id"]) &&
        typeof v.content === "string" &&
        !v.content.includes("\0"));
}
export function isApproveMessage(v) {
    return isRecord(v) && isBase(v, "reply", "approve") && nonEmpty(v["session-id"]);
}
export function isRejectMessage(v) {
    return isRecord(v) && isBase(v, "reply", "reject") && nonEmpty(v["session-id"]);
}
export function isServerInfoMessage(v) {
    return isRecord(v) && isBase(v, "status", "server-info") && v.version === undefined;
}
export function isServerInfoReply(v) {
    return (isRecord(v) &&
        isBase(v, "status", "server-info") &&
        typeof v.version === "string" &&
        SERVER_VERSION_PATTERN.test(v.version));
}
/** The worker parallelism of a server (2.4.0): { setting: integer | null, default: integer, effective: integer }. */
export function isMaxParallelState(v) {
    const int = (x) => typeof x === "number" && Number.isInteger(x);
    return isRecord(v) && (v.setting === null || int(v.setting)) && int(v.default) && int(v.effective);
}
/** requestId of max-parallel (2.4.0): a non-empty string. */
function isRequestId(v) {
    return typeof v === "string" && v.length > 0;
}
/** center -> server (2.4.0): max-parallel with `requestId`, `maxParallel` present and no `ok`. The value is checked by the server (outside 1-32 / null is answered with `ok: false`). */
export function isMaxParallelMessage(v) {
    return isRecord(v) && isBase(v, "invoke", "max-parallel") && isRequestId(v.requestId) && Object.hasOwn(v, "maxParallel") && v.ok === undefined;
}
/** server -> center (2.4.0): the answer to max-parallel. */
export function isMaxParallelReply(v) {
    return (isRecord(v) &&
        isBase(v, "invoke", "max-parallel") &&
        isRequestId(v.requestId) &&
        isMaxParallelState(v.maxParallel) &&
        (v.ok === true || (v.ok === false && typeof v.error === "string")));
}
/** Parse message text as the answer to max-parallel; `undefined` for non-JSON or anything else. */
export function parseMaxParallelReply(text) {
    try {
        const v = JSON.parse(text.trim());
        return isMaxParallelReply(v) ? v : undefined;
    }
    catch {
        return undefined;
    }
}
/** center -> server: center-info with `center`. */
export function isCenterInfoMessage(v) {
    return isRecord(v) && isBase(v, "status", "center-info") && isCenterEndpoint(v.center);
}
/** server -> center: center-info without `center` (the question). */
export function isCenterInfoRequest(v) {
    return isRecord(v) && isBase(v, "status", "center-info") && v.center === undefined;
}
/** A message a server receives (center -> server). Anything else, including `callType: "exec"`, is not a message: ignore it. */
export function isServerMessage(v) {
    return (isLaunchMessage(v) ||
        isStopMessage(v) ||
        isAnswerMessage(v) ||
        isApproveMessage(v) ||
        isRejectMessage(v) ||
        isServerInfoMessage(v) ||
        isCenterInfoMessage(v) ||
        isMaxParallelMessage(v));
}
/** Any of the 11 messages. */
export function isBantouMessage(v) {
    return isServerMessage(v) || isServerInfoReply(v) || isCenterInfoRequest(v) || isMaxParallelReply(v);
}
/** Parse message text as a server message; `undefined` for non-JSON or anything that is not one of the 8. */
export function parseServerMessage(text) {
    try {
        const v = JSON.parse(text.trim());
        return isServerMessage(v) ? v : undefined;
    }
    catch {
        return undefined;
    }
}
/** Parse message text as server-info's answer; `undefined` for non-JSON or anything else. */
export function parseServerInfoReply(text) {
    try {
        const v = JSON.parse(text.trim());
        return isServerInfoReply(v) ? v : undefined;
    }
    catch {
        return undefined;
    }
}
/** Parse message text as the server's center-info question; `undefined` for non-JSON or anything else. */
export function parseCenterInfoRequest(text) {
    try {
        const v = JSON.parse(text.trim());
        return isCenterInfoRequest(v) ? v : undefined;
    }
    catch {
        return undefined;
    }
}
/**
 * `workerCapabilities` of server-info (2.5.0). Each id is valid and unique; `defaultModelId` is in `models`; label is 1-200 characters; at most 16 agents and 200 models each.
 * A known key in another shape makes the whole value invalid. Other keys are allowed and ignored (a later version may add some):
 * take the value with readWorkerCapabilities, which leaves them out, before showing or storing it.
 */
export function isWorkerCapabilities(v) {
    if (!isRecord(v) || v.launchSchemaVersion !== 1 || !Array.isArray(v.agents) || v.agents.length > CAPABILITY_MAX_AGENTS)
        return false;
    const seen = new Set();
    for (const a of v.agents) {
        if (!isRecord(a) || !isValidPluginId(a.pluginId) || seen.has(a.pluginId))
            return false;
        seen.add(a.pluginId);
        if (!Array.isArray(a.models) || a.models.length > CAPABILITY_MAX_MODELS)
            return false;
        const ids = new Set();
        for (const m of a.models) {
            if (!isRecord(m) || !isValidModelId(m.modelId) || ids.has(m.modelId))
                return false;
            ids.add(m.modelId);
            if (!nonEmpty(m.label) || m.label.length > CAPABILITY_LABEL_MAX_LENGTH)
                return false;
        }
        if (a.defaultModelId !== undefined && !(typeof a.defaultModelId === "string" && ids.has(a.defaultModelId)))
            return false;
    }
    return true;
}
/** Copy of the known keys of `workerCapabilities` (2.5.0); `undefined` when isWorkerCapabilities is false. Keys this version does not know are left out at every level. */
export function readWorkerCapabilities(v) {
    if (!isWorkerCapabilities(v))
        return undefined;
    return {
        launchSchemaVersion: 1,
        agents: v.agents.map((a) => ({
            pluginId: a.pluginId,
            models: a.models.map((m) => ({ modelId: m.modelId, label: m.label })),
            ...(a.defaultModelId !== undefined ? { defaultModelId: a.defaultModelId } : {}),
        })),
    };
}
/**
 * Can this selection be sent to / run by the server with these capabilities? The Center calls it before sending (with the server-info's
 * `workerCapabilities`), the Server calls it on receipt (with its own). `capabilities` absent or malformed
 * = `unsupported-server`: do not send (judge by this, not by the server's version). Never rewrite an explicit selection into an old launch (`model`); only a launch without selection is sent as before.
 * `unknown-plugin`: pluginId is not in `agents` (the list has only usable agents). `unknown-model`: modelId is not in that agent's `models`.
 */
export function checkAgentSelection(capabilities, selection) {
    if (!isWorkerCapabilities(capabilities))
        return { ok: false, reason: "unsupported-server" };
    const agent = capabilities.agents.find((a) => a.pluginId === selection.pluginId);
    if (!agent)
        return { ok: false, reason: "unknown-plugin" };
    if (!agent.models.some((m) => m.modelId === selection.modelId))
        return { ok: false, reason: "unknown-model" };
    return { ok: true };
}
