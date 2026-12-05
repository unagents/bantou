import { defineNitroPlugin } from "nitropack/runtime";
import { publishNitroSide } from "../../src/center-bridge";
import { runDaemon } from "../../src/daemon";

/**
 * center の常駐本体（前の daemon.ts の runDaemon）を入口へ渡す。ここでは起こさない: 入口（src/cli.ts）が引数を読んだ後、
 * daemon の時だけ .output を import し、受け渡し（center-bridge.ts）の start を呼ぶ。test が listener だけを使う時は何も起きない。
 * listen しない（node-listener）。待受・signal・exit は入口が持つ。
 */
export default defineNitroPlugin((nitro) => {
  publishNitroSide({
    start: (entry) => runDaemon(entry),
    close: () => nitro.hooks.callHook("close"),
  });
});
