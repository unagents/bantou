// クレデンシャルの貼り付け（docs/design/named-agents.md A.8。submitAgentCredential の実体）。
// 値（token・API key）は、claude は子 process の env と置き場の settings.json に、codex は子 process の stdin にだけ置く。
// 返事・通知・log・error の文・agents.json・agent-auth.json・引数には出さない。この file の例外の文は固定の語だけ（catch で文を作り直す）。
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { AgentLoginError, carryClaudeTrust, ensureNoBrowser, loginEnv, redactTail, type AgentLoginManager, type TrustCarry } from "./agent-login.js";
import { copyClaudeSettings, copyCodexHome, finalizeOwn, markSwitching, OAUTH_TOKEN_KEY, SwitchCopyError } from "./agent-home-switch.js";
import type { AgentAuthState } from "./agent-auth.js";
import { checkExecutableQuick, homeEnvName, homeOfRecord, type AgentKind, type NamedAgent, type NamedAgentRecord, type NamedAgentStore } from "./named-agents.js";

export const CLAUDE_TOKEN_RE = /^sk-ant-oat[A-Za-z0-9_-]{20,}$/;
export const CLAUDE_TOKEN_MAX = 512;
export const CODEX_API_KEY_RE = /^sk-[A-Za-z0-9_-]{20,}$/;
export const CODEX_ACCESS_TOKEN_RE = /^eyJ[\w-]+\.[\w-]+\.[\w-]+$/;
/** codex の personal access token（`at-` で始まる。codex の login 自身が server で確かめる = 偽の物は 403 で断られる。0.174.0 で実測）。 */
export const CODEX_PAT_RE = /^at-[A-Za-z0-9._~+/=-]{8,}$/;
const CODEX_SHAPE_REASON = "形が合わない（API key は sk- で始まる物、access token は eyJ… の 3 つの塊か at- で始まる物）";
/** codex の API key の確かめの問い合わせの model（codex の一覧の「速く安い」物。使えない account でも、認証が通れば 404 で分かる）。 */
export const CODEX_VERIFY_MODEL = "gpt-6-luna";
export const CODEX_CREDENTIAL_MAX = 16 * 1024;
export const VERIFY_TIMEOUT_MS = 30_000;
const VERIFY_PREFIX = ".verify-";
const OUT_MAX = 64 * 1024;

export interface CredentialResult {
  ok: boolean;
  /** 失敗の理由、または成功に添える注意（値を含まない）。 */
  reason: string | null;
  agent: NamedAgent | null;
}

export interface AgentCredentialOpts {
  store: NamedAgentStore;
  /** center の設定 dir（agent-homes/ を置く）。 */
  dir: string;
  agentLogin: AgentLoginManager;
  agentAuth?: AgentAuthState;
  baseEnv?: NodeJS.ProcessEnv;
  defaultExecutable?: (kind: AgentKind) => string | Promise<string>;
  runningSessions?: (agentId: string) => string[];
  timeoutMs?: number;
  /** 信頼の引き継ぎ（claude の行を own に替えた成功の時）。 */
  trust?: TrustCarry;
}
export interface AgentCredential {
  submit(agentId: string, credential: string): Promise<CredentialResult>;
}

/** claude の問い合わせの結果の分類。 */
export type VerifyClass = "ok" | "limit" | "invalid" | "network" | "timeout" | "missing" | "unknown";

/**
 * claude -p --output-format json の結果を、token の正否に分ける（出力の読み方。実機の文は版で変わりうるので、見分けられない物は unknown にして保存しない）。
 *  - 終了 code 0 かつ json の is_error が false → ok（成功は 2.1.347 で実測済み）。
 *  - json の api_error_status（HTTP の状態）: 401 → invalid（server が token を断った）。429 → limit（server が token の持ち主を特定して使用量・頻度で断った = 認証は通っている）。
 *  - 状態が無い時は result・stderr の文で見分ける: 「使用量の上限」の文 → limit、認証の失敗の文（invalid / expired / revoked / authentication / login）→ invalid、
 *    つながらない文（ECONN・ENOTFOUND・EAI_AGAIN・fetch failed・Unable to connect・network）→ network。上限の文を認証の文より先に見る（上限の文に "login" 等が入る版が在るため）。
 *  - どれにも当たらない → unknown（「確かめられなかった」。保存しない）。
 */
