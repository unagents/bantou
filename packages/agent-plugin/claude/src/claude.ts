/**
 * Claude のエージェント入口（#119 の試作）。manifest.json の models の名前ごとに、モデルインスタンスの生成関数を named export する。
 *   const model = (await import(agentFileURL))[modelName]()
 * 実行は現行の対話実行部（packages/agent-bridge/src/plugins/claude の startInteractive）をそのまま使う（CLI の起動・I/O・変換・中断を作り直さない）。
 * ここがするのは、SDK 準拠の options → 現行の RunRequest、現行の event → 共通 message（sessionId 付き・終わりは kind: 'result'）の対応だけ。
 */
import { access, readFile, writeFile } from "node:fs/promises";
import { startInteractive, type InteractiveDeps } from "../../../agent-bridge/src/plugins/claude/interactive.ts";
import { findClaude } from "../../../agent-bridge/src/plugins/claude/path.ts";
import { AgentRuntimeError } from "../../../agent-bridge/src/runtime/index.ts";
import type { ApprovalDecision, ApprovalRequest, McpServerDef, RunInput, RunRequest } from "../../../agent-bridge/src/runtime/index.ts";
import catalog from "../../../agent-bridge/src/plugins/claude/models.json" with { type: "json" };

// ---- 入力 ----
export type PromptBlock = { type: "text"; text: string } | { type: "image"; data: string; mediaType: string };
export type PromptInput = string | PromptBlock[];
/** 継続入力の 1 件。SDK の SDKUserMessage の形も受ける。 */
export type UserInput = PromptInput | { type: "user"; message: { role?: "user"; content: PromptInput } };
export type Prompt = PromptInput | AsyncIterable<UserInput>;

// ---- options（名前と形は Claude Agent SDK の Options に合わせる） ----
export type PermissionResult =
  | { behavior: "allow"; updatedInput?: Record<string, unknown>; updatedPermissions?: unknown[] }
  | { behavior: "deny"; message: string; interrupt?: boolean };
export type CanUseTool = (toolName: string, input: Record<string, unknown>, options: { signal: AbortSignal; suggestions?: unknown[] }) => Promise<PermissionResult>;
export type McpServerConfig =
  | { type?: "stdio"; command: string; args?: string[]; env?: Record<string, string> }
  | { type: "sse" | "http"; url: string; headers?: Record<string, string> };
export type Options = {
  resume?: string;
  sessionId?: string;
  systemPrompt?: string | { type: "preset"; preset: "claude_code"; append?: string };
  permissionMode?: string;
  mcpServers?: Record<string, McpServerConfig>;
  cwd?: string;
  env?: Record<string, string | undefined>;
  allowedTools?: string[];
  disallowedTools?: string[];
  sandbox?: { enabled?: boolean };
  outputFormat?: { type: "json_schema"; schema: Record<string, unknown> };
  canUseTool?: CanUseTool;
  abortController?: AbortController;
  pathToClaudeCodeExecutable?: string;
  executable?: string;
  executableArgs?: string[];
};

// ---- 共通 message（agent-message-formats.md） ----
export type ResultMessage = {
  kind: "result";
  sessionId: string;
  type: "success" | "error" | "interrupted";
  finalText?: string;
  structuredOutput?: unknown;
  usage?: unknown;
  durationMs?: number;
  signal?: string | null;
  timedOut?: boolean;
  error?: { code: string; message: string };
  reason?: string;
};
export type Message = ResultMessage | ({ kind: "user_message" | "assistant_block" | "tool_call" | "tool_result" | "task" | "status" | "context" | "notice"; sessionId: string } & Record<string, unknown>);
export interface Query extends AsyncIterableIterator<Message> {
  /** 今の turn を止める（現行の中断処理へつなぐ）。 */
  interrupt(): Promise<void>;
  return(): Promise<IteratorResult<Message>>;
}
export type Model = { query(params: { prompt: Prompt; options?: Options }): Query };

const PASS = new Set(["user_message", "assistant_block", "tool_call", "tool_result", "task", "status", "context", "notice"]);
const RESULT_KEYS = ["finalText", "structuredOutput", "usage", "durationMs", "signal", "timedOut", "error", "reason"] as const;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isStream = (p: Prompt): p is AsyncIterable<UserInput> => typeof p === "object" && p !== null && Symbol.asyncIterator in p;

function toInput(v: UserInput): RunInput {
  const c = typeof v === "object" && !Array.isArray(v) ? v.message.content : v;
  if (typeof c === "string") return { text: c };
  const texts: string[] = [];
  for (const b of c) {
    if (b.type !== "text") throw new TypeError("claude plugin: image の入力はこの試作では未対応");
    texts.push(b.text);
  }
  return { text: texts.join("\n") };
}

