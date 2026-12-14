// 偽の claude（ask-broker の test 専用）。本物の claude は起こさない。
//   起動で system/init（s1）。initialize は success。
//   発言 "ask <id> <tool>" → can_use_tool の control_request（request_id = id）。
//   発言 "cancel <id>" → control_cancel_request。発言 "exit" → code 0 で終わる。
//   center から来た can_use_tool への control_response は、type "system" subtype "fake_got" で書き返し、response は FAKE_GOT_FILE へ書く。
import { createInterface } from "node:readline";
import { appendFileSync } from "node:fs";
const out = (v) => process.stdout.write(JSON.stringify(v) + "\n");
out({ type: "system", subtype: "init", session_id: "s1" });
const INPUT = {
  AskUserQuestion: { questions: [{ question: "Q1", options: [{ label: "a" }, { label: "b" }] }] },
  ExitPlanMode: { plan: "p" },
  Bash: { command: "ls" },
};
const rl = createInterface({ input: process.stdin });
rl.on("line", (l) => {
  const v = JSON.parse(l);
  if (v.type === "control_request") {
    out({ type: "control_response", response: { subtype: "success", request_id: v.request_id, response: v.request.subtype === "initialize" ? { capabilities: [], commands: [] } : {} } });
    return;
  }
  if (v.type === "control_response") {
    // notice の本文は名前だけなので、受けた response は FAKE_GOT_FILE に 1 行ずつ書く
    if (process.env.FAKE_GOT_FILE) appendFileSync(process.env.FAKE_GOT_FILE, JSON.stringify(v.response) + "\n");
    return out({ type: "system", subtype: "fake_got" });
  }
  if (v.type === "user") {
    const [cmd, id, tool] = String(v.message?.content).split(" ");
    if (cmd === "exit") return process.exit(0);
    if (cmd === "cancel") return out({ type: "control_cancel_request", request_id: id });
    if (cmd === "ask")
      return out({
        type: "control_request",
        request_id: id,
        request: {
          subtype: "can_use_tool",
          tool_name: tool,
          input: INPUT[tool] ?? {},
          description: "d",
          permission_suggestions: tool === "Bash" ? [{ type: "addRules", rules: [{ toolName: "Bash" }], behavior: "allow", destination: "localSettings" }] : undefined,
          tool_use_id: `tu-${id}`,
        },
      });
  }
});
rl.on("close", () => process.exit(0));
