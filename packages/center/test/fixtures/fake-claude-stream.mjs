// 偽の claude（stream の形）。test 専用。FAKE_MODE で振る舞いを変える。
//   echo: 起動で system/init（argv と env の印の有無を載せる）を返し、stdin の JSON 行ごとに assistant 行を返す。stdin が閉じたら result を出して code 0
//   split: 1 行を 3 つの chunk に分けて書き、壊れた行を 1 つ書き、改行の無い最後の行を書いて終わる
//   hang: stdin が閉じても終わらない（SIGTERM で終わる）
//   stubborn: SIGTERM も無視する（SIGKILL で終わる）
//   crash: 1 行書いて code 3 で終わる
import { createInterface } from "node:readline";
const mode = process.env.FAKE_MODE ?? "echo";
const out = (v) => process.stdout.write(JSON.stringify(v) + "\n");
const keep = () => setInterval(() => {}, 1000);
if (mode === "split") {
  const line = JSON.stringify({ type: "system", subtype: "init", session_id: "s1" }) + "\n";
  process.stdout.write(line.slice(0, 5));
  setTimeout(() => {
    process.stdout.write(line.slice(5, 20));
    setTimeout(() => {
      process.stdout.write(line.slice(20) + "{not json\n" + JSON.stringify({ type: "mystery" }) + "\n" + JSON.stringify({ type: "result", subtype: "success" }));
      process.stderr.write("secret-stderr-body");
      process.exit(0);
    }, 20);
  }, 20);
} else if (mode === "crash") {
  out({ type: "system", subtype: "init", session_id: "s1" });
  setTimeout(() => process.exit(3), 20);
} else {
  out({ type: "system", subtype: "init", session_id: "s1", argv: process.argv.slice(2), childMarker: process.env.CLAUDE_CODE_CHILD_SESSION ?? null });
  if (mode === "hang") keep();
  if (mode === "stubborn") {
    process.on("SIGTERM", () => {});
    keep();
  }
  const rl = createInterface({ input: process.stdin });
  rl.on("line", (l) => {
    const v = JSON.parse(l);
    out({ type: "assistant", message: { id: "m1", role: "assistant", content: [{ type: "text", text: `echo:${v.message?.content ?? ""}` }] } });
  });
  rl.on("close", () => {
    out({ type: "result", subtype: "success" });
    if (mode === "echo") process.exit(0);
  });
}
