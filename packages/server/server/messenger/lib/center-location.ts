import type { CenterEndpoint } from "@agent-hand/bantou-protocol";
import type { DispatchDeps } from "../dispatcher";

/**
 * center の居場所を覚える（center の名前 = 送り主ごと）。center があれば置き換え、無ければ消す。
 * centerName が無い（名前の無い送り主）時は何もしない。
 */
export function rememberCenter(d: DispatchDeps, centerName: string | undefined, center: CenterEndpoint | undefined): void {
  if (centerName === undefined) return;
  if (center !== undefined) d.centers?.set(centerName, center);
  else d.centers?.forget(centerName);
}
