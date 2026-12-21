// 偽の claude（stream の形）。test 専用。FAKE_MODE で振る舞いを変える。
//   echo: 起動で system/init（argv と env の印の有無を載せる）を返し、stdin の JSON 行ごとに assistant 行を返す。stdin が閉じたら result を出して code 0
//   split: 1 行を 3 つの chunk に分けて書き、壊れた行を 1 つ書き、改行の無い最後の行を書いて終わる
//   hang: stdin が閉じても終わらない（SIGTERM で終わる）
//   stubborn: SIGTERM も無視する（SIGKILL で終わる）
//   deaf: stdin を読まず、終わらない（書き込みが列に溜まる）
//   crash: 1 行書いて code 3 で終わる
//   epipe: stdin（fd 0）を自分で閉じ、終わらない（driver の書き込みが EPIPE になる。SIGTERM で終わる）
//   epipe-stubborn: epipe と同じで、SIGTERM も無視する（SIGKILL で終わる）
//   orphan: stdio を持たない孫を残して先に code 0 で終わる（孫の pid を init に載せる）
//   late: 孫に stdout を渡して先に code 0 で終わる。孫が少し後に result を書く（leader の exit の後に stdout の残りが届く）
import { createInterface } from "node:readline";
import { closeSync } from "node:fs";
import { spawn } from "node:child_process";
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
} else if (mode === "epipe" || mode === "epipe-stubborn") {
  if (mode === "epipe-stubborn") process.on("SIGTERM", () => {});
  closeSync(0);
  out({ type: "system", subtype: "init", session_id: "s1" });
  keep();
} else if (mode === "deaf") {
  out({ type: "system", subtype: "init", session_id: "s1" });
  keep();
} else if (mode === "late") {
  out({ type: "system", subtype: "init", session_id: "s1" });
  const code = 'setTimeout(() => process.stdout.write(JSON.stringify({ type: "result", subtype: "success" }) + "\\n"), 300)';
  spawn(process.execPath, ["-e", code], { stdio: ["ignore", "inherit", "ignore"] });
  setTimeout(() => process.exit(0), 20);
} else if (mode === "orphan") {
  // 孫（stdio は持たない）を残して leader だけ先に終わる
  const g = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  out({ type: "system", subtype: "init", session_id: "s1", grandchild: g.pid });
  setTimeout(() => process.exit(0), 20);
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
