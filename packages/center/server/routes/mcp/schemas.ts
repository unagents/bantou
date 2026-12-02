import { handleSchemas } from "../../../src/http-handlers";
import { defineCenterRoute } from "../../utils/center-route";

// /mcp/schemas（schema の MCP server。stateless・JSON 応答の POST だけ）
export default defineCenterRoute("schemas", (ctx, req, res) => handleSchemas(ctx, req, res));