export function classifyClaudeResult(code: number | null, stdout: string, stderr: string): { cls: VerifyClass; text: string } {
  type J = { is_error?: unknown; result?: unknown; api_error_status?: unknown };
  let j = null as J | null;
  try { const v = JSON.parse(stdout) as unknown; if (v && typeof v === "object" && !Array.isArray(v)) j = v as J; } catch { j = null; }
  const resultText = j && typeof j.result === "string" ? j.result : "";
  const text = (resultText || stderr || (j ? "" : stdout)).toString();
  if (code === 0 && j && j.is_error === false) return { cls: "ok", text: "" };
  const status = j && typeof j.api_error_status === "number" ? j.api_error_status : null;
  if (status === 429) return { cls: "limit", text };
  if (status === 401) return { cls: "invalid", text };
  const hay = `${text}\n${stderr}`;
  if (/usage limit|hit your limit|limit reached|rate limit|limit (?:will )?resets?|resets? (?:at|in) /i.test(hay)) return { cls: "limit", text };
  if (/authentication_failed|invalid[^\n]{0,40}(?:token|api key|credential)|(?:token|credential)[^\n]{0,30}(?:expired|revoked|invalid)|oauth[^\n]{0,30}(?:expired|revoked)|please run \/login|not logged in|unauthori[sz]ed/i.test(hay)) return { cls: "invalid", text };
  if (/ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|fetch failed|unable to connect|network|could not resolve/i.test(hay)) return { cls: "network", text };
  return { cls: "unknown", text };
}

/** codex の確かめの分類。authed = 問い合わせは断られたが認証は通った（model が使えない等）。unstarted = turn まで行かずに終わった（引数・設定の誤り）。 */
export type CodexVerifyClass = "ok" | "invalid" | "forbidden" | "limit" | "authed" | "network" | "unstarted" | "unknown";

/**
 * `codex exec --json` の出力（JSONL）を、API key の正否に分ける（codex 0.174.0 の実測）。
 *  - turn.completed で終了 code 0 → ok。
 *  - 401・403 は文に "unexpected status <状態>" が出る: 401 → invalid、403 → forbidden（その key では Responses API を使えない）。
 *  - 429 は "Quota exceeded" 等の文になる → limit（認証は通った）。
 *  - 404（model が無い・使えない）・400（組織の確認が要る等）は "does not exist or you do not have access" / invalid_request_error の文 → authed（認証は通った）。
 *  - つながらない: "Connection failed: error sending request"（やり直しを切った時）→ network。
 *  - turn.started が無い（起動の前の誤り）→ unstarted。どれでもない → unknown。
 */
export function classifyCodexExec(code: number | null, stdout: string): { cls: CodexVerifyClass; text: string } {
  const msgs: string[] = [];
  let completed = false;
  let started = false;
  for (const line of stdout.split("\n")) {
    type Ev = { type?: unknown; message?: unknown; error?: { message?: unknown } };
    let v: unknown;
    try { v = JSON.parse(line); } catch { continue; }
    if (!v || typeof v !== "object") continue;
    const j = v as Ev;
    if (j.type === "turn.started") started = true;
    if (j.type === "turn.completed") completed = true;
    if (j.type === "error" && typeof j.message === "string") msgs.push(j.message);
    if (j.type === "turn.failed" && typeof j.error?.message === "string") msgs.push(j.error.message);
  }
  const text = msgs.at(-1) ?? "";
  if (code === 0 && completed) return { cls: "ok", text: "" };
  if (!started) return { cls: "unstarted", text: text || stdout.slice(-400) };
  const hay = msgs.join("\n");
  const status = /unexpected status (\d{3})/.exec(hay)?.[1];
  if (status === "401" || /invalid_api_key|Incorrect API key/i.test(hay)) return { cls: "invalid", text };
  if (status === "403") return { cls: "forbidden", text };
  if (status === "429" || /quota exceeded|rate limit|too many requests|usage limit/i.test(hay)) return { cls: "limit", text };
  if (/does not exist or you do not have access|model_not_found|invalid_request_error/i.test(hay)) return { cls: "authed", text };
  if (/connection failed|error sending request|dns error|connection refused|timed out|network/i.test(hay)) return { cls: "network", text };
  return { cls: "unknown", text };
}

