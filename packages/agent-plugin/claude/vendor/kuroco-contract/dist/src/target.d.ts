import { IssueCollector } from './result.js';
/** `process.platform` の値。 */
export declare const OS_VALUES: readonly ["aix", "android", "darwin", "freebsd", "linux", "openbsd", "sunos", "win32"];
/** `process.arch` の値。 */
export declare const CPU_VALUES: readonly ["arm", "arm64", "ia32", "loong64", "mips", "mipsel", "ppc64", "riscv64", "s390x", "x64"];
export declare const LIBC_VALUES: readonly ["glibc", "musl"];
export declare const RUNTIME_VALUES: readonly ["node", "bun"];
export interface Target {
    os: (typeof OS_VALUES)[number];
    cpu: (typeof CPU_VALUES)[number];
    /** 必要なlibc。不要なら省略。 */
    libc?: (typeof LIBC_VALUES)[number];
    /** 必要なランタイム。不要なら省略。 */
    runtime?: (typeof RUNTIME_VALUES)[number];
}
export declare function checkTarget(c: IssueCollector, path: string, v: unknown): Target | undefined;
/** ターゲットの同一性キー。版別保管の分離キーの一部になる。 */
export declare function targetKey(t: Target): string;
