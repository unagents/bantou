export class IssueCollector {
    issues = [];
    add(path, code, message) {
        this.issues.push({ path, code, message });
    }
    done(value) {
        return this.issues.length === 0 ? { ok: true, value: value() } : { ok: false, issues: this.issues };
    }
}
export function isObject(v) {
    if (typeof v !== 'object' || v === null || Array.isArray(v))
        return false;
    const proto = Object.getPrototypeOf(v);
    return proto === Object.prototype || proto === null;
}
/** 既知キー以外を拒否する（未知フィールドの黙認をしない）。 */
export function rejectUnknownKeys(c, path, o, known) {
    for (const k of Object.keys(o)) {
        if (!known.includes(k))
            c.add(join(path, k), 'unknown_key', `unknown key: ${k}`);
    }
}
export function join(path, key) {
    if (typeof key === 'number')
        return `${path}[${key}]`;
    return path === '' ? key : `${path}.${key}`;
}
export function reqString(c, path, o, key) {
    const v = o[key];
    if (v === undefined) {
        c.add(join(path, key), 'required', `${key} is required`);
        return undefined;
    }
    if (typeof v !== 'string' || v.length === 0) {
        c.add(join(path, key), 'type', `${key} must be a non-empty string`);
        return undefined;
    }
    return v;
}
export function reqBoolean(c, path, o, key) {
    const v = o[key];
    if (v === undefined) {
        c.add(join(path, key), 'required', `${key} is required`);
        return undefined;
    }
    if (typeof v !== 'boolean') {
        c.add(join(path, key), 'type', `${key} must be a boolean`);
        return undefined;
    }
    return v;
}
export function reqArray(c, path, o, key) {
    const v = o[key];
    if (v === undefined) {
        c.add(join(path, key), 'required', `${key} is required`);
        return undefined;
    }
    if (!Array.isArray(v)) {
        c.add(join(path, key), 'type', `${key} must be an array`);
        return undefined;
    }
    return v;
}
export function reqObject(c, path, o, key) {
    const v = o[key];
    if (v === undefined) {
        c.add(join(path, key), 'required', `${key} is required`);
        return undefined;
    }
    if (!isObject(v)) {
        c.add(join(path, key), 'type', `${key} must be an object`);
        return undefined;
    }
    return v;
}
export function checkSchemaVersion(c, o, expected) {
    if (o['schemaVersion'] !== expected) {
        c.add('schemaVersion', 'schema_version', `schemaVersion must be ${expected}`);
    }
}
