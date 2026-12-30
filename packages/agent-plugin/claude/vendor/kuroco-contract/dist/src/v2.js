import { isFailureCategory } from './errors.js';
import { TERMINAL_STATUSES } from './events.js';
import { IssueCollector, isObject, join, rejectUnknownKeys, reqString } from './result.js';
export const BLOCK_KINDS = ['text', 'reasoning_summary'];
export const TOOL_OUTCOMES = ['succeeded', 'failed', 'denied', 'interrupted'];
export const AGENT_STATES = ['starting', 'idle', 'running', 'waiting_input'];
export const TURN_RESULTS = ['completed', 'failed', 'cancelled'];
export const TASK_PHASES = ['started', 'updated', 'ended'];
export const NOTICE_LEVELS = ['info', 'warn', 'error'];
export const APPROVAL_KINDS = ['operation', 'plan'];
export const APPROVAL_RESOLUTIONS = ['approved', 'denied', 'withdrawn', 'expired'];
export const QUESTION_RESOLUTIONS = ['answered', 'cancelled', 'withdrawn', 'expired'];
export const EVENT_TYPES_V2 = [
    'message.delta', 'message.block', 'tool.called', 'tool.finished', 'state', 'turn.ended', 'task', 'notice', 'context.usage',
    'approval.requested', 'approval.resolved', 'question.requested', 'question.resolved', 'terminal',
];
export const QUESTION_REJECT_CODES = [
    'question_unsupported', 'question_unknown', 'question_already_resolved', 'question_expired', 'question_invalid_answer', 'question_delivery_failed',
];
/** v2 で足す契約違反の code。どれも失敗の分類は `contract`（仕様 §6.6）。 */
export const CONTRACT_VIOLATION_CODES_V2 = [
    'plugin_event_forbidden', 'request_id_reused', 'question_request_invalid', 'capability_violation', 'interaction_violation', 'event_correlation_invalid',
];
/** 起動前の照合の不一致の code。どれも失敗の分類は `unsupported`（仕様 §6.7）。 */
export const START_MISMATCH_CODES_V2 = [
    'host_contract_unsupported', 'interaction_unavailable', 'interaction_mismatch', 'output_capability_missing',
];
export const NOTICE_APPROVAL_UNAVAILABLE = 'approval_unavailable';
export const NOTICE_QUESTION_UNAVAILABLE = 'question_unavailable';
export const CONTEXT_USAGE_CAPABILITIES = ['none', 'used', 'used_and_limit'];
export const INTERACTION_LEVELS = ['none', 'optional', 'required'];
// ---------------------------------------------------------------- スキーマ
const BOOL_OUTPUT_KEYS = ['messageDelta', 'reasoningSummary', 'toolInput', 'toolOutput', 'task'];
function has(values, v) {
    return typeof v === 'string' && values.includes(v);
}
function oneOf(c, path, o, key, values) {
    if (!has(values, o[key]))
        c.add(join(path, key), 'enum', `${key} must be one of ${values.join('|')}`);
}
function anyString(c, path, o, key) {
    if (typeof o[key] !== 'string')
        c.add(join(path, key), 'type', `${key} must be a string`);
}
function optId(c, path, o, key) {
    const v = o[key];
    if (v !== undefined && (typeof v !== 'string' || v.length === 0))
        c.add(join(path, key), 'type', `${key} must be a non-empty string when present`);
}
function isCount(v) {
    return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
}
export function isJsonValue(v, depth = 0) {
    if (v === null || typeof v === 'boolean' || typeof v === 'string')
        return true;
    if (typeof v === 'number')
        return Number.isFinite(v);
    if (depth >= 64)
        return false;
    if (Array.isArray(v))
        return v.every((x) => isJsonValue(x, depth + 1));
    if (isObject(v))
        return Object.values(v).every((x) => isJsonValue(x, depth + 1));
    return false;
}
function known(c, path, o, key, check, what) {
    const p = join(path, key);
    const k = o[key];
    if (!isObject(k)) {
        c.add(p, 'type', `${key} must be { known: true, value } or { known: false }`);
        return;
    }
    if (k['known'] === true) {
        rejectUnknownKeys(c, p, k, ['known', 'value']);
        if (!('value' in k) || k['value'] === undefined || !check(k['value']))
            c.add(join(p, 'value'), 'type', `value must be ${what}`);
    }
    else if (k['known'] === false) {
        rejectUnknownKeys(c, p, k, ['known']);
    }
    else {
        c.add(join(p, 'known'), 'type', 'known must be a boolean');
    }
}
function checkFailure(c, o, required, what) {
    const f = o['failure'];
    if (required) {
        if (!isObject(f)) {
            c.add('failure', 'required', `failed ${what} requires failure`);
            return;
        }
        rejectUnknownKeys(c, 'failure', f, ['category', 'code', 'message']);
        if (!isFailureCategory(f['category']))
            c.add('failure.category', 'enum', 'unknown failure category');
        reqString(c, 'failure', f, 'code');
        if (typeof f['message'] !== 'string')
            c.add('failure.message', 'type', 'message must be a string');
    }
    else if (f !== undefined) {
        c.add('failure', 'unexpected', `failure is only allowed on failed ${what}`);
    }
}
function checkQuestionShape(c, p, q) {
    if (!isObject(q)) {
        c.add(p, 'type', 'question must be an object');
        return;
    }
    const answer = q['answer'];
    reqString(c, p, q, 'id');
    anyString(c, p, q, 'text');
    if (typeof q['required'] !== 'boolean')
        c.add(join(p, 'required'), 'type', 'required must be a boolean');
    if (answer === 'single' || answer === 'multiple') {
        rejectUnknownKeys(c, p, q, ['id', 'text', 'answer', 'required', 'options']);
        const opts = q['options'];
        if (!Array.isArray(opts)) {
            c.add(join(p, 'options'), 'type', 'options must be an array');
            return;
        }
        opts.forEach((opt, i) => {
            const op = join(join(p, 'options'), i);
            if (!isObject(opt)) {
                c.add(op, 'type', 'option must be an object');
                return;
            }
            rejectUnknownKeys(c, op, opt, ['id', 'label', 'description']);
            reqString(c, op, opt, 'id');
            anyString(c, op, opt, 'label');
            if (opt['description'] !== undefined && typeof opt['description'] !== 'string')
                c.add(join(op, 'description'), 'type', 'description must be a string when present');
        });
    }
    else if (answer === 'text') {
        rejectUnknownKeys(c, p, q, ['id', 'text', 'answer', 'required']);
    }
    else {
        c.add(join(p, 'answer'), 'enum', 'answer must be one of single|multiple|text');
    }
}
const BASE = ['type', 'requestId', 'seq'];
/** v2 のイベントのスキーマ検証。未知の type・未知の項目を拒否する。相関・能力・状態は見ない。 */
export function validateEventV2(input) {
    const c = new IssueCollector();
    if (!isObject(input)) {
        c.add('', 'type', 'event must be an object');
        return c.done(() => undefined);
    }
    const type = input['type'];
    reqString(c, '', input, 'requestId');
    if (!isCount(input['seq']))
        c.add('seq', 'type', 'seq must be a non-negative integer');
    const keys = (...extra) => rejectUnknownKeys(c, '', input, [...BASE, ...extra]);
    switch (type) {
        case 'message.delta':
        case 'message.block': {
            const body = type === 'message.delta' ? 'textDelta' : 'text';
            keys('messageId', 'blockIndex', 'block', body, 'parentCallId');
            reqString(c, '', input, 'messageId');
            if (!isCount(input['blockIndex']))
                c.add('blockIndex', 'type', 'blockIndex must be a non-negative integer');
            oneOf(c, '', input, 'block', BLOCK_KINDS);
            anyString(c, '', input, body);
            optId(c, '', input, 'parentCallId');
            break;
        }
        case 'tool.called':
            keys('callId', 'name', 'input', 'parentCallId');
            reqString(c, '', input, 'callId');
            reqString(c, '', input, 'name');
            known(c, '', input, 'input', (v) => isJsonValue(v), 'a JSON value');
            optId(c, '', input, 'parentCallId');
            break;
        case 'tool.finished':
            keys('callId', 'outcome', 'output', 'parentCallId');
            reqString(c, '', input, 'callId');
            oneOf(c, '', input, 'outcome', TOOL_OUTCOMES);
            known(c, '', input, 'output', (v) => typeof v === 'string', 'a string');
            optId(c, '', input, 'parentCallId');
            break;
        case 'state':
            keys('state');
            oneOf(c, '', input, 'state', AGENT_STATES);
            break;
        case 'turn.ended':
            keys('result', 'failure');
            oneOf(c, '', input, 'result', TURN_RESULTS);
            checkFailure(c, input, input['result'] === 'failed', 'turn');
            break;
        case 'task':
            keys('taskId', 'phase', 'parentCallId', 'summary', 'result');
            reqString(c, '', input, 'taskId');
            oneOf(c, '', input, 'phase', TASK_PHASES);
            optId(c, '', input, 'parentCallId');
            if (input['summary'] !== undefined && typeof input['summary'] !== 'string')
                c.add('summary', 'type', 'summary must be a string when present');
            if (input['phase'] === 'ended')
                known(c, '', input, 'result', (v) => has(TURN_RESULTS, v), `one of ${TURN_RESULTS.join('|')}`);
            else if (input['result'] !== undefined)
                c.add('result', 'unexpected', 'result is only allowed on ended task');
            break;
        case 'notice':
            keys('level', 'code', 'text');
            oneOf(c, '', input, 'level', NOTICE_LEVELS);
            reqString(c, '', input, 'code');
            anyString(c, '', input, 'text');
            break;
        case 'context.usage': {
            keys('scope', 'usedTokens', 'limitTokens');
            if (input['scope'] !== 'current_context')
                c.add('scope', 'enum', 'scope must be current_context');
            known(c, '', input, 'usedTokens', isCount, 'a non-negative integer');
            known(c, '', input, 'limitTokens', isCount, 'a non-negative integer');
            const u = input['usedTokens'];
            const l = input['limitTokens'];
            if (isObject(u) && isObject(l) && u['known'] === false && l['known'] === false)
                c.add('', 'empty', 'context.usage with both values unknown must not be emitted');
            break;
        }
        case 'approval.requested': {
            keys('approvalId', 'kind', 'summary', 'operation');
            reqString(c, '', input, 'approvalId');
            oneOf(c, '', input, 'kind', APPROVAL_KINDS);
            anyString(c, '', input, 'summary');
            checkApprovalOperation(c, 'operation', input['operation']);
            break;
        }
        case 'approval.resolved':
            keys('approvalId', 'resolution');
            reqString(c, '', input, 'approvalId');
            oneOf(c, '', input, 'resolution', APPROVAL_RESOLUTIONS);
            break;
        case 'question.requested': {
            keys('questionRequestId', 'questions');
            reqString(c, '', input, 'questionRequestId');
            const qs = input['questions'];
            if (!Array.isArray(qs))
                c.add('questions', 'type', 'questions must be an array');
            else
                qs.forEach((q, i) => checkQuestionShape(c, join('questions', i), q));
            break;
        }
        case 'question.resolved':
            keys('questionRequestId', 'resolution');
            reqString(c, '', input, 'questionRequestId');
            oneOf(c, '', input, 'resolution', QUESTION_RESOLUTIONS);
            break;
        case 'terminal':
            keys('status', 'failure');
            oneOf(c, '', input, 'status', TERMINAL_STATUSES);
            checkFailure(c, input, input['status'] === 'failed', 'terminal');
            break;
        default:
            c.add('type', 'enum', `type must be one of ${EVENT_TYPES_V2.join('|')}`);
    }
    return c.done(() => input);
}
function checkApprovalOperation(c, p, op) {
    if (!isObject(op)) {
        c.add(p, 'type', 'operation must be an object');
        return;
    }
    rejectUnknownKeys(c, p, op, ['name', 'target', 'input']);
    reqString(c, p, op, 'name');
    if (op['target'] !== undefined && typeof op['target'] !== 'string')
        c.add(join(p, 'target'), 'type', 'target must be a string when present');
    known(c, p, op, 'input', (v) => isJsonValue(v), 'a JSON value');
}
/** v2 の承認窓口の依頼（プラグイン → runtime）のスキーマ検証。 */
export function validateApprovalRequestV2(input) {
    const c = new IssueCollector();
    if (!isObject(input)) {
        c.add('', 'type', 'approval request must be an object');
        return c.done(() => undefined);
    }
    rejectUnknownKeys(c, '', input, ['requestId', 'approvalId', 'kind', 'summary', 'operation']);
    reqString(c, '', input, 'requestId');
    reqString(c, '', input, 'approvalId');
    oneOf(c, '', input, 'kind', APPROVAL_KINDS);
    anyString(c, '', input, 'summary');
    checkApprovalOperation(c, 'operation', input['operation']);
    return c.done(() => input);
}
/**
 * `question.requested` の中身の検査（スキーマを通った後）。違反は契約違反 `question_request_invalid`。
 * 違反の文面を返す。問題が無ければ undefined。
 */
