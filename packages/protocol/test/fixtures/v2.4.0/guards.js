import { PROTOCOL_NAME } from "./envelope.js";
import { isValidModel } from "./server.js";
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
/**
 * `center` is not checked here: a launch whose `center` has another shape is still a launch (the receiver checks it with isCenterEndpoint and falls back to `ws`).
 * A launch whose `workerArgs` has another shape is not a launch (like `model` and `schema`: they end up in the worker's arguments).
 */
export function isLaunchMessage(v) {
    return (isRecord(v) &&
        isBase(v, "invoke", "launch") &&
        nonEmpty(v["parent-id"]) &&
        (v.model === undefined || isValidModel(v.model)) &&
        nonEmpty(v.prompt) &&
        nonEmpty(v.ws) &&
        (v.schema === undefined || isSchemaDiscovery(v.schema)) &&
        (v.workerArgs === undefined || isWorkerArgs(v.workerArgs)));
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
