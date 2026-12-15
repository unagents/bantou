import { spawn, type ChildProcess } from "node:child_process";
import { createWriteStream, type WriteStream } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";

export type RunMode = "new" | "resume";

export interface ClaudeRunOptions {
  /** claude 実行ファイル。 */
  claude: string;
  sessionId: string;
  /** new は `--session-id`、resume は `--resume`。 */
  mode: RunMode;
  prompt: string;
  cwd: string;
  permissionMode: string;
  allowedTools: string[];
  disallowedTools: string[];
  /** true なら `--settings` に sandbox を入れない（claude の sandbox 設定のまま）。省略は false = sandbox を切る。どちらでも `--settings` は付き、remember の plugin を切る。 */
  capBashSandbox?: boolean;
  /** `--` の前にそのまま付ける（server の設定 file の extraArgs）。 */
  extraArgs: string[];
  /** launch の workerArgs（center の画面で書いた引数。protocol 2.3.0）。extraArgs の直後に付け、同じ指定が extraArgs にあればこちらを後勝ちにする。省けば付けない。 */
  workerArgs?: string[];
  /** `--model <値>`。extraArgs・workerArgs の後ろに置き、同じ指定がそこにあればこちらを後勝ちにする。省けば付けない。 */
  model?: string;
  timeoutMs: number;
  /** 生出力（stream-json 全行）の追記先。省けば書かない。 */
  logFile?: string;
  env?: NodeJS.ProcessEnv;
  /** 子プロセス生成直後に呼ぶ。実行中の子の追跡用。 */
  onSpawn?: (child: ChildProcess) => void;
  /** stdout の空でない 1 行ごとに呼ぶ（activity 用）。例外は握る。 */
  onLine?: (line: string) => void;
  /** claude の process の終わりを知った最初の所（close、または exit 後の待ちの上限）で、同期に 1 回呼ぶ。await・microtask を挟まない。例外は握る。 */
  onExit?: () => void;
  /** `--mcp-config <JSON の文字列>`（`{"mcpServers":{...}}` を file にせず直接渡す）。 */
  mcpConfig?: string;
  /** `--append-system-prompt <文>`（file にせず直接渡す）。 */
  appendSystemPrompt?: string;
  /** `--json-schema <schema>`（最後の result の structured_output がこの形になる）。 */
  jsonSchema?: string;
  /** allowedTools に足す。 */
  extraAllowedTools?: string[];
  /** disallowedTools に足す。 */
  extraDisallowedTools?: string[];
  /** 子の exit から close（stdout / stderr が閉じる）を待つ上限 ms。既定 CLOSE_GRACE_MS。 */
  closeGraceMs?: number;
}

/**
 * 子が exit した後、close を待つ上限。claude が残した孫（別 process group のものを含む）が stdout / stderr を握ったままだと
 * close が来ず run が返らない（更新待ち・同じ cap の後続の指示が止まる）。越えたら pipe を閉じて終わったものとして扱う。
 */
export const CLOSE_GRACE_MS = 5000;

/** claude の result 行から読んだ、会話の大きさ。読めない項目は null。 */
export interface ResultUsage {
  /** 最後の応答の input + cache_creation + cache_read（claude の式。output は含まない）。 */
  contextTokens: number | null;
  /** 主モデルの contextWindow。 */
  contextWindow: number | null;
}

export type ClaudeRunResult =
  | { ok: true; sessionId: string; resultText: string; structuredOutput?: unknown; durationMs: number; usage?: ResultUsage }
  | {
      ok: false;
      sessionMissing: boolean;
      timedOut: boolean;
      detail: string;
      durationMs: number;
      /** 子が signal で終わった時の signal。 */
      signal?: NodeJS.Signals | null;
      /** claude の出力から取れた error 文（例: "Prompt is too long"）。detail にも含まれる。 */
      errorText?: string;
      usage?: ResultUsage;
    };

/** claude が継続先 session を見つけられない時の文言（実測）。 */
const SESSION_MISSING = "No conversation found with session ID";

