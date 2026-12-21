/** 許可済みの読み取り設定から、host ごとの読み取り資格を取る。資格は取得の request にだけ使う。 */
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { isObj } from "@agent-hand/bantou-agent-plugin-contract";
import { DistributionError } from "./errors.ts";

/** 値を持つが、文字列化・JSON・inspect では出さない。 */
export class ReadCredential {
  readonly #token: string;
  constructor(token: string) {
    if (!token || /[\r\n\0]/.test(token)) throw new DistributionError("credentials-invalid", "invalid credential value");
    this.#token = token;
  }
  /** request の header 用。ここでだけ使う。 */
  authorizationHeader(): string { return `Bearer ${this.#token}`; }
  reveal(): string { return this.#token; }
  toString(): string { return "[ReadCredential]"; }
  toJSON(): string { return "[ReadCredential]"; }
  [Symbol.for("nodejs.util.inspect.custom")](): string { return "[ReadCredential]"; }
}

/** host（`registry.npmjs.org` 等、port があれば含む）→ 資格。無ければ undefined（無認証で取る）。 */
export type ReadConfigProvider = (host: string) => Promise<ReadCredential | undefined>;

export const noCredentials: ReadConfigProvider = async () => undefined;

/** 既定の設定 file の場所。`~/.config/bantou/package-read.json`。 */
export const defaultReadConfigPath = (): string => join(homedir(), ".config", "bantou", "package-read.json");

/**
 * file 形式: `{"version":1,"hosts":{"<host>":{"token":"<読み取り token>"}}}`。
 * 所有者以外が読める file（posix）は拒否。file が無ければ資格なし。host は完全一致だけ。
 */
export function fileReadConfig(path: string = defaultReadConfigPath()): ReadConfigProvider {
  return async (host) => {
    let text: string;
    try {
      if (process.platform === "win32") {
        const fh = await open(path, "r");
        try { text = await fh.readFile("utf8"); } finally { await fh.close(); }
      } else {
        const l = await lstat(path);
        if (l.isSymbolicLink()) throw new DistributionError("credentials-invalid", "read config file must not be a symlink");
        const fh = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
        try {
          const st = await fh.stat();
          if (!st.isFile() || st.ino !== l.ino || st.dev !== l.dev) throw new DistributionError("credentials-invalid", "read config file changed while opening");
          if (typeof process.getuid === "function" && st.uid !== process.getuid()) throw new DistributionError("credentials-invalid", "read config file must be owned by the current user");
          if ((st.mode & 0o077) !== 0) throw new DistributionError("credentials-invalid", "read config file must not be accessible by group/others (chmod 600)");
          text = await fh.readFile("utf8");
        } finally { await fh.close(); }
      }
    } catch (e) {
      if (e instanceof DistributionError) throw e;
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw new DistributionError("credentials-invalid", "cannot read the read config file");
    }
    let j: unknown;
    try { j = JSON.parse(text); } catch { throw new DistributionError("credentials-invalid", "read config file is not valid JSON"); }
    if (!isObj(j) || j.version !== 1 || !isObj(j.hosts)) throw new DistributionError("credentials-invalid", "read config file has an unsupported shape");
    if (!Object.hasOwn(j.hosts, host)) return undefined;
    const h = j.hosts[host];
    if (!isObj(h) || typeof h.token !== "string") throw new DistributionError("credentials-invalid", `read config entry for ${host} is malformed`);
    return new ReadCredential(h.token);
  };
}
