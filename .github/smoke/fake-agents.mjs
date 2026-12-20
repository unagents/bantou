// 偽の claude・codex を作る（本物へ問い合わせない）: node の関数。bin dir に実行 file を置く。
// 起動のたびに <counts>/<name> に 1 行足す。<counts>/gate の file ができるまで終わらない（FAKE_GATE が在る時）。
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const RESULT = JSON.stringify({ lastType: "report", status: "success", content: "DONE" });

export function makeFakeAgents(bin, counts) {
  const claude = `#!/bin/sh
if [ "$1" = "--version" ]; then echo "2.0.0 (fake)"; exit 0; fi
echo run >> "${counts}/claude"
# gate の dir が消えたら（台本の終わり）、自分で終わる
while [ -n "$FAKE_GATE" ] && [ ! -e "$FAKE_GATE" ]; do [ -d "$(dirname "$FAKE_GATE")" ] || exit 1; sleep 0.05; done
echo '${JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "", session_id: "00000000-0000-4000-8000-000000000001", structured_output: JSON.parse(RESULT) })}'
`;
  const codex = `#!${process.execPath}
const fs = require("node:fs");
const counts = ${JSON.stringify(counts)};
if (process.argv[2] === "--version") { console.log("codex-cli 0.200.0"); process.exit(0); }
fs.appendFileSync(counts + "/codex", "run\\n");
const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
let buf = "";
process.stdin.setEncoding("utf8").on("data", (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf("\\n")) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    const m = JSON.parse(line);
    if (m.id === undefined) continue;
    if (m.method === "initialize") send({ id: m.id, result: { userAgent: "fake" } });
    else if (m.method === "thread/start" || m.method === "thread/resume") send({ id: m.id, result: { thread: { id: "t-1" } } });
    else if (m.method === "turn/start") {
      send({ id: m.id, result: { turn: { id: "u-1" } } });
      const fin = () => {
        send({ method: "item/completed", params: { threadId: "t-1", turnId: "u-1", item: { type: "agentMessage", id: "i-1", text: ${JSON.stringify(RESULT)} } } });
        send({ method: "turn/completed", params: { threadId: "t-1", turn: { id: "u-1", status: "completed" } } });
      };
      const wait = () => { const g = process.env.FAKE_GATE; if (!g || fs.existsSync(g)) return fin(); if (!fs.existsSync(require("node:path").dirname(g))) process.exit(1); setTimeout(wait, 50); };
      wait();
    } else send({ id: m.id, result: {} });
  }
});
`;
  for (const [n, body] of [["claude", claude], ["codex", codex]]) {
    writeFileSync(join(bin, n), body);
    chmodSync(join(bin, n), 0o755);
  }
}
