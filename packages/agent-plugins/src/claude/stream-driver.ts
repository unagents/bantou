/**
 * claude を stream の形（`-p --input-format stream-json --output-format stream-json ...`）で起こし、
 * stdout の JSON 行を 1 行ずつ見分けて（types.ts の classifyStreamLine）渡し、stdin へ JSON 行を書き、止める（計画の単位 B2）。
 * - chunk の途中で切れた行はつなぐ。JSON でない行も落とさず unknown（`{ type: undefined, raw }`）で渡す。
 * - stderr の本文は log に出さない（長さだけ）。
 * - 止める: stdin を閉じる → 猶予の後に SIGTERM → さらに猶予の後に SIGKILL。signal は子の process group（detached で起こす）へ送る。
 * - 子の終了（code・signal）を onExit で 1 回知らせる。
 */
import { spawn, type ChildProcess } from "node:child_process";
import { buildClaudeStreamArgs } from "./stream-args.js";
import { isGroupAlive, killGroup as killGroupShared, LineSplitter } from "@agent-hand/bantou-agent-runtime/process";
import { withoutClaudeParentMarkers } from "@agent-hand/bantou-agent-runtime/process";
import { classifyStreamLine, type ClassifiedStreamLine } from "./stream-types.js";

export type ClaudeStreamExit = { code: number | null; signal: NodeJS.Signals | null };

export interface ClaudeStreamDriverOptions {
  /** claude の実行ファイル（test では偽の script）。 */
  claudePath: string;
  cwd: string;
  /** 子の env。親の session の印（parent-env.ts）はここで外す。 */
  env: NodeJS.ProcessEnv;
  /** buildClaudeStreamArgs に渡す物。 */
  stream?: Parameters<typeof buildClaudeStreamArgs>[0];
  /** claude の引数の前に足す物（test で偽の script を node に渡す等）。 */
  prefixArgs?: string[];
  /** 1 行ごとに呼ぶ。 */
  onLine: (line: ClassifiedStreamLine) => void;
  /** 生の 1 行（空行を除く）。 */
  onRawLine?: (text: string) => void;
  /** 子の終了（1 回だけ）。 */
  onExit?: (exit: ClaudeStreamExit) => void;
  /** 起動の失敗（spawn の error）。 */
  onError?: (err: Error) => void;
  /** stderr の断片（起動の失敗の理由を呼び側が伏せて出す為。ここでは本文を log に出さない）。 */
  onStderr?: (text: string) => void;
  log?: (msg: string) => void;
  /** stdin を閉じてから SIGTERM までの猶予（ms）。既定 5000。 */
  closeGraceMs?: number;
  /** SIGTERM から SIGKILL までの猶予（ms）。既定 3000。 */
  killGraceMs?: number;
}

export interface ClaudeStreamDriver {
  readonly pid: number | undefined;
  /** JSON にして 1 行書く。閉じた後・子が居ない時は false。 */
  send(value: unknown): boolean;
  /** 止める（stdin を閉じる → 猶予 → SIGTERM → 猶予 → SIGKILL）。子の終了で resolve。 */
  stop(): Promise<ClaudeStreamExit>;
  /** 子が終わっているか。 */
  readonly exited: ClaudeStreamExit | null;
}

export { LineSplitter };

/** 1 行（文字列）を見分ける。空行は undefined。JSON でない行は unknown（raw に本文）。 */
export function classifyRawLine(text: string): ClassifiedStreamLine | undefined {
  const trimmed = text.trim();
  if (trimmed === "") return undefined;
  let value: unknown;
  try {
    value = JSON.parse(trimmed);
  } catch {
    return { kind: "unknown", line: { type: undefined, raw: trimmed } };
  }
  return classifyStreamLine(value);
}