/** worker に効かせない plugin（D54。remember は cwd に .remember/ を書く）。他の plugin は file の設定のまま。 */
export const WORKER_DISABLED_PLUGINS = { "remember@claude-plugins-official": false } as const;

/** worker の `--setting-sources` の値（user を外す）。 */
export const WORKER_SETTING_SOURCES = "project,local";

/**
 * worker の `--settings` の値（JSON 1 つを argv の 1 要素として渡す）。
 * --settings は user・project・local の設定より上（managed より下）で、指定しない key は file の値のまま。
 * enabledPlugins は常に入れ、sandbox は capBashSandbox が true でない時だけ切る。
 */
export function buildWorkerSettings(capBashSandbox?: boolean): string {
  return JSON.stringify({
    ...(capBashSandbox === true ? {} : { sandbox: { enabled: false } }),
    enabledPlugins: WORKER_DISABLED_PLUGINS,
  });
}

/** claude の引数を組み立てる。 */
export function buildClaudeArgs(o: ClaudeRunOptions): string[] {
  const allowed = [...o.allowedTools, ...(o.extraAllowedTools ?? [])];
  const disallowed = [...o.disallowedTools, ...(o.extraDisallowedTools ?? [])];
  return [
    "-p",
    "--output-format",
    "stream-json",
    "--verbose",
    "--permission-mode",
    o.permissionMode,
    ...(allowed.length > 0 ? ["--allowedTools", ...allowed] : []),
    ...(disallowed.length > 0 ? ["--disallowedTools", ...disallowed] : []),
    // --settings は値 1 つ。可変長引数（--allowedTools 等）の後でも次のフラグで区切れる。extraArgs の前に置き、同じ指定が extraArgs にあればそちらを後勝ちにする
    "--settings",
    buildWorkerSettings(o.capBashSandbox),
    // user の設定（CLAUDE_CONFIG_DIR の settings.json）を読まない。project と local の設定、--settings の値は効く。値は 1 つ（"project,local"）
    "--setting-sources",
    WORKER_SETTING_SOURCES,
    // --mcp-config は可変長（<configs...>）。値の直後には必ず次のフラグ（--append-system-prompt / --json-schema / extraArgs / --model / --session-id）が来るので、そこで区切れる
    ...(o.mcpConfig ? ["--mcp-config", o.mcpConfig] : []),
    ...(o.appendSystemPrompt ? ["--append-system-prompt", o.appendSystemPrompt] : []),
    ...(o.jsonSchema ? ["--json-schema", o.jsonSchema] : []),
    ...o.extraArgs,
    // 画面の引数（launch の workerArgs）は extraArgs の後ろ。値を 1 つしか持てない引数（--settings 等）は、ここが extraArgs と server の値に後勝ちする。`--` の後ろには付けない
    ...(o.workerArgs ?? []),
    ...(o.model ? ["--model", o.model] : []),
    o.mode === "new" ? "--session-id" : "--resume",
    o.sessionId,
    "--",
    o.prompt,
  ];
}

/** stream-json の最終行（result envelope）を読む。成功以外は null。 */
export function readResultEnvelope(
  lastLine: string,
): { ok: true; sessionId: string | null; resultText: string; structuredOutput?: unknown } | null {
  let d: unknown;
  try {
    d = JSON.parse(lastLine);
  } catch {
    return null;
  }
  if (typeof d !== "object" || d === null || Array.isArray(d)) return null;
  const e = d as Record<string, unknown>;
  if (e.type !== "result" || e.subtype !== "success" || e.is_error === true) return null;
  return {
    ok: true,
    sessionId: typeof e.session_id === "string" ? e.session_id : null,
    resultText: typeof e.result === "string" ? e.result : "",
    ...(e.structured_output !== undefined ? { structuredOutput: e.structured_output } : {}),
  };
}

const finiteNum = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/**
 * stream-json の最終行（result envelope）から会話の大きさと error 文を読む。result 行でなければ両方 null。
 * - contextTokens: usage.iterations の最後（最後の応答 1 回分）の input + cache_creation + cache_read。iterations が無ければ null
 *   （usage 本体は run 全体の累計なので使わない）。
 * - contextWindow: modelUsage のうち、トークン合計が最大のモデル（主モデル）の contextWindow。
 * - errorText: is_error の result の result 文、または errors 配列（error_* subtype）。
 */
