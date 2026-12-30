import { isObject } from './result.js';
export const MESSAGE_KINDS = [
    'user_message', 'assistant_block', 'tool_call', 'tool_result', 'task', 'status', 'context', 'result', 'notice',
];
const text = (v) => (typeof v === 'string' ? undefined : 'must be a string');
const id = (v) => (typeof v === 'string' && v.length > 0 ? undefined : 'must be a non-empty string');
const flag = (v) => (typeof v === 'boolean' ? undefined : 'must be a boolean');
const onlyTrue = (v) => (v === true ? undefined : 'must be true when present');
const count = (v) => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? undefined : 'must be a non-negative integer');
const amount = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? undefined : 'must be a non-negative finite number');
const any = () => undefined;
const oneOf = (...values) => (v) => (typeof v === 'string' && values.includes(v) ? undefined : `must be one of ${values.join('|')}`);
const orNull = (c) => (v) => (v === null ? undefined : c(v));
const listOf = (c) => (v) => {
    if (!Array.isArray(v))
        return 'must be an array';
    for (const [i, x] of v.entries()) {
        const e = c(x);
        if (e !== undefined)
            return `[${i}] ${e}`;
    }
    return undefined;
};
const shape = (fields) => (v) => {
    const first = checkFields(v, fields)[0];
    return first === undefined ? undefined : `${first.path} ${first.message}`.trim();
};
const R = (c) => [true, c];
const O = (c) => [false, c];
/** 未知の欄は拒否する。必須の欄が無い・型が違う時も issue にする。値が undefined の欄は無い物として扱う。 */
function checkFields(v, fields) {
    if (!isObject(v))
        return [{ path: '', code: 'type', message: 'must be an object' }];
    const issues = [];
    for (const k of Object.keys(v)) {
        if (!Object.prototype.hasOwnProperty.call(fields, k))
            issues.push({ path: k, code: 'unknown_key', message: `unknown key: ${k}` });
    }
    for (const [k, [required, check]] of Object.entries(fields)) {
        const x = v[k];
        if (x === undefined) {
            if (required)
                issues.push({ path: k, code: 'required', message: `${k} is required` });
            continue;
        }
        const e = check(x);
        if (e !== undefined)
            issues.push({ path: k, code: 'type', message: e });
    }
    return issues;
}
const CLIENT = shape({ kind: R(id), id: O(text), label: O(text) });
const ATTACHMENT = shape({ id: R(id), name: O(text), mimeType: O(text) });
const USAGE = shape({ contextTokens: R(orNull(amount)), contextWindow: R(orNull(amount)) });
const RUN_ERROR = shape({ code: R(id), message: R(text) });
/** kind と sessionId を除いた欄の定義。 */
const BODY = {
    user_message: { text: R(text), attachments: O(listOf(ATTACHMENT)), from: R(CLIENT), queued: R(flag), undelivered: O(flag) },
    assistant_block: { messageId: R(id), index: R(count), block: R(oneOf('text', 'thinking')), text: R(text), thinkingTokens: O(count), parentToolUseId: O(id) },
    tool_call: { toolUseId: R(id), name: R(id), input: R(any), parentToolUseId: O(id), truncated: O(flag), originalBytes: O(count) },
    tool_result: {
        toolUseId: R(id), content: R(any), isError: R(flag), outcome: O(oneOf('denied', 'interrupted')), backgrounded: O(onlyTrue),
        parentToolUseId: O(id), truncated: O(flag), originalBytes: O(count),
    },
    task: {
        taskId: R(id), phase: R(oneOf('started', 'updated', 'notification')), toolUseId: O(id), summary: O(text), taskType: O(text),
        backgrounded: O(flag), taskStatus: O(text), ownedBySubagent: O(onlyTrue),
    },
    status: {
        state: R(oneOf('starting', 'idle', 'running', 'waiting_ask', 'stopped', 'error')), permissionMode: O(text), model: O(text),
        cause: O(oneOf('output')), record: O(onlyTrue), stateOnly: O(onlyTrue),
    },
    context: { totalTokens: R(amount), percentage: R(amount), windowTokens: O(amount), model: O(text) },
    result: {
        type: R(oneOf('success', 'error', 'aborted')), finalText: O(text), structuredOutput: O(any), usage: O(USAGE), durationMs: O(amount),
        signal: O(orNull(text)), timedOut: O(flag), error: O(RUN_ERROR), reason: O(text),
    },
    notice: { level: R(oneOf('info', 'warn', 'error')), code: R(id), text: R(text), toolUseId: O(id), agentId: O(id) },
};
export function isMessageKind(v) {
    return typeof v === 'string' && MESSAGE_KINDS.includes(v);
}
/** MessageWriter へ渡された欄（kind・sessionId を含まない）を検査する。問題が無ければ空の配列。 */
export function validateMessagePayload(kind, body) {
    if (!isMessageKind(kind))
        return [{ path: 'kind', code: 'enum', message: `kind must be one of ${MESSAGE_KINDS.join('|')}` }];
    return checkFields(body, BODY[kind]);
}
/** stream に流れた message（kind・sessionId を含む）を検査する。利用側・試験で使う。 */
export function validateMessage(v) {
    if (!isObject(v))
        return { ok: false, issues: [{ path: '', code: 'type', message: 'message must be an object' }] };
    const { kind, sessionId, ...body } = v;
    const issues = validateMessagePayload(kind, body);
    if (typeof sessionId !== 'string' || sessionId.length === 0)
        issues.push({ path: 'sessionId', code: 'type', message: 'sessionId must be a non-empty string' });
    return issues.length === 0 ? { ok: true, value: v } : { ok: false, issues };
}
