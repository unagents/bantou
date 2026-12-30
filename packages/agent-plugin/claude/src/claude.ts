/**
 * Claude agent plugin の入口（Kuroco rc.2）。
 * 実行は agent-bridge の startInteractive に任せ、RuntimeEvent を 9 種の writer へ写す。
 */
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { defineModel, type Options, type Prompt, type PromptInput } from "../vendor/kuroco-contract/dist/src/framework.js";
import { startInteractive, type InteractiveDeps } from "../../../agent-bridge/src/plugins/claude/interactive.ts";
import { findClaude } from "../../../agent-bridge/src/plugins/claude/path.ts";
import { startClaudeStream } from "../../../agent-bridge/src/plugins/claude/stream-driver.ts";
import { AgentRuntimeError } from "../../../agent-bridge/src/runtime/errors.ts";
import type { RuntimeEvent } from "../../../agent-bridge/src/runtime/events.ts";
import type { AgentHandle, ApprovalDecision, RunRequest } from "../../../agent-bridge/src/runtime/contract.ts";

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

type Usage = { contextTokens: number | null; contextWindow: number | null };
type Writer = ReturnType<import("../vendor/kuroco-contract/dist/src/framework.js").QueryContext["messages"]>;
type ResultPayload = {
  type: "success" | "error" | "aborted";
  finalText?: string;
  usage?: Usage;
  durationMs?: number;
  error?: { code: string; message: string };
  reason?: string;
};

const EMPTY_USAGE: Usage = { contextTokens: null, contextWindow: null };
const CANCELLED = Symbol("cancelled");

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function stringEnv(env: Record<string, string | undefined> | NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) if (typeof v === "string") out[k] = v;
  return out;
}

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function usageFromResultLine(line: string): Usage | null {
  let v: unknown;
  try { v = JSON.parse(line); } catch { return null; }
  if (!isRecord(v) || v.type !== "result" || !isRecord(v.usage)) return null;
  const u = v.usage;
  const parts = [num(u.input_tokens), num(u.cache_creation_input_tokens), num(u.cache_read_input_tokens)];
  const contextTokens = parts.every((n) => n === null) ? null : parts.reduce<number>((s, n) => s + (n ?? 0), 0);
  const contextWindow = num(v.context_window);
  if (contextTokens === null && contextWindow === null) return null;
  return { contextTokens, contextWindow };
}

/** CLI の init 行が報告した session id。init 行でなければ null */
function sessionIdFromInitLine(line: string): string | null {
  if (!line.includes('"init"')) return null;
  let v: unknown;
  try { v = JSON.parse(line); } catch { return null; }
  if (!isRecord(v) || v.type !== "system" || v.subtype !== "init") return null;
  return typeof v.session_id === "string" && v.session_id ? v.session_id : null;
}

function unsupportedReason(options: Options): string | null {
  if (typeof options.systemPrompt === "string") return "systemPrompt の文字列による全置換には対応していない";
  if (options.outputFormat !== undefined) return "outputFormat には対応していない";
  if (options.sandbox !== undefined && options.sandbox !== false) return "sandbox には対応していない（対話 mode の CLI へ渡す経路が無い）";
  return null;
}

/** env・headers は文字列の map だけを受ける。違う形は黙って落とさず失敗にする */
function assertStringMap(label: string, v: unknown): void {
  if (v === undefined) return;
  if (!isRecord(v) || !Object.values(v).every((x) => typeof x === "string")) {
    throw new Error(`${label} に文字列でない値が在る`);
  }
}