export function readResultDetails(lastLine: string): { usage: ResultUsage | null; errorText: string | null } {
  const none = { usage: null, errorText: null };
  let d: unknown;
  try {
    d = JSON.parse(lastLine);
  } catch {
    return none;
  }
  if (typeof d !== "object" || d === null || Array.isArray(d)) return none;
  const e = d as Record<string, unknown>;
  if (e.type !== "result") return none;
  let contextTokens: number | null = null;
  const u = e.usage as { iterations?: unknown } | null | undefined;
  if (u && Array.isArray(u.iterations) && u.iterations.length > 0) {
    const it = u.iterations[u.iterations.length - 1] as Record<string, unknown> | null;
    if (it && typeof it === "object") {
      const a = finiteNum(it.input_tokens);
      const b = finiteNum(it.cache_creation_input_tokens);
      const c = finiteNum(it.cache_read_input_tokens);
      if (a !== null || b !== null || c !== null) contextTokens = (a ?? 0) + (b ?? 0) + (c ?? 0);
    }
  }
  let contextWindow: number | null = null;
  const mu = e.modelUsage;
  if (mu && typeof mu === "object" && !Array.isArray(mu)) {
    let best = -1;
    for (const v of Object.values(mu as Record<string, unknown>)) {
      if (!v || typeof v !== "object") continue;
      const m = v as Record<string, unknown>;
      const total = (finiteNum(m.inputTokens) ?? 0) + (finiteNum(m.outputTokens) ?? 0) + (finiteNum(m.cacheReadInputTokens) ?? 0) + (finiteNum(m.cacheCreationInputTokens) ?? 0);
      const w = finiteNum(m.contextWindow);
      if (w !== null && w > 0 && total > best) {
        best = total;
        contextWindow = w;
      }
    }
  }
  let errorText: string | null = null;
  if (e.is_error === true || (typeof e.subtype === "string" && e.subtype !== "success")) {
    if (typeof e.result === "string" && e.result.trim() !== "") errorText = e.result.trim();
    else if (Array.isArray(e.errors)) {
      const t = e.errors.filter((x): x is string => typeof x === "string" && x.trim() !== "").join("; ");
      if (t !== "") errorText = t;
    }
  }
  return {
    usage: contextTokens !== null || contextWindow !== null ? { contextTokens, contextWindow } : null,
    errorText,
  };
}

/**
 * 子へ signal を送る。子は detached（setsid、pgid = pid）で起動するので process group ごと送り、
 * 孫まで止める。group が無い・pid が無い場合は子 1 本へ送る。
 */
export function killGroup(child: Pick<ChildProcess, "pid" | "kill">, signal: NodeJS.Signals): void {
  if (child.pid !== undefined && child.pid > 1) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code !== "ESRCH" && code !== "EPERM") throw e;
    }
  }
  child.kill(signal);
}