export function checkQuestionRequest(questions) {
    if (questions.length === 0)
        return 'question.requested must have at least one question';
    const ids = new Set();
    for (const q of questions) {
        if (ids.has(q.id))
            return `duplicate question id: ${q.id}`;
        ids.add(q.id);
        if (q.answer === 'text')
            continue;
        if (q.options.length === 0)
            return `question ${q.id} has no options`;
        const optIds = new Set();
        for (const o of q.options) {
            if (optIds.has(o.id))
                return `duplicate option id in question ${q.id}: ${o.id}`;
            optIds.add(o.id);
        }
    }
    return undefined;
}
/** 回答から `questionRequestId` だけを読む。読めなければ undefined。 */
export function readQuestionRequestId(reply) {
    if (!isObject(reply))
        return undefined;
    const id = reply['questionRequestId'];
    return typeof id === 'string' && id.length > 0 ? id : undefined;
}
function onlyKeys(o, known) {
    return Object.keys(o).find((k) => !known.includes(k));
}
/**
 * 回答の検査（仕様 §6.4）。通った時は、プラグインへ渡す形（必須でない質問の空の回答を省いた物）を返す。
 * 違反は `question_invalid_answer` で拒否する。runtime は空白を削らない。
 */
export function resolveQuestionReply(questions, input) {
    const bad = (message) => ({ ok: false, message });
    if (!isObject(input))
        return bad('reply must be an object');
    const questionRequestId = readQuestionRequestId(input);
    if (questionRequestId === undefined)
        return bad('questionRequestId must be a non-empty string');
    const outcome = input['outcome'];
    if (outcome === 'cancelled') {
        const extra = onlyKeys(input, ['questionRequestId', 'outcome']);
        if (extra !== undefined)
            return bad(`unknown key: ${extra}`);
        return { ok: true, reply: { questionRequestId, outcome: 'cancelled' } };
    }
    if (outcome !== 'answered')
        return bad('outcome must be answered or cancelled');
    const extra = onlyKeys(input, ['questionRequestId', 'outcome', 'answers']);
    if (extra !== undefined)
        return bad(`unknown key: ${extra}`);
    const answers = input['answers'];
    if (!Array.isArray(answers))
        return bad('answers must be an array');
    const byId = new Map(questions.map((q) => [q.id, q]));
    const seen = new Set();
    const answered = new Set();
    const out = [];
    for (const a of answers) {
        if (!isObject(a))
            return bad('answer must be an object');
        const questionId = a['questionId'];
        if (typeof questionId !== 'string')
            return bad('questionId must be a string');
        const q = byId.get(questionId);
        if (!q)
            return bad(`unknown question id: ${questionId}`);
        if (seen.has(questionId))
            return bad(`duplicate question id: ${questionId}`);
        seen.add(questionId);
        if (q.answer === 'text') {
            const k = onlyKeys(a, ['questionId', 'text']);
            if (k !== undefined)
                return bad(`question ${questionId} takes text, got ${k}`);
            const text = a['text'];
            if (typeof text !== 'string')
                return bad(`question ${questionId} requires text`);
            if (text.length === 0)
                continue;
            out.push({ questionId, text });
        }
        else {
            const k = onlyKeys(a, ['questionId', 'optionIds']);
            if (k !== undefined)
                return bad(`question ${questionId} takes optionIds, got ${k}`);
            const optionIds = a['optionIds'];
            if (!Array.isArray(optionIds))
                return bad(`question ${questionId} requires optionIds`);
            const picked = new Set();
            for (const id of optionIds) {
                if (typeof id !== 'string')
                    return bad(`option id of question ${questionId} must be a string`);
                if (!q.options.some((o) => o.id === id))
                    return bad(`unknown option id in question ${questionId}: ${id}`);
                if (picked.has(id))
                    return bad(`duplicate option id in question ${questionId}: ${id}`);
                picked.add(id);
            }
            if (q.answer === 'single' && picked.size > 1)
                return bad(`question ${questionId} takes a single option`);
            if (picked.size === 0)
                continue;
            out.push({ questionId, optionIds: [...picked] });
        }
        answered.add(questionId);
    }
    for (const q of questions) {
        if (q.required && !answered.has(q.id))
            return bad(`required question is not answered: ${q.id}`);
    }
    return { ok: true, reply: { questionRequestId, outcome: 'answered', answers: out } };
}
/** 宣言した能力と食い違うイベントか（仕様 §6.2 の表）。食い違えば文面を返す。違反は `capability_violation`。 */
export function checkCapability(e, output) {
    switch (e.type) {
        case 'message.delta':
            if (!output.messageDelta)
                return 'message.delta while messageDelta is false';
            if (e.block === 'reasoning_summary' && !output.reasoningSummary)
                return 'reasoning_summary while reasoningSummary is false';
            return undefined;
        case 'message.block':
            if (e.block === 'reasoning_summary' && !output.reasoningSummary)
                return 'reasoning_summary while reasoningSummary is false';
            return undefined;
        case 'tool.called':
            return !output.toolInput && e.input.known ? 'tool input is known while toolInput is false' : undefined;
        case 'tool.finished':
            return !output.toolOutput && e.output.known ? 'tool output is known while toolOutput is false' : undefined;
        case 'task':
            return output.task ? undefined : 'task while task is false';
        case 'context.usage':
            if (output.contextUsage === 'none')
                return 'context.usage while contextUsage is none';
            if (output.contextUsage === 'used' && e.limitTokens.known)
                return 'limitTokens is known while contextUsage is used';
            return undefined;
        default:
            return undefined;
    }
}
/** manifest v2 のモードの追加項目（approval・question・output）を検査して読む。 */
export function checkModeV2Fields(c, p, m) {
    const before = c.issues.length;
    for (const key of ['approval', 'question']) {
        if (m[key] === undefined)
            c.add(join(p, key), 'required', `${key} is required`);
        else
            oneOf(c, p, m, key, INTERACTION_LEVELS);
    }
    const o = m['output'];
    const op = join(p, 'output');
    if (o === undefined)
        c.add(op, 'required', 'output is required');
    else if (!isObject(o))
        c.add(op, 'type', 'output must be an object');
    else {
        rejectUnknownKeys(c, op, o, [...BOOL_OUTPUT_KEYS, 'contextUsage']);
        for (const key of BOOL_OUTPUT_KEYS) {
            if (typeof o[key] !== 'boolean')
                c.add(join(op, key), 'type', `${key} must be a boolean`);
        }
        oneOf(c, op, o, 'contextUsage', CONTEXT_USAGE_CAPABILITIES);
    }
    if (c.issues.length !== before)
        return undefined;
    const out = o;
    return {
        approval: m['approval'],
        question: m['question'],
        output: {
            messageDelta: out['messageDelta'],
            reasoningSummary: out['reasoningSummary'],
            toolInput: out['toolInput'],
            toolOutput: out['toolOutput'],
            task: out['task'],
            contextUsage: out['contextUsage'],
        },
    };
}
export function isModeV2(m) {
    return 'output' in m && 'approval' in m && 'question' in m;
}
/**
 * 起動前の照合（仕様 §6.7）。プラグインのコードを起動する前に呼ぶ。不一致は分類 `unsupported`。
 * 順は表のとおり: 契約版 → required の対話 → 窓口の有無 → 必須の出力。
 */
