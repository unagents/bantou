import { chmod, open, readFile, realpath, rename, stat, unlink } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { isValidPluginId } from "@agent-hand/bantou-protocol";

export const DEFAULT_BROKER = {
  port: 7901,
  bind: "127.0.0.1",
  discovery: "on",
  token: "",
} as const;

/** worker の bash 道具の受け口（MCP）。既定は固定 port（worker は server の再起動をまたいで生きうるので、変わらない値にする）。 */
export const DEFAULT_MCP = {
  port: 7902,
  bind: "127.0.0.1",
} as const;

/**
 * 自己更新。spec は取得元（{version} を版に置き換えて npx の --package に渡す）。
 * checkIntervalMs は最新版を見る間隔、maxWaitMs は動いている worker を待つ上限（越えたら残りを止めて進む。既定は claude の 1 run の上限と同じ 30 分）。
 */
export const DEFAULT_UPDATE = {
  spec: "bantou@{version}",
  checkIntervalMs: 600_000,
  maxWaitMs: 1_800_000,
} as const;

/** 名前の prefix（英小文字・数字 1〜16 文字）。 */
export const NAME_PREFIX_PATTERN = /^[a-z0-9]{1,16}$/;

/** `claude --permission-mode` の選択肢。 */
export const PERMISSION_MODES = [
  "acceptEdits",
  "auto",
  "bypassPermissions",
  "manual",
  "dontAsk",
  "plan",
] as const;

/** この host の CPU 数。 */
export const availableCpus = (): number => availableParallelism();

/** 同時に動かす worker の数の既定（CPU 数に依らない固定値）。 */
export const DEFAULT_MAX_PARALLEL = 6;
/** 同時に動かす worker の数の上限（config.json と center からの指示の両方）。 */
export const MAX_PARALLEL_LIMIT = 32;

/** session.maxParallel に置ける値か（1〜32 の整数）。 */
export function isValidMaxParallel(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= MAX_PARALLEL_LIMIT;
}

export const DEFAULT_SESSION = {
  claude: "claude",
  permissionMode: "auto",
  timeoutMs: 1_800_000,
  allowedTools: [] as string[],
  disallowedTools: [] as string[],
  extraArgs: [] as string[],
  capBashSandbox: false,
  env: {} as Record<string, string>,
};

export interface SessionConfig {
  /** claude 実行ファイル。 */
  claude: string;
  /** `--permission-mode` に渡す値。 */
  permissionMode: string;
  /** 1 回の実行の打ち切り時間（ms）。 */
  timeoutMs: number;
  /** 空でなければ `--allowedTools`。 */
  allowedTools: string[];
  /** 空でなければ `--disallowedTools`。 */
  disallowedTools: string[];
  /** `--` の前にそのまま付ける追加引数。 */
  extraArgs: string[];
  /** true なら worker の `claude -p` の Bash sandbox を claude の設定のまま（有効だと、sandbox 下の Bash が起動した子は、その Bash を持つ claude の終了で消える。server が cap を起こしていた時の実測で、worker では未計測）。false（既定）は `--settings` に `{"sandbox":{"enabled":false}}` を入れて切る。どちらでも `--settings` に remember の plugin を切る enabledPlugins が入る。 */
  capBashSandbox: boolean;
  /** 同時に動かす worker の数（reply の起こし直しも数える）。効いている値（config.json の値、無ければ既定 6）。 */
  maxParallel: number;
  /** config.json の session.maxParallel（無ければ null）。 */
  maxParallelSetting?: number | null;
  /** spawn する claude に追加で渡す環境変数。自身の環境変数に上書きで合成する。 */
  env: Record<string, string>;
}

/** server が組む MCP の名前（追加の道具は同名にできない）。 */
export const RESERVED_MCP_NAMES = ["bantou", "openspec"] as const;

export type ExtraMcpTarget = "cap" | "worker";

