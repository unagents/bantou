import { isObject, join, rejectUnknownKeys } from './result.js';
/** `process.platform` の値。 */
export const OS_VALUES = ['aix', 'android', 'darwin', 'freebsd', 'linux', 'openbsd', 'sunos', 'win32'];
/** `process.arch` の値。 */
export const CPU_VALUES = ['arm', 'arm64', 'ia32', 'loong64', 'mips', 'mipsel', 'ppc64', 'riscv64', 's390x', 'x64'];
export const LIBC_VALUES = ['glibc', 'musl'];
export const RUNTIME_VALUES = ['node', 'bun'];
function enumField(c, path, o, key, values, required) {
    const v = o[key];
    if (v === undefined) {
        if (required)
            c.add(join(path, key), 'required', `${key} is required`);
        return undefined;
    }
    if (typeof v !== 'string' || !values.includes(v)) {
        c.add(join(path, key), 'enum', `${key} must be one of ${values.join('|')}`);
        return undefined;
    }
    return v;
}
export function checkTarget(c, path, v) {
    if (!isObject(v)) {
        c.add(path, 'type', 'target must be an object');
        return undefined;
    }
    const before = c.issues.length;
    rejectUnknownKeys(c, path, v, ['os', 'cpu', 'libc', 'runtime']);
    const os = enumField(c, path, v, 'os', OS_VALUES, true);
    const cpu = enumField(c, path, v, 'cpu', CPU_VALUES, true);
    const libc = enumField(c, path, v, 'libc', LIBC_VALUES, false);
    const runtime = enumField(c, path, v, 'runtime', RUNTIME_VALUES, false);
    if (c.issues.length > before)
        return undefined;
    const t = { os, cpu };
    if (libc !== undefined)
        t.libc = libc;
    if (runtime !== undefined)
        t.runtime = runtime;
    return t;
}
/** ターゲットの同一性キー。版別保管の分離キーの一部になる。 */
export function targetKey(t) {
    return [t.os, t.cpu, t.libc ?? '-', t.runtime ?? '-'].join('/');
}
