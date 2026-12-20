import type { ChildProcess } from "node:child_process";

// server の worker（claude -p の 1 run）の純関数。引数の並びは後勝ちの意味を持つので順を変えない（test/claude/golden/argv.json）。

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
  /**
   * run の結果が決まった所（result の行を読んだ時。createRunDecision）で呼ぶ。null = 決めた物を捨てた（続きが在る）。
   * 子が終わる前に止める時、止める側がこの結果を使う。onLine より前に呼ぶ。例外は握る。
   */
  onDecided?: (result: ClaudeRunResult | null) => void;
  /** claude の process の終わりを知った最初の所（close、または exit 後の待ちの上限）で、同期に 1 回呼ぶ。await・microtask を挟まない。例外は握る。 */
  onExit?: (pid?: number) => void;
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
export const SESSION_MISSING = "No conversation found with session ID";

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

/**
 * run の結果が、どの `result` の行で決まったかを追う（stdout の行を順に渡す）。CLI は裏の仕事（background の Bash・subagent）が在ると、
 * 途中の答えを `result` で返した後、仕事の終わりを待って次の turn を続ける。途中の答えを run の答えにしない為の決まり:
 *  - 失敗の `result` は、その時に決まる。
 *  - 成功の `result` は、終わっていない裏の仕事が無い時だけ決まる。仕事が残る答えは「途中」で、決めない。
 *  - 成功に決まった後に、仕事の行（始まり・途中・終わりの知らせ）が来たら捨てる（終わりの知らせの後は、次の turn が来る）。
 *  - 次の turn の行（system/init、assistant・user・stream_event。subagent の行も含む）が来たら捨てる。
 * 仕事は `task_started`・`task_updated`・`task_progress`・`background_tasks_changed` の一覧のどれかに出たら「在る」、`task_notification` が来たら「終わった」と見る。
 * 終わりの知らせの来ない仕事は残ったままと見る（分からない時は決めない。決まっていない run は、終わり方で結果が決まる）。
 *
 * answerAtExit = CLI が自分で普通に終わった（exit 0）時だけ使う最後の答え。決まっていなくても、成功の `result` の後に次の turn も
 * 仕事の終わりの知らせも来なければ、続きは無かったと分かるので、その答えを使う（後ろに来た別の行で、答えを捨てない。終わりの知らせの
 * 来ない仕事が残っていても同じ）。時間切れ・落ち・signal・close では使わない（途中の答えかもしれない）。
 */
export function createRunDecision(): { take(line: string): void; /** 結果を決めた行。決まっていなければ null */ readonly line: string | null; readonly answerAtExit: string | null } {
  const open = new Set<string>();
  let answer: string | null = null;
  let decided: string | null = null;
  let failed = false;
  const id = (v: unknown): string => (typeof v === "string" ? v : "");
  return {
    take(line) {
      let d: unknown;
      try {
        d = JSON.parse(line);
      } catch {
        return;
      }
      if (typeof d !== "object" || d === null || Array.isArray(d)) return;
      const e = d as { type?: unknown; subtype?: unknown; is_error?: unknown; task_id?: unknown; tasks?: unknown; parent_tool_use_id?: unknown };
      if (e.type === "result") {
        failed = e.subtype !== "success" || e.is_error === true;
        answer = failed ? null : line;
        decided = failed || open.size === 0 ? line : null;
        return;
      }
      if (e.type === "assistant" || e.type === "user" || e.type === "stream_event" || (e.type === "system" && e.subtype === "init")) {
        decided = null;
        if (typeof e.parent_tool_use_id !== "string") answer = null; // 本体の次の turn。subagent の行は、続きの turn とは限らない
        return;
      }
      if (e.type !== "system") return;
      if (e.subtype === "background_tasks_changed") {
        const listed = Array.isArray(e.tasks) ? e.tasks : [];
        for (const t of listed) open.add(id((t as { task_id?: unknown } | null)?.task_id));
        if (listed.length === 0) return; // 一覧から消えただけでは、終わったと見ない（終わりの知らせが先に来る）
      } else if (e.subtype === "task_started" || e.subtype === "task_updated" || e.subtype === "task_progress") open.add(id(e.task_id));
      else if (e.subtype === "task_notification") {
        open.delete(id(e.task_id));
        answer = null; // この知らせを受けた次の turn が来る筈
      } else return;
      if (!failed) decided = null;
    },
    get line() {
      return decided;
    },
    get answerAtExit() {
      return answer;
    },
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

