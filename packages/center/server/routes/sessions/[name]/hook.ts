import { handleSessionJson } from "../../../../src/http-handlers";
import { defineCenterRoute } from "../../../utils/center-route";

// POST /sessions/<name>/{status-line,hook}（session の claude の statusLine / hook の JSON。session token 認証）
export default defineCenterRoute("session-json", (ctx, req, res, route) => handleSessionJson(ctx, req, res, route));
