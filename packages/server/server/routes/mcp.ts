import { defineEventHandler, toWebRequest } from "h3";
import { handleMcpRequest } from "../workspace/mcp";

// worker の bash 道具の受け口（MCP、Streamable HTTP）。実処理は server/workspace/mcp.ts
export default defineEventHandler((event) => handleMcpRequest(toWebRequest(event)));
