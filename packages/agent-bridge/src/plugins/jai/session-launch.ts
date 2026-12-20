/** 実行子を起こす 2 つの形（command・args・env）。driver（startJaiSdkChild）には、どちらかの結果をそのまま渡す。 */
import { fileURLToPath } from "node:url";

/** 実行子の引数（Center の単体 binary が自分自身を起こす時の印）。 */
export const JAI_SESSION_ARG = "jai-session";

export type JaiSessionLaunch = { command: string; args: string[]; env: NodeJS.ProcessEnv };

/** (a) Center の単体 binary が自分自身を `jai-session` で起こす。 */
export const selfJaiSessionLaunch = (execPath: string, env: NodeJS.ProcessEnv, prefixArgs: string[] = []): JaiSessionLaunch => ({ command: execPath, args: [...prefixArgs, JAI_SESSION_ARG], env });

/** (b) Node（Server）が独立した entry file（build:jai-session の jai-session.mjs）を node で起こす。 */
export const nodeJaiSessionLaunch = (entryFile: string, env: NodeJS.ProcessEnv, nodePath: string = process.execPath): JaiSessionLaunch => ({ command: nodePath, args: [entryFile], env });

/** build の既定の出力先（package の dist/jai-session.mjs）。 */
export const defaultJaiSessionEntry = (): string => fileURLToPath(new URL("../../dist/jai-session.mjs", import.meta.url));
