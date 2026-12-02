import { handleMcp } from "../../src/http-handlers";
import { defineCenterRoute } from "../utils/center-route";

// /mcp（外向けの MCP。Bearer の token か client の鍵）
export default defineCenterRoute("mcp", (ctx, req, res, route) => handleMcp(ctx, req, res, route));
