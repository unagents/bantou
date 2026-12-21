/**
 * bantou protocol v2 messages. Spec of record: messenger/PROTOCOL.md (schemas: messenger/protocol.json).
 * One JSON object goes in the messenger message text. The sender attaches `meta = MESSENGER_PROTOCOL`
 * ({ protocol: "bantou", version }). The destination is a center or a server only; the body never names a server or a worker.
 */
/** Body field `protocol`, always "bantou". */
export const PROTOCOL_NAME = "bantou";
/** Path of the center's worker ws. Fixed by the protocol (not a field). */
export const WORKER_WS_PATH = "/ws/worker";
/** The ws URL of one candidate host of `center`. An IPv6 address gets brackets. */
export function centerWsUrl(center, host) {
    const h = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
    return `ws://${h}:${center.port}${WORKER_WS_PATH}?token=${encodeURIComponent(center.token)}`;
}
/** The ws URLs of all candidate hosts of `center`, in order, without duplicates. */
export function centerWsUrls(center) {
    return [...new Set(center.hosts.map((h) => centerWsUrl(center, h)))];
}
// -- reply text ---------------------------------------------------------------
/** Heading of the user's answer in the reply text. */
export const REPLY_ANSWER_HEADING = "【ユーザー回答（原文）】";
/** Heading of the bantou responder's instruction in the reply text. */
export const REPLY_INSTRUCTION_HEADING = "【bantou 指示】";
/**
 * Reply text sent to the asking peer:
 *
 *     【ユーザー回答（原文）】
 *     <answer>
 *
 *     【bantou 指示】
 *     <instruction>
 */
export function formatReply(answer, instruction) {
    return `${REPLY_ANSWER_HEADING}\n${answer}\n\n${REPLY_INSTRUCTION_HEADING}\n${instruction}`;
}