function channel<T>() {
  const items: T[] = [];
  const waiters: { resolve(r: IteratorResult<T>): void; reject(e: unknown): void }[] = [];
  let done = false;
  let error: { e: unknown } | null = null;
  const END: IteratorResult<T> = { value: undefined, done: true };
  return {
    push(v: T) { if (done) return; const w = waiters.shift(); if (w) w.resolve({ value: v, done: false }); else items.push(v); },
    end() { if (done) return; done = true; for (const w of waiters.splice(0)) w.resolve(END); },
    fail(e: unknown) { if (done) return; done = true; const ws = waiters.splice(0); if (ws.length) for (const w of ws) w.reject(e); else error = { e }; },
    next(): Promise<IteratorResult<T>> {
      const v = items.shift();
      if (v !== undefined) return Promise.resolve({ value: v, done: false });
      if (error) { const e = error.e; error = null; return Promise.reject(e); }
      if (done) return Promise.resolve(END);
      return new Promise((resolve, reject) => waiters.push({ resolve, reject }));
    },
  };
}

function approvalOf(canUseTool: CanUseTool | undefined) {
  return async (req: ApprovalRequest): Promise<ApprovalDecision> => {
    if (!canUseTool) return { decision: "deny", reason: "canUseTool が無い" };
    const input = isRecord(req.input) ? req.input : {};
    const r = await canUseTool(req.toolName, input, { signal: req.signal, ...(Array.isArray(req.suggestions) ? { suggestions: req.suggestions } : {}) });
    if (r.behavior !== "allow") return { decision: "deny", reason: r.message };
    // 質問（AskUserQuestion）の答えは、SDK と同じく updatedInput.answers で受ける
    if (req.kind === "question" && isRecord(r.updatedInput?.answers)) return { decision: "answer", answers: r.updatedInput.answers as Record<string, string | readonly string[]> };
    return { decision: "allow", ...(r.updatedInput ? { updatedInput: r.updatedInput } : {}), ...(r.updatedPermissions?.length ? { remember: true } : {}) };
  };
}

function requestOf(modelValue: string, o: Options): RunRequest {
  if (typeof o.systemPrompt === "string") throw new TypeError("claude plugin: systemPrompt の置き換えは未対応（append 方式だけ）");
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(o.env ?? process.env)) if (typeof v === "string") env[k] = v;
  const mcpServers: McpServerDef[] = Object.entries(o.mcpServers ?? {}).map(([name, s]) =>
    "url" in s
      ? { name, type: s.type, url: s.url, ...(s.headers ? { headers: s.headers } : {}) }
      : { name, type: "stdio", command: s.command, ...(s.args ? { args: s.args } : {}), ...(s.env ? { env: s.env } : {}) });
  const append = o.systemPrompt?.append;
  return {
    mode: "interactive", cwd: o.cwd ?? process.cwd(), profileRef: "agent-plugin-claude", modelValue, env, input: { text: "" },
    permissionPolicy: {
      mode: o.permissionMode ?? "default",
      ...(o.allowedTools ? { allowedTools: o.allowedTools } : {}),
      ...(o.disallowedTools ? { disallowedTools: o.disallowedTools } : {}),
      ...(o.sandbox?.enabled !== undefined ? { sandbox: o.sandbox.enabled } : {}),
    },
    ...(o.resume ? { resumeRef: o.resume } : {}),
    ...(o.sessionId ? { newSessionId: o.sessionId } : {}),
    ...(mcpServers.length ? { mcpServers } : {}),
    ...(o.outputFormat ? { outputSchema: o.outputFormat.schema } : {}),
    ...(append ? { providerOptions: { claude: { appendSystemPrompt: append } } } : {}),
  };
}

function depsOf(o: Options, env: Record<string, string>): InteractiveDeps {
  const noop = () => undefined;
  const p = o.pathToClaudeCodeExecutable;
  // SDK と同じ: script（.js / .mjs / .cjs）は executable（既定は今の node）に渡して起こす
  const script = p !== undefined && /\.(mjs|cjs|js)$/.test(p);
  return {
    fs: {
      readFile: (path: string) => readFile(path, "utf8"),
      writeFile: async (path: string, content: string) => { await writeFile(path, content); },
      exists: (path: string) => access(path).then(() => true, () => false),
    },
    cli: { launch: async () => { throw new Error("claude plugin: cli.launch は使わない"); } },
    logger: { debug: noop, info: noop, warn: noop, error: noop },
    credentials: { resolve: async () => null },
    approval: approvalOf(o.canUseTool),
    ...(script ? { claudePath: o.executable ?? process.execPath, prefixArgs: [...(o.executableArgs ?? []), p] } : p !== undefined ? { claudePath: p } : { resolveClaude: () => findClaude(env) }),
  } as InteractiveDeps;
}

