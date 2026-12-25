/** Issue #126: 編集前の argv 実装を凍結した試験専用 oracle。src から import しない。 */
/**
 * main の claude 起動（引数・環境・MCP）を、一時チャット（sub）の物に変える純粋な関数。
 * 同じにする: model・effort・agent・作業 dir・追加の指示・利用者の MCP・その他の引数。
 * 変える: 新しい session id、resume 系を外す、書く道具を禁止、permission は center が答える形に固定、
 *   bantou の MCP は役割 sub の token、messenger は登録しない、外部記憶は読む側だけ、会話の記録を書かない。
 * 入力の args は stream の形（buildClaudeStreamArgs）でも TUI の形（buildClaudeArgs）でもよい。出力は常に stream の形。
 */
import { randomUUID } from "node:crypto";
import { addTempClaudeSessionId } from "../../src/conversation/history-import.js";
import { gateHookEntry, type GateHookConfig } from "../../src/temp/tool-gate.js";
import { knowsSkillShellSetting } from "../../src/temp/slash.js";
import { mainOf, tempKey } from "../../src/temp/types.js";

export interface MainLaunch {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  cwd: string;
}

export interface TempLaunchInput {
  /** main の session 名 */
  session: string;
  main: MainLaunch;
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
}

export interface TempLaunch extends MainLaunch {
  claudeSessionId: string;
  /** 外した・直した物の説明（log 用。値は含めない）。 */
  notes: string[];
}

/** 禁止する道具（--disallowedTools）。MultiEdit は NotebookEdit と同じ扱い。mcp__bantou-messenger と外部記憶の書く側も。 */
export const TEMP_DISALLOWED_TOOLS: readonly string[] = ["Edit", "MultiEdit", "Write", "NotebookEdit", "mcp__bantou-messenger", "mcp__memory__event"];

/** 値を 1 つ取る flag のうち、sub では外す物。 */
const DROP_WITH_VALUE = new Set([
  "--resume", "-r", "--session-id", "--permission-mode", "--permission-prompt-tool", "--permission-prompts",
  "--name", "-n", "--input-format", "--output-format", "--fork-from", "--from-pr",
]);
/** 値を持たない flag のうち、sub では外す物。 */
const DROP_BOOL = new Set([
  "--continue", "-c", "--fork-session", "--dangerously-skip-permissions", "--allow-dangerously-skip-permissions",
  "--verbose", "--include-partial-messages", "-p", "--print", "--no-session-persistence", "--bare",
]);
/** 値が省略できる flag（次が flag でなければ値を食う）。 */
const DROP_OPTIONAL_VALUE = new Set(["--remote-control", "--rc"]);
/** 値が複数の flag（次の flag まで食う）。disallowed は作り直す。allowed は外す（allow 規則が center の判定を飛ばすため）。 */
const DROP_VARIADIC = new Set(["--disallowedTools", "--disallowed-tools", "--allowedTools", "--allowed-tools"]);

/** env から外す key（permission を飛ばす道・messenger の登録）。 */
const DANGEROUS_ENV = /(SKIP_PERMISSION|BYPASS|DANGEROUS|PERMISSION_MODE|ACCEPT_EDITS|AUTO_MODE|ALLOWED_TOOLS|IS_SANDBOX|MESSENGER|REMOTE_CONTROL|RESUME|CONTINUE|SESSION_ID)/i;

