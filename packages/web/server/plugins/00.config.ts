import { defineNitroPlugin } from "nitropack/runtime";
import { applyListenEnv, getWebConfig } from "../utils/config/web-config";

// config の file（BANTOU_WEB_CONFIG）の listen を、Nitro の node-server が待ち受けを決める前に env へ置く
// （node-server は plugin を走らせた後で NITRO_HOST / NITRO_PORT を読む。env の HOST・PORT は消して混ぜない）。file の誤りはここでは止めず、
// 守り（00.guard.ts）が全要求を 500 で拒む（守り無しで続けない）。
export default defineNitroPlugin(() => {
  let file;
  try {
    file = getWebConfig();
  } catch {
    return; // error の文は getWebConfig が log に出した
  }
  if (!file) return;
  applyListenEnv(file, process.env);
});