/** codex の login（--with-*）が断った時の出力から、つながらないだけかを見る（値は出力に出ない。出力そのものは返さない）。 */
const codexLoginNetwork = (out: string): boolean => /error sending request|connection (?:failed|refused)|dns error|could not resolve|timed out/i.test(out);

/** 値・値に似た長い列を伏せた、短い理由の断片。 */
function safeSnippet(text: string, secret: string): string {
  let t = text;
  if (secret) t = t.split(secret).join("[redacted]");
  return redactTail(t.replace(/sk-[A-Za-z0-9_-]+/g, "[redacted]").replace(/eyJ[\w.-]+/g, "[redacted]"), 1).slice(0, 80);
}

interface RunOut { code: number | null; stdout: string; stderr: string; timedOut: boolean; spawnError: "missing" | "broken" | null }

/** 子 process を shell なしで起こし、時間切れで group ごと止める。stdin に入力を書いて閉じる（無ければ閉じる）。 */
function runChild(exe: string, args: string[], env: Record<string, string>, cwd: string | undefined, stdin: string | null, timeoutMs: number, collect: boolean): Promise<RunOut> {
  return new Promise<RunOut>((res) => {
    let child: ChildProcess;
    try { child = spawn(exe, args, { env, cwd, shell: false, detached: true, stdio: [stdin === null ? "ignore" : "pipe", collect ? "pipe" : "ignore", collect ? "pipe" : "ignore"] }); } catch { res({ code: null, stdout: "", stderr: "", timedOut: false, spawnError: "missing" }); return; }
    let stdout = "";
    let stderr = "";
    let done = false;
    const killGroup = (): void => { try { if (child.pid) process.kill(-child.pid, "SIGKILL"); } catch { /* 居ない */ } };
    const fin = (r: Omit<RunOut, "stdout" | "stderr">): void => { if (done) return; done = true; clearTimeout(tm); killGroup(); res({ ...r, stdout, stderr }); };
    const tm = setTimeout(() => { killGroup(); fin({ code: null, timedOut: true, spawnError: null }); }, timeoutMs);
    child.stdout?.on("data", (b: Buffer) => { if (stdout.length < OUT_MAX) stdout += String(b); });
    child.stderr?.on("data", (b: Buffer) => { if (stderr.length < OUT_MAX) stderr += String(b); });
    child.on("error", (e: NodeJS.ErrnoException) => fin({ code: null, timedOut: false, spawnError: e.code === "ENOENT" || e.code === "EACCES" ? "missing" : "broken" }));
    child.on("close", (code) => fin({ code, timedOut: false, spawnError: null }));
    if (stdin !== null) {
      child.stdin?.on("error", () => undefined);
      child.stdin?.end(stdin);
    }
  });
}

