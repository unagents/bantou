import { validateCatalog } from "../../runtime/manifest.ts";
import raw from "./models.json" with { type: "json" };

/** 固定の catalog（認証・CLI なしで読める）。plugin の実装（後の Issue）が manifest.catalog に使う。 */
export const claudeCatalog = validateCatalog(raw);
