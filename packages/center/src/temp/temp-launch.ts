/**
 * main の claude 起動（型付き option・環境・MCP）を、一時チャット（sub）の物に変える純粋な関数。
 * 同じにする: model・作業 dir・追加の指示・plugin・利用者の MCP。
 * 変える: 新しい session id、resume 系を外す、書く道具を禁止、permission は center が答える形に固定、
 *   bantou の MCP は役割 sub の token、messenger は登録しない、外部記憶は読む側だけ、会話の記録を書かない。
 * 入力は ClaudeLaunchOptions。sub の option を返し、argv は出力境界でだけ作る。
 */
import { randomUUID } from "node:crypto";
import { addTempClaudeSessionId } from "../conversation/history-import.js";
import { gateHookEntry, type GateHookConfig } from "./tool-gate.js";
import { knowsSkillShellSetting } from "./slash.js";
import { mainOf, tempKey } from "./types.js";
import type { ClaudeLaunchOptions } from "../agents/launch-options.js";

/** 禁止する道具（--disallowedTools）。MultiEdit は NotebookEdit と同じ扱い。mcp__bantou-messenger と外部記憶の書く側も。 */
export const TEMP_DISALLOWED_TOOLS: readonly string[] = ["Edit", "MultiEdit", "Write", "NotebookEdit", "mcp__bantou-messenger", "mcp__memory__event"];

/** env から外す key（permission を飛ばす道・messenger の登録）。 */
const DANGEROUS_ENV = /(SKIP_PERMISSION|BYPASS|DANGEROUS|PERMISSION_MODE|ACCEPT_EDITS|AUTO_MODE|ALLOWED_TOOLS|IS_SANDBOX|MESSENGER|REMOTE_CONTROL|RESUME|CONTINUE|SESSION_ID)/i;

/** main の秘密らしい env の名前。claude が動くのに要る物（認証・proxy・PATH・HOME）は下の KEEP で残す。 */
const SECRET_ENV = /(TOKEN|SECRET|PASSW|CREDENTIAL|PRIVATE|APIKEY|API_KEY|_KEY$|^KEY$|AUTH|COOKIE|SESSION_ID)/i;
const KEEP_ENV = /^(ANTHROPIC_(API_KEY|AUTH_TOKEN|BASE_URL|MODEL|[A-Z_]*)|CLAUDE_CODE_[A-Z_]*|CLAUDE_CONFIG_DIR|AWS_(ACCESS_KEY_ID|SECRET_ACCESS_KEY|SESSION_TOKEN|PROFILE|REGION|DEFAULT_REGION)|GOOGLE_APPLICATION_CREDENTIALS|(HTTPS?|ALL|NO)_PROXY|(https?|all|no)_proxy)$/;
/** 一時チャットで MCP の接続を待つ上限（claude の env MCP_TIMEOUT）。 */
export const TEMP_MCP_TIMEOUT_MS = 8000;

/** sub の system 指示（日本語）。 */
export function tempSystemPrompt(session: string): string {
  return [
    `あなたは session「${session}」の一時チャット。main の cap の代わりに利用者の問いに答える。`,
    "できるのは読む・調べる・状況を見る事だけで、file・設定・リモート・外の service を変える作業はしない。",
    "頼まれた変更は、main へ渡す文にまとめる。",
    "main の直近の会話は道具 main_conversation で読む。",
    "send_to_main は、利用者が main へ送るよう頼んだ時だけ使う（1 回に 1 つ）。",
    "この会話は閉じると残らない。",
    "cap の system の指示の中の「worker に指示する」「方針を決める」の類の役目は、main の物で、あなたの物ではない。",
  ].join("\n");
}

/**
 * main 用の状態の hook（`<center> hook --url <center>/sessions/<name>/hook`）か。一時チャットの token では 401 になるので外す。
 * 関門の hook（temp-gate-hook）・利用者の hook・plugin の hook は対象でない。
 */
