// 実環境の確認（#119 作業 3）: 認可済みの claude CLI で、専用の一時 workdir・新規 session に小さな入力を 1 回だけ送り、
// ビルド済みの入口から確定 message と result を受け取る。設定・鍵・稼働中の session は触らない。受け取った message を JSON の行で出す。
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const manifest = JSON.parse(readFileSync(new URL("../manifest.json", import.meta.url), "utf8"));
const agentFileURL = new URL(`../${manifest.entry}`, import.meta.url).href;
const modelName = manifest.defaultModel;
const cwd = mkdtempSync(join(tmpdir(), "bantou-119-real-"));
const FIXED = "BANTOU-119-OK";
const model = (await import(agentFileURL))[modelName]();
const q = model.query({
  prompt: `次の文字列だけをそのまま返してください。道具は使わないでください: ${FIXED}`,
  options: { cwd, permissionMode: "default", canUseTool: async () => ({ behavior: "deny", message: "この確認では道具を使わない" }) },
});
const timer = setTimeout(() => { console.error("timeout: 180 秒で打ち切り"); void q.return(); }, 180000);
const started = Date.now();
let result = null;
let text = "";
const sessionIds = new Set();
try {
  for await (const m of q) {
    console.log(JSON.stringify(m));
    sessionIds.add(m.sessionId);
    if (m.kind === "assistant_block" && m.block === "text") text += m.text;
    if (m.kind === "result") result = m;
  }
} finally {
  clearTimeout(timer);
  rmSync(cwd, { recursive: true, force: true });
}
const ok = result?.type === "success" && text.includes(FIXED) && sessionIds.size === 1 && ![...sessionIds].includes("");
console.log(JSON.stringify({ summary: true, agentFileURL, modelName, ok, resultType: result?.type ?? null, containsFixed: text.includes(FIXED), sessionIds: [...sessionIds], elapsedMs: Date.now() - started }));
process.exit(ok ? 0 : 1);
