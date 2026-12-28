import { randomBytes, randomUUID } from "node:crypto";
import {
  isCenterEndpoint,
  checkAgentSelection,
  type ServerMessage,
} from "@agent-hand/bantou-protocol";
import { workerDir } from "../../utils/paths";
import { isValidCapName } from "../../../shared/utils/validators";
import { ignoreText } from "../../utils/text";
import type { WorkerRunInput } from "../../worker/worker";
import type { DispatchDeps } from "../dispatcher";
import type { SenderInfo } from "../lib/sender";
import { rejectLaunch } from "../lib/launch-refusal";
import { rememberCenter } from "../lib/center-location";

/** worker の id（worker の dir の名前）。 */
export const newWorkerId = (): string => `w-${randomBytes(5).toString("hex")}`;

export async function launch(d: DispatchDeps, msg: Extract<ServerMessage, { order: "launch" }>, ctx: SenderInfo): Promise<void> {
  const { from, centerName } = ctx;
  // parent-id は cap の path の名前になる。英数字・_・- だけでない物は launch として扱わない（形に合わない物と同じく無視する。center の覚えも変えない）
  if (!isValidCapName(msg["parent-id"])) {
    d.log(`無視(parent-id が cap の名前の形でない): from=${from} parent-id=${ignoreText(msg["parent-id"])}`);
    return;
  }
  // 2.5.0: agentSelection は自分の今の能力で確かめ、知らない plugin / model は待ちに入れる前に断る（別のモデルには替えない）。能力に載せた後で使えなくなった物は起動の時点で断る
  const sel = msg.agentSelection;
  if (sel !== undefined) {
    const chk = d.capabilities === undefined ? ({ ok: false, reason: "unsupported-server" } as const) : checkAgentSelection(d.capabilities(), sel);
    if (!chk.ok) {
      const reason = chk.reason === "unsupported-server" ? "unavailable-plugin" : chk.reason;
      d.log(`launch を断る（agentSelection が今の能力に無い）: from=${from} reason=${reason} plugin=${sel.pluginId}`);
      await rejectLaunch(d, msg["parent-id"], reason, `agentSelection を受けられない（${reason}）: plugin=${sel.pluginId} model=${sel.modelId}`);
      return;
    }
  }
  const workerId = newWorkerId();
  // center の居場所: launch に `center` が在れば覚えを置き換える。無ければ旧い center（2.0.0）なので覚えを消し、ws 1 個で動く。
  // 形が崩れた `center` は launch を捨てない: log を出して `center` 無しとして扱う（必須の ws で動かす。覚えも、center の無い launch と同じく消す）。
  // 名前の無い送り主（centerName が無い）の `center` は覚えない（消えない項目を溜めない）。launch は ws・その launch の center で動かす
  const center = isCenterEndpoint(msg.center) ? msg.center : undefined;
  if (msg.center !== undefined && center === undefined) d.log(`launch の center の形が不正（center 無しとして扱い、ws で動かす）: from=${from} parent-id=${msg["parent-id"]}`);
  rememberCenter(d, centerName, center);
  const input: WorkerRunInput = {
    workerId,
    dir: workerDir(d.workspace, msg["parent-id"], workerId),
    parentId: msg["parent-id"],
    ws: msg.ws,
    ...(centerName !== undefined ? { centerName } : {}),
    ...(center !== undefined ? { center } : {}),
    ...(msg.schema !== undefined ? { schema: msg.schema } : {}),
    ...(msg.model !== undefined ? { model: msg.model } : {}),
    ...(msg.workerArgs !== undefined ? { workerArgs: msg.workerArgs } : {}),
    ...(sel !== undefined ? { agentSelection: { version: 1 as const, pluginId: sel.pluginId, modelId: sel.modelId, agentOptions: {} } } : {}),
    mode: "new",
    sessionId: randomUUID(),
    prompt: msg.prompt,
  };
  d.queue.submit(d.makeJob(input, "launch", () => {}));
}
