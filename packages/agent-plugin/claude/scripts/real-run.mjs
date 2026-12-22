// 実環境の確認（#119）: 認可済みの claude CLI で、専用の一時 workdir・新規 session に小さな入力を 1 回だけ送り、
// build 済みの pack（dist/pack）の入口から message と result を受け取る。設定・鍵・稼働中の session は触らない。
// 道具は canUseTool で全部拒否する。受け取った message を JSON の行で出し、最後に要約を 1 行出す。
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const packDir = resolve(process.env.CLAUDE_PACK_DIR ?? join(here, "../dist/pack"));
const contractPath = resolve(process.env.KUROCO_CONTRACT ?? join(here, "../vendor/kuroco-contract/dist/src/index.js"));
const { validateMessage } = await import(pathToFileURL(contractPath).href);
const manifest = JSON.parse(readFileSync(join(packDir, "manifest.json"), "utf8"));
const agent = manifest.agents.claude;
const key = agent.defaultModel;
const entryURL = pathToFileURL(resolve(packDir, agent.entry)).href;
const cwd = mkdtempSync(join(tmpdir(), "bantou-119-real-"));
const FIXED = "BANTOU-119-RC2-OK";
const env = Object.fromEntries(Object.entries(process.env).filter(([, v]) => typeof v === "string"));
let toolAsked = 0;
const model = (await import(entryURL))[key]({
  cwd,
  env,
  permissionMode: "default",
  canUseTool: async () => { toolAsked++; return { behavior: "deny", message: "この確認では道具を使わない" }; },
});
const started = Date.now();
let result = null;
let text = "";
let invalid = 0;
const kinds = {};
const sessionIds = new Set();
let failure = null;
const it = model.query({ prompt: `次の文字列だけをそのまま返してください。道具は使わないでください: ${FIXED}` })[Symbol.asyncIterator]();
const timer = setTimeout(() => { console.error("timeout: 180 秒で打ち切り"); void it.return?.(); }, 180000);
try {
  for (;;) {
    const r = await it.next();
    if (r.done) break;
    const m = r.value;
    console.log(JSON.stringify(m));
    const issues = validateMessage(m);
    if (Array.isArray(issues) ? issues.length > 0 : issues && issues.ok === false) invalid++;
    kinds[m.kind] = (kinds[m.kind] ?? 0) + 1;
    sessionIds.add(m.sessionId);
    if (m.kind === "assistant_block" && m.block === "text") text += m.text;
    if (m.kind === "result") result = m;
  }
} catch (e) {
  failure = { name: e?.name, code: e?.code, message: String(e?.message ?? e) };
} finally {
  clearTimeout(timer);
  rmSync(cwd, { recursive: true, force: true });
}
const ok = failure === null && result?.type === "success" && text.includes(FIXED) && invalid === 0
  && sessionIds.size === 1 && ![...sessionIds].includes("");
console.log(JSON.stringify({
  summary: true, packVersion: manifest.version, key, ok, resultType: result?.type ?? null, usage: result?.usage ?? null,
  containsFixed: text.includes(FIXED), kinds, invalid, toolAsked, sessionIds: [...sessionIds], failure, elapsedMs: Date.now() - started,
}));
process.exit(ok ? 0 : 1);