function toMcp(servers: Record<string, unknown>): RunRequest["mcpServers"] {
  const out: NonNullable<RunRequest["mcpServers"]> = [];
  for (const [name, raw] of Object.entries(servers)) {
    if (!isRecord(raw)) throw new Error(`mcpServers.${name} の形には対応していない`);
    const type = typeof raw.type === "string" ? raw.type : undefined;
    if (typeof raw.command === "string" && (type === undefined || type === "stdio")) {
      if (Array.isArray(raw.args) && !raw.args.every((a) => typeof a === "string")) {
        throw new Error(`mcpServers.${name}.args に文字列でない値が在る`);
      }
      assertStringMap(`mcpServers.${name}.env`, raw.env);
      out.push({
        name, type: "stdio", command: raw.command,
        ...(Array.isArray(raw.args) ? { args: raw.args.filter((a): a is string => typeof a === "string") } : {}),
        ...(isRecord(raw.env) ? { env: stringEnv(raw.env as Record<string, string | undefined>) } : {}),
      });
      continue;
    }
    if (typeof raw.url === "string" && (type === "http" || type === "sse" || type === undefined)) {
      assertStringMap(`mcpServers.${name}.headers`, raw.headers);
      out.push({
        name, type: type === "sse" ? "sse" : "http", url: raw.url,
        ...(isRecord(raw.headers) ? { headers: stringEnv(raw.headers as Record<string, string | undefined>) } : {}),
      });
      continue;
    }
    throw new Error(`mcpServers.${name} の形には対応していない`);
  }
  return out;
}

async function* asInputs(prompt: Prompt): AsyncGenerator<PromptInput> {
  if (typeof prompt === "string") yield { text: prompt };
  else if (Array.isArray(prompt)) yield { blocks: prompt };
  else yield* prompt;
}

function textOf(input: PromptInput): string {
  if ("text" in input && typeof input.text === "string") return input.text;
  if (input.blocks) return input.blocks.filter((b) => b.type === "text").map((b) => b.text).join("");
  return "";
}

function extOf(mediaType: string): string {
  if (mediaType === "image/png") return ".png";
  if (mediaType === "image/jpeg") return ".jpg";
  if (mediaType === "image/gif") return ".gif";
  if (mediaType === "image/webp") return ".webp";
  return ".bin";
}