export function negotiateStart(a) {
    const bad = (code, message) => ({ ok: false, code, message });
    const req = isObject(a.request) ? a.request : {};
    const hv = req['hostContractVersions'];
    let versions = [1];
    if (hv !== undefined) {
        if (!Array.isArray(hv) || hv.length === 0 || !hv.every((v) => typeof v === 'number' && Number.isInteger(v) && v >= 1)) {
            return bad('invalid_start_request', 'hostContractVersions must be a non-empty array of positive integers');
        }
        versions = hv;
    }
    const it = req['interaction'];
    let interaction = { approval: a.hasApprovalWindow, question: false };
    if (it !== undefined) {
        if (!isObject(it) || typeof it['approval'] !== 'boolean' || typeof it['question'] !== 'boolean' || onlyKeys(it, ['approval', 'question']) !== undefined) {
            return bad('invalid_start_request', 'interaction must be { approval: boolean, question: boolean }');
        }
        interaction = { approval: it['approval'], question: it['question'] };
    }
    const ro = req['requiredOutput'];
    if (ro !== undefined) {
        if (!isObject(ro) || onlyKeys(ro, [...BOOL_OUTPUT_KEYS, 'contextUsage']) !== undefined
            || BOOL_OUTPUT_KEYS.some((k) => ro[k] !== undefined && ro[k] !== true)
            || (ro['contextUsage'] !== undefined && ro['contextUsage'] !== 'used' && ro['contextUsage'] !== 'used_and_limit')) {
            return bad('invalid_start_request', 'requiredOutput has an unknown key or value');
        }
    }
    if (!versions.includes(a.contractVersion)) {
        return bad('host_contract_unsupported', `plugin uses contract v${a.contractVersion}, host reads v${versions.join(', v')}`);
    }
    const mode = isModeV2(a.mode) ? a.mode : undefined;
    if (mode) {
        for (const key of ['approval', 'question']) {
            if (mode[key] === 'required' && !interaction[key])
                return bad('interaction_unavailable', `mode ${mode.id} requires ${key}, host cannot respond`);
        }
    }
    if (interaction.approval && !a.hasApprovalWindow)
        return bad('interaction_mismatch', 'interaction.approval is true but hostDeps.requestApproval is missing');
    if (isObject(ro)) {
        for (const key of BOOL_OUTPUT_KEYS) {
            if (ro[key] === true && !(mode?.output[key] ?? false))
                return bad('output_capability_missing', `mode ${a.mode.id} does not provide ${key}`);
        }
        const need = ro['contextUsage'];
        const got = mode?.output.contextUsage ?? 'none';
        if (need !== undefined && got !== 'used_and_limit' && !(need === 'used' && got === 'used')) {
            return bad('output_capability_missing', `mode ${a.mode.id} does not provide contextUsage ${String(need)}`);
        }
    }
    return { ok: true, interaction };
}
