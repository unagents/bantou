import { handleKeyIssue } from "../../../src/http-handlers";
import { defineCenterRoute } from "../../utils/center-route";

// POST /auth/key（client の鍵を渡す。認証なし、接続元の IP の範囲で絞る）
export default defineCenterRoute("key", (ctx, req, res) => handleKeyIssue(ctx, req, res));