/** manifest の model value ごとの export を作る。value は CLI の --model へ渡る（null なら CLI の既定） */
export const modelFor = (modelValue: string | null) => defineModel((options) => {
  let handle: AgentHandle | null = null;
  let opened = false;
  let closed = false;
  // 返事待ちの canUseTool を打ち切る関数（abort で deny として閉じる）
  const pendingAsks = new Set<() => void>();
  const abortTurn = async () => {
    for (const cancel of [...pendingAsks]) cancel();
    if (!handle || closed) return;
    try { await handle.interrupt(); }
    catch (e) {
      if (e instanceof AgentRuntimeError && (e.code === "not_running" || e.code === "turn_starting")) return;
      throw e;
    }
  };

  return {
    abort: abortTurn,
    async query({ prompt }, context) {
      const why = unsupportedReason(options);
      if (why) throw new Error(why);
      const envIn = options.env ?? process.env;
      const bin = await findClaude(envIn);
      if (!bin) throw new Error("claude の実行 file が見つからない");

      // 形の検査は一時 dir を作る前に済ませる（失敗しても dir が残らない）
      const mcp = options.mcpServers ? toMcp(options.mcpServers) : undefined;
      // 対話 mode の実行部は permissionPolicy から mode だけを読む（interactive.ts:300）。tool の許可・禁止は CLI の引数で渡す
      const toolArgs = [
        ...(options.allowedTools?.length ? ["--allowedTools", ...options.allowedTools] : []),
        ...(options.disallowedTools?.length ? ["--disallowedTools", ...options.disallowedTools] : []),
      ];

      const tmp = await mkdtemp(join(tmpdir(), "bantou-claude-"));
      const imagePaths: string[] = [];
      let claudePath = bin;
      if (options.sessionId && !options.resume) try {
        claudePath = join(tmp, "claude-session");
        // 中継は /bin/sh にする（options.env の PATH に node が在るとは限らない。exec なので signal と終了 code はそのまま伝わる）。
        const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
        await writeFile(claudePath, `#!/bin/sh\nexec ${q(bin)} --session-id ${q(options.sessionId)} "$@"\n`);
        await chmod(claudePath, 0o755);
      } catch (e) {
        await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
        throw e;
      }

      let sessionId = "";
      let writer: Writer | null = null;
      const pending: Array<(w: Writer) => Promise<void>> = [];
      let chain = Promise.resolve();
      const enqueue = (fn: () => Promise<void>) => {
        const run = chain.then(fn, fn);
        chain = run.then(() => undefined, () => undefined);
        return run;
      };
      const write = (kind: keyof Writer, body: object) => enqueue(async () => {
        const job = async (w: Writer) => { await w[kind](body as never); };
        if (!writer) pending.push(job);
        else await job(writer);
      });

      let lastUsage: Usage = { ...EMPTY_USAGE };
      let turnUsage: Usage | null = null;
      let turnText = "";
      let turnStartedAt = 0;
      let resultWritten = false;
      let turnOpen = false;
      let fatal: Error | null = null;
      let turnResolve: (() => void) | null = null;
      const waitTurn = () => new Promise<void>((resolve) => { turnResolve = resolve; });
      const endTurnWait = () => { turnResolve?.(); turnResolve = null; };
      let endResolve: (() => void) | null = null;
      const ended = new Promise<void>((resolve) => { endResolve = resolve; });

      const preset = options.systemPrompt && typeof options.systemPrompt === "object" ? options.systemPrompt : undefined;

      const publishResult = (body: ResultPayload) => {
        if (resultWritten) return;
        resultWritten = true;
        turnOpen = false;
        // onEvent は enqueue の中で動く。ここで再び enqueue して待つと自分自身を待って止まるので、直接書く。
        const full = {
          ...body,
          usage: body.usage ?? lastUsage,
          durationMs: body.durationMs ?? (turnStartedAt ? Date.now() - turnStartedAt : 0),
        };
        const job = async (w: Writer) => { await w.result(full as never); };
        if (!writer) { pending.push(job); return; }
        return job(writer);
      };

      // initialOnly: CLI の init 行から直接入れる時に立てる。最初の writer の確立にだけ使い、確立後は何もしない。
      // 切替まで init 行で先取りすると、実行部の queue に残る旧 session の event を追い越して新しい id で出してしまう
      const onEvent = (ev: RuntimeEvent, initialOnly = false) => enqueue(async () => {
        if (ev.kind === "provider_session") {
          if (initialOnly && sessionId) return;
          // id が替わった時（/clear・起こし直し）は、以後の message を新しい id で出す
          if (ev.id && ev.id !== sessionId) {
            const first = !sessionId;
            sessionId = ev.id;
            writer = context.messages(sessionId);
            if (first && preset) {
              await writer.notice({
                level: "warn", code: "system_prompt_preset", text:
                  `systemPrompt.preset (${preset.preset}) は CLI に渡さない。append だけを --append-system-prompt にする`,
              });
            }
            if (first && options.sandbox === false) {
              await writer.notice({
                level: "warn", code: "sandbox_not_forwarded", text: "sandbox: false は CLI へ渡さない。sandbox の有無は CLI 側の設定に従う",
              });
            }
            if (first && !options.canUseTool) {
              await writer.notice({
                level: "warn", code: "can_use_tool_missing", text: "canUseTool が無いので tool の使用は拒否する",
              });
            }
            for (const job of pending.splice(0)) await job(writer);
          }
          return;
        }
        if (ev.kind === "context") {
          lastUsage = { contextTokens: ev.totalTokens, contextWindow: ev.windowTokens ?? lastUsage.contextWindow };
          if (!turnUsage) turnUsage = lastUsage;
        }
        if (ev.kind === "assistant_block" && ev.block === "text") turnText += ev.text;
        if (ev.kind === "turn_end") {
          const type = ev.result === "interrupted" ? "aborted" : ev.result === "error" ? "error" : "success";
          const usage = turnUsage ?? lastUsage;
          turnUsage = null;
          await publishResult({
            type,
            ...(turnText ? { finalText: turnText } : {}),
            usage,
            ...(ev.reason ? { reason: ev.reason } : {}),
            ...(type !== "success" ? { error: { code: type === "aborted" ? "aborted" : "provider_error", message: ev.reason ?? type } } : {}),
          });
          endTurnWait();
          return;
        }
        if (ev.kind === "run_end") {
          const r = ev.result;
          const id = "providerSessionId" in r && typeof r.providerSessionId === "string" ? r.providerSessionId : "";
          if (!sessionId && id) {
            sessionId = id;
            writer = context.messages(sessionId);
            for (const job of pending.splice(0)) await job(writer);
          }
          if (turnOpen && !resultWritten) {
            const err = r.outcome === "error" && "error" in r ? r.error : undefined;
            await publishResult({
              type: r.outcome === "cancelled" ? "aborted" : "error",
              usage: turnUsage ?? lastUsage,
              error: {
                code: err?.code ?? (r.outcome === "cancelled" ? "aborted" : "provider_error"),
                message: err?.message ?? "claude が turn の途中で終わった",
              },
            });
          }
          if (!sessionId && r.outcome !== "ok") {
            const err = r.outcome === "error" && "error" in r ? r.error : undefined;
            fatal = new Error(err?.message ?? "sessionId が得られる前に claude が終わった");
          }
          endTurnWait();
          endResolve?.();
          return;
        }
        if (ev.kind === "ask" || ev.kind === "ask_resolved" || ev.kind === "divider" || ev.kind === "resync"
          || ev.kind === "ask_order" || ev.kind === "send_wait") return;
        const kind = ev.kind;
        if (kind !== "user_message" && kind !== "assistant_block" && kind !== "tool_call" && kind !== "tool_result"
          && kind !== "task" && kind !== "status" && kind !== "context" && kind !== "notice") return;
        const { kind: _k, ...body } = ev;
        const job = async (w: Writer) => { await w[kind](body as never); };
        if (!writer) pending.push(job);
        else await job(writer);
      });

      const approval = async (req: Parameters<InteractiveDeps["approval"]>[0]): Promise<ApprovalDecision> => {
        if (!options.canUseTool) return { decision: "deny", reason: "canUseTool が設定されていない" };
        const input = isRecord(req.input) ? req.input : {};
        const suggestions = Array.isArray(req.suggestions) ? req.suggestions : undefined;
        // abort・実行部からの取り消し（req.signal）で、返らない canUseTool を待ち続けない
        let cancel: () => void = () => undefined;
        const cancelled = new Promise<typeof CANCELLED>((resolve) => { cancel = () => resolve(CANCELLED); });
        pendingAsks.add(cancel);
        req.signal?.addEventListener("abort", cancel, { once: true });
        let raw: unknown;
        try {
          if (req.signal?.aborted) cancel();
          raw = await Promise.race([
            Promise.resolve(options.canUseTool(req.toolName, input, {
              toolUseId: req.askId,
              ...(req.description ? { title: req.description } : {}),
              ...(suggestions ? { suggestions } : {}),
            })),
            cancelled,
          ]);
        } catch (e) {
          return { decision: "deny", reason: e instanceof Error ? e.message : "canUseTool failed" };
        } finally {
          pendingAsks.delete(cancel);
          req.signal?.removeEventListener("abort", cancel);
        }
        if (raw === CANCELLED) return { decision: "deny", reason: "中断された" };
        // allow と明示された時だけ許可する。それ以外の形は拒否する
        if (!isRecord(raw) || (raw.behavior !== "allow" && raw.behavior !== "deny")) {
          return { decision: "deny", reason: "canUseTool の戻り値が allow でも deny でもない" };
        }
        if (raw.behavior === "deny") {
          return { decision: "deny", reason: typeof raw.message === "string" && raw.message ? raw.message : "denied" };
        }
        if (raw.updatedInput !== undefined && !isRecord(raw.updatedInput)) {
          return { decision: "deny", reason: "canUseTool の updatedInput が object でない" };
        }
        const result = raw as { behavior: "allow"; updatedInput?: Record<string, unknown>; updatedPermissions?: unknown[] };
        if (req.kind === "question") {
          const answers = result.updatedInput?.answers;
          if (!isRecord(answers)) return { decision: "deny", reason: "AskUserQuestion の answers が無い" };
          const out: Record<string, string | readonly string[]> = {};
          for (const [k, v] of Object.entries(answers)) {
            if (typeof v === "string") out[k] = v;
            else if (Array.isArray(v) && v.every((x): x is string => typeof x === "string")) out[k] = v;
          }
          return { decision: "answer", answers: out };
        }
        const perms = result.updatedPermissions;
        // 実行部は remember の時に CLI の suggestions をそのまま返す（interactive.ts:267-268）。違う中身は渡せないので明示する
        if (Array.isArray(perms) && perms.length > 0 && JSON.stringify(perms) !== JSON.stringify(suggestions ?? [])) {
          void write("notice", {
            level: "warn", code: "updated_permissions_replaced", text:
              "updatedPermissions は CLI が示した suggestions と同じ中身だけを渡せる。suggestions が在ればそれを適用し、無ければ何も適用しない",
          }).catch(() => undefined);
        }
        return {
          decision: "allow",
          ...(result.updatedInput ? { updatedInput: result.updatedInput } : {}),
          ...(Array.isArray(perms) && perms.length > 0 ? { remember: true } : {}),
        };
      };

      const request: RunRequest = {
        mode: "interactive",
        cwd: options.cwd ?? process.cwd(),
        profileRef: "default",
        modelValue,
        env: stringEnv(envIn),
        permissionPolicy: {
          mode: options.permissionMode ?? "default",
          ...(options.allowedTools ? { allowedTools: options.allowedTools } : {}),
          ...(options.disallowedTools ? { disallowedTools: options.disallowedTools } : {}),
          ...(typeof options.sandbox === "boolean" ? { sandbox: options.sandbox } : {}),
        },
        ...(options.resume ? { resumeRef: options.resume } : {}),
        ...(options.sessionId ? { newSessionId: options.sessionId } : {}),
        ...(preset?.append ? { instructions: preset.append } : {}),
        ...(mcp ? { mcpServers: mcp } : {}),
        input: { text: "" },
      };

      const deps: InteractiveDeps = {
        fs: {
          readFile: (p) => import("node:fs/promises").then((m) => m.readFile(p, "utf8")),
          writeFile: (p, data) => writeFile(p, data),
          exists: async (p) => { try { await import("node:fs/promises").then((m) => m.access(p)); return true; } catch { return false; } },
        },
        cli: { launch: async () => { throw new Error("cli launcher is unused"); } },
        logger: { debug() {}, info() {}, warn() {}, error() {} },
        credentials: { resolve: async () => null },
        approval,
        claudePath,
        ...(toolArgs.length ? { prefixArgs: toolArgs } : {}),
        maxImageBytes: MAX_IMAGE_BYTES,
        driverFactory: (o) => startClaudeStream({
          ...o,
          onRawLine: (t) => {
            // resume の時、実行部は resumeRef と同じ id の報告では provider_session を出さない（interactive.ts:88・158）。
            // 継続入力だと run_end まで writer が作られず message が保留されるので、CLI の init 行が報告した id をここで採る。
            // 行の受け手（onLine）より先に呼ばれるので、その行から出る event より前に並ぶ。
            // 使うのは sessionId が未確定の時だけ（判定は enqueue の中）。確立後の切替は実行部の provider_session に任せる
            const sid = sessionIdFromInitLine(t);
            if (sid) void onEvent({ kind: "provider_session", id: sid, prev: null }, true).catch((e) => { fatal = e instanceof Error ? e : new Error(String(e)); });
            const u = usageFromResultLine(t);
            // result 行に context_window が無い時は、先に context event で得た値を残す
            if (u) { turnUsage = lastUsage = { contextTokens: u.contextTokens, contextWindow: u.contextWindow ?? lastUsage.contextWindow }; }
            o.onRawLine?.(t);
          },
        }),
      };

      const ac = new AbortController();
      try {
        handle = startInteractive(deps, request, ac.signal);
        opened = true;
        void (async () => {
          try { for await (const ev of handle!.events) onEvent(ev); }
          catch (e) { fatal = e instanceof Error ? e : new Error(String(e)); }
          finally { endTurnWait(); (endResolve as (() => void) | null)?.(); }
        })();

        for await (const input of asInputs(prompt)) {
          if (fatal) throw fatal;
          if (closed) throw new Error("session は既に閉じている");
          turnText = "";
          turnUsage = null;
          resultWritten = false;
          turnOpen = true;
          turnStartedAt = Date.now();
          // 参照だけの添付は CLI へ渡す経路が無い。黙って落とさず、その入力を error で終える
          if (Array.isArray(input.attachments) && input.attachments.length > 0) {
            await enqueue(async () => {
              await publishResult({
                type: "error",
                error: { code: "attachments_unsupported", message: "attachments には対応していない。画像は blocks の image で渡す" },
              });
            });
            continue;
          }
          const attachments = [];
          if (input.blocks) {
            for (const block of input.blocks) {
              if (block.type !== "image") continue;
              const raw = block.data.replace(/^data:[^,]*,/, "");
              const buf = Buffer.from(raw, "base64");
              if (buf.byteLength > MAX_IMAGE_BYTES) throw new Error(`画像が上限（${MAX_IMAGE_BYTES} bytes）を超えている`);
              const path = join(tmp, `${randomUUID()}${extOf(block.mediaType)}`);
              await writeFile(path, buf);
              imagePaths.push(path);
              attachments.push({ ref: { id: randomUUID(), mimeType: block.mediaType }, path, image: true });
            }
          }
          const gate = waitTurn();
          const receipt = await handle.send({
            text: textOf(input),
            ...(attachments.length ? { attachments } : {}),
          });
          if (!receipt.accepted) {
            await publishResult({ type: "error", error: { code: receipt.code, message: receipt.reason } });
            endTurnWait();
            if (fatal) throw fatal;
            continue;
          }
          if (receipt.started) {
            const started = await receipt.started;
            if (!started.ok && !resultWritten) {
              await publishResult({ type: "error", error: { code: started.code, message: started.reason } });
              endTurnWait();
            }
          }
          await gate;
          if (fatal) throw fatal;
        }
      } catch (e) {
        // 開いている turn は result を 1 件出してから失敗させる（画像の検査・書き込み・event の読み取りの失敗）
        if (turnOpen && !resultWritten) {
          const message = e instanceof Error ? e.message : String(e);
          await enqueue(async () => { await publishResult({ type: "error", error: { code: "plugin_error", message } }); }).catch(() => undefined);
        }
        throw e;
      } finally {
        closed = true;
        // 実行部の close は stdin を閉じる → 5 秒 → SIGTERM → 3 秒 → SIGKILL（stream-driver.ts）。それより長く返らなければ先へ進む
        const limit = (ms: number) => new Promise<void>((r) => { const t = setTimeout(r, ms); t.unref?.(); });
        await Promise.race([Promise.resolve(handle?.close()).catch(() => undefined), limit(10000)]);
        ac.abort();
        if (opened) await Promise.race([ended, limit(3000)]);
        await Promise.race([chain, limit(3000)]);
        await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
      }
      // id が最後まで分からず、保留した message（result を含む）を出せなかった時は、成功として終えない
      if (!sessionId && pending.length > 0) throw new Error("claude が session id を報告しなかったので、message を出せなかった");
    },
  };
});
