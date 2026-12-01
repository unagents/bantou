import { PROTOCOL_NAME } from "./envelope.js"; // fixture: 2.0.0 (cb09a78) の dist/guards.js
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
/** The `schema` of launch: { type: "http", url, headers: { Authorization } }. Other keys are allowed. */
export function isSchemaDiscovery(v) {
    return (isRecord(v) &&
        v.type === "http" &&
        nonEmpty(v.url) &&
        isRecord(v.headers) &&
        nonEmpty(v.headers.Authorization));
}
export function isLaunchMessage(v) {
    return (isRecord(v) &&
        isBase(v, "invoke", "launch") &&
        nonEmpty(v["parent-id"]) &&
        (v.model === undefined || isValidModel(v.model)) &&
        nonEmpty(v.prompt) &&
        nonEmpty(v.ws) &&
        (v.schema === undefined || isSchemaDiscovery(v.schema)));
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
/** A message a server receives (center -> server). Anything else, including `callType: "exec"`, is not a message: ignore it. */
export function isServerMessage(v) {
    return (isLaunchMessage(v) ||
        isStopMessage(v) ||
        isAnswerMessage(v) ||
        isApproveMessage(v) ||
        isRejectMessage(v) ||
        isServerInfoMessage(v));
}
/** Any of the 7 messages. */
export function isBantouMessage(v) {
    return isServerMessage(v) || isServerInfoReply(v);
}
/** Parse message text as a server message; `undefined` for non-JSON or anything that is not one of the 6. */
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
