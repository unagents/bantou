// 偽の claude（stream の control の往復）。test 専用。本物の claude は起こさない。
//   center の control_request: initialize / interrupt / set_model / get_context_usage は success、
//     slow は答えない、die は答えずに code 1 で終わる、他は unsupported_request（error）。
//   答えの形は実測（claude 2.1.346）に合わせる: initialize の capabilities は機能の印の配列（subtype の名前ではない）、
//     answer の外側に pending_permission_requests 等、unsupported は error_code:"unsupported_request"。
//   FAKE_CAPS=none なら initialize の答えに capabilities を載せない。
//   発言 "ask" → can_use_tool の control_request（r-1）を出し、center の返事を {type:"echo_reply"} で書き返す。
//   発言 "ask-cancel" → can_use_tool（r-2）を出し、50ms 後に control_cancel_request（r-2）。
//   center の control_cancel_request は {type:"echo_cancel"} で書き返す。
import { createInterface } from "node:readline";
const out = (v) => process.stdout.write(JSON.stringify(v) + "\n");
const ok = (id, response, extra = {}) => out({ type: "control_response", response: { subtype: "success", request_id: id, response, ...extra } });
const FLAGS = ["interrupt_receipt_v1", "interrupt_cancel_queued_v1", "interrupt_send_now_v1", "interrupt_requeue_taken_v1", "msg_lifecycle_v1", "ask_user_question_unanswered_v1", "lifecycle_idle_v1", "get_usage_detached_v1", "rewind_replaces_restart_v1"];
const rl = createInterface({ input: process.stdin });
rl.on("line", (l) => {
  const v = JSON.parse(l);
  if (v.type === "control_request") {
    const { request_id: id, request: r } = v;
    switch (r.subtype) {
      case "initialize":
        return ok(
          id,
          {
            commands: [{ name: "clear" }, { name: "model" }],
            agents: [],
            models: [{ value: "sonnet" }],
            account: { email: "a@example.invalid", subscriptionType: "max" },
            pid: process.pid,
            claude_code_version: "2.1.346",
            current_permission_mode: "default",
            session_state: "idle",
            remote_control_available: false,
            ...(process.env.FAKE_CAPS === "none" ? {} : { capabilities: FLAGS }),
          },
          { pending_permission_requests: [], pending_user_dialog_requests: [] },
        );
      case "interrupt":
        return ok(id, {});
      case "set_model":
        return ok(id, { model: r.model });
      case "get_context_usage":
        return ok(id, { totalTokens: 1234, percentage: 5 });
      case "slow":
        return;
      case "die":
        return setTimeout(() => process.exit(1), 20);
      default:
        return out({ type: "control_response", response: { subtype: "error", request_id: id, error: `Unsupported control request subtype: ${r.subtype}`, error_code: "unsupported_request" } });
    }
  }
  if (v.type === "control_response") return out({ type: "echo_reply", response: v.response });
  if (v.type === "control_cancel_request") return out({ type: "echo_cancel", request_id: v.request_id });
  if (v.type === "user") {
    const text = v.message?.content;
    if (text === "ask")
      out({ type: "control_request", request_id: "r-1", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "ls" }, tool_use_id: "t1" } });
    if (text === "ask-cancel") {
      out({ type: "control_request", request_id: "r-2", request: { subtype: "can_use_tool", tool_name: "Bash", input: {}, tool_use_id: "t2" } });
      setTimeout(() => out({ type: "control_cancel_request", request_id: "r-2" }), 50);
    }
  }
});
rl.on("close", () => process.exit(0));
