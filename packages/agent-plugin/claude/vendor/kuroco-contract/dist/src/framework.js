import { KurocoError } from './errors.js';
import { MESSAGE_KINDS, validateMessagePayload, } from './messages.js';
export const OPTION_KEYS = [
    'resume', 'sessionId', 'systemPrompt', 'permissionMode', 'mcpServers', 'cwd', 'env', 'allowedTools', 'disallowedTools',
    'sandbox', 'outputFormat', 'canUseTool',
];
/** defineModel が作った export の印。plugin に同梱された Framework の複製どうしでも同じ値になる。 */
const MODEL_EXPORT = Symbol.for('kuroco.framework.modelExport');
export const FRAMEWORK_VERSION = 1;
const errText = (e) => (e instanceof Error ? e.message : String(e));
const isKurocoError = (e) => typeof e === 'object' && e !== null && e.name === 'KurocoError';
/** defineModel（作者用 Framework の実行時 import）で作られた export か。型だけの準拠は通さない。 */
export function isModelExport(v) {
    return typeof v === 'function' && v[MODEL_EXPORT] === FRAMEWORK_VERSION;
}
const isPlain = (v) => {
    if (typeof v !== 'object' || v === null)
        return false;
    const p = Object.getPrototypeOf(v);
    return p === Object.prototype || p === null;
};
/** 素の object と配列だけを複製して凍結する。関数（canUseTool）や class の instance（SDK の MCP server 等）は参照のまま渡す。 */
function isolate(v, seen) {
    if (!Array.isArray(v) && !isPlain(v))
        return v;
    const hit = seen.get(v);
    if (hit !== undefined)
        return hit;
    const out = Array.isArray(v) ? [] : {};
    seen.set(v, out);
    for (const k of Object.keys(v)) {
        // 代入ではなく定義（__proto__ という key で prototype を差し替えさせない）
        Object.defineProperty(out, k, { value: isolate(v[k], seen), enumerable: true, writable: true, configurable: true });
    }
    return Object.freeze(out);
}
/** options の形を検査し、深く複製して凍結した値を返す（呼び出し側の後からの変更・別の生成との共有を、入れ子の env・mcpServers 等まで断つ）。 */
export function checkOptions(options) {
    if (typeof options !== 'object' || options === null || Array.isArray(options)) {
        throw new KurocoError('unsupported', 'invalid_options', 'options must be an object');
    }
    for (const k of Object.keys(options)) {
        if (!OPTION_KEYS.includes(k))
            throw new KurocoError('unsupported', 'invalid_options', `unknown option: ${k}`);
    }
    const o = options;
    if (o.canUseTool !== undefined && typeof o.canUseTool !== 'function') {
        throw new KurocoError('unsupported', 'invalid_options', 'canUseTool must be a function');
    }
    return isolate(o, new Map());
}
const badRequest = (message) => new KurocoError('unsupported', 'invalid_request', message);
/** 型付きブロックの列の形だけを検査する。中身は複製も変更もしない。 */
function checkBlocks(v) {
    if (!Array.isArray(v) || v.length === 0)
        throw badRequest('blocks must be a non-empty array');
    for (const b of v) {
        if (typeof b !== 'object' || b === null)
            throw badRequest('a block must be an object');
        const { type, text, mediaType, data } = b;
        if (type === 'text') {
            if (typeof text !== 'string')
                throw badRequest('a text block requires text');
        }
        else if (type === 'image') {
            if (typeof mediaType !== 'string' || mediaType === '' || typeof data !== 'string' || data === '') {
                throw badRequest('an image block requires mediaType and base64 data');
            }
        }
        else {
            throw badRequest('unknown block type');
        }
    }
}
function checkPromptInput(v) {
    if (typeof v !== 'object' || v === null)
        throw badRequest('an input must be { text } or { blocks }');
    const { text, blocks } = v;
    if (blocks !== undefined) {
        if (text !== undefined)
            throw badRequest('an input takes either text or blocks, not both');
        checkBlocks(blocks);
        return;
    }
    if (typeof text !== 'string')
        throw badRequest('an input must be { text } or { blocks }');
}
function checkPrompt(input) {
    const p = typeof input === 'object' && input !== null ? input.prompt : undefined;
    if (typeof p === 'string')
        return p;
    if (Array.isArray(p)) {
        checkBlocks(p);
        return p;
    }
    if (typeof p === 'object' && p !== null && typeof p[Symbol.asyncIterator] === 'function') {
        return p;
    }
    throw badRequest('query requires { prompt } as a string, an array of blocks, or an async iterable');
}
/**
 * 継続入力を包む。各入力の形を検査し、close() で入力側を終わらせる
 * （出力を読むのをやめた時・plugin の query が終わった時に、入力の待ちを取り残さない）。
 * 入力元の next() が返らないままでも、close() の後の next() はすぐ終端を返す。
 */
function feedOf(p, onInput) {
    if (typeof p === 'string' || Array.isArray(p))
        return { prompt: p, close: () => { } };
    const done = { done: true, value: undefined };
    let closed = false;
    let src;
    let release;
    const stop = new Promise((r) => { release = r; });
    const close = () => {
        if (closed)
            return;
        closed = true;
        release?.();
        const it = src;
        if (it !== undefined && typeof it.return === 'function') {
            try {
                void Promise.resolve(it.return()).catch(() => { });
            }
            catch { /* 同上 */ }
        }
    };
    const iterator = {
        async next() {
            if (closed)
                return done;
            src ??= p[Symbol.asyncIterator]();
            const r = await Promise.race([src.next(), stop.then(() => done)]);
            if (closed || r.done === true)
                return done;
            checkPromptInput(r.value);
            onInput();
            return { done: false, value: r.value };
        },
        async return() { close(); return done; },
    };
    return { prompt: { [Symbol.asyncIterator]: () => iterator }, close };
}
/**
 * 作者用の入口。named export を `export const x = defineModel((options) => ({ query, abort }))` の形で作る。
 * 共通 Model の生成、出力 stream の構築、順序と終端、message の形式検査を Framework が持つ。
 * create は利用側がモデルを選んだ時点で呼ばれる。実行は query で始まる。
 */
