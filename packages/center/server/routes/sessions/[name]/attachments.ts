import { handleCore } from "../../../../src/http-handlers";
import { defineCenterRoute } from "../../../utils/center-route";

// /sessions/<name>/{output,input,resize,attachments}（core の SSE / 入力 / サイズ変更 / 添付。外向け token）
export default defineCenterRoute("core", (ctx, req, res, route, info) => handleCore(ctx, req, res, route, info.query));
