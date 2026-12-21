/** #11 AP11-16: 引き継ぎの直後に記録の file を読めない時の、操作の表（全部の行の種類）（組の分け: helpers/handover-ops-table.ts）。 */
import { registerOpsTable } from "./helpers/handover-ops-table.js";

registerOpsTable(true, ["動いた行", "動いていない行", "未割当にされた行", "割り当て直された行"]);