/** 追加の stdio MCP の道具（手元で動く物）。鍵を要する接続は扱わない。 */
export interface ExtraMcpServer {
  command: string;
  args: string[];
  env: Record<string, string>;
  /** 載せる側。省略は両方。 */
  targets: ExtraMcpTarget[];
}

export interface Config {
  /** workspace フォルダの絶対パス。 */
  workspace: string;
  /** 内蔵 messenger broker の設定。 */
  broker: { port: number; bind: string; discovery: "on" | "off"; token: string };
  /** worker の bash 道具の受け口（MCP over HTTP、/mcp）。 */
  mcp: { port: number; bind: string };
  /** headless 実行（claude -p）の設定。 */
  session: SessionConfig;
  /** 自己更新の設定。 */
  update: { spec: string; checkIntervalMs: number; maxWaitMs: number };
  /** agent-messenger に登録する名前の prefix。起動 option --name-prefix が優先。 */
  namePrefix?: string;
  /** worker に載せる追加の stdio MCP。name → 定義。 */
  extraMcp?: Record<string, ExtraMcpServer>;
  /** openspec-mcp の URL（http）。無ければ worker の mcp-config に openspec を足さない。 */
  openspecUrl?: string;
  /** この server が動かしてよい agent（plugin id）。既定は ["claude"]。Codex・JAI はここに書いた時だけ動く（center からは変えられない）。 */
  agents?: { allowed: string[] };
}

export const DEFAULT_AGENTS_ALLOWED: readonly string[] = ["claude"];

function parseAgents(v: unknown, path: string): Config["agents"] {
  if (v === undefined) return { allowed: [...DEFAULT_AGENTS_ALLOWED] };
  if (!isRecord(v)) throw new Error(`config の agents はオブジェクト: ${path}`);
  const a = v.allowed ?? DEFAULT_AGENTS_ALLOWED;
  if (!Array.isArray(a) || a.length > 16 || !a.every((x) => isValidPluginId(x))) {
    throw new Error(`config の agents.allowed は plugin id（英小文字で始まる a-z0-9-）の配列: ${path}`);
  }
  return { allowed: [...new Set(a as string[])] };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function parseBroker(v: unknown, path: string): Config["broker"] {
  if (v === undefined) return { ...DEFAULT_BROKER };
  if (!isRecord(v)) throw new Error(`config の broker はオブジェクト: ${path}`);
  const port = v.port ?? DEFAULT_BROKER.port;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`config の broker.port は 0..65535 の整数: ${path}`);
  }
  const bind = v.bind ?? DEFAULT_BROKER.bind;
  if (typeof bind !== "string" || bind.length === 0) {
    throw new Error(`config の broker.bind は空でない文字列: ${path}`);
  }
  const discovery = v.discovery ?? DEFAULT_BROKER.discovery;
  if (discovery !== "on" && discovery !== "off") {
    throw new Error(`config の broker.discovery は "on" か "off": ${path}`);
  }
  const token = v.token ?? DEFAULT_BROKER.token;
  if (typeof token !== "string") {
    throw new Error(`config の broker.token は文字列: ${path}`);
  }
  return { port, bind, discovery, token };
}

function parseMcp(v: unknown, path: string): Config["mcp"] {
  if (v === undefined) return { ...DEFAULT_MCP };
  if (!isRecord(v)) throw new Error(`config の mcp はオブジェクト: ${path}`);
  const port = v.port ?? DEFAULT_MCP.port;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`config の mcp.port は 0..65535 の整数: ${path}`);
  }
  const bind = v.bind ?? DEFAULT_MCP.bind;
  if (typeof bind !== "string" || bind.length === 0) {
    throw new Error(`config の mcp.bind は空でない文字列: ${path}`);
  }
  return { port, bind };
}