const MAIN_STATE_HOOK = /(^|[\s'"])hook['"]?\s+['"]?--url['"]?\s+['"]?https?:\/\/[^\s'"]*\/sessions\/[^\s'"]*\/hook['"]?\s*$/;
export const isMainStateHook = (command: unknown): boolean => typeof command === "string" && MAIN_STATE_HOOK.test(command);

/** hooks から center の状態の hook だけを外す。空になった entry・event は消す。他は触らない。 */
export function dropMainStateHooks(hooks: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [ev, list] of Object.entries(hooks)) {
    if (!Array.isArray(list)) {
      out[ev] = list;
      continue;
    }
    const kept: unknown[] = [];
    for (const entry of list) {
      const hs = typeof entry === "object" && entry !== null ? (entry as { hooks?: unknown }).hooks : undefined;
      if (!Array.isArray(hs)) {
        kept.push(entry);
        continue;
      }
      const rest = hs.filter((x) => !(typeof x === "object" && x !== null && isMainStateHook((x as { command?: unknown }).command)));
      if (rest.length === hs.length) kept.push(entry);
      else if (rest.length > 0) kept.push({ ...(entry as object), hooks: rest });
    }
    if (kept.length > 0) out[ev] = kept;
  }
  return out;
}

/** settings（object）を sub 向けに直す。入力は書き換えない。 */
export function tempSettingsOf(s: Record<string, unknown>, gate?: GateHookConfig, session?: string, wrapped?: boolean): Record<string, unknown> {
  const o = { ...s };
  const p = typeof o.permissions === "object" && o.permissions !== null && !Array.isArray(o.permissions) ? { ...(o.permissions as Record<string, unknown>) } : {};
  delete p.allow; // allow 規則は center の判定（can_use_tool）を飛ばす
  delete p.defaultMode;
  p.disableBypassPermissionsMode = "disable";
  o.permissions = p;
  delete o.skipDangerousModePermissionPrompt;
  delete o.statusLine;
  // skill・slash command の中の !`cmd` は PreToolUse の hook を通らずに走るので、止める設定を固定する（利用者の値で上書きしない）
  o.disableSkillShellExecution = true;
  // 外側の壁で包む時だけ、claude 自身の sandbox を切る（入れ子になると Bash が全部失敗する。外の壁の方が狭いので緩くならない）
  if (wrapped) o.sandbox = { enabled: false };
  if (typeof o.hooks === "object" && o.hooks !== null && !Array.isArray(o.hooks)) {
    const kept = dropMainStateHooks(o.hooks as Record<string, unknown>);
    if (Object.keys(kept).length > 0) o.hooks = kept;
    else delete o.hooks;
  }
  if (gate) {
    // 関門: 全部の道具の PreToolUse。--settings は user・project・local の設定より強いので、disableAllHooks を false に固定する。
    o.disableAllHooks = false;
    // 利用者の設定の env が BANTOU_* を上書きして関門の行き先を変える道を塞ぐ（関門の値で固定する）
    const env = typeof o.env === "object" && o.env !== null && !Array.isArray(o.env) ? { ...(o.env as Record<string, unknown>) } : {};
    for (const k of Object.keys(env)) if (/^BANTOU_/i.test(k)) delete env[k];
    env.BANTOU_TEMP_GATE_URL = gate.url;
    if (session !== undefined) env.BANTOU_TEMP_GATE_KEY = tempKey(session);
    o.env = env;
    delete o.allowManagedHooksOnly;
    const h = typeof o.hooks === "object" && o.hooks !== null && !Array.isArray(o.hooks) ? { ...(o.hooks as Record<string, unknown>) } : {};
    const pre = Array.isArray(h.PreToolUse) ? h.PreToolUse : [];
    h.PreToolUse = [gateHookEntry(gate), ...pre];
    o.hooks = h;
  }
  return o;
}

/** MCP の定義（object）を sub 向けに直す。入力は書き換えない。 */
export function tempMcpConfigOf(c: Record<string, unknown>, session: string): Record<string, unknown> {
  const o = { ...c };
  const src = o.mcpServers;
  if (typeof src !== "object" || src === null || Array.isArray(src)) return o;
  const servers: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(src as Record<string, unknown>)) {
    if (/messenger/i.test(k)) continue;
    if (k === "bantou" && typeof v === "object" && v !== null) {
      const d = v as Record<string, unknown>;
      const h = typeof d.headers === "object" && d.headers !== null ? { ...(d.headers as Record<string, string>) } : {};
      h.Authorization = "Bearer ${BANTOU_SESSION_TOKEN}";
      h["X-Bantou-Session"] = session;
      servers[k] = { ...d, headers: h };
    } else servers[k] = v;
  }
  o.mcpServers = servers;
  return o;
}

