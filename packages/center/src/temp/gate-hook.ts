/**
 * 一時チャット（sub）の PreToolUse hook 本体（`bantou-center temp-gate-hook`）。claude が道具を使う前に起動し、center の関門へ問う。
 * center 自身の binary（bun build --compile）を副 command で起こす。node も bun も要らない（status-line / hook と同じ形）。
 * fail closed: center に届かない・時間切れ・答えが壊れている・env が足りない時は、必ず exit 2（道具が止まる）。
 * center が deny / ask とはっきり答えた時だけ、hook の JSON（permissionDecision と理由）で返し exit 0 にする。
 * claude の決まり: PreToolUse が exit 0 + permissionDecision:"deny" を返すと、permissions.allow に何が在っても道具は必ず止まり、
 * 理由が claude に渡る（exit 2 だと「hook error: ['<長い path>' 'temp-gate-hook']: …」の前置きが付き、文が長くなる）。
 * token は env（BANTOU_SESSION_TOKEN）から読み、argv・log・エラーの文には出さない。
 */
export const GATE_TIMEOUT_MS = 10_000;
const MAX_STDIN = 4 * 1024 * 1024;

export interface GateHookIo {
  env: NodeJS.ProcessEnv;
  stdin: AsyncIterable<Buffer | string>;
  out(s: string): void;
  err(s: string): void;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export async function runTempGateHook(io: GateHookIo): Promise<number> {
  const stop = (why: string): number => {
    io.err(`一時チャットの関門: 道具を止めた（${why}）\n`);
    return 2;
  };
  try {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of io.stdin) {
      const b = typeof c === "string" ? Buffer.from(c) : c;
      size += b.length;
      if (size > MAX_STDIN) return stop("入力が大きすぎる");
      chunks.push(b);
    }
    const input: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const url = io.env.BANTOU_TEMP_GATE_URL;
    const key = io.env.BANTOU_TEMP_GATE_KEY;
    const token = io.env.BANTOU_SESSION_TOKEN;
    if (!url || !key || !token) return stop("関門の設定が無い");
    if (typeof input !== "object" || input === null || typeof (input as { tool_name?: unknown }).tool_name !== "string") return stop("hook の入力が壊れている");
    const i = input as { tool_name: string; tool_input?: unknown; agent_id?: unknown; cwd?: unknown };
    let res: Response;
    try {
      res = await (io.fetch ?? fetch)(url, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}`, "x-bantou-session": key },
        body: JSON.stringify({ tool_name: i.tool_name, tool_input: i.tool_input ?? null, agent_id: i.agent_id ?? null, cwd: typeof i.cwd === "string" ? i.cwd : null }),
        signal: AbortSignal.timeout(io.timeoutMs ?? GATE_TIMEOUT_MS),
      });
    } catch {
      return stop("center に届かない・時間切れ");
    }
    if (res.status !== 200) return stop(`center の答えが ${res.status}`);
    let ans: { decision?: unknown; reason?: unknown };
    try {
      ans = JSON.parse(await res.text());
    } catch {
      return stop("答えが壊れている");
    }
    if (typeof ans !== "object" || ans === null || (ans.decision !== "allow" && ans.decision !== "deny" && ans.decision !== "ask")) return stop("答えの形が違う");
    const reason = typeof ans.reason === "string" ? ans.reason.slice(0, 2000) : "";
    const shown = ans.decision === "deny" && reason === "" ? "一時チャットでは使えない" : reason;
    io.out(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: ans.decision, permissionDecisionReason: shown } }));
    return 0;
  } catch {
    return stop("関門の内部の失敗");
  }
}
