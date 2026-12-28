import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { MODEL_PATTERN } from "@agent-hand/bantou-protocol";
import { z } from "zod";
import { parseRange } from "./client-keys.js";

/** `claude --permission-mode` の選択肢。 */
export const PERMISSION_MODES = [
  "acceptEdits",
  "auto",
  "bypassPermissions",
  "default",
  "dontAsk",
  "plan",
] as const;

export const SPAWN_MODES = ["same-dir", "worktree", "session"] as const;

export const DEFAULT_REMOTE_CONTROL = {
  continueOnRestart: true,
  autoConsent: true,
  restartDelayMs: 5000,
  maxRestarts: 5,
  stopGraceMs: 5000,
} as const;

export const DEFAULT_PROJECT = {
  spawn: "same-dir",
  permissionMode: "auto",
  autostart: false,
} as const;

/** http transport の Bearer token の最小長（Cork の MIN_TOKEN_LEN に合わせる）。 */
export const MIN_TOKEN_LEN = 12;

/** server からの返信待ちの既定（35 分。server 側 session.timeoutMs の既定 30 分 + 余裕）。 */
export const DEFAULT_SERVER_TIMEOUT_MS = 2_100_000;

/**
 * session の追加指示（instructions）の最大長（文字数）。プロジェクト設定の `instructions`（session ごと）として持ち、`--append-system-prompt` の 1 引数で渡す。
 * Windows のコマンドライン上限（約 32K 文字）に収まる長さに制限する。
 */
export const SESSION_INSTRUCTIONS_MAX = 16_000;

const NAME = /^[A-Za-z0-9_-]+$/;

const absPath = z.string().min(1).refine((p) => isAbsolute(p), { message: "絶対パスで指定する" });

export const projectSchema = z.object({
  name: z.string().regex(NAME, "英数字と _ - のみ"),
  path: absPath,
  spawn: z.enum(SPAWN_MODES).default(DEFAULT_PROJECT.spawn),
  permissionMode: z.enum(PERMISSION_MODES).default(DEFAULT_PROJECT.permissionMode),
  capacity: z.number().int().min(1).optional(),
  autostart: z.boolean().default(DEFAULT_PROJECT.autostart),
  env: z.record(z.string(), z.string()).optional(),
});

const remoteControlSchema = z.object({
  /** 未指定なら起動時に解決する（claude-path.ts）。 */
  claude: z.string().min(1).optional(),
  continueOnRestart: z.boolean().default(DEFAULT_REMOTE_CONTROL.continueOnRestart),
  autoConsent: z.boolean().default(DEFAULT_REMOTE_CONTROL.autoConsent),
  restartDelayMs: z.number().int().min(0).default(DEFAULT_REMOTE_CONTROL.restartDelayMs),
  maxRestarts: z.number().int().min(0).default(DEFAULT_REMOTE_CONTROL.maxRestarts),
  stopGraceMs: z.number().int().min(0).default(DEFAULT_REMOTE_CONTROL.stopGraceMs),
  /** master-cap（wrapper 経由の対話型 claude）の `--model`。未指定なら付けない。 */
  model: z.string().regex(MODEL_PATTERN, "英数字と . _ [ ] - のみ（先頭は - 不可）").optional(),
  env: z.record(z.string(), z.string()).optional(),
});

const serverSchema = z.object({
  name: z.string().regex(NAME, "英数字と _ - のみ"),
  /** server の peer 名または id。省略すると listPeers の protocol 絞り込み（bantou）で自動発見する。 */
  peer: z.string().min(1).optional(),
  timeoutMs: z.number().int().positive().default(DEFAULT_SERVER_TIMEOUT_MS),
  /** この server の remote-cap（cap を作る最初の kick_cap）に渡す `--model`。省略時は指定しない。 */
  model: z.string().regex(MODEL_PATTERN, "英数字と . _ [ ] - のみ（先頭は - 不可）").optional(),
  /** この server の remote-cap が起動する worker の既定モデル。省略時は指定しない。 */
  workerModel: z.string().regex(MODEL_PATTERN, "英数字と . _ [ ] - のみ（先頭は - 不可）").optional(),
});

