// 偽の claude（model-list-fetch.test.ts 用）。initialize にだけ答える。受けた行の type を FAKE_MODELS_LOG へ残す。
// FAKE_MODELS_MODE: ok（既定。FAKE_MODELS の JSON を models に返す）/ silent（答えない）/ error（error を返す）/ exit（すぐ終わる）
import { createInterface } from "node:readline";
import { appendFileSync } from "node:fs";

const logPath = process.env.FAKE_MODELS_LOG;
const note = (v) => { if (logPath) appendFileSync(logPath, JSON.stringify(v) + "\n"); };
const mode = process.env.FAKE_MODELS_MODE ?? "ok";
note({ pid: process.pid });
if (mode === "exit") process.exit(3);

createInterface({ input: process.stdin }).on("line", (l) => {
  let v;
  try { v = JSON.parse(l); } catch { return; }
  note({ type: v.type, subtype: v.request?.subtype });
  if (v.type !== "control_request" || v.request?.subtype !== "initialize" || mode === "silent") return;
  const response = mode === "error"
    ? { subtype: "error", request_id: v.request_id, error: "nope" }
    : { subtype: "success", request_id: v.request_id, response: { models: JSON.parse(process.env.FAKE_MODELS ?? "[]"), claude_code_version: "0.0.0-fake" } };
  process.stdout.write(JSON.stringify({ type: "control_response", response }) + "\n");
});
