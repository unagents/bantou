import { handleMcp } from "../../../src/http-handlers";
import { defineCenterRoute } from "../../utils/center-route";

// /mcp/session（session（master-cap）向けの MCP。session ごとの使い捨て token + header X-Bantou-Session）
export default defineCenterRoute("mcp", (ctx, req, res, route) => handleMcp(ctx, req, res, route));
