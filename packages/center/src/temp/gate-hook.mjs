// 一時チャット（sub）の PreToolUse hook。claude が道具を使う前に起動し、center の関門へ問う。
// fail closed: center に届かない・時間切れ・答えが壊れている・env が足りない時は、必ず exit 2（道具が止まる）。
// claude の hook は exit 2 だけが止める（他の失敗は素通り）ので、全部の道を try/catch で exit 2 に落とす。
// token は env（BANTOU_SESSION_TOKEN）から読み、argv・log・エラーの文には出さない。
const TIMEOUT_MS = 10_000;
const stop = (why) => {
  process.stderr.write(`一時チャットの関門: 道具を止めた（${why}）\n`);
  process.exit(2);
};
try {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  const input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  const url = process.env.BANTOU_TEMP_GATE_URL;
  const key = process.env.BANTOU_TEMP_GATE_KEY;
  const token = process.env.BANTOU_SESSION_TOKEN;
  if (!url || !key || !token) stop("関門の設定が無い");
  if (typeof input !== "object" || input === null || typeof input.tool_name !== "string") stop("hook の入力が壊れている");
  let res;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}`, "x-bantou-session": key },
      body: JSON.stringify({ tool_name: input.tool_name, tool_input: input.tool_input ?? null, agent_id: input.agent_id ?? null }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    stop("center に届かない・時間切れ");
  }
  if (res.status !== 200) stop(`center の答えが ${res.status}`);
  let ans;
  try {
    ans = JSON.parse(await res.text());
  } catch {
    stop("答えが壊れている");
  }
  if (typeof ans !== "object" || ans === null || !["allow", "deny", "ask"].includes(ans.decision)) stop("答えの形が違う");
  const reason = typeof ans.reason === "string" ? ans.reason.slice(0, 2000) : "";
  if (ans.decision === "deny") {
    process.stderr.write(`${reason || "一時チャットでは使えない"}\n`);
    process.exit(2);
  }
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: ans.decision, permissionDecisionReason: reason } }));
  process.exit(0);
} catch {
  stop("関門の内部の失敗");
}