function createModel(modelId: string): Model {
  const entry = catalog.models.find((m) => m.id === modelId);
  if (!entry) throw new Error(`claude plugin: モデル定義に無い: ${modelId}`);
  return {
    query({ prompt, options = {} }) {
      const out = channel<Message>();
      const ac = options.abortController ?? new AbortController();
      const request = requestOf(entry.value, options);
      const handle = startInteractive(depsOf(options, request.env), request, ac.signal);
      let sessionId = options.resume ?? "";
      const early: Record<string, unknown>[] = [];
      let open = 0;
      let inputDone = false;
      let closed = false;
      let rejected: { code: string; message: string } | null = null;
      let lastText: string | undefined;
      const flush = () => { for (const b of early.splice(0)) out.push({ ...b, sessionId } as Message); };
      const push = (b: Record<string, unknown>) => { if (sessionId) out.push({ ...b, sessionId } as Message); else early.push(b); };
      const close = () => { if (closed) return Promise.resolve(); closed = true; return handle.close().catch(() => undefined); };
      const closeIfDone = () => { if (inputDone && open === 0) void close(); };
      const result = (src: Record<string, unknown>, type: ResultMessage["type"]) => {
        const b: Record<string, unknown> = { kind: "result", type };
        for (const k of RESULT_KEYS) if (src[k] !== undefined) b[k] = src[k];
        if (b.finalText === undefined && type === "success" && lastText !== undefined) b.finalText = lastText;
        lastText = undefined;
        push(b);
      };
      const typeOf = (v: unknown): ResultMessage["type"] => {
        const s = String(v ?? "");
        return /success|completed/.test(s) ? "success" : /interrupt|cancel/.test(s) ? "interrupted" : "error";
      };

      void (async () => {
        for await (const e of handle.events) {
          const b = e as unknown as Record<string, unknown>;
          if (e.kind === "provider_session") { sessionId = e.id; flush(); continue; }
          if (e.kind === "turn_end") {
            open = Math.max(0, open - 1);
            result(b, typeOf(b.result));
            closeIfDone();
            continue;
          }
          if (e.kind === "run_end") {
            // 自分で閉じた（全部の入力に result を返した）後の終端は出さない。返事を待つ入力が残っている時だけ、終わりの理由を result にする
            if (open > 0 || rejected) {
              const r = isRecord(b.result) ? b.result : {};
              let type = ac.signal.aborted ? "interrupted" : typeOf(r.status ?? r.type ?? r.result ?? (r.error ? "error" : ""));
              const src = { ...r };
              if (rejected && !ac.signal.aborted && src.error === undefined) { src.error = rejected; type = "error"; }
              result(src, type);
              open = 0;
            }
            continue;
          }
          if (e.kind === "assistant_block" && e.block === "text" && !e.parentToolUseId) lastText = e.text;
          // 全部の入力に result を返して自分で閉じた後は、何も出さない（result が最後の message になる）
          if (!closed && PASS.has(e.kind)) push(b);
        }
      })().then(() => { flush(); out.end(); }, (err) => out.fail(err));

      void (async () => {
        const sendOne = async (v: UserInput) => {
          const input = toInput(v);
          open++;
          const r = await handle.send(input);
          if (!r.accepted) { open--; rejected = { code: r.code, message: r.reason }; throw rejected; }
        };
        try {
          if (isStream(prompt)) { for await (const v of prompt) { if (closed) break; await sendOne(v); } }
          else await sendOne(prompt);
          inputDone = true;
          closeIfDone();
        } catch (err) {
          inputDone = true;
          // 断られた送信は、終端の理由を result にして終える。入力の不正は呼び出し側へ投げる
          if (!rejected) out.fail(err);
          await close();
        }
      })();

      const it: Query = {
        [Symbol.asyncIterator]() { return it; },
        next: () => out.next(),
        async return() { await close(); out.end(); return { value: undefined, done: true }; },
        async interrupt() {
          try { await handle.interrupt(); }
          catch (e) { if (e instanceof AgentRuntimeError && (e.code === "not_running" || e.code === "run_closed")) return; throw e; }
        },
      };
      return it;
    },
  };
}

/** manifest.json の models: ["sonnet"]。現行のモデル定義（agent-bridge の models.json）の sonnet を使う。 */
export const sonnet = (): Model => createModel("sonnet");