/** main の秘密らしい env の名前。claude が動くのに要る物（認証・proxy・PATH・HOME）は下の KEEP で残す。 */
const SECRET_ENV = /(TOKEN|SECRET|PASSW|CREDENTIAL|PRIVATE|APIKEY|API_KEY|_KEY$|^KEY$|AUTH|COOKIE|SESSION_ID)/i;
const KEEP_ENV = /^(ANTHROPIC_(API_KEY|AUTH_TOKEN|BASE_URL|MODEL|[A-Z_]*)|CLAUDE_CODE_[A-Z_]*|CLAUDE_CONFIG_DIR|AWS_(ACCESS_KEY_ID|SECRET_ACCESS_KEY|SESSION_TOKEN|PROFILE|REGION|DEFAULT_REGION)|GOOGLE_APPLICATION_CREDENTIALS|(HTTPS?|ALL|NO)_PROXY|(https?|all|no)_proxy)$/;
/** mcp-config が `${NAME}` で参照する env の名前。 */
const mcpRefs = (args: readonly string[]): Set<string> => {
  const out = new Set<string>();
  for (let i = 0; i < args.length; i++) {
    const t = args[i];
    const v = t === "--mcp-config" ? args[i + 1] : t.startsWith("--mcp-config=") ? t.slice(13) : undefined;
    if (v) for (const m of v.matchAll(/\$\{?([A-Za-z_][A-Za-z0-9_]*)/g)) out.add(m[1]);
  }
  return out;
};

/** 一時チャットで MCP の接続を待つ上限（claude の env MCP_TIMEOUT）。 */
export const TEMP_MCP_TIMEOUT_MS = 8000;

const isFlag = (s: string | undefined): boolean => s !== undefined && s.startsWith("-") && s.length > 1;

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

/** --settings の JSON を sub 向けに直す。許可の規則・既定の mode・bypass の道を外す。JSON でなければ undefined（外す）。 */
export function tempSettings(value: string, gate?: GateHookConfig, session?: string, wrapped?: boolean): string | undefined {
  let s: unknown;
  try {
    s = JSON.parse(value);
  } catch {
    return undefined;
  }
  if (typeof s !== "object" || s === null || Array.isArray(s)) return undefined;
  const o = { ...(s as Record<string, unknown>) };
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
  return JSON.stringify(o);
}

/** --mcp-config の JSON を sub 向けに直す。messenger を外す。bantou は Authorization を env の token 参照のまま（実値は env）。 */
export function tempMcpConfig(value: string, session: string): string | undefined {
  let c: unknown;
  try {
    c = JSON.parse(value);
  } catch {
    return undefined;
  }
  if (typeof c !== "object" || c === null || Array.isArray(c)) return undefined;
  const o = { ...(c as Record<string, unknown>) };
  const src = o.mcpServers;
  if (typeof src !== "object" || src === null || Array.isArray(src)) return JSON.stringify(o);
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
  return JSON.stringify(o);
}

export function buildTempLaunch(input: TempLaunchInput): TempLaunch {
  if (mainOf(input.session) !== undefined || input.session.includes("#")) throw new Error("main の session 名が不正");
  const id = input.claudeSessionId ?? randomUUID();
  const notes: string[] = [];
  const rest: string[] = [];
  let sysPrompt: string | undefined;
  let sawSettings = false;
  const userDisallowed: string[] = [];
  const a = input.main.args;
  for (let i = 0; i < a.length; i++) {
    const t = a[i];
    if (t === "--") {
      notes.push("起動の指示（-- 以降）を外した");
      break;
    }
    const eq = t.startsWith("--") ? t.indexOf("=") : -1;
    const name = eq > 0 ? t.slice(0, eq) : t;
    const inlineVal = eq > 0 ? t.slice(eq + 1) : undefined;
    if (DROP_BOOL.has(name)) {
      notes.push(`外した: ${name}`);
      continue;
    }
    if (DROP_WITH_VALUE.has(name)) {
      if (inlineVal === undefined) i++;
      notes.push(`外した: ${name}`);
      continue;
    }
    if (DROP_OPTIONAL_VALUE.has(name)) {
      if (inlineVal === undefined && !isFlag(a[i + 1]) && a[i + 1] !== "--") i++;
      notes.push(`外した: ${name}`);
      continue;
    }
    if (DROP_VARIADIC.has(name)) {
      const dis = name.toLowerCase().includes("disallowed");
      if (inlineVal !== undefined) {
        if (dis) userDisallowed.push(inlineVal);
      } else
        while (i + 1 < a.length && !isFlag(a[i + 1]) && a[i + 1] !== "--") {
          i++;
          if (dis) userDisallowed.push(a[i]);
        }
      notes.push(`作り直した: ${name}`);
      continue;
    }
    if (name === "--append-system-prompt") {
      const v = inlineVal ?? a[++i];
      if (v !== undefined) sysPrompt = sysPrompt === undefined ? v : `${sysPrompt}\n\n${v}`;
      continue;
    }
    if (name === "--settings") {
      const v = inlineVal ?? a[++i];
      const s = v === undefined ? undefined : tempSettings(v, input.gate, input.session, input.wrapped);
      if (s === undefined) notes.push("外した: --settings（JSON でない）");
      else rest.push("--settings", s);
      sawSettings = true;
      continue;
    }
    if (name === "--mcp-config") {
      const v = inlineVal ?? a[++i];
      const s = v === undefined ? undefined : tempMcpConfig(v, input.session);
      if (s === undefined) notes.push("外した: --mcp-config（JSON でない）");
      else rest.push("--mcp-config", s);
      continue;
    }
    rest.push(t);
  }
  if (!sawSettings && input.gate) rest.push("--settings", tempSettings("{}", input.gate, input.session, input.wrapped) as string);
  const args = [
    "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages",
    "--permission-prompt-tool", "stdio",
    "--permission-mode", "default",
    "--session-id", id,
    "--no-session-persistence",
    "--disallowedTools", ...new Set([...TEMP_DISALLOWED_TOOLS, ...(input.claudeVersion !== undefined && !knowsSkillShellSetting(input.claudeVersion) ? ["Skill"] : []), ...userDisallowed]),
    "--append-system-prompt", sysPrompt === undefined ? tempSystemPrompt(input.session) : `${sysPrompt}\n\n${tempSystemPrompt(input.session)}`,
    ...rest,
  ];
  const env: NodeJS.ProcessEnv = {};
  const refs = mcpRefs(input.main.args);
  for (const [k, v] of Object.entries(input.main.env)) {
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
  addTempClaudeSessionId(id);
  return { command: input.main.command, args, env, cwd: input.main.cwd, claudeSessionId: id, notes };
}

/** 起動の引数に危ない物が残っていないかの検査（受理時の二重の確認）。問題の説明の配列（空 = 安全）。 */
export function checkTempArgs(args: readonly string[]): string[] {
  const bad: string[] = [];
  const has = (n: string) => args.some((x) => x === n || x.startsWith(`${n}=`));
  for (const f of ["--dangerously-skip-permissions", "--allow-dangerously-skip-permissions", "--resume", "-r", "--continue", "-c", "--fork-session", "--remote-control", "--rc", "--allowedTools", "--allowed-tools"]) if (has(f)) bad.push(f);
  const pm = args.flatMap((x, i) => (x === "--permission-mode" ? [args[i + 1]] : []));
  if (pm.length !== 1 || pm[0] !== "default") bad.push("--permission-mode");
  const pt = args.flatMap((x, i) => (x === "--permission-prompt-tool" ? [args[i + 1]] : []));
  if (pt.length !== 1 || pt[0] !== "stdio") bad.push("--permission-prompt-tool");
  const di = args.indexOf("--disallowedTools");
  const si = args.indexOf("--settings");
  if (si >= 0) {
    try {
      const st = JSON.parse(args[si + 1]) as { disableAllHooks?: unknown; disableSkillShellExecution?: unknown; hooks?: { PreToolUse?: { matcher?: string; hooks?: { command?: string }[] }[] } };
      if (st.disableSkillShellExecution !== true) bad.push("disableSkillShellExecution");
      if (st.disableAllHooks !== false || !st.hooks?.PreToolUse?.some((e) => e.matcher === "*" && e.hooks?.some((x) => /gate-hook/.test(x.command ?? "")))) bad.push("gate-hook");
    } catch {
      bad.push("gate-hook");
    }
  } else bad.push("gate-hook");
  for (const t of ["Edit", "Write", "NotebookEdit"]) if (di < 0 || !args.slice(di + 1).includes(t)) bad.push(`disallowed:${t}`);
  return bad;
}

const HANDLED_BOOL = new Set(["-p", "--verbose", "--include-partial-messages"]);
const HANDLED_VAL = new Set(["--input-format", "--output-format", "--permission-prompt-tool", "--permission-mode", "--model", "--append-system-prompt", "--plugin-dir", "--mcp-config", "--settings"]);

/** stream の起動の形（buildClaudeStreamArgs）で表せない引数（--session-id・--disallowedTools など）を、そのまま前置きの引数にする。 */
export function extraArgsOf(args: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (HANDLED_BOOL.has(a)) continue;
    if (HANDLED_VAL.has(a)) {
      i++;
      continue;
    }
    out.push(a);
  }
  return out;
}

/** --mcp-config の bantou の header（X-Bantou-Session）を、一時チャットの鍵にする（窓口は鍵で役割を決める）。 */
export function withKeyHeader(args: string[], key: string): string[] {
  const i = args.indexOf("--mcp-config");
  if (i < 0 || args[i + 1] === undefined) return args;
  try {
    const c = JSON.parse(args[i + 1]) as { mcpServers?: Record<string, { headers?: Record<string, string> }> };
    const b = c.mcpServers?.bantou;
    if (b) b.headers = { ...(b.headers ?? {}), "X-Bantou-Session": key };
    const out = [...args];
    out[i + 1] = JSON.stringify(c);
    return out;
  } catch {
    return args;
  }
}

/** --append-system-prompt の終わりに 1 文足す。 */
export function withNote(args: string[], note: string): string[] {
  const i = args.indexOf("--append-system-prompt");
  if (i < 0 || args[i + 1] === undefined) return args;
  const out = [...args];
  out[i + 1] = `${args[i + 1]}\n${note}`;
  return out;
}


export function pinSettingsEnv(args: string[], env: Record<string, string>): string[] {
  const i = args.indexOf("--settings");
  if (i < 0 || args[i + 1] === undefined) return args;
  try {
    const s = JSON.parse(args[i + 1]) as Record<string, unknown>;
    const cur = typeof s.env === "object" && s.env !== null && !Array.isArray(s.env) ? (s.env as Record<string, unknown>) : {};
    const out = [...args];
    out[i + 1] = JSON.stringify({ ...s, env: { ...cur, ...env } });
    return out;
  } catch {
    return args;
  }
}


export const pluginDirsOf = (args: readonly string[]): string[] => args.flatMap((a, i) => (a === "--plugin-dir" && args[i + 1] !== undefined ? [args[i + 1]!] : []));

/** `--plugin-dir` を写しに替える。写しの無い物は外す。 */
export function withPluginCopies(args: readonly string[], map: Map<string, string>): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] !== "--plugin-dir" || args[i + 1] === undefined) {
      out.push(args[i]!);
      continue;
    }
    const to = map.get(args[++i]!);
    if (to !== undefined) out.push("--plugin-dir", to);
  }
  return out;
}
