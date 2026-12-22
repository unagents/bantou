#!/usr/bin/env node
// 実環境の確認（#119）: 認可済みの claude CLI で、専用の一時 workdir・新規 session に小さな入力を 1 回だけ送り、
// build 済みの pack（dist/pack）の入口から message と result を受け取る。設定・鍵・稼働中の session は触らない。
// 生の message・例外本文・sessionId の値・path は出さず、検証済みの集計だけを JSON 1 行で出す。
// 道具は canUseTool の deny に加えて disallowedTools で組み込み道具を名前で禁止する（網羅ではない）。
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const packDir = resolve(process.env.CLAUDE_PACK_DIR ?? join(here, "../dist/pack"));
const contractPath = resolve(process.env.KUROCO_CONTRACT ?? join(here, "../vendor/kuroco-contract/dist/src/index.js"));
const FIXED = "BANTOU-119-RC2-OK";
const TIMEOUT_MS = Number(process.env.BANTOU_REAL_RUN_TIMEOUT_MS ?? 180000) || 180000;
const STOP_LIMIT_MS = 10000;
const TIMED_OUT = Symbol("timedOut");

// CLI 側で自動許可される道具には canUseTool が呼ばれないため、名前で禁止する。
// ここに挙げた名前は網羅ではない（CLI の道具が増えれば足す必要がある）。
const DISALLOWED_TOOLS = [
  "Bash", "Read", "Write", "Edit", "MultiEdit", "NotebookEdit", "Glob", "Grep", "LS",
  "WebFetch", "WebSearch", "Task", "Agent", "TodoWrite", "AskUserQuestion", "SlashCommand",
  "BashOutput", "KillShell", "ExitPlanMode", "Skill",
];
const KNOWN_KINDS = new Set([
  "user_message", "assistant_block", "tool_call", "tool_result",
  "task", "status", "context", "result", "notice",
]);
const KNOWN_RESULT_TYPES = new Set(["success", "error", "aborted"]);

const started = Date.now();
let cwd = null;
let model = null;
let it = null;
let timedOut = false;
let failure = null;
let result = null;
let text = "";
let invalid = 0;
let toolAsked = 0;
let toolCalls = 0;
let packVersion = null;
let key = null;
let sessionIdEmpty = false;
const kinds = {};
const sessionIds = new Set();

function failureOf(e) {
  // 例外の name/code も任意の文字列になり得るため、既知の値だけを出す。
  const names = new Set(["Error", "TypeError", "SyntaxError", "RangeError", "ReferenceError", "AbortError", "CleanupTimeoutError"]);
  const codes = new Set(["ENOENT", "EACCES", "EPERM", "EINVAL", "ETIMEDOUT", "ABORT_ERR", "ERR_MODULE_NOT_FOUND", "ERR_INVALID_ARG_TYPE"]);
  return {
    name: names.has(e?.name) ? e.name : "Error",
    code: codes.has(e?.code) ? e.code : null,
  };
}

// 上限つきで終了を待つ。停止失敗や上限超過は成功扱いにしない。
async function settle(promise, ms) {
  let timer;
  try {
    await Promise.race([
      Promise.resolve(promise),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          const error = new Error();
          error.name = "CleanupTimeoutError";
          reject(error);
        }, ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

try {
  cwd = mkdtempSync(join(tmpdir(), "bantou-119-real-"));
  const { validateMessage } = await import(pathToFileURL(contractPath).href);
  const manifest = JSON.parse(readFileSync(join(packDir, "manifest.json"), "utf8"));
  packVersion = typeof manifest.version === "string" && /^\d+\.\d+\.\d+(?:-rc\.\d+)?$/.test(manifest.version) ? manifest.version : null;
  const agent = manifest.agents.claude;
  if (!new Set(["Sonnet", "sonnet"]).has(agent.defaultModel) || packVersion === null) throw new TypeError();
  key = agent.defaultModel;
  const entryURL = pathToFileURL(resolve(packDir, agent.entry)).href;
  const env = Object.fromEntries(Object.entries(process.env).filter(([, v]) => typeof v === "string"));
  const mod = await import(entryURL);
  model = mod[key]({
    cwd,
    env,
    permissionMode: "default",
    disallowedTools: DISALLOWED_TOOLS,
    canUseTool: async () => { toolAsked++; return { behavior: "deny", message: "この確認では道具を使わない" }; },
  });
  it = model.query({ prompt: `次の文字列だけをそのまま返してください。道具は使わないでください: ${FIXED}` })[Symbol.asyncIterator]();
  const deadline = started + TIMEOUT_MS;
  for (;;) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) { timedOut = true; break; }
    const nextPromise = it.next();
    nextPromise.catch(() => {});
    let timer;
    const r = await Promise.race([
      nextPromise,
      new Promise((res) => { timer = setTimeout(() => res(TIMED_OUT), remaining); }),
    ]);
    clearTimeout(timer);
    if (r === TIMED_OUT) { timedOut = true; break; }
    if (r.done) break;
    const m = r.value;
    const issues = validateMessage(m);
    if (Array.isArray(issues) ? issues.length > 0 : issues && issues.ok === false) invalid++;
    const kind = KNOWN_KINDS.has(m?.kind) ? m.kind : "other";
    kinds[kind] = (kinds[kind] ?? 0) + 1;
    if (kind === "tool_call") toolCalls++;
    if (typeof m?.sessionId === "string" && m.sessionId !== "") sessionIds.add(m.sessionId);
    else sessionIdEmpty = true;
    if (kind === "assistant_block" && m.block === "text" && typeof m.text === "string") text += m.text;
    if (kind === "result") result = m;
  }
} catch (e) {
  failure = failureOf(e);
} finally {
  if (timedOut) {
    console.error(`timeout: ${Math.round(TIMEOUT_MS / 1000)} 秒で打ち切り`);
    try { if (typeof model?.abort === "function") await settle(model.abort(), STOP_LIMIT_MS); } catch (e) { failure ??= failureOf(e); }
  }
  try {
    if (typeof it?.return === "function") await settle(it.return(), STOP_LIMIT_MS);
  } catch (e) { failure ??= failureOf(e); }
  if (cwd !== null) {
    try { rmSync(cwd, { recursive: true, force: true }); } catch (e) { failure ??= failureOf(e); }
  }
}

const usage = {};
if (result && result.usage && typeof result.usage === "object") {
  for (const [k, v] of Object.entries(result.usage)) {
    if (new Set(["contextTokens", "contextWindow"]).has(k)
      && typeof v === "number" && Number.isFinite(v) && v >= 0) usage[k] = v;
  }
}
const resultType = result === null
  ? null
  : (KNOWN_RESULT_TYPES.has(result.type) ? result.type : "other");
const containsFixed = text.includes(FIXED);
const ok = failure === null && !timedOut && resultType === "success" && containsFixed && invalid === 0
  && toolCalls === 0 && toolAsked === 0 && sessionIds.size === 1 && !sessionIdEmpty;
console.log(JSON.stringify({
  summary: true, packVersion, key, ok, resultType, usage, containsFixed, kinds, invalid,
  toolAsked, toolCalls, sessionIdCount: sessionIds.size, sessionIdEmpty,
  failure, timedOut, elapsedMs: Date.now() - started,
}));
process.exit(ok ? 0 : 1);
