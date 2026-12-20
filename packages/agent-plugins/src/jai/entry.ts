/**
 * JAI の実行子の独立した入口。Node（Server）が `node jai-session.mjs` で起こす時の entry になる（build:jai-session が bundle にする）。
 * Center の単体 binary は同じ runJaiSessionChild を `jai-session` の引数から呼ぶ（center の cli.ts）。実装は 1 つ。
 * SDK は bundle に入れない（runJaiSessionChild が JAI_SDK_DIR などの渡された dir から動的に読む）。
 */
import { runJaiSessionChild } from "./session-child.js";

process.exit(await runJaiSessionChild());