const remotesSchema = z.object({
  /** server の worker_report（kind=progress）を session へ push するか。既定 false（記録＝remote_list の worker_reports には常に積む）。ask / approve / done は常に push する。 */
  pushProgress: z.boolean().default(false),
});

export const configSchema = z
  .object({
    projects: z.array(projectSchema).default([]),
    remoteControl: remoteControlSchema.default(() => remoteControlSchema.parse({})),
    servers: z.array(serverSchema).default([]),
    remotes: remotesSchema.default(() => remotesSchema.parse({})),
    logDir: absPath.optional(),
    /** session_create で path を省いた時の置き場所の親（<workspace>/<name>）。起動時の session は立てない。 */
    workspace: absPath.optional(),
    /**
     * 既存の session（リポジトリの定義を持たない記録）を、新しい配置（<path>/repo 起点）へ移すか（#228）。既定は true。
     * false = 起動の時に置き場を用意せず、移行の依頼も入れない（旧い配置のまま動かす）。稼働中の host で、移行を承認の後に始めたい時に使う。
     * 起動時にだけ読む（center の再起動が要る）。新しく作る session には効かない（常に新しい配置）。
     */
    migrateSessions: z.boolean().default(true),
    /** http transport の `/mcp` が要求する Bearer token。stdio では使わない。無い・短い時は http が起動しない。 */
    token: z.string().optional(),
    /**
     * worker から center へ届く address を手で足す（任意）。center は自分の interface の address を候補として server へ知らせる（launch の `center`・`center-info`）。
     * ここに書いた host はその候補の先頭に足される（NAT の外側の address や DNS 名を書ける。他の候補は消さない）。
     * 旧い server（protocol 2.0.0）向けの launch の `ws` 1 個と、launch の `schema` の URL の host は、これが在ればこれ、無ければ候補の先頭。
     * 候補が 0 個（loopback で待ち受けていて、これも無い）の時は launch を送らず error（remote_send）。
     */
    publicHost: z.string().min(1).optional(),
    /** http の待受 port。起動時に読む。CLI の `--port` が無い起動（bantou-center の本番）はこの値で待ち受け、別の port には逃げない。無ければ DEFAULT_CENTER_PORT。 */
    port: z.number().int().min(0).max(65535).optional(),
    /** 鍵を渡してよい接続元の IP の範囲（`192.168.1.0/24`・`10.0.0.5`・`fd00::/8`）。空・無しなら鍵を渡さない。起動時に読む。 */
    keyRanges: z.array(z.string().refine((s) => parseRange(s) !== undefined, { message: "IP か CIDR（例: 192.168.1.0/24）で指定する" })).optional(),
    /** messenger の broker の URL（`http://host:port`）。在れば discovery を使わずそれに繋ぐ。無ければ通常の解決（env → config → UDP 発見 → ローカル fallback）。起動時に読む。 */
    brokerUrl: z.string().url().optional(),
    /** 0.1.102 から効かない（読み捨て。古い設定 file のため key だけ残す）。全 session は会話の表示。false の時は起動の log に警告。 */
    conversationView: z.boolean().default(true),
    /**
     * GitHub の接続（#225）に使う GitHub App。client id と slug（app の URL `https://github.com/apps/<slug>` の末尾）。秘密の値ではない（client secret・秘密鍵は持たない）。
     * 無ければ GitHub の接続の追加は断る（他は動く）。接続を足す・使う時に読み直す（center の再起動は要らない）。
     */
    github: z.object({ clientId: z.string().min(1), appSlug: z.string().regex(/^[A-Za-z0-9-]+$/, "英数字と - のみ") }).optional(),
  })
  .superRefine((cfg, ctx) => {
    for (const key of ["projects", "servers"] as const) {
      const seen = new Set<string>();
      cfg[key].forEach((item, i) => {
        if (seen.has(item.name)) {
          ctx.addIssue({ code: "custom", path: [key, i, "name"], message: `名前が重複: ${item.name}` });
        }
        seen.add(item.name);
      });
    }
  });

