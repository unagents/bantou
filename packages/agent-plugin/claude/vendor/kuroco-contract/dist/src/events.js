import { isFailureCategory } from './errors.js';
import { IssueCollector, isObject, rejectUnknownKeys, reqString } from './result.js';
export const TERMINAL_STATUSES = ['completed', 'failed', 'cancelled'];
export function isTerminalEvent(e) {
    return e.type === 'terminal';
}
export function validateEvent(input) {
    const c = new IssueCollector();
    if (!isObject(input)) {
        c.add('', 'type', 'event must be an object');
        return c.done(() => undefined);
    }
    const type = input['type'];
    const requestId = reqString(c, '', input, 'requestId');
    const seq = input['seq'];
    if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0)
        c.add('seq', 'type', 'seq must be a non-negative integer');
    if (type === 'output') {
        rejectUnknownKeys(c, '', input, ['type', 'requestId', 'seq', 'text']);
        if (typeof input['text'] !== 'string')
            c.add('text', 'type', 'text must be a string');
    }
    else if (type === 'approval') {
        rejectUnknownKeys(c, '', input, ['type', 'requestId', 'seq', 'approvalId', 'summary']);
        reqString(c, '', input, 'approvalId');
        if (typeof input['summary'] !== 'string')
            c.add('summary', 'type', 'summary must be a string');
    }
    else if (type === 'terminal') {
        rejectUnknownKeys(c, '', input, ['type', 'requestId', 'seq', 'status', 'failure']);
        const status = input['status'];
        if (typeof status !== 'string' || !TERMINAL_STATUSES.includes(status)) {
            c.add('status', 'enum', `status must be one of ${TERMINAL_STATUSES.join('|')}`);
        }
        const f = input['failure'];
        if (status === 'failed') {
            if (!isObject(f))
                c.add('failure', 'required', 'failed terminal requires failure');
            else {
                rejectUnknownKeys(c, 'failure', f, ['category', 'code', 'message']);
                if (!isFailureCategory(f['category']))
                    c.add('failure.category', 'enum', 'unknown failure category');
                reqString(c, 'failure', f, 'code');
                if (typeof f['message'] !== 'string')
                    c.add('failure.message', 'type', 'message must be a string');
            }
        }
        else if (f !== undefined) {
            c.add('failure', 'unexpected', 'failure is only allowed on failed terminal');
        }
    }
    else {
        c.add('type', 'enum', 'type must be one of output|approval|terminal');
    }
    return c.done(() => ({ ...input, requestId }));
}