function parseUpdate(v: unknown, path: string): Config["update"] {
  if (v === undefined) return { ...DEFAULT_UPDATE };
  if (!isRecord(v)) throw new Error(`config の update はオブジェクト: ${path}`);
  const spec = v.spec ?? DEFAULT_UPDATE.spec;
  if (typeof spec !== "string" || !spec.includes("{version}") || spec.startsWith("-") || spec.includes("\0")) {
    throw new Error(`config の update.spec は {version} を含む文字列（- で始められない）: ${path}`);
  }
  const checkIntervalMs = v.checkIntervalMs ?? DEFAULT_UPDATE.checkIntervalMs;
  if (typeof checkIntervalMs !== "number" || !Number.isInteger(checkIntervalMs) || checkIntervalMs < 1000) {
    throw new Error(`config の update.checkIntervalMs は 1000 以上の整数（ms）: ${path}`);
  }
  const maxWaitMs = v.maxWaitMs ?? DEFAULT_UPDATE.maxWaitMs;
  if (typeof maxWaitMs !== "number" || !Number.isInteger(maxWaitMs) || maxWaitMs <= 0) {
    throw new Error(`config の update.maxWaitMs は正の整数: ${path}`);
  }
  return { spec, checkIntervalMs, maxWaitMs };
}

/** namePrefix（config の項目と起動 option で同じ検証）。不正なら投げる。 */
export function assertNamePrefix(v: unknown, where: string): string {
  if (typeof v !== "string" || !NAME_PREFIX_PATTERN.test(v)) {
    throw new Error(`${where} は英小文字・数字 1〜16 文字: ${String(v)}`);
  }
  return v;
}

/** 名前の衝突判定用。- と _ を同一視し、大小を区別しない。 */
export function normalizeMcpName(name: string): string {
  return name.toLowerCase().replace(/-/g, "_");
}

const EXTRA_MCP_KEYS = ["command", "args", "env", "targets"];

function parseExtraMcp(v: unknown, path: string): Record<string, ExtraMcpServer> {
  if (v === undefined) return {};
  if (!isRecord(v)) throw new Error(`config の extraMcp はオブジェクト: ${path}`);
  const out: Record<string, ExtraMcpServer> = {};
  const seen = new Map<string, string>();
  for (const [name, def] of Object.entries(v)) {
    const where = `extraMcp.${name}`;
    if (!/^[A-Za-z0-9_-]+$/.test(name) || name.includes("__")) {
      throw new Error(`config の extraMcp の名前は英数字・_・- のみで "__" を含まない: ${name} (${path})`);
    }
    const norm = normalizeMcpName(name);
    if (RESERVED_MCP_NAMES.some((r) => normalizeMcpName(r) === norm)) {
      throw new Error(`config の extraMcp の名前 ${name} は server の MCP と衝突する（予約名。- と _ ・大小は同一視）: ${path}`);
    }
    const clash = seen.get(norm);
    if (clash !== undefined) {
      throw new Error(`config の extraMcp の名前 ${name} は ${clash} と衝突する（- と _ ・大小は同一視）: ${path}`);
    }
    seen.set(norm, name);
    if (!isRecord(def)) throw new Error(`config の ${where} はオブジェクト: ${path}`);
    for (const k of Object.keys(def)) {
      if (!EXTRA_MCP_KEYS.includes(k)) {
        throw new Error(`config の ${where} に未知のキー ${k}（command / args / env / targets のみ。stdio 専用）: ${path}`);
      }
    }
    const { command } = def;
    if (typeof command !== "string" || command.length === 0 || command.includes("\0")) {
      throw new Error(`config の ${where}.command は空でない文字列: ${path}`);
    }
    // 省略（undefined）だけが既定。null は不正として拒否する
    const args = def.args === undefined ? [] : def.args;
    if (!Array.isArray(args) || args.some((x) => typeof x !== "string" || x.includes("\0"))) {
      throw new Error(`config の ${where}.args は文字列の配列: ${path}`);
    }
    const env = def.env === undefined ? {} : def.env;
    if (
      !isRecord(env) ||
      Object.entries(env).some(([k, x]) => k.length === 0 || k.includes("=") || k.includes("\0") || typeof x !== "string" || x.includes("\0"))
    ) {
      throw new Error(`config の ${where}.env は文字列値のオブジェクト: ${path}`);
    }
    const targets = def.targets === undefined ? ["cap", "worker"] : def.targets;
    if (
      !Array.isArray(targets) ||
      targets.length === 0 ||
      targets.some((t) => t !== "cap" && t !== "worker") ||
      new Set(targets).size !== targets.length
    ) {
      throw new Error(`config の ${where}.targets は "cap" / "worker" の重複なし非空配列: ${path}`);
    }
    out[name] = {
      command,
      args: [...(args as string[])],
      env: { ...(env as Record<string, string>) },
      targets: [...(targets as ExtraMcpTarget[])],
    };
  }
  return out;
}