/** MCP の定義の文字列が `${NAME}` で参照する env の名前（型付きの道。argv は見ない）。 */
const mcpRefsOfText = (v: string | undefined): Set<string> => {
  const out = new Set<string>();
  if (v) for (const m of v.matchAll(/\$\{?([A-Za-z_][A-Za-z0-9_]*)/g)) out.add(m[1]);
  return out;
};

/** main の env を sub の env にする（秘密・permission を飛ばす道を外し、役割 sub の token・MCP の上限・関門の行き先を入れる）。argv は参照しない。 */
function tempEnvOf(mainEnv: NodeJS.ProcessEnv, refs: Set<string>, input: { session: string; subToken: string; gate?: GateHookConfig }, notes: string[]): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(mainEnv)) {
    if (k === "BANTOU_SESSION_TOKEN") continue;
    if (!refs.has(k) && (k.startsWith("BANTOU_") || (SECRET_ENV.test(k) && !KEEP_ENV.test(k)))) {
      notes.push(`外した env: ${k}`);
      continue;
    }
    if (DANGEROUS_ENV.test(k)) {
      notes.push(`外した env: ${k}`);
      continue;
    }
    env[k] = v;
  }
  env.BANTOU_SESSION_TOKEN = input.subToken;
  // つながらない MCP が在ると、最初の答えが MCP の接続の上限（claude の既定は 30 秒）まで待たされる（実測）。一時チャットでは短くする
  const mcpMs = Number(env.MCP_TIMEOUT);
  env.MCP_TIMEOUT = String(mcpMs > 0 && mcpMs < TEMP_MCP_TIMEOUT_MS ? mcpMs : TEMP_MCP_TIMEOUT_MS);
  if (input.gate) {
    env.BANTOU_TEMP_GATE_URL = input.gate.url;
    env.BANTOU_TEMP_GATE_KEY = tempKey(input.session);
  }
  return env;
}

/** sub の claude の型付きの起動 option（Issue #126）。argv へは tempExtraArgsOf と stream の部品が 1 回だけ直す。 */
export interface TempClaudeOptions {
  permissionMode: "default";
  model?: string;
  appendSystemPrompt: string;
  pluginDirs?: string[];
  mcpConfig?: Record<string, unknown>;
  settings?: Record<string, unknown>;
  /** 新しい claude の session id（--session-id）。会話の記録は書かない（--no-session-persistence を必ず付ける）。 */
  sessionId: string;
  /** 禁止の道具（--disallowedTools）。 */
  disallowedTools: string[];
}

export interface TempLaunchOfInput {
  /** main の session 名 */
  session: string;
  /** 役割 sub の token（作業 C の issueTemp が発行）。BANTOU_SESSION_TOKEN に入る。 */
  subToken: string;
  /** 新しい claude の session id。省略時は乱数。 */
  claudeSessionId?: string;
  /** PreToolUse の関門（第一の関門）。起動の時は必須（省略は test 用: 関門 hook が付かない）。 */
  gate?: GateHookConfig;
  /** 起動する claude の版。渡した時、disableSkillShellExecution を知らない版（分からない版も）では Skill を禁止する。省略時は検査しない（test 用）。 */
  claudeVersion?: string | null;
  /** 外側の壁（macOS の sandbox-exec）で claude を包む時 true。claude 自身の sandbox を切る（入れ子で Bash が全部失敗するため）。 */
  wrapped?: boolean;
  /** main の起動（型付きの option。argv は受け取らない）。 */
  main: { command: string; env: NodeJS.ProcessEnv; cwd: string; options: ClaudeLaunchOptions };
}

export interface TempClaudeLaunch {
  command: string;
  env: NodeJS.ProcessEnv;
  cwd: string;
  claudeSessionId: string;
  options: TempClaudeOptions;
  /** 外した・直した物の説明（log 用。値は含めない）。 */
  notes: string[];
}

/**
 * main の型付きの起動 option から、一時チャット（sub）の起動を作る（Issue #126。argv は読まない）。
 * 旧 argv 実装との一致は試験専用 oracle に対する parity test で固定する。
 */
