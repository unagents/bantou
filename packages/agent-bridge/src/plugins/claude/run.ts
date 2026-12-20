import { spawn, type ChildProcess } from "node:child_process";
import { createWriteStream, type WriteStream } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { killGroup } from "../../runtime/process/index.ts";
import {
  type ClaudeRunOptions,
  type ClaudeRunResult,
  type ResultUsage,
  CLOSE_GRACE_MS,
  SESSION_MISSING,
  buildClaudeArgs,
  readDecision,
  readResultDetails,
  readResultEnvelope,
} from "./worker.js";

// worker の 1 run（claude -p）。server の utils/bantou/claude.ts から動きを変えずに移した物。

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
      if (child) killGroup(child, "SIGKILL", { mode: "strict" });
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
    // 結果は最後の result 行で決まる。決まった後の close・時間切れ・signal・exit では替えない。
    // 後から次の turn の行が来たら（裏の仕事の終わりで CLI が続ける）、まだ終わっていないので決めた物を捨てる
    let decided: { result: ClaudeRunResult; line: string } | null = null;
    const decide = (line: string | null): void => {
      if (line === null && decided === null) return;
      const r = line === null ? null : resultOf(line);
      decided = r === null ? null : { result: r, line: line as string };
      try {
        o.onDecided?.(r);
      } catch {
        // 通知の失敗で実行を壊さない
      }
    };
    let pending = "";
    let stderr = "";
    const resultOf = (line: string): ClaudeRunResult => {
      const env = readResultEnvelope(line);
      const { usage, errorText } = readResultDetails(line);
      const base = { durationMs: Date.now() - started, ...(usage ? { usage } : {}) };
      if (env) return { ok: true, sessionId: env.sessionId ?? o.sessionId, resultText: env.resultText, ...(env.structuredOutput !== undefined ? { structuredOutput: env.structuredOutput } : {}), ...base };
      return { ok: false, sessionMissing: `${stderr}${line}`.includes(SESSION_MISSING), timedOut: false, detail: errorText ?? "claude が失敗の result を返した", ...(errorText !== null ? { errorText } : {}), ...base };
    };
    const take = (line: string): void => {
      if (line.trim() === "") return;
      last = line;
      const said = readDecision(line);
      if (said === "result") decide(line);
      else if (said === "next_turn") decide(null);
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
        o.onExit?.(child.pid);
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
        const d = decided as { result: ClaudeRunResult; line: string } | null;
        // 失敗の result の後に自分で終わった時は、下の今までの文（終了コード + result の文）にする
        if (d !== null && (d.result.ok || timedOut || signal)) {
          finish({ ...d.result, durationMs: Date.now() - started });
          return;
        }
        const tail = d?.line ?? last;
        if (timedOut) {
          fail(`タイムアウト (${o.timeoutMs}ms)`, { timedOut: true });
          return;
        }
        const missing = `${stderr}${tail}`.includes(SESSION_MISSING);
        const details = readResultDetails(tail);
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
        const env = readResultEnvelope(tail);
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