function parseStringList(v: unknown, key: string, path: string): string[] {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) {
    throw new Error(`config の session.${key} は文字列の配列: ${path}`);
  }
  return [...(v as string[])];
}

function parseEnv(v: unknown, path: string): Record<string, string> {
  if (v === undefined) return {};
  if (!isRecord(v) || Object.entries(v).some(([k, x]) => k.length === 0 || typeof x !== "string")) {
    throw new Error(`config の session.env は文字列値のオブジェクト: ${path}`);
  }
  return { ...(v as Record<string, string>) };
}

function parseSession(v: unknown, path: string): SessionConfig {
  if (v === undefined) return { ...structuredClone(DEFAULT_SESSION), maxParallel: DEFAULT_MAX_PARALLEL, maxParallelSetting: null };
  if (!isRecord(v)) throw new Error(`config の session はオブジェクト: ${path}`);
  if ("command" in v) {
    throw new Error("config の session.command は廃止。session.claude を使う");
  }
  const claude = v.claude ?? DEFAULT_SESSION.claude;
  if (typeof claude !== "string" || claude.length === 0) {
    throw new Error(`config の session.claude は空でない文字列: ${path}`);
  }
  const permissionMode = v.permissionMode ?? DEFAULT_SESSION.permissionMode;
  if (typeof permissionMode !== "string" || !(PERMISSION_MODES as readonly string[]).includes(permissionMode)) {
    throw new Error(`config の session.permissionMode は ${PERMISSION_MODES.join(" / ")} のいずれか: ${path}`);
  }
  const timeoutMs = v.timeoutMs ?? DEFAULT_SESSION.timeoutMs;
  if (typeof timeoutMs !== "number" || !Number.isInteger(timeoutMs) || timeoutMs <= 0) {
    throw new Error(`config の session.timeoutMs は正の整数: ${path}`);
  }
  const capBashSandbox = v.capBashSandbox ?? DEFAULT_SESSION.capBashSandbox;
  if (typeof capBashSandbox !== "boolean") {
    throw new Error(`config の session.capBashSandbox は真偽値: ${path}`);
  }
  // key が在れば（null でも）1〜32 の整数でなければ error。key が無い時だけ既定
  const hasMaxParallel = "maxParallel" in v;
  const maxParallel = hasMaxParallel ? v.maxParallel : DEFAULT_MAX_PARALLEL;
  if (!isValidMaxParallel(maxParallel)) {
    throw new Error(`config の session.maxParallel は 1〜${MAX_PARALLEL_LIMIT} の整数（省略 = ${DEFAULT_MAX_PARALLEL}）: ${path}`);
  }
  return {
    claude,
    permissionMode,
    timeoutMs,
    allowedTools: parseStringList(v.allowedTools, "allowedTools", path),
    disallowedTools: parseStringList(v.disallowedTools, "disallowedTools", path),
    extraArgs: parseStringList(v.extraArgs, "extraArgs", path),
    capBashSandbox,
    maxParallel,
    maxParallelSetting: hasMaxParallel ? maxParallel : null,
    env: parseEnv(v.env, path),
  };
}

