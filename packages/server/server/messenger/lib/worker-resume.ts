import { stateStore } from "../../stores/state";
import { replyPrompt } from "../../worker/prompts";
import { resumeInput } from "../../worker/worker";
import type { DispatchDeps } from "../dispatcher";

/** answer / approve / reject の共通: session-id の worker を探して、その worker へ返事を job にして入れる。 */
export async function resumeWorker(
  d: DispatchDeps,
  order: "answer" | "approve" | "reject",
  sessionId: string,
  content: string | undefined,
  centerName: string | undefined,
): Promise<void> {
  // 全部の cap の state.json から探す（旧い workers/ の worker は見ない）
  const found = await stateStore(d.workspace, d.log).findBySession(sessionId);
  if (!found) {
    d.log(`無視(session-id の worker が無い): session-id=${sessionId}`);
    return;
  }
  const input = resumeInput(found, replyPrompt(order, order === "answer" ? content : undefined), centerName);
  d.queue.submit(d.makeJob(input, "reply", () => {}));
}