export type ProjectConfig = z.infer<typeof projectSchema>;
export type RemoteControlConfig = z.infer<typeof remoteControlSchema>;
export type ServerConfig = z.infer<typeof serverSchema>;
export type RemotesConfig = z.infer<typeof remotesSchema>;

export interface Config {
  projects: ProjectConfig[];
  remoteControl: RemoteControlConfig;
  servers: ServerConfig[];
  /** remote（worker_report の push など）の設定。 */
  remotes: RemotesConfig;
  /** remote-control の出力ログ置き場（絶対パス）。 */
  logDir: string;
  /** session_create で path 省略時の親 dir（未設定なら undefined。その時 path は必須）。 */
  workspace?: string;
  /** 既存の session を新しい配置（<path>/repo 起点）へ移すか（#228）。false = 移さない（旧い配置のまま）。無い = 移す。 */
  migrateSessions?: boolean;
  /** http transport の Bearer token（未設定なら undefined）。 */
  token?: string;
  /** worker から center へ届く address を手で足す host（未設定なら undefined。候補は interface から集める）。 */
  publicHost?: string;
  /** http の待受 port（未設定なら undefined。既定は DEFAULT_CENTER_PORT）。 */
  port?: number;
  /** 鍵を渡してよい接続元の IP の範囲（未設定なら鍵を渡さない）。 */
  keyRanges?: string[];
  /** messenger の broker の URL（未設定なら通常の解決）。 */
  brokerUrl?: string;
  /** 会話の表示（stream-json の supervisor）で claude の新しい session を起こすか（既定 true。false で端末の道）。 */
  conversationView: boolean;
  /** GitHub の接続に使う GitHub App（未設定なら undefined。GitHub の接続の追加は断る）。 */
  github?: { clientId: string; appSlug: string };
}

/** zod の検証結果から Config を作る（logDir の既定は config と同じ場所の center-logs）。 */
export function parseConfig(data: unknown, configPath: string, warn?: (msg: string) => void): Config {
  const rcRaw = (data as { remoteControl?: unknown } | null | undefined)?.remoteControl;
  if (typeof rcRaw === "object" && rcRaw !== null && "sessionInstructions" in rcRaw) {
    warn?.(
      "config の remoteControl.sessionInstructions は廃止。無視する（追加指示は session ごとのプロジェクト設定 settings.instructions で渡す: session_create の settings / session_settings_update）",
    );
  }
  const r = configSchema.safeParse(data ?? {});
  if (!r.success) {
    const issues = r.error.issues
      .map((i) => `${i.path.length ? i.path.join(".") : "(root)"}: ${i.message}`)
      .join("; ");
    throw new Error(`config が不正: ${issues}`);
  }
  const { logDir, token, workspace, publicHost, port, keyRanges, brokerUrl, ...rest } = r.data;
  return {
    ...rest,
    ...(brokerUrl ? { brokerUrl } : {}),
    logDir: logDir ?? join(dirname(resolve(configPath)), "center-logs"),
    ...(workspace ? { workspace } : {}),
    ...(token ? { token } : {}),
    ...(publicHost ? { publicHost } : {}),
    ...(port !== undefined ? { port } : {}),
    ...(keyRanges ? { keyRanges } : {}),
  };
}

/** config.json を読み込んで検証する。 */
export async function loadConfig(path: string, warn?: (msg: string) => void): Promise<Config> {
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
  return parseConfig(data, path, warn);
}

/**
 * loadConfig の同期版。session 起動のたびの読み直し（remote-control.ts）で使う（launch が同期のため）。
 * 失敗理由は loadConfig と同じ文言の Error で投げる。
 */
export function loadConfigSync(path: string): Config {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (e) {
    throw new Error(`config を読めない: ${path} (${(e as Error).message})`);
  }
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch (e) {
    throw new Error(`config が JSON として不正: ${path} (${(e as Error).message})`);
  }
  return parseConfig(data, path);
}