/** claude -p を 1 回起動する。reject しない。 */
export function runClaude(o: ClaudeRunOptions): Promise<ClaudeRunResult> {
  const started = Date.now();
  return new Promise<ClaudeRunResult>((resolve) => {
    let settled = false;
    const finish = (r: ClaudeRunResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(r);
    };
    const fail = (
      detail: string,
      extra: { sessionMissing?: boolean; timedOut?: boolean; signal?: NodeJS.Signals | null; errorText?: string; usage?: ResultUsage } = {},
    ): void =>
      finish({
        ok: false,
        sessionMissing: extra.sessionMissing ?? false,
        timedOut: extra.timedOut ?? false,
        detail,
        durationMs: Date.now() - started,
        ...(extra.signal ? { signal: extra.signal } : {}),
        ...(extra.errorText !== undefined ? { errorText: extra.errorText } : {}),
        ...(extra.usage ? { usage: extra.usage } : {}),
      });

    let child: ChildProcess;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      if (child) killGroup(child, "SIGKILL");
    }, o.timeoutMs);

    try {
      child = spawn(o.claude, buildClaudeArgs(o), {
        cwd: o.cwd,
        stdio: ["ignore", "pipe", "pipe"],
        env: o.env ?? process.env,
        detached: true,
      });
    } catch (e) {
      fail(`claude を起動できない: ${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    o.onSpawn?.(child);

    // 生出力は届いた行をそのままログへ流す。メモリには最終行だけ持つ。
    // 書き込み失敗は結果に影響させない
    const logStream: Promise<WriteStream | null> = o.logFile
      ? (async () => {
          await mkdir(dirname(o.logFile as string), { recursive: true });
          const ws = createWriteStream(o.logFile as string, { flags: "a" });
          ws.on("error", () => {});
          ws.write(`# ${new Date().toISOString()} mode=${o.mode} session=${o.sessionId}\n`);
          return ws;
        })().catch(() => null)
      : Promise.resolve(null);
    let last = "";
    let pending = "";
    let stderr = "";
    const take = (line: string): void => {
      if (line.trim() === "") return;
      last = line;
      void logStream.then((ws) => ws?.write(line + "\n"));
      try {
        o.onLine?.(line);
      } catch {
        // activity の失敗で実行を壊さない
      }
    };
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      pending += chunk;
      const parts = pending.split("\n");
      pending = parts.pop() ?? "";
      for (const p of parts) take(p);
    });
    child.stdout?.on("end", () => {
      take(pending);
      pending = "";
    });
    child.stderr?.on("data", (chunk: string) => {
      stderr += chunk;
    });

    child.on("error", (e: Error) => {
      fail(`claude を起動できない: ${e.message}`);
    });

    let closeHandled = false;
    child.on("exit", (code: number | null, signal: NodeJS.Signals | null) => {
      const t = setTimeout(() => {
        if (closeHandled) return;
        // 孫が pipe を握っている: こちら側を閉じ、届いた分で結果を読む
        take(pending);
        pending = "";
        child.stdout?.destroy();
        child.stderr?.destroy();
        onClosed(code, signal);
      }, o.closeGraceMs ?? CLOSE_GRACE_MS);
      t.unref?.();
    });
    child.on("close", (code: number | null, signal: NodeJS.Signals | null) => onClosed(code, signal));
    function onClosed(code: number | null, signal: NodeJS.Signals | null): void {
      if (closeHandled) return;
      closeHandled = true;
      try {
        o.onExit?.();
      } catch {
        // 通知の失敗で実行を壊さない
      }
      void (async () => {
        const ws = await logStream;
        if (ws) {
          await new Promise<void>((r) => {
            ws.once("close", () => r());
            ws.once("error", () => r());
            ws.end();
          });
        }
        if (timedOut) {
          fail(`タイムアウト (${o.timeoutMs}ms)`, { timedOut: true });
          return;
        }
        const missing = `${stderr}${last}`.includes(SESSION_MISSING);
        const details = readResultDetails(last);
        const extra = {
          ...(details.errorText !== null ? { errorText: details.errorText } : {}),
          ...(details.usage ? { usage: details.usage } : {}),
        };
        // 「終了コード 1」だけにしない: claude の result 行の error 文（例: Prompt is too long）を添える
        const withText = (base: string): string => (details.errorText !== null && !base.includes(details.errorText) ? `${base}: ${details.errorText}` : base);
        if (code !== 0) {
          fail(withText(stderr.trim() || (signal ? `signal ${signal} で終了` : `終了コード ${code}`)), {
            sessionMissing: missing,
            signal,
            ...extra,
          });
          return;
        }
        const env = readResultEnvelope(last);
        if (env === null) {
          fail(withText("応答が成功として読み取れない"), { sessionMissing: missing, ...extra });
          return;
        }
        finish({
          ok: true,
          sessionId: env.sessionId ?? o.sessionId,
          resultText: env.resultText,
          ...(env.structuredOutput !== undefined ? { structuredOutput: env.structuredOutput } : {}),
          durationMs: Date.now() - started,
          ...(details.usage ? { usage: details.usage } : {}),
        });
      })();
    }
  });
}