export function startClaudeStream(o: ClaudeStreamDriverOptions): ClaudeStreamDriver {
  const log = o.log ?? (() => {});
  const args = [...(o.prefixArgs ?? []), ...buildClaudeStreamArgs(o.stream ?? {})];
  const child: ChildProcess = spawn(o.claudePath, args, {
    cwd: o.cwd,
    env: withoutClaudeParentMarkers(o.env),
    stdio: ["pipe", "pipe", "pipe"],
    detached: true,
  });
  let exited: ClaudeStreamExit | null = null;
  let stdinOpen = true;
  let stopArmed = false;
  let leaderExit: ClaudeStreamExit | null = null;
  const waiters: ((e: ClaudeStreamExit) => void)[] = [];
  const timers: NodeJS.Timeout[] = [];

  const splitter = new LineSplitter();
  const emit = (text: string) => {
    if (text.trim() !== "") { try { o.onRawLine?.(text); } catch { /* 受け手の失敗で stream を止めない */ } }
    const line = classifyRawLine(text);
    if (!line) return;
    try {
      o.onLine(line);
    } catch (err) {
      log(`stream の行の受け手が投げた: ${err instanceof Error ? err.name : "error"}`);
    }
  };
  child.stdout?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => {
    for (const l of splitter.push(chunk)) emit(l);
  });
  child.stdout?.on("end", () => {
    for (const l of splitter.flush()) emit(l);
  });
  // stderr の本文は出さない（秘密が混じりうる）。長さだけ
  child.stderr?.on("data", (chunk: Buffer) => {
    log(`claude の stderr: ${chunk.length} bytes`);
    o.onStderr?.(chunk.toString("utf8"));
  });
  child.stdin?.on("error", () => {
    stdinOpen = false;
  });

  child.on("error", (err) => {
    log(`claude を起こせない: ${err.name}`);
    o.onError?.(err);
    finish({ code: null, signal: null });
  });
  // 'exit' の後も stdout に残り（最後の result）が在りうるので、終わりは 'close'（stdout を読み終えた後）で知らせる
  child.on("exit", (code, signal) => {
    stdinOpen = false;
    leaderExit = { code, signal };
  });
  child.on("close", (code, signal) => {
    stdinOpen = false;
    finish(leaderExit ?? { code, signal });
  });

  /** 子の process group が残っているか（leader が先に終わっても、孫の MCP server 等が居れば true）。 */
  const groupAlive = (): boolean => isGroupAlive(child.pid);

  function finish(e: ClaudeStreamExit) {
    if (exited) return;
    exited = e;
    // 止める途中で leader が先に終わり group が残っていれば、group への SIGTERM・SIGKILL の timer は残す
    if (!(stopArmed && groupAlive())) for (const t of timers) clearTimeout(t);
    o.onExit?.(e);
    for (const w of waiters.splice(0)) w(e);
  }

  const killGroup = (sig: NodeJS.Signals): void => killGroupShared(child, sig, { skipFallback: () => exited !== null || leaderExit !== null });

  return {
    get pid() {
      return child.pid;
    },
    get exited() {
      return exited;
    },
    send(value) {
      if (exited || !stdinOpen || !child.stdin || child.stdin.destroyed) return false;
      child.stdin.write(JSON.stringify(value) + "\n");
      return true;
    },
    stop() {
      if (exited) {
        // leader は終わっても group（孫）が残っていれば止める
        if (groupAlive()) killGroup("SIGTERM");
        return Promise.resolve(exited);
      }
      const p = new Promise<ClaudeStreamExit>((r) => waiters.push(r));
      if (stdinOpen) {
        stdinOpen = false;
        child.stdin?.end();
      }
      // stdin が先に壊れていても（EPIPE 等）停止の timer は 1 回だけ仕掛ける
      if (!stopArmed) {
        stopArmed = true;
        timers.push(
          setTimeout(() => {
            killGroup("SIGTERM");
            timers.push(setTimeout(() => killGroup("SIGKILL"), o.killGraceMs ?? 3000));
          }, o.closeGraceMs ?? 5000),
        );
      }
      return p;
    },
  };
}