export function defineModel(create) {
    if (typeof create !== 'function')
        throw new KurocoError('contract', 'invalid_definition', 'defineModel requires a function');
    const modelExport = (options) => {
        const bound = checkOptions(options);
        let impl;
        try {
            impl = create(bound);
        }
        catch (e) {
            if (isKurocoError(e))
                throw e;
            throw new KurocoError('start', 'create_failed', errText(e), { cause: e });
        }
        if (typeof impl !== 'object' || impl === null || typeof impl.query !== 'function' || typeof impl.abort !== 'function') {
            throw new KurocoError('contract', 'invalid_implementation', 'the function passed to defineModel must return { query, abort }');
        }
        let active = false;
        // 止める処理はターンごとに 1 つ。同じターンで重なった abort() と出力の return() は同じ Promise を共有し、impl.abort を二重に呼ばない。
        // ターンの境界（query の開始、継続入力を 1 件 plugin へ渡した時、result を書いた時、query の終了）で外し、次のターンは改めて止められる。
        let aborting;
        const turnBoundary = () => { aborting = undefined; };
        const abortTurn = () => {
            if (aborting !== undefined)
                return aborting;
            let p;
            try {
                p = Promise.resolve(impl.abort());
            }
            catch (e) {
                p = Promise.reject(e);
            }
            // 失敗した時は外す（同じターンでもやり直せる）
            const mine = p.then(undefined, (e) => { if (aborting === mine)
                aborting = undefined; throw e; });
            aborting = mine;
            return mine;
        };
        const query = (input) => {
            const fed = feedOf(checkPrompt(input), turnBoundary);
            if (active)
                throw new KurocoError('run', 'query_active', 'a query is already running on this model instance');
            active = true;
            turnBoundary();
            const queue = [];
            const waiters = [];
            let state = 'open';
            let failure;
            const wake = () => { for (const w of waiters.splice(0))
                w(); };
            const messages = (sessionId) => {
                if (typeof sessionId !== 'string' || sessionId.length === 0) {
                    throw new KurocoError('contract', 'invalid_session_id', 'messages() requires the session id reported by the agent');
                }
                const out = {};
                for (const kind of MESSAGE_KINDS) {
                    out[kind] = async (body) => {
                        if (state !== 'open')
                            throw new KurocoError('run', 'stream_closed', 'the output stream is closed');
                        const issues = validateMessagePayload(kind, body);
                        if (issues.length > 0) {
                            throw new KurocoError('contract', 'invalid_message', `${kind}: ${issues.map((i) => `${i.path}:${i.code}`).join(', ')}`);
                        }
                        queue.push(Object.freeze({ ...body, kind, sessionId }));
                        if (kind === 'result')
                            turnBoundary();
                        wake();
                    };
                }
                return Object.freeze(out);
            };
            const settle = (next, err) => {
                if (state === 'open') {
                    state = next;
                    failure = err;
                }
                active = false;
                turnBoundary();
                wake();
            };
            let run;
            try {
                run = Promise.resolve(impl.query({ prompt: fed.prompt }, Object.freeze({ messages })));
            }
            catch (e) {
                run = Promise.reject(e);
            }
            run.then(() => { fed.close(); settle('ended'); }, (e) => { fed.close(); settle('failed', e); });
            const done = { done: true, value: undefined };
            const iterator = {
                async next() {
                    for (;;) {
                        if (state === 'closed')
                            return done;
                        const m = queue.shift();
                        if (m !== undefined)
                            return { done: false, value: m };
                        if (state === 'ended') {
                            state = 'closed';
                            return done;
                        }
                        if (state === 'failed') {
                            state = 'closed';
                            throw isKurocoError(failure) ? failure : new KurocoError('run', 'plugin_failed', errText(failure), { cause: failure });
                        }
                        await new Promise((r) => { waiters.push(r); });
                    }
                },
                /** 利用側が読むのをやめた。以後の書き込みは stream_closed。実行中なら現在のターンを止める。 */
                async return() {
                    const running = state === 'open';
                    state = 'closed';
                    queue.length = 0;
                    wake();
                    fed.close();
                    if (running) {
                        try {
                            await abortTurn();
                        }
                        catch { /* 読み手は既にいない */ }
                    }
                    return done;
                },
            };
            let taken = false;
            return {
                [Symbol.asyncIterator]() {
                    if (taken)
                        throw new KurocoError('run', 'stream_taken', 'the output stream can be iterated only once');
                    taken = true;
                    return iterator;
                },
            };
        };
        const abort = async () => {
            try {
                await abortTurn();
            }
            catch (e) {
                if (isKurocoError(e))
                    throw e;
                throw new KurocoError('run', 'abort_failed', errText(e), { cause: e });
            }
        };
        return Object.freeze({ query, abort });
    };
    Object.defineProperty(modelExport, MODEL_EXPORT, { value: FRAMEWORK_VERSION });
    return modelExport;
}