/** config.json を読み込んで検証する。 */
export async function loadConfig(path: string): Promise<Config> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (e) {
    throw new Error(`config を読めない: ${path} (${(e as Error).message})`);
  }
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch (e) {
    throw new Error(`config が JSON として不正: ${path} (${(e as Error).message})`);
  }
  const obj = isRecord(data) ? data : {};
  // workspace 省略時は config.json のある dir（root dir 1 つの構成）
  const rootMode = obj.workspace === undefined;
  const ws = rootMode ? dirname(resolve(path)) : obj.workspace;
  if (typeof ws !== "string" || ws.length === 0) {
    throw new Error(`config の workspace は文字列: ${path}`);
  }
  if (!isAbsolute(ws)) {
    throw new Error(`config の workspace は絶対パス: ${ws}`);
  }
  const session = parseSession(obj.session, path);
  const namePrefix = obj.namePrefix === undefined ? undefined : assertNamePrefix(obj.namePrefix, `config の namePrefix（${path}）`);
  if (obj.openspecUrl !== undefined && (typeof obj.openspecUrl !== "string" || obj.openspecUrl.length === 0 || obj.openspecUrl.includes("\0"))) {
    throw new Error(`config の openspecUrl は空でない文字列: ${path}`);
  }
  // root 構成では claude の設定も root 配下に置く（明示指定があればそちら）
  if (rootMode && session.env.CLAUDE_CONFIG_DIR === undefined) {
    session.env.CLAUDE_CONFIG_DIR = join(ws, ".claude");
  }
  return {
    workspace: ws,
    broker: parseBroker(obj.broker, path),
    mcp: parseMcp(obj.mcp, path),
    session,
    update: parseUpdate(obj.update, path),
    ...(namePrefix !== undefined ? { namePrefix } : {}),
    extraMcp: parseExtraMcp(obj.extraMcp, path),
    ...(obj.openspecUrl !== undefined ? { openspecUrl: obj.openspecUrl as string } : {}),
    ...(obj.agents !== undefined ? { agents: parseAgents(obj.agents, path) } : {}),
  };
}

/** JSON の字下げ（元の file の書式を保つため）。1 行の JSON は字下げ無し。 */
function detectIndent(raw: string): string | number {
  const m = /\n([ \t]+)"/.exec(raw);
  if (m) return m[1]!;
  return raw.trim().includes("\n") ? 2 : 0;
}

/**
 * config.json の session.maxParallel を書き換える（null は key を外す）。他の key・字下げ・末尾の改行・権限を保つ。
 * 同じ dir の一時の file に書いて fsync し rename する（途中で止まっても config.json は壊れない）。symlink は本体を書き換え link は残す。範囲外は書かずに投げる。
 */
export async function writeConfigMaxParallel(path: string, value: number | null): Promise<void> {
  if (value !== null && !isValidMaxParallel(value)) {
    throw new Error(`session.maxParallel は 1〜${MAX_PARALLEL_LIMIT} の整数か null: ${String(value)}`);
  }
  // symlink なら本体を書き換える（link は残す）
  const target = await realpath(path);
  const raw = await readFile(target, "utf8");
  const data: unknown = JSON.parse(raw);
  if (!isRecord(data)) throw new Error(`config が JSON の object でない: ${path}`);
  const session = data.session;
  if (session !== undefined && !isRecord(session)) throw new Error(`config の session はオブジェクト: ${path}`);
  if (value === null) {
    if (session === undefined || !("maxParallel" in session)) return;
    delete session.maxParallel;
  } else if (session === undefined) {
    data.session = { maxParallel: value };
  } else {
    session.maxParallel = value;
  }
  const indent = detectIndent(raw);
  const text = JSON.stringify(data, null, indent) + (raw.endsWith("\n") ? "\n" : "");
  const mode = (await stat(target)).mode & 0o777;
  const tmp = join(dirname(target), `.${basename(target)}.${randomBytes(4).toString("hex")}.tmp`);
  try {
    const fh = await open(tmp, "wx", mode);
    try {
      await fh.writeFile(text, "utf8");
      await fh.sync();
    } finally {
      await fh.close();
    }
    await chmod(tmp, mode);
    await rename(tmp, target);
  } catch (e) {
    await unlink(tmp).catch(() => {});
    throw e;
  }
}