async function writeAtomic(path: string, text: string): Promise<void> {
  const tmp = `${path}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    await writeFile(tmp, text, { mode: 0o600 });
    await rename(tmp, path);
  } catch (e) { await rm(tmp, { force: true }).catch(() => undefined); throw e; }
}

class Refuse extends Error {}

export function createAgentCredential(opts: AgentCredentialOpts): AgentCredential {
  const baseEnv = opts.baseEnv ?? process.env;
  const timeoutMs = opts.timeoutMs ?? VERIFY_TIMEOUT_MS;
  const root = join(opts.dir, "agent-homes");
  const live = new Set<string>();
  const defaultExe = opts.defaultExecutable ?? ((k: AgentKind) => k);

  // center が落ちて残った使い捨ての置き場を消す（起動の時。動いている物は live に在る）
  function sweepVerify(): void {
    try { for (const n of readdirSync(root)) if (n.startsWith(VERIFY_PREFIX) && !live.has(n)) rmSync(join(root, n), { recursive: true, force: true }); } catch { /* 無い */ }
  }
  sweepVerify();

  async function exeOf(a: NamedAgentRecord): Promise<string> {
    if (a.path) {
      const q = checkExecutableQuick(a.path);
      if (!q.ok) throw new Refuse("実行 file が見つからない");
      return q.resolvedPath;
    }
    try { return await defaultExe(a.kind); } catch { throw new Refuse("実行 file が見つからない"); }
  }

  /** 使い捨ての置き場を作る（空。HOME・設定の置き場・作業 dir が全部この中）。 */
  async function scratch(): Promise<{ name: string; dir: string; config: string; home: string; work: string }> {
    await mkdir(root, { recursive: true, mode: 0o700 });
    const name = `${VERIFY_PREFIX}${randomBytes(8).toString("hex")}`;
    const dir = join(root, name);
    live.add(name);
    await mkdir(dir, { mode: 0o700 });
    const sub = (n: string): string => { const p = join(dir, n); mkdirSync(p, { mode: 0o700 }); return p; };
    return { name, dir, config: sub("config"), home: sub("home"), work: sub("work") };
  }
  async function dropScratch(s: { name: string; dir: string }): Promise<void> {
    await rm(s.dir, { recursive: true, force: true }).catch(() => undefined);
    live.delete(s.name);
  }

  /** 保存の前の問い合わせ。limit = 使用量の上限に当たっているだけ（認証は通った）。 */
  async function verifyClaudeWithLimit(exe: string, token: string): Promise<{ refuse: Refuse | null; limit: boolean }> {
    let limit = false;
    const s = await scratch();
    try {
      const env = loginEnv("claude", baseEnv, s.config, ensureNoBrowser(opts.dir));
      env.HOME = s.home;
      env.CLAUDE_CODE_OAUTH_TOKEN = token;
      // claude の既定のやり直しは 30 秒に収まらず、つながらない時も「時間切れ」になる（2.1.347 の実測）。回数を絞ると、つながらない文が時間内に出る
      env.CLAUDE_CODE_MAX_RETRIES = "2";
      const out = await runChild(exe, ["-p", "ok", "--model", "haiku", "--output-format", "json", "--no-session-persistence", "--tools", ""], env, s.work, null, timeoutMs, true);
      if (out.spawnError === "missing") return { refuse: new Refuse("実行 file が見つからない"), limit };
      if (out.spawnError === "broken") return { refuse: new Refuse("実行 file が壊れている"), limit };
      if (out.timedOut) return { refuse: new Refuse("確認が時間切れ（30 秒）。token は保存していない"), limit };
      const c = classifyClaudeResult(out.code, out.stdout, out.stderr);
      if (c.cls === "ok") return { refuse: null, limit };
      if (c.cls === "limit") return { refuse: null, limit: true };
      if (c.cls === "invalid") return { refuse: new Refuse("token が無効（期限切れ・取り消し・形だけ合う別の物）。保存していない"), limit };
      if (c.cls === "network") return { refuse: new Refuse("Anthropic につながらない。token は保存していない"), limit };
      return { refuse: new Refuse(`確かめられなかった。保存していない（${safeSnippet(c.text, token) || `終了 code ${String(out.code)}`}）`), limit };
    } finally { await dropScratch(s); }
  }

  /** 置き場を用意する。terminal の行はこの試みの置き場（A.9 と同じ。印と settings.json の写し）。 */
  async function homeFor(a: NamedAgentRecord): Promise<{ dir: string; created: boolean; switching: boolean }> {
    if (homeOfRecord(a) === "terminal") {
      const prep = await opts.store.prepareHome(a.id);
      if (prep.created) markSwitching(prep.dir);
      if (a.kind === "claude") await copyClaudeSettings(opts.store.defaultHomeFor("claude"), prep.dir);
      return { dir: prep.dir, created: prep.created, switching: true };
    }
    const d = await opts.store.ensureHome(a.id);
    if (!d) throw new Refuse("置き場を作れない");
    return { dir: d, created: false, switching: false };
  }

  async function submitClaude(a: NamedAgentRecord, token: string): Promise<{ limit: boolean }> {
    if (token.length > CLAUDE_TOKEN_MAX || !CLAUDE_TOKEN_RE.test(token)) throw new Refuse("token の形が違う");
    const exe = await exeOf(a);
    const v = await verifyClaudeWithLimit(exe, token);
    if (v.refuse) throw v.refuse;
    let h = null as Awaited<ReturnType<typeof homeFor>> | null;
    let original: string | null | undefined; // undefined = まだ触っていない、null = file が無かった
    const f = (d: string): string => join(d, "settings.json");
    try {
      try { h = await homeFor(a); } catch (e) { if (e instanceof Refuse) throw e; throw new Refuse("置き場を作れない"); }
      let cur: Record<string, unknown> = {};
      try { original = await readFile(f(h.dir), "utf8"); } catch { original = null; }
      if (original !== null) {
        try { const j = JSON.parse(original) as unknown; if (!j || typeof j !== "object" || Array.isArray(j)) throw new Error("x"); cur = j as Record<string, unknown>; } catch { original = undefined; throw new Refuse("置き場の settings.json を読めない。何も変えていない"); }
      }
      const envObj = cur.env && typeof cur.env === "object" && !Array.isArray(cur.env) ? { ...(cur.env as Record<string, unknown>) } : {};
      envObj[OAUTH_TOKEN_KEY] = token;
      try { await writeAtomic(f(h.dir), JSON.stringify({ ...cur, env: envObj }, null, 2) + "\n"); } catch { throw new Refuse("settings.json を書けない。前のログインはそのまま"); }
      // 書いた置き場で auth status（env は loginEnv。token は settings.json から claude が読む）
      const p = await opts.agentLogin.probeWith("claude", exe, loginEnv("claude", baseEnv, h.dir, ensureNoBrowser(opts.dir)));
      if (p.state !== "in") throw new Refuse("保存した token が auth status に効かなかった。前のログインに戻した");
      try { await opts.store.setLogin(a.id, { ...(h.switching ? { home: "own" as const } : {}), method: "token" }); } catch { throw new Refuse("行を更新できなかった。前のログインに戻した"); }
      if (h.switching) { finalizeOwn(h.dir); await carryClaudeTrust(opts.trust, a.id, baseEnv); }
      return { limit: v.limit };
    } catch (e) {
      // 前の token・settings.json・行・置き場を元に戻す（この試みで作った置き場は消す）
      if (h) {
        if (h.created) await rm(h.dir, { recursive: true, force: true }).catch(() => undefined);
        else if (original === null) await rm(f(h.dir), { force: true }).catch(() => undefined);
        else if (typeof original === "string") await writeAtomic(f(h.dir), original).catch(() => undefined);
      }
      throw e;
    }
  }

  /**
   * API key の確かめ（A.8 の claude と同じ考え）: 使い捨ての置き場（その key だけが auth.json に在る）で `codex exec` を 1 回。
   * 費用を小さく: 安い model・短い指示（指示の file）・web 検索・権限・環境・apps の指示を切る・sandbox は読むだけ・作業 dir は空・やり直し 0・時間切れつき。
   * 値は auth.json（stdin で codex が書いた物）からだけ codex が読む。引数・env に出さない。
   */
  async function verifyCodexKey(exe: string, s: { dir: string; config: string; home: string; work: string }, value: string): Promise<{ refuse: Refuse | null; note: string | null }> {
    const instr = join(s.dir, "verify-instructions.md");
    await writeFile(instr, "Reply with ok.\n", { mode: 0o600 });
    const env = loginEnv("codex", baseEnv, s.config, ensureNoBrowser(opts.dir));
    env.HOME = s.home;
    const q = (v: string): string => JSON.stringify(v);
    const base = ["exec", "--skip-git-repo-check", "--json", "-s", "read-only",
      "-c", 'model_provider="bantou-verify"',
      "-c", `model_providers.bantou-verify={name="OpenAI",base_url="https://api.openai.com/v1",wire_api="responses",requires_openai_auth=true,request_max_retries=0,stream_max_retries=0}`,
      "-c", "features.unbounded_connection_retries=false"];
    const small = ["-m", CODEX_VERIFY_MODEL, "-c", 'model_reasoning_effort="low"', "-c", `model_instructions_file=${q(instr)}`, "-c", 'web_search="disabled"',
      "-c", "include_permissions_instructions=false", "-c", "include_environment_context=false", "-c", "include_apps_instructions=false"];
    let out = await runChild(exe, [...base, ...small, "ok"], env, s.work, null, timeoutMs, true);
    let c = out.timedOut || out.spawnError ? null : classifyCodexExec(out.code, out.stdout);
    // 費用を小さくする設定を受けない版（turn まで行かない）: 設定を足さずにもう 1 回
    if (c?.cls === "unstarted") { out = await runChild(exe, [...base, "ok"], env, s.work, null, timeoutMs, true); c = out.timedOut || out.spawnError ? null : classifyCodexExec(out.code, out.stdout); }
    if (out.spawnError) return { refuse: new Refuse("実行 file が見つからない"), note: null };
    if (out.timedOut || !c) return { refuse: new Refuse("確認が時間切れ（30 秒）。保存していない"), note: null };
    switch (c.cls) {
      case "ok": return { refuse: null, note: null };
      case "limit": return { refuse: null, note: "使用量の上限に当たっているが、API key は有効（認証は通った）。保存した" };
      case "authed": return { refuse: null, note: "確かめの問い合わせは断られたが、API key の認証は通った。保存した" };
      case "invalid": return { refuse: new Refuse("API key が無効（期限切れ・取り消し・形だけ合う別の物）。保存していない"), note: null };
      case "forbidden": return { refuse: new Refuse("この API key では codex を使えない（権限が足りない）。保存していない"), note: null };
      case "network": return { refuse: new Refuse("OpenAI につながらない。保存していない"), note: null };
      default: return { refuse: new Refuse(`確かめられなかった。保存していない（${safeSnippet(c.text, value) || `終了 code ${String(out.code)}`}）`), note: null };
    }
  }

  async function submitCodex(a: NamedAgentRecord, value: string): Promise<{ note: string | null }> {
    if (value.length > CODEX_CREDENTIAL_MAX) throw new Refuse("値が長すぎる");
    const flag = CODEX_ACCESS_TOKEN_RE.test(value) || CODEX_PAT_RE.test(value) ? "--with-access-token" : CODEX_API_KEY_RE.test(value) ? "--with-api-key" : null;
    if (!flag) throw new Refuse(CODEX_SHAPE_REASON);
    const exe = await exeOf(a);
    if (homeOfRecord(a) === "terminal") {
      const running = opts.runningSessions?.(a.id) ?? [];
      if (running.length > 0) throw new Refuse(`動いている codex の session（${running.slice(0, 5).join(", ")}）を先に止める。会話の写しを作る間は止めておく必要が在る`);
    }
    let loginOut = "";
    const run = async (home: string): Promise<boolean> => {
      const env = loginEnv("codex", baseEnv, home, ensureNoBrowser(opts.dir));
      const r = await runChild(exe, ["login", flag], env, undefined, `${value}\n`, timeoutMs, true);
      if (r.spawnError === "missing") throw new Refuse("実行 file が見つからない");
      if (r.timedOut) throw new Refuse("確認が時間切れ（30 秒）。保存していない");
      loginOut = `${r.stdout}\n${r.stderr}`;
      if (r.code !== 0) return false;
      const p = await opts.agentLogin.probeWith("codex", exe, env);
      return p.state === "in";
    };
    // 1. 使い捨ての CODEX_HOME で先に通す（codex が auth.json を先に消す・上書きする事が在っても、本番の置き場は無傷）
    const s = await scratch();
    let note: string | null = null;
    try {
      let ok: boolean;
      try { ok = await run(s.config); } finally { /* 値の参照は run の外に残らない */ }
      // 断った理由の文は返さない（つながらないかだけを見る）
      if (!ok) throw new Refuse(codexLoginNetwork(loginOut) ? "OpenAI につながらない。保存していない。前のログインはそのまま" : "クレデンシャルが無効（codex が受け付けなかった）。保存していない。前のログインはそのまま");
      // API key は保存だけで成功と言う（codex 0.174.0 の実測）ので、1 回の短い問い合わせで確かめる。access token は login が server で確かめる
      if (flag === "--with-api-key") { const v = await verifyCodexKey(exe, s, value); if (v.refuse) throw v.refuse; note = v.note; }
    } finally { loginOut = ""; await dropScratch(s); }
    // 2. 本番の置き場。前の auth.json は memory に持ち、失敗したら書き戻す（file には残さない）
    let h = null as Awaited<ReturnType<typeof homeFor>> | null;
    let prev: Buffer | null | undefined;
    let undoCopy = null as (() => Promise<void>) | null;
    const authFile = (d: string): string => join(d, "auth.json");
    try {
      try { h = await homeFor(a); } catch (e) { if (e instanceof Refuse) throw e; throw new Refuse("置き場を作れない"); }
      try { await lstat(authFile(h.dir)); prev = await readFile(authFile(h.dir)); } catch { prev = null; }
      if (!(await run(h.dir))) throw new Refuse("クレデンシャルが無効（codex が受け付けなかった）。前のログインに戻した");
      if (h.switching) {
        try { undoCopy = (await copyCodexHome(opts.store.defaultHomeFor("codex"), h.dir)).undo; } catch (e) { throw new Refuse(e instanceof SwitchCopyError ? e.message : "codex の会話の写しを作れなかった。切り替えない"); }
      }
      try { await opts.store.setLogin(a.id, { ...(h.switching ? { home: "own" as const } : {}), method: "token" }); } catch { throw new Refuse("行を更新できなかった。前のログインに戻した"); }
      if (h.switching) finalizeOwn(h.dir);
      return { note };
    } catch (e) {
      await undoCopy?.().catch(() => undefined);
      if (h) {
        if (h.created) await rm(h.dir, { recursive: true, force: true }).catch(() => undefined);
        else if (prev === null) await rm(authFile(h.dir), { force: true }).catch(() => undefined);
        else if (prev) await writeAtomic(authFile(h.dir), prev.toString("utf8")).catch(() => undefined);
      }
      throw e;
    }
  }

  return {
    async submit(agentId, credentialRaw) {
      let value = typeof credentialRaw === "string" ? credentialRaw.trim() : "";
      const fail = (reason: string): CredentialResult => ({ ok: false, reason, agent: null });
      let slot: { end(): void } | null = null;
      try {
        if (value.length === 0) return fail("値が空");
        if (value.length > CODEX_CREDENTIAL_MAX) return fail("値が長すぎる");
        if (/\s/.test(value)) return fail("値の中に空白・改行が在る");
        const a = await opts.store.get(agentId);
        if (!a) return fail("agent が見つからない");
        // 形の検査は枠に入る前（形が違う物は問い合わせも起こさず、開始の上限も使わない）
        if (a.kind === "claude" && (value.length > CLAUDE_TOKEN_MAX || !CLAUDE_TOKEN_RE.test(value))) return fail("token の形が違う");
        if (a.kind === "codex" && !CODEX_ACCESS_TOKEN_RE.test(value) && !CODEX_PAT_RE.test(value) && !CODEX_API_KEY_RE.test(value)) return fail(CODEX_SHAPE_REASON);
        try { slot = opts.agentLogin.beginPaste(agentId); } catch (e) { return fail(e instanceof AgentLoginError ? e.message : "貼り付けを始められない"); }
        opts.agentAuth?.notify(agentId);
        let note: string | null = null;
        if (a.kind === "claude") {
          const r = await submitClaude(a, value);
          if (r.limit) note = "使用量の上限に当たっているが、token は有効（認証は通った）。保存した";
        } else note = (await submitCodex(a, value)).note;
        opts.agentLogin.forgetAgentLoginCheck?.(agentId);
        opts.agentAuth?.clearAuthFailed(agentId, "login");
        slot.end();
        slot = null;
        opts.agentAuth?.invalidate(agentId);
        opts.agentAuth?.notify(agentId);
        const row = await opts.store.get(agentId);
        return { ok: true, reason: note, agent: row };
      } catch (e) {
        // 例外の文は使わない（値が入りうる）。固定の語だけ返す
        return fail(e instanceof Refuse ? e.message : "貼り付けを処理できなかった。保存していない");
      } finally {
        value = "";
        if (slot) { slot.end(); opts.agentAuth?.notify(agentId); }
      }
    },
  };
}