export function buildTempLaunchOf(input: TempLaunchOfInput): TempClaudeLaunch {
  if (mainOf(input.session) !== undefined || input.session.includes("#")) throw new Error("main の session 名が不正");
  const id = input.claudeSessionId ?? randomUUID();
  const notes: string[] = [];
  const m = input.main.options;
  // main の option と中身を共有しないよう、JSON に出る形の写しを直す（argv に載せた時と同じ値になる）
  const mcpText = m.mcpConfig ? JSON.stringify(m.mcpConfig) : undefined;
  const mainSettings = m.settings ? (JSON.parse(JSON.stringify(m.settings)) as Record<string, unknown>) : undefined;
  const settings = mainSettings ? tempSettingsOf(mainSettings, input.gate, input.session, input.wrapped) : input.gate ? tempSettingsOf({}, input.gate, input.session, input.wrapped) : undefined;
  const mcpConfig = mcpText === undefined ? undefined : tempMcpConfigOf(JSON.parse(mcpText) as Record<string, unknown>, input.session);
  const sub = tempSystemPrompt(input.session);
  const options: TempClaudeOptions = {
    permissionMode: "default",
    ...(m.model ? { model: m.model } : {}),
    appendSystemPrompt: m.appendSystemPrompt ? `${m.appendSystemPrompt}\n\n${sub}` : sub,
    ...(m.pluginDirs?.length ? { pluginDirs: [...m.pluginDirs] } : {}),
    ...(mcpConfig ? { mcpConfig } : {}),
    ...(settings ? { settings } : {}),
    sessionId: id,
    disallowedTools: [...new Set([...TEMP_DISALLOWED_TOOLS, ...(input.claudeVersion !== undefined && !knowsSkillShellSetting(input.claudeVersion) ? ["Skill"] : [])])],
  };
  const env = tempEnvOf(input.main.env, mcpRefsOfText(mcpText), input, notes);
  addTempClaudeSessionId(id);
  return { command: input.main.command, env, cwd: input.main.cwd, claudeSessionId: id, options, notes };
}

/** stream の形（buildClaudeStreamArgs）で表せない引数。plugin の prefixArgs として渡す。 */
export function tempExtraArgsOf(o: TempClaudeOptions): string[] {
  return ["--session-id", o.sessionId, "--no-session-persistence", "--disallowedTools", ...o.disallowedTools];
}

/** sub の起動 option → claude の argv（最後に 1 回だけ作る。並びは旧実装との parity test で固定）。test が使う（本番の argv は plugin が同じ部品から作る）。 */
export function tempArgsOf(o: TempClaudeOptions): string[] {
  return [
    "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages",
    "--permission-prompt-tool", "stdio",
    "--permission-mode", o.permissionMode,
    ...tempExtraArgsOf(o),
    "--append-system-prompt", o.appendSystemPrompt,
    ...(o.model ? ["--model", o.model] : []),
    ...(o.pluginDirs ?? []).flatMap((d) => ["--plugin-dir", d]),
    ...(o.mcpConfig ? ["--mcp-config", JSON.stringify(o.mcpConfig)] : []),
    ...(o.settings ? ["--settings", JSON.stringify(o.settings)] : []),
  ];
}

/**
 * 起動の option に危ない物が残っていないかの検査（受理時の二重の確認）。問題の説明の配列（空 = 安全）。
 * 型付きの option を直接見る（Issue #126: 作った argv・JSON 文字列は読み直さない）。説明の語は旧 checkTempArgs と同じ。
 * 旧検査が argv で見ていた --resume・--allowedTools などは、option に載せる field が無いので argv に出ない（test で固定）。
 */
export function checkTempOptions(o: TempClaudeOptions): string[] {
  const bad: string[] = [];
  if ((o.permissionMode as string) !== "default") bad.push("--permission-mode");
  const st = o.settings as { disableAllHooks?: unknown; disableSkillShellExecution?: unknown; hooks?: { PreToolUse?: { matcher?: string; hooks?: { command?: string }[] }[] } } | undefined;
  if (st) {
    try {
      if (st.disableSkillShellExecution !== true) bad.push("disableSkillShellExecution");
      if (st.disableAllHooks !== false || !st.hooks?.PreToolUse?.some((e) => e.matcher === "*" && e.hooks?.some((x) => /gate-hook/.test(x.command ?? "")))) bad.push("gate-hook");
    } catch {
      bad.push("gate-hook");
    }
  } else bad.push("gate-hook");
  const tools: readonly unknown[] = Array.isArray(o.disallowedTools) ? o.disallowedTools : [];
  for (const t of ["Edit", "Write", "NotebookEdit"]) if (!tools.includes(t)) bad.push(`disallowed:${t}`);
  return bad;
}
